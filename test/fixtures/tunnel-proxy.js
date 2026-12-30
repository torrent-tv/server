/**
 * @file The proxy's side of the two stores a tunnel carries, for the tests of the server (torrent-tv/meta#574, stage 5): a
 * store of `proxy.sync` and a replica of `server.sync`. One object is one process of a proxy, whatever number of tunnels it
 * has; a restarted proxy is a new object. As the real one, it gives its store to a tunnel only after the first `server.sync`
 * on it. It keeps no torrent.
 */

import { EventEmitter } from "node:events";
import { proxySource } from "./contract-events.js";
import { StoreEnd } from "./store-end.js";
import { later } from "./turns.js";

/**
 * A fake `ws` socket of a tunnel. `sent` holds what the server sent and `closes` how it closed. Like a real one it still gives
 * on what arrives after a `close`, until `ends`. A test sets `bufferedAmount`, the bytes a client has not read; `terminations`
 * counts the ends without a close frame.
 */
export function tunnelSocket() {
  const socket = new EventEmitter();
  Object.assign(socket, { readyState: 1, sent: [], closes: [], bufferedAmount: 0, terminations: 0 });
  socket.send = (data) => {
    const message = JSON.parse(data);
    socket.sent.push(message);
    socket.emit("sent", message);
  };
  socket.close = (code, reason) => {
    socket.closes.push({ code, reason });
    if (socket.readyState < 2) socket.readyState = 2;
  };
  socket.terminate = () => {
    socket.terminations += 1;
    if (socket.readyState < 2) socket.readyState = 2;
    later(() => { socket.ends(1006); });
  };
  socket.receiveText = (text) => { socket.emit("message", Buffer.from(text), false); };
  socket.receive = (message) => { socket.receiveText(JSON.stringify(message)); };
  socket.ends = (code = 1006, reason = "") => {
    if (socket.readyState === 3) return;
    socket.readyState = 3;
    socket.emit("close", code, Buffer.from(reason));
  };
  return socket;
}

export class TunnelProxy extends StoreEnd {
  /**
   * @param {{ id?: string, now?: () => number, onChange?: (facts: string[]) => void, verdict?: object | null }} [options] -
   *   `verdict`: what it says of each question as soon as it has it; without it a question waits for `answers`.
   */
  constructor({ id = "proxy-1", verdict, onChange = () => {}, ...options } = {}) {
    super({ source: proxySource(id), writes: "proxy.sync", reads: "server.sync", waits: true, ...options,
      onChange: (facts) => {
        onChange(facts);
        if (verdict !== undefined) this.answers(verdict);
      } });
    this.id = id;
  }

  /** The ids of the questions the server has open with it. */
  get questions() { return Object.keys(this.facts.questions ?? {}); }

  /** How many questions it was asked in its life. */
  get timesAsked() { return new Set(this.seen.flatMap(({ questions }) => Object.keys(questions ?? {}))).size; }

  /** Writes its verdict on each open question, and takes out the verdicts on those that have left. */
  answers(verdict) {
    const verdicts = Object.fromEntries(this.questions.map((id) => [id, verdict]));
    if (this.questions.length > 0 || Object.keys(this.own("verdicts") ?? {}).length > 0) this.write({ verdicts });
  }

  /** Use a fake socket of `tunnelSocket` as a tunnel: each message of the server arrives in a turn of its own. */
  joins(socket) {
    const connection = this.opened((text) => { socket.receiveText(text); }, () => { socket.ends(1008, ""); });
    const take = (message) => { later(() => { this.receive(connection, message); }); };
    for (const message of socket.sent) take(message);
    socket.on("sent", take);
    socket.on("close", () => { this.closed(connection); });
    return socket;
  }
}

/** What a proxy says of itself: the fact `state`. */
export function stateOf({ cpuLoad = 0.2, memFree = 0.5, holds = [], ...metrics } = {}) {
  return { metrics: { cpuLoad, memFree, ...metrics }, holds };
}
