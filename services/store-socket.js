/**
 * @file How this server sends on a socket that carries stores and how it closes one (`openspec/specs/proxy-stores`,
 * `openspec/specs/signalling-stores`): a client that does not take what is sent in time is ended, so that what waits
 * for it has a bound, and no socket is left closing with bytes queued.
 */

import { write } from "@torrent-tv/contract/envelope.js";

/** How many proxies may have a tunnel to this server process. Chosen; the line `[sync] stores` measures what they cost. */
export const MAX_TUNNELS = 100;
/** How many page sockets one server process takes. Chosen; the line `[sync] stores` measures what they cost. */
export const MAX_PAGE_SOCKETS = 300;
/**
 * How many sockets of this server process may wait for their client's close frame: as many as it takes. A server that hands
 * over closes all of them in one turn, before any client can answer, and each client needs the code to know what to do next.
 */
export const MAX_CLOSING = MAX_PAGE_SOCKETS + MAX_TUNNELS;

/** How many wait now. */
let closing = 0;

/** The sockets this module has closed or terminated. @type {WeakSet<import("ws").WebSocket>} */
const ended = new WeakSet();

function terminate(socket) {
  ended.add(socket);
  socket.terminate();
}

/**
 * The one way to send an event on such a socket. Nothing is sent on a socket that is not open, nor with more than
 * `limit` bytes queued: that socket is ended without a close frame, which would wait behind them.
 *
 * THE STORES OF THE SOCKET END WITH ITS `close` EVENT, never in here. An event is sent from the middle of a store's
 * write, and TinyBase ignores a write to the same store until that one is over: a question taken back here would stay in it.
 *
 * @param {{ socket: import("ws").WebSocket, limit: number, name: string, log: (line: string) => void }} options -
 *   `name`: how the line of this socket begins.
 * @returns {(type: string, source: string, data: unknown, about?: { subject?: string }) => void} Never throws.
 */
export function createSender({ socket, limit, name, log }) {
  return (type, source, data, about) => {
    if (socket.readyState !== 1 /* OPEN */) return;
    const queued = socket.bufferedAmount;
    if (queued > limit) {
      log(`${name}: not reading, queued=${queued} limit=${limit}`);
      terminate(socket);
      return;
    }
    socket.send(write(type, source, data, about).text);
  };
}

/**
 * The one way to close such a socket. `ws` waits up to 30 s for the client's own close frame and keeps the socket and its
 * queue all that time, though it counts towards no other limit any more. So one with bytes queued is ended without a close
 * frame, and so is every one while `MAX_CLOSING` wait. One that `ws` is closing by itself (a close frame of the client, a
 * protocol error, a message over the limit) is not among those counted, so it is ended too.
 *
 * @param {import("ws").WebSocket} socket - One that was closed here before is left to finish.
 * @param {number} code
 * @param {string} reason
 */
export function closeSocket(socket, code, reason) {
  if (ended.has(socket) || socket.readyState === 3 /* CLOSED */) return;
  if (socket.readyState === 2 /* CLOSING */ || socket.bufferedAmount > 0 || closing >= MAX_CLOSING) {
    terminate(socket);
    return;
  }
  ended.add(socket);
  closing += 1;
  socket.once("close", () => { closing -= 1; });
  socket.close(code, reason);
}
