/**
 * @file Every message the server receives on a WebSocket, the proxy tunnel and
 * the page's signalling socket, is checked before its use
 * (torrent-tv/meta#574, criterion 2.5; `openspec/specs/websocket-messages`). An
 * event is checked by the contract, any other message of the tunnel by its
 * table.
 * The unit cases use the real tunnel server and its route with fake sockets; the last cases run `server.js` as a child process with `ws` clients
 * on 127.0.0.1. What a proxy writes in its store has its own files
 * (`test/proxy-stores.test.js`, `test/proxy-endpoint-check*.test.js`).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect } from "node:net";
import test from "node:test";
import { WebSocket } from "ws";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, isEvent, proxySource } from "./fixtures/contract-events.js";
import { ConnectingPage, offerTo } from "./fixtures/connecting-page.js";
import { silentPeer, startServerProcess } from "./fixtures/server-process.js";
import { readBy, until } from "./fixtures/signalling-wire.js";
import { TunnelProxy, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled as arrived } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
const FILM = "a".repeat(40);

/** Values of a wrong type; a field that accepts one of them names it in its row below. */
const WRONG = {
  absent: undefined,
  null: null,
  true: true,
  number: 7,
  object: { valueOf: 1, toString: 1 },
  array: ["x"],
  text: "x".repeat(100_000)
};

const HOLD = { infoHash: FILM, progress: 0.5, bytes: 1, wholeFiles: [0] };
const METRICS = { cpuLoad: 0.25, memFree: 0.5, encodeSpeedX: 2, encodeOccupiedCostSec: 0.5, takesBodyBytes: 3_711_321, takesValues: 52_365 };
const STATE = { metrics: METRICS, holds: [HOLD] };

const ping = (id = "proxy-1") => eventFrom(proxySource(id), "link.ping", {});
const echo = (sentAt, id = "proxy-1") => eventFrom(proxySource(id), "link.echo", { sentAt }, { causationid: randomUUID() });

/**
 * Each field of a tunnel message without `specversion`: the message's type, the
 * field as the log names it, the values of `WRONG` it accepts, and the message
 * with a value in it.
 */
const TUNNEL_FIELDS = [
  ["can-serve-response", "requestId", ["text"], (requestId) => ({ requestId, offer: { copy: [720], transcode: [] } })],
  ["can-serve-response", "offer", ["absent", "null", "object"], (offer, requestId) => ({ requestId, offer })],
  ["can-serve-response", "offer.copy", [], (copy, requestId) => ({ requestId, offer: { copy, transcode: [] } })],
  ["can-serve-response", "offer.transcode", [], (transcode, requestId) => ({ requestId, offer: { copy: [], transcode } })]
];

/** The messages of a row, one for each value the field does not accept. */
const wrongMessages = ([type, , accepted, make], requestId = "request-1") => Object.entries(WRONG)
  .filter(([kind]) => !accepted.includes(kind))
  .map(([, value]) => ({ ...make(value, requestId), type }));

/** Texts that are no JSON object. */
const NO_OBJECT = ["", "not json", "null", "7", "true", '"link.ping"', "[]", '[{"type":"link.ping"}]'];

/** Texts that are no JSON object with a text `type`. */
const NO_TYPE = [
  ...NO_OBJECT, "{}",
  ...Object.entries(WRONG).filter(([kind]) => kind !== "text").map(([, type]) => JSON.stringify({ type }))
];

/** The values of `WRONG` no time is written as. */
const WRONG_TIMES = [WRONG.null, WRONG.true, WRONG.object, WRONG.array, WRONG.text];

/** Objects nested deeper than `JSON.stringify` can write. */
const DEEP = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;

/** The largest message a WebSocket takes, in bytes. */
const LARGEST_MESSAGE = 262_144;

/** A fake `ws` socket. `receive` gives it a text or a message; what the server throws is kept in `thrown`. */
function fakeSocket() {
  const socket = tunnelSocket();
  const { receiveText } = socket;
  socket.thrown = [];
  socket.receiveText = (text) => {
    try {
      receiveText(text);
    } catch (error) {
      socket.thrown.push(error.message);
    }
  };
  socket.receive = (message) => { socket.receiveText(typeof message === "string" ? message : JSON.stringify(message)); };
  return socket;
}

/** Gives a tunnel the stores of a proxy that has written this state. */
async function says(socket, state, id = "proxy-1") {
  const proxy = new TunnelProxy({ id });
  proxy.write({ state });
  proxy.joins(socket);
  await arrived();
  return proxy;
}

/** The last question the server asked on this tunnel. */
const questionOf = (socket) => socket.sent.findLast(({ type }) => type === "can-serve-request");

/** The tunnel server, every console line kept but those of the stores. */
function world(t) {
  const lines = [];
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, level, (...args) => {
      const line = args.join(" ");
      if (!line.startsWith("[sync]")) lines.push(line);
    });
  }
  const tunnelServer = createProxyTunnelServer();
  return {
    tunnelServer,
    lines,
    connectProxy(id = "proxy-1") {
      const socket = fakeSocket();
      tunnelServer.registerConnection(id, socket);
      return socket;
    }
  };
}

const refused = (type, reason, path, id = "proxy-1") => `[contract] dropped type=${type} reason=${reason} path=${path} from="${id}"`;

// The tunnel.

/**
 * Give the message to a proxy's tunnel that has said its state, has a round
 * trip of 40 ms and a question open, and check that none of them changes, that
 * nothing is sent and that the tunnel stays open.
 */
async function assertNoEffect(t, message) {
  const w = world(t);
  const socket = w.connectProxy();
  await says(socket, { ...STATE, holds: [] });
  socket.receive(echo(999_960));
  const before = structuredClone(w.tunnelServer.stateOf("proxy-1"));
  assert.equal(before?.rttMs, 40, "the state and the round trip are on the server");
  w.lines.length = 0;
  const answered = w.tunnelServer.requestCanServe("proxy-1", {});
  const { requestId } = questionOf(socket);
  const sentBefore = socket.sent.length;
  socket.receive(message.requestId === "request-1" ? { ...message, requestId } : message);
  // The question is still open: only this answer ends it.
  socket.receive({ type: "can-serve-response", requestId, offer: { copy: [480], transcode: [] } });
  const said = JSON.stringify(message).slice(0, 300);
  assert.deepEqual((await answered).offer, { copy: [480], transcode: [] }, said);
  assert.deepEqual(w.tunnelServer.stateOf("proxy-1"), before, said);
  assert.equal(socket.sent.length, sentBefore, said);
  assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] }, said);
  // What the drop itself is: a line, which also tells it from a message that was taken without effect.
  assert.equal(w.lines.length, 1, said);
}

for (const row of TUNNEL_FIELDS) {
  const [type, field] = row;
  const which = row[2].includes("absent") && field === "holds" ? "an entry of holds" : field;

  test(`a ${type} message with a wrong type in ${which} is dropped whole and the tunnel stays open`, { ...BOUND }, async (t) => {
    t.mock.method(Date, "now", () => 1_000_000);
    for (const message of wrongMessages(row)) await assertNoEffect(t, message);
  });

  test(`a dropped ${type} message with a wrong type in ${which} writes one line that names ${field} and not the value`, { ...BOUND }, (t) => {
    for (const message of wrongMessages(row)) {
      const w = world(t);
      w.connectProxy().receive(message);
      assert.deepEqual(w.lines, [`[tunnel] "proxy-1": message dropped ("${type}": ${field})`]);
    }
  });
}

test("a link.echo with a wrong type in sentAt is dropped whole and the tunnel stays open", { ...BOUND }, async (t) => {
  t.mock.method(Date, "now", () => 1_000_000);
  for (const sentAt of WRONG_TIMES) await assertNoEffect(t, echo(sentAt));
});

test("a dropped link.echo with a wrong type in sentAt writes one line that names sentAt and not the value", { ...BOUND }, (t) => {
  for (const sentAt of WRONG_TIMES) {
    const w = world(t);
    w.connectProxy().receive(echo(sentAt));
    assert.deepEqual(w.lines, [refused("link.echo", "schema", "/data/sentAt")]);
  }
});

test("a number that is not finite is a wrong type in a tunnel message", { ...BOUND }, (t) => {
  for (const [text, line] of [
    [JSON.stringify(echo(0)).replace('"sentAt":0', '"sentAt":-1e999'), refused("link.echo", "schema", "/data/sentAt")],
    ['{"type":"can-serve-response","requestId":"r","offer":{"copy":[1e999],"transcode":[]}}',
      '[tunnel] "proxy-1": message dropped ("can-serve-response": offer.copy)']
  ]) {
    const w = world(t);
    w.connectProxy().receive(text);
    assert.equal(w.tunnelServer.stateOf("proxy-1"), null);
    assert.deepEqual(w.lines, [line]);
  }
});

test("a state with no metrics of the encoder, or with encodeSpeedX null, is on the server as the proxy wrote it", { ...BOUND }, async (t) => {
  const w = world(t);
  const proxy = await says(w.connectProxy(), STATE);
  assert.deepEqual(w.tunnelServer.stateOf("proxy-1"), { ...STATE, rttMs: null });
  for (const metrics of [{ cpuLoad: 0.5, memFree: 0.5 }, { ...METRICS, encodeSpeedX: null }, { takesValues: 1 }, {}]) {
    proxy.write({ state: { metrics, holds: [] } });
    await arrived();
    assert.deepEqual(w.tunnelServer.stateOf("proxy-1")?.metrics, metrics);
  }
});

test("a valid can-serve-response is given on with copy and transcode only", { ...BOUND }, async (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  const answered = w.tunnelServer.requestCanServe("proxy-1", {});
  const { requestId } = questionOf(socket);
  socket.receive({ type: "can-serve-response", requestId, offer: { copy: [720], transcode: [480], note: "x" } });
  assert.deepEqual((await answered).offer, { copy: [720], transcode: [480] });
});

test("a can-serve-response with no offer or null answers that the proxy cannot serve", { ...BOUND }, async (t) => {
  for (const offer of [undefined, null]) {
    const w = world(t);
    const socket = w.connectProxy();
    const answered = w.tunnelServer.requestCanServe("proxy-1", {});
    socket.receive({ type: "can-serve-response", requestId: questionOf(socket).requestId, offer });
    assert.equal((await answered).offer, null);
    assert.deepEqual(w.lines, []);
  }
});

test("messages that come late or for nobody are ignored without a line", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  socket.receive(ping());
  socket.receive(echo(Date.now() + 60_000));
  socket.receive({ type: "can-serve-response", requestId: "x".repeat(100_000), offer: null });
  assert.deepEqual({ thrown: socket.thrown, closes: socket.closes, lines: w.lines }, { thrown: [], closes: [], lines: [] });
});

/** Types a tunnel does not know, each with the text its line holds of it. */
const UNKNOWN_TYPES = [
  ["", "-"],
  ["constructor", "constructor"],
  ["__proto__", "__proto__"],
  ["toString", "toString"],
  ["signal", "signal"],
  ["courses.webauth.link.probe", "courses.webauth.link.probe"],
  ["x".repeat(64), "x".repeat(64)],
  [`${"x".repeat(64)}y`, "x".repeat(64)],
  [`a\n"b" ${"x".repeat(100_000)}`, `a\\u000a"b"\\u0020${"x".repeat(58)}`]
];

test("a text that is no JSON object with a text type is dropped on the tunnel, which goes on working", { ...BOUND }, (t) => {
  for (const text of NO_TYPE) {
    const w = world(t);
    const socket = w.connectProxy();
    socket.receive(text);
    assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] }, text);
    assert.deepEqual(w.lines, [NO_OBJECT.includes(text) ? refused("-", "json", "-") : refused("-", "type", "/type")], text);
    socket.receive(ping());
    assert.equal(eventsOf(socket.sent, "link.probe").length, 1);
  }
});

test("a type the tunnel does not know is dropped, and its line holds 64 characters of it, escaped", { ...BOUND }, (t) => {
  for (const [type, escaped] of UNKNOWN_TYPES) {
    const w = world(t);
    const socket = w.connectProxy();
    socket.receive(`{"type":${JSON.stringify(type)},"note":"marker-value"}`);
    assert.deepEqual(socket.thrown, []);
    assert.deepEqual(w.lines, [refused(escaped, "type", "/type")]);
  }
});

/** A tunnel message without `specversion` that lacks its `requestId`, and its line. */
const WRONG_ANSWER = { type: "can-serve-response", offer: null };
const WRONG_ANSWER_LINE = '[tunnel] "proxy-1": message dropped ("can-serve-response": requestId)';

test("only the first message with a wrong field in a kind without specversion writes a line on the tunnel", { ...BOUND }, (t) => {
  const w = world(t);
  const first = w.connectProxy();
  first.receive(WRONG_ANSWER);
  first.receive({ type: "can-serve-response", requestId: "r", offer: [] });
  first.receive(ping());
  first.receive(WRONG_ANSWER);
  assert.deepEqual(w.lines, [WRONG_ANSWER_LINE]);
  w.connectProxy().receive({ type: "can-serve-response", requestId: "r", offer: [] });
  assert.deepEqual(w.lines.filter((line) => line.includes("dropped")),
    [WRONG_ANSWER_LINE, '[tunnel] "proxy-1": message dropped ("can-serve-response": offer)']);
});

test("a text the contract refuses and a message with a wrong field are counted apart on the tunnel", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  for (const message of ["null", WRONG_ANSWER, "null", WRONG_ANSWER]) socket.receive(message);
  assert.deepEqual(w.lines, [refused("-", "json", "-"), WRONG_ANSWER_LINE, refused("-", "json", "-")]);
});

test("the line of a dropped message writes the proxy id escaped", { ...BOUND }, (t) => {
  const w = world(t);
  const id = "proxy\n[tunnel] \"other\"";
  w.connectProxy(id).receive(WRONG_ANSWER);
  assert.deepEqual(w.lines, [`[tunnel] ${JSON.stringify(id)}: message dropped ("can-serve-response": requestId)`]);
});

test("a refused address and a dropped message each write their own first line", { ...BOUND }, async (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  const proxy = await says(socket, STATE);
  proxy.write({ endpoint: { externalIp: "no-address", externalPort: 9090, protocol: "TCP" } });
  await arrived();
  socket.receive(WRONG_ANSWER);
  assert.deepEqual(w.lines, ['[reachability] "proxy-1": endpoint refused (externalIp)', WRONG_ANSWER_LINE]);
});

test("a handler of a proxy's address that throws leaves the tunnel open, and its next state is taken", { ...BOUND }, async (t) => {
  const w = world(t);
  let calls = 0;
  w.tunnelServer.setEndpointHandler(() => {
    calls += 1;
    throw new Error("fake\nfailure");
  });
  const socket = w.connectProxy();
  const proxy = await says(socket, STATE);
  proxy.write({ endpoint: { externalIp: null, externalPort: 9090, protocol: "TCP" } });
  await arrived();
  assert.equal(calls, 1);
  assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] });
  proxy.write({ state: { ...STATE, metrics: { cpuLoad: 0.75 } } });
  await arrived();
  assert.deepEqual(w.tunnelServer.stateOf("proxy-1")?.metrics, { cpuLoad: 0.75 });
});

test("before the proof of its key a proxy's other messages are discarded, only what the contract refuses with a line, and the tunnel stays open", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = fakeSocket();
  const id = `k1-${"0".repeat(64)}`;
  handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, {
    tunnelServer: w.tunnelServer, clientsStore: createProxyClientsStore(), serverToken: "", publicHost: "server.example"
  });
  t.after(() => socket.emit("close", 1000, Buffer.from("")));
  for (const message of TUNNEL_FIELDS.flatMap((row) => wrongMessages(row))) socket.receive(message);
  assert.deepEqual(w.lines, []);
  for (const text of NO_TYPE) socket.receive(text);
  assert.deepEqual(w.lines, NO_TYPE.map((text) => (NO_OBJECT.includes(text) ? refused("-", "json", "-", id) : refused("-", "type", "/type", id))));
  assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] });
  assert.equal(w.tunnelServer.isConnected(id), false);
});

test("an identity.proof with a wrong type in publicKey or signature is no proof: one line names the field and the tunnel stays open", { ...BOUND }, (t) => {
  const id = `k1-${"0".repeat(64)}`;
  for (const field of ["publicKey", "signature"]) {
    for (const value of [undefined, null, true, 7, WRONG.object, WRONG.array, ""]) {
      const w = world(t);
      const socket = fakeSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, {
        tunnelServer: w.tunnelServer, clientsStore: createProxyClientsStore(), serverToken: "", publicHost: "server.example"
      });
      t.after(() => socket.emit("close", 1000, Buffer.from("")));
      socket.receive(eventFrom(proxySource(id), "identity.proof", { publicKey: "a", signature: "a", [field]: value }, { causationid: randomUUID() }));
      assert.deepEqual(w.lines, [refused("identity.proof", "schema", `/data/${field}`, id)]);
      assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] });
      assert.equal(w.tunnelServer.isConnected(id), false);
    }
  }
});

// `server.js` in a child process.

/** Variables that would make the server reach, store or require anything outside this test. */
const OUTSIDE = [
  "SERVER_PEER", "SERVER_SLOT", "SERVER_CACHE_DIR", "SERVER_CACHE_MIB", "SERVER_CACHE_RESERVE_MIB", "STATIC_VOLUME_DIR",
  "STATIC_RELEASE", "TMDB_READ_TOKEN", "THEPORNDB_API_KEY", "STASHDB_API_KEY", "PROXY_TOKEN"
];

/** Start `server.js`, with a well-behaved proxy that holds `FILM` and a well-behaved page. */
async function startServer(t, extraEnv = {}) {
  const env = { ...process.env };
  for (const name of OUTSIDE) delete env[name];
  Object.assign(env, extraEnv);
  const { port, output } = await startServerProcess(t, { env });

  /** A client that keeps what it receives, with `stores` the connection of these too; `next` waits for a message, and gives null when the socket closes first. */
  const open = async (path, headers = {}, options = {}, stores = null) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers, ...options });
    t.after(() => socket.terminate());
    stores?.uses(socket);
    const received = [];
    const waiting = new Set();
    const settle = () => { for (const check of waiting) check(); };
    socket.on("error", () => {});
    socket.on("close", settle);
    socket.on("message", (data) => { received.push(JSON.parse(String(data))); settle(); });
    await once(socket, "open");
    return {
      socket,
      received,
      say: (message) => { socket.send(typeof message === "string" ? message : JSON.stringify(message)); },
      next: (matches) => new Promise((resolve) => {
        const check = () => {
          const found = received.find(matches);
          if (!found && socket.readyState === WebSocket.OPEN) return;
          waiting.delete(check);
          resolve(found ?? null);
        };
        waiting.add(check);
        check();
      })
    };
  };
  const openProxy = async (id) => ({ ...await open("/ws/proxy-tunnel", { "x-proxy-id": id }), id });
  const openPage = () => open("/ws/browser-signal");
  /** What a request is answered with; a server that does not answer gives status 0. */
  const ask = async (path, body) => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, body
        ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
        : {});
      return { status: response.status, body: await response.json() };
    } catch {
      return { status: 0, body: null };
    }
  };
  /** The server has read everything the proxy sent: its link.ping is answered. */
  const settled = async (proxy) => {
    const count = eventsOf(proxy.received, "link.probe").length;
    if (proxy.socket.readyState === WebSocket.OPEN) proxy.say(ping(proxy.id));
    await proxy.next(() => eventsOf(proxy.received, "link.probe").length > count);
  };

  const teller = new TunnelProxy({ id: "proxy-good" });
  teller.write({ state: STATE });
  const proxy = { ...await open("/ws/proxy-tunnel", { "x-proxy-id": teller.id }, {}, teller), id: teller.id };
  const holdsTheFilm = async () => (await ask("/api/proxy-clients/choose", { infoHash: FILM, current: "another" })).body?.move === true;
  await until(holdsTheFilm, "the state of the good proxy on the server", output);
  const page = new ConnectingPage();
  const offerId = page.offersTo("proxy-good");
  await open("/ws/browser-signal", {}, {}, page);
  await until(() => teller.facts.offers?.[offerId], "the offer of the good page at the good proxy", output);
  let answers = 0;
  return {
    port, proxy, page, open, openProxy, openPage, ask, settled, output,
    lines: (beginning) => output().split("\n").filter((line) => line.startsWith(beginning)),
    /** The ids of the offers the good proxy ever had. */
    offersSeen: () => new Set(teller.seen.flatMap(({ offers }) => Object.keys(offers ?? {}))),
    offerId,
    /** `/healthz` answers, a page is sent to the good proxy for its film, and an answer of that proxy reaches its page. */
    async stillWorks() {
      assert.equal((await ask("/healthz")).status, 200, output());
      assert.equal((await ask("/api/proxy-clients/health")).status, 200, output());
      const choice = await ask("/api/proxy-clients/choose", { infoHash: FILM, current: "another" });
      assert.equal(choice.status, 200, JSON.stringify(choice.body));
      assert.deepEqual([choice.body.chosen.id, choice.body.move], ["proxy-good", true]);
      answers += 1;
      const sdp = `good-answer-${answers}`;
      teller.write({ answers: { [offerId]: { offerId, description: { type: "answer", sdp }, candidates: [] } } });
      await until(() => page.answer === sdp, "the answer of the good proxy at the good page", output);
    }
  };
}

test("the server works on after a proxy sent every message with every wrong type", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openProxy("proxy-other");
  for (const text of NO_TYPE) other.say(text);
  other.say({ type: "x".repeat(100_000) });
  other.say(ping("proxy-good"));
  for (const row of TUNNEL_FIELDS) {
    for (const message of wrongMessages(row)) other.say(message);
  }
  other.say({ type: "signal", sessionId: server.offerId, signal: { type: "answer", sdp: "of-another" } });
  for (const value of Object.values(WRONG)) {
    other.say(eventFrom(proxySource(other.id), "link.ping", value));
    other.say(eventFrom(proxySource(other.id), "link.echo", value, { causationid: randomUUID() }));
    other.say(echo(value, other.id));
    other.say({ ...ping(other.id), source: value });
  }
  for (const type of ["proxy-state", "proxy-endpoint"]) {
    for (const value of Object.values(WRONG)) {
      for (const field of ["metrics", "holds", "endpoint"]) other.say({ type, [field]: value });
    }
  }
  for (const data of Object.values(WRONG)) other.say(eventFrom(proxySource(other.id), "proxy.sync", data, { subject: randomUUID() }));
  other.say(ping(other.id));
  // The pong comes after the answers to everything sent before it.
  const answered = Promise.race([once(other.socket, "pong"), once(other.socket, "close")]);
  other.socket.ping();
  await answered;
  assert.equal(eventsOf(other.received, "link.probe").length, 1, "only the valid link.ping is answered");
  await server.stillWorks();
  assert.equal(other.socket.readyState, WebSocket.OPEN);
  assert.deepEqual(server.page.valuesOf("answer").filter(Boolean).map(({ description }) => description.sdp), ["good-answer-1"]);
});

test("the server works on after a page sent every text that is no event of its stores", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openPage();
  const source = `/viewers/${randomUUID()}`;
  for (const text of NO_TYPE) other.say(text);
  other.say({ type: "x".repeat(100_000) });
  for (const type of ["offer", "candidate"]) other.say({ type, proxyId: "proxy-good", sdp: "v=0", candidate: "candidate:1", mid: "0" });
  for (const value of Object.values(WRONG)) {
    other.say(eventFrom(source, "connecting.sync", value, { subject: randomUUID() }));
    other.say(eventFrom(source, "connecting.sync", ["~a", 2, [0, 0]], { subject: value === WRONG.text ? "no uuid" : value }));
    other.say(eventFrom(value === WRONG.text ? "/proxies/proxy-good" : value, "connecting.sync", ["~a", 2, [0, 0]], { subject: randomUUID() }));
  }
  await readBy(other.socket);
  assert.equal(other.socket.readyState, WebSocket.OPEN);
  // The next valid message of the same socket is taken.
  const page = new ConnectingPage();
  page.uses(other.socket);
  const id = page.offersTo("proxy-good");
  await until(() => server.offersSeen().has(id), "the offer at the good proxy", server.output);
  assert.deepEqual(server.offersSeen(), new Set([server.offerId, id]));
  await server.stillWorks();
});

/** Each member of an offer that a page can write in a wrong form, and the values of `WRONG` it accepts. */
const OFFER_MEMBERS = {
  id: [], proxyId: [], role: [], description: [], candidates: [], openingTrace: ["absent", "true"]
};

test("an offer with a wrong form closes the socket of its page alone, and reaches no proxy", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  for (const [member, accepted] of Object.entries(OFFER_MEMBERS)) {
    for (const [kind, value] of Object.entries(WRONG)) {
      if (accepted.includes(kind)) continue;
      const other = await server.openPage();
      const ended = once(other.socket, "close");
      const page = new ConnectingPage();
      const offer = offerTo("proxy-good");
      page.forges("offer", offer, { ...offer, [member]: value });
      page.uses(other.socket);
      assert.equal((await ended)[0], 1008, `${member} is ${kind}`);
    }
  }
  assert.deepEqual(server.offersSeen(), new Set([server.offerId]));
  await server.stillWorks();
});

test("the server works on after a proxy's proxy.sync with a deeply nested field", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openProxy("proxy-other");
  other.say(JSON.stringify(eventFrom(proxySource("proxy-other"), "proxy.sync", ["~a", 3, "DEEP"], { subject: randomUUID() })).replace('"DEEP"', DEEP));
  await server.stillWorks();
});

test("the server works on after a page's connecting.sync with a deeply nested field", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openPage();
  other.say(JSON.stringify(eventFrom(`/viewers/${randomUUID()}`, "connecting.sync", ["~a", 3, "DEEP"], { subject: randomUUID() })).replace('"DEEP"', DEEP));
  await server.stillWorks();
});

test("a page is still sent to a proxy after another proxy named a film by an object", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const hostile = new TunnelProxy({ id: "proxy-other" });
  hostile.forges("state", STATE, { ...STATE, holds: [{ ...HOLD, infoHash: WRONG.object }] });
  const other = await server.open("/ws/proxy-tunnel", { "x-proxy-id": hostile.id }, {}, hostile);
  assert.equal((await once(other.socket, "close"))[0], 1008);
  await server.stillWorks();
});

// The size of a message, on every WebSocket route.

/** The server has written the line of a dropped message of this type after the `before` it had written. */
const droppedAfter = (type) => async (_client, server, before) => {
  const written = () => server.lines(`[contract] dropped type=${type} `).length;
  await until(() => written() > before, `the line of the dropped ${type}`, server.output);
  return true;
};

/**
 * Each route: how a client opens it, a message it takes with a text of any
 * length in it, and what says that the server has read that message. On the
 * tunnel and the page's socket that is the line of a message of the old form.
 */
const ROUTES = {
  "the tunnel": {
    path: "/ws/proxy-tunnel",
    headers: { "x-proxy-id": "proxy-other" },
    type: "signal",
    message: (fill) => ({ type: "signal", fill }),
    read: droppedAfter("signal")
  },
  "the tunnel before the proof of a key": {
    path: "/ws/proxy-tunnel",
    headers: { "x-proxy-id": `k1-${"0".repeat(64)}` },
    // A proof that does not hold, so that reading it is seen: it closes the tunnel as a failed one.
    message: (fill) => eventFrom(proxySource(`k1-${"0".repeat(64)}`), "identity.proof", { publicKey: "a", signature: `a${fill}` }, { causationid: randomUUID() }),
    read: async (client) => (await client.closed).reason === "identity proof failed"
  },
  "the page's socket": {
    path: "/ws/browser-signal",
    type: "offer",
    message: (fill) => ({ type: "offer", fill }),
    read: droppedAfter("offer")
  },
  "the socket between two instances": {
    path: "/internal/hand-over",
    message: (fill) => ({ type: "hello", fill }),
    read: (client) => client.next((message) => message.type === "state")
  }
};

/** The route's message as UTF-8 of exactly `size` bytes, filled with a character of two bytes. */
function filled({ message }, size) {
  const room = size - Buffer.byteLength(JSON.stringify(message("")));
  const bytes = Buffer.from(JSON.stringify(message(`${"x".repeat(room % 2)}${"\u00e9".repeat(Math.floor(room / 2))}`)));
  assert.equal(bytes.length, size);
  return bytes;
}

/** `server.js` with a peer that does not answer, so that it serves and has every route. */
async function startWithEveryRoute(t) {
  return startServer(t, { SERVER_PEER: await silentPeer(t) });
}

/** A client of a route; `closed` resolves with the close, `ended` with its code or, when the socket stays open, null. */
async function openRoute(server, { path, headers }, options) {
  const client = await server.open(path, headers, options);
  const closed = once(client.socket, "close").then(([code, reason]) => ({ code, reason: String(reason) }));
  return {
    ...client,
    closed,
    /** The server answers a ping frame in turn, also between the fragments of a message. */
    async ended() {
      const pong = once(client.socket, "pong").then(() => null);
      client.socket.ping();
      return Promise.race([closed.then(({ code }) => code), pong]);
    }
  };
}

/** Send bytes as one text message in fragments of 1024 bytes; without `finished` its last fragment is still to come. */
function sendFragments(socket, bytes, { finished }) {
  for (let at = 0; at < bytes.length; at += 1024) {
    socket.send(bytes.subarray(at, at + 1024), { binary: false, fin: finished && at + 1024 >= bytes.length });
  }
}

for (const [where, route] of Object.entries(ROUTES)) {
  test(`a message of 262144 bytes is taken on ${where}, whole and in fragments`, { ...WIRE_BOUND }, async (t) => {
    const server = await startWithEveryRoute(t);
    const written = () => server.lines(`[contract] dropped type=${route.type} `).length;
    const whole = await openRoute(server, route);
    whole.socket.send(filled(route, LARGEST_MESSAGE), { binary: false });
    assert.ok(await route.read(whole, server, 0));
    const before = written();
    const parts = await openRoute(server, route);
    sendFragments(parts.socket, filled(route, LARGEST_MESSAGE), { finished: true });
    assert.ok(await route.read(parts, server, before));
  });

  test(`a message of 262145 bytes closes ${where} unread, and every other connection is served`, { ...WIRE_BOUND }, async (t) => {
    const server = await startWithEveryRoute(t);
    const client = await openRoute(server, route);
    const before = client.received.length;
    client.socket.send(filled(route, LARGEST_MESSAGE + 1), { binary: false });
    assert.equal(await client.ended(), 1009);
    assert.deepEqual(client.received.slice(before).filter((message) => !isEvent(message, "identity.challenge") && !isEvent(message, "server.sync") && !isEvent(message, "signalling.sync")), []);
    await server.stillWorks();
    if (route.type) assert.deepEqual(server.lines(`[contract] dropped type=${route.type} `), []);
    const again = await openRoute(server, route);
    again.say(route.message(""));
    assert.ok(await route.read(again, server, 0), "a new connection of the same sender");
  });

  test(`fragments of 262145 bytes together close ${where} before the last one`, { ...WIRE_BOUND }, async (t) => {
    const server = await startWithEveryRoute(t);
    const client = await openRoute(server, route);
    sendFragments(client.socket, filled(route, LARGEST_MESSAGE + 1), { finished: false });
    assert.equal(await client.ended(), 1009);
    await server.stillWorks();
  });
}

test("a message is measured by its full size when the client offers compression", { ...WIRE_BOUND }, async (t) => {
  const server = await startWithEveryRoute(t);
  const route = ROUTES["the tunnel"];
  const client = await openRoute(server, route, { perMessageDeflate: { threshold: 0 } });
  client.socket.send(filled(route, LARGEST_MESSAGE + 1), { binary: false, compress: true });
  assert.equal(await client.ended(), 1009);
  await server.stillWorks();
});

test("the server reads on after its close frame, so that a client still sending the message gets the code and no reset", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const socket = connect({ port: server.port, host: "127.0.0.1", allowHalfOpen: true });
  t.after(() => socket.destroy());
  const errors = [];
  socket.on("error", (error) => { errors.push(error.code); });
  const closed = new Promise((resolve) => { socket.once("close", resolve); });
  const ended = new Promise((resolve) => { socket.once("end", resolve); });
  let received = Buffer.alloc(0);
  socket.on("data", (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write("GET /ws/proxy-tunnel HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
    "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nx-proxy-id: proxy-other\r\n\r\n");
  await once(socket, "data");
  // The head of a masked text frame that states its length in 8 bytes, with a mask of zeros.
  const head = Buffer.alloc(14);
  head.set([0x81, 0xff]);
  head.writeBigUInt64BE(BigInt(LARGEST_MESSAGE + 1), 2);
  socket.write(head);
  await Promise.race([ended, closed]);
  assert.deepEqual(received.subarray(-4), Buffer.from([0x88, 2, 1009 >> 8, 1009 & 0xff]));
  // The payload, sent after the server has ended its side.
  const part = Buffer.alloc(1024, "x");
  for (let sent = 0; sent < LARGEST_MESSAGE; sent += part.length) socket.write(part);
  await server.stillWorks();
  socket.end(part.subarray(0, 1));
  await closed;
  assert.deepEqual(errors, []);
});

/** A module loaded before `server.js` that gives it a client store which cannot store the proxy `proxy-not-stored`. */
function storeThatThrows() {
  const asUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
  const store = asUrl(`
    import { createProxyClientsStore as create } from ${JSON.stringify(new URL("../store/proxy-clients-store.js", import.meta.url).href)};
    export function createProxyClientsStore() {
      const store = create();
      const { upsertClient } = store;
      store.upsertClient = (client) => {
        if (client.id === "proxy-not-stored") throw new Error("fake failure");
        return upsertClient(client);
      };
      return store;
    }`);
  return asUrl(`
    import { registerHooks } from "node:module";
    registerHooks({
      resolve: (specifier, context, next) => context.parentURL?.endsWith("/server.js") && specifier.endsWith("/proxy-clients-store.js")
        ? { url: ${JSON.stringify(store)}, format: "module", shortCircuit: true }
        : next(specifier, context)
    });`);
}

test("a connection the server fails to set up is closed, and every other connection is served", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, { NODE_OPTIONS: `--import=${storeThatThrows()}` });
  const client = await openRoute(server, { path: "/ws/proxy-tunnel", headers: { "x-proxy-id": "proxy-not-stored" } });
  assert.notEqual(await client.ended(), null);
  await server.stillWorks();
});
