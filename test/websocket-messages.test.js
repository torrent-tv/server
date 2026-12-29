/**
 * @file Every message the server receives on a WebSocket, the proxy tunnel and
 * the page's signalling socket, is checked before its use
 * (torrent-tv/meta#574, criterion 2.5; `openspec/specs/websocket-messages`). An
 * event of the tunnel is checked by the contract, any other message by the
 * table of its socket.
 * The unit cases use the real tunnel server, signal hub and routes with fake
 * sockets; the last cases run `server.js` as a child process with `ws` clients
 * on 127.0.0.1. The address in `proxy-endpoint` has its own files
 * (`test/proxy-endpoint-check*.test.js`).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { connect } from "node:net";
import test from "node:test";
import { WebSocket } from "ws";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createSignalHub } from "../services/signal-hub.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, isEvent, proxySource } from "./fixtures/contract-events.js";
import { silentPeer, startServerProcess } from "./fixtures/server-process.js";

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
const STATE = { type: "proxy-state", metrics: METRICS, holds: [HOLD] };
const ANSWER = { type: "answer", sdp: "v=0" };
const CANDIDATE = { type: "candidate", candidate: "candidate:1", mid: "0" };

const ping = (id = "proxy-1") => eventFrom(proxySource(id), "link.ping", {});
const echo = (sentAt, id = "proxy-1") => eventFrom(proxySource(id), "link.echo", { sentAt }, { causationid: randomUUID() });

/**
 * Each field of a tunnel message without `specversion`: the message's type, the
 * field as the log names it, the values of `WRONG` it accepts, and the message
 * with a value in it.
 */
const TUNNEL_FIELDS = [
  ["proxy-state", "metrics", ["object"], (metrics) => ({ ...STATE, metrics })],
  ["proxy-state", "metrics.cpuLoad", ["absent", "number"], (cpuLoad) => ({ ...STATE, metrics: { ...METRICS, cpuLoad } })],
  ["proxy-state", "metrics.memFree", ["absent", "number"], (memFree) => ({ ...STATE, metrics: { ...METRICS, memFree } })],
  ["proxy-state", "metrics.encodeSpeedX", ["absent", "null", "number"], (encodeSpeedX) => ({ ...STATE, metrics: { ...METRICS, encodeSpeedX } })],
  ["proxy-state", "metrics.encodeOccupiedCostSec", ["absent", "number"], (encodeOccupiedCostSec) => ({ ...STATE, metrics: { ...METRICS, encodeOccupiedCostSec } })],
  ["proxy-state", "metrics.takesBodyBytes", ["absent", "number"], (takesBodyBytes) => ({ ...STATE, metrics: { ...METRICS, takesBodyBytes } })],
  ["proxy-state", "metrics.takesValues", ["absent", "number"], (takesValues) => ({ ...STATE, metrics: { ...METRICS, takesValues } })],
  ["proxy-state", "holds", ["array"], (holds) => ({ ...STATE, holds })],
  ["proxy-state", "holds", ["absent", "object"], (hold) => ({ ...STATE, holds: [HOLD, hold] })],
  ["proxy-state", "holds.infoHash", ["text"], (infoHash) => ({ ...STATE, holds: [HOLD, { ...HOLD, infoHash }] })],
  ["can-serve-response", "requestId", ["text"], (requestId) => ({ requestId, offer: { copy: [720], transcode: [] } })],
  ["can-serve-response", "offer", ["absent", "null", "object"], (offer, requestId) => ({ requestId, offer })],
  ["can-serve-response", "offer.copy", [], (copy, requestId) => ({ requestId, offer: { copy, transcode: [] } })],
  ["can-serve-response", "offer.transcode", [], (transcode, requestId) => ({ requestId, offer: { copy: [], transcode } })],
  ["signal", "sessionId", ["text"], (sessionId) => ({ sessionId, signal: ANSWER })],
  ["signal", "signal", ["object"], (signal) => ({ sessionId: "session-1", signal })],
  ["signal", "signal.type", ["text"], (type) => ({ sessionId: "session-1", signal: { ...ANSWER, type } })],
  ["signal", "signal.sdp", ["text"], (sdp) => ({ sessionId: "session-1", signal: { ...ANSWER, sdp } })],
  ["signal", "signal.candidate", ["text"], (candidate) => ({ sessionId: "session-1", signal: { ...CANDIDATE, candidate } })],
  ["signal", "signal.mid", ["absent", "text"], (mid) => ({ sessionId: "session-1", signal: { ...CANDIDATE, mid } })],
  ["signal", "signal.connectionId", ["absent", "text"], (connectionId) => ({ sessionId: "session-1", signal: { ...ANSWER, connectionId } })]
];

/** The same for a page's message. */
const PAGE_FIELDS = [
  ["offer", "proxyId", ["text"], (proxyId) => ({ sdp: "v=0", proxyId })],
  ["offer", "sdp", ["text"], (sdp) => ({ sdp, proxyId: "proxy-1" })],
  ["offer", "connectionId", ["absent", "text"], (connectionId) => ({ sdp: "v=0", proxyId: "proxy-1", connectionId })],
  ["candidate", "proxyId", ["text"], (proxyId) => ({ ...CANDIDATE, proxyId })],
  ["candidate", "candidate", ["text"], (candidate) => ({ ...CANDIDATE, candidate, proxyId: "proxy-1" })],
  ["candidate", "mid", ["absent", "text"], (mid) => ({ ...CANDIDATE, mid, proxyId: "proxy-1" })],
  ["candidate", "connectionId", ["absent", "text"], (connectionId) => ({ ...CANDIDATE, proxyId: "proxy-1", connectionId })]
];

/** The messages of a row, one for each value the field does not accept. */
const wrongMessages = ([type, , accepted, make], requestId = "request-1") => Object.entries(WRONG)
  .filter(([kind]) => !accepted.includes(kind))
  .map(([, value]) => ({ ...make(value, requestId), type }));

/** Texts that are no JSON object. */
const NO_OBJECT = ["", "not json", "null", "7", "true", '"signal"', "[]", '[{"type":"signal"}]'];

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
  const socket = new EventEmitter();
  Object.assign(socket, { readyState: 1, sent: [], closes: [], thrown: [] });
  socket.send = (data) => { socket.sent.push(JSON.parse(data)); };
  socket.close = (code, reason) => {
    socket.closes.push({ code, reason });
    socket.readyState = 2;
  };
  socket.receive = (message) => {
    try {
      socket.emit("message", Buffer.from(typeof message === "string" ? message : JSON.stringify(message)));
    } catch (error) {
      socket.thrown.push(error.message);
    }
  };
  return socket;
}

/** The tunnel server and signal hub with their routes, every console line kept. */
function world(t) {
  const lines = [];
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  }
  const tunnelServer = createProxyTunnelServer();
  const signalHub = createSignalHub();
  const signals = [];
  tunnelServer.setSignalHandler((sessionId, signal) => { signals.push({ sessionId, signal }); });
  return {
    tunnelServer,
    signals,
    lines,
    connectProxy(id = "proxy-1") {
      const socket = fakeSocket();
      tunnelServer.registerConnection(id, socket);
      return socket;
    },
    openPage(server = tunnelServer) {
      const socket = fakeSocket();
      handleWsBrowserSignal(socket, null, { signalHub, tunnelServer: server });
      socket.sessionId = socket.sent.shift().sessionId;
      return socket;
    }
  };
}

const pageName = (page) => `[signal] session ${JSON.stringify(page.sessionId.slice(0, 8))}`;

const refused = (type, reason, path, id = "proxy-1") => `[contract] dropped type=${type} reason=${reason} path=${path} from="${id}"`;

// The tunnel.

/**
 * Give the message to a proxy's tunnel that has said its state, has a round
 * trip of 40 ms and a question open, and check that none of them changes, that
 * nothing is given on and that the tunnel stays open.
 */
async function assertNoEffect(t, message) {
  const w = world(t);
  const socket = w.connectProxy();
  socket.receive({ ...STATE, holds: [] });
  socket.receive(echo(999_960));
  const before = structuredClone(w.tunnelServer.stateOf("proxy-1"));
  assert.equal(before.rttMs, 40);
  const answered = w.tunnelServer.requestCanServe("proxy-1", {});
  const { requestId } = socket.sent.at(-1);
  const sentBefore = socket.sent.length;
  socket.receive(message.requestId === "request-1" ? { ...message, requestId } : message);
  // The question is still open: only this answer ends it.
  socket.receive({ type: "can-serve-response", requestId, offer: { copy: [480], transcode: [] } });
  const said = JSON.stringify(message).slice(0, 300);
  assert.deepEqual((await answered).offer, { copy: [480], transcode: [] }, said);
  assert.deepEqual(w.tunnelServer.stateOf("proxy-1"), before, said);
  assert.deepEqual(w.signals, [], said);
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
    ['{"type":"proxy-state","metrics":{"cpuLoad":-1e999,"memFree":1},"holds":[]}',
      '[tunnel] "proxy-1": message dropped ("proxy-state": metrics.cpuLoad)'],
    ['{"type":"can-serve-response","requestId":"r","offer":{"copy":[1e999],"transcode":[]}}',
      '[tunnel] "proxy-1": message dropped ("can-serve-response": offer.copy)']
  ]) {
    const w = world(t);
    w.connectProxy().receive(text);
    assert.equal(w.tunnelServer.stateOf("proxy-1"), null);
    assert.deepEqual(w.lines, [line]);
  }
});

test("a valid proxy-state is stored with the six metrics the server uses and no other", { ...BOUND }, (t) => {
  const w = world(t);
  w.connectProxy().receive({ ...STATE, metrics: { ...METRICS, uptime: 5, note: { more: [1] } } });
  const state = w.tunnelServer.stateOf("proxy-1");
  assert.deepEqual(state.metrics, METRICS);
  assert.equal(state.holds[0].infoHash, FILM);
  assert.deepEqual(w.lines, []);
});

test("a proxy-state with no encode metrics, or with encodeSpeedX null, is stored", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  for (const metrics of [{ cpuLoad: 0.5, memFree: 0.5 }, { ...METRICS, encodeSpeedX: null }, { takesValues: 1 }, {}]) {
    socket.receive({ type: "proxy-state", metrics, holds: [] });
    assert.deepEqual(w.tunnelServer.stateOf("proxy-1").metrics, metrics);
  }
  assert.deepEqual(w.lines, []);
});

test("a number that is not finite in what a proxy takes drops its state", { ...BOUND }, (t) => {
  for (const name of ["takesBodyBytes", "takesValues"]) {
    const w = world(t);
    w.connectProxy().receive(`{"type":"proxy-state","metrics":{"${name}":1e999},"holds":[]}`);
    assert.equal(w.tunnelServer.stateOf("proxy-1"), null, name);
    assert.deepEqual(w.lines, [`[tunnel] "proxy-1": message dropped ("proxy-state": metrics.${name})`]);
  }
});

test("a valid can-serve-response is given on with copy and transcode only", { ...BOUND }, async (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  const answered = w.tunnelServer.requestCanServe("proxy-1", {});
  const { requestId } = socket.sent.at(-1);
  socket.receive({ type: "can-serve-response", requestId, offer: { copy: [720], transcode: [480], note: "x" } });
  assert.deepEqual((await answered).offer, { copy: [720], transcode: [480] });
});

test("a can-serve-response with no offer or null answers that the proxy cannot serve", { ...BOUND }, async (t) => {
  for (const offer of [undefined, null]) {
    const w = world(t);
    const socket = w.connectProxy();
    const answered = w.tunnelServer.requestCanServe("proxy-1", {});
    socket.receive({ type: "can-serve-response", requestId: socket.sent.at(-1).requestId, offer });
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

test("a proxy's signal is given on as it came, with its optional fields and without them", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  const given = [
    ANSWER, { ...ANSWER, connectionId: "control-1" },
    CANDIDATE, { ...CANDIDATE, connectionId: "control-1" }, { type: "candidate", candidate: "candidate:1" }
  ];
  for (const signal of given) socket.receive({ type: "signal", sessionId: "session-1", signal });
  assert.deepEqual(w.signals.map(({ signal }) => signal), given);
  assert.deepEqual(w.lines, []);
});

// The page's signalling socket.

test("a page's offer and candidate are given on as they came, with their optional fields and without them", { ...BOUND }, (t) => {
  const w = world(t);
  const proxy = w.connectProxy();
  const page = w.openPage();
  const given = [
    { type: "offer", sdp: "v=0" }, { type: "offer", sdp: "v=0", connectionId: "control-1" },
    CANDIDATE, { ...CANDIDATE, connectionId: "control-1" }, { type: "candidate", candidate: "candidate:1" }
  ].map((message) => ({ ...message, proxyId: "proxy-1" }));
  for (const message of given) page.receive(message);
  assert.deepEqual(proxy.sent.map(({ signal }) => signal), given);
  assert.deepEqual(w.lines, []);
});

for (const row of PAGE_FIELDS) {
  const [type, field] = row;

  test(`a page's ${type} with a wrong type in ${field} reaches no proxy, gets no reply and leaves the socket open`, { ...BOUND }, (t) => {
    for (const message of wrongMessages(row)) {
      const w = world(t);
      const proxy = w.connectProxy();
      const page = w.openPage();
      page.receive(message);
      const said = JSON.stringify(message).slice(0, 200);
      assert.deepEqual({ proxy: proxy.sent, page: page.sent }, { proxy: [], page: [] }, said);
      assert.deepEqual({ thrown: page.thrown, closes: page.closes }, { thrown: [], closes: [] }, said);
      assert.deepEqual(w.lines, [`${pageName(page)}: message dropped ("${type}": ${field})`]);
    }
  });
}

test("an empty proxyId is dropped as a wrong one", { ...BOUND }, (t) => {
  const w = world(t);
  const page = w.openPage();
  page.receive({ type: "offer", sdp: "v=0", proxyId: "" });
  assert.deepEqual(page.sent, []);
  assert.deepEqual(w.lines, [`${pageName(page)}: message dropped ("offer": proxyId)`]);
});

// Both sockets.

/** Types neither socket knows, each as a line of the page's socket and as one of the tunnel holds it. */
const UNKNOWN_TYPES = [
  ["", '""', "-"],
  ["constructor", '"constructor"', "constructor"],
  ["__proto__", '"__proto__"', "__proto__"],
  ["toString", '"toString"', "toString"],
  ["courses.webauth.link.probe", '"courses.webauth.link.probe"', "courses.webauth.link.probe"],
  ["x".repeat(64), `"${"x".repeat(64)}"`, "x".repeat(64)],
  [`${"x".repeat(64)}y`, `"${"x".repeat(64)}"`, "x".repeat(64)],
  [`a\n"b" ${"x".repeat(100_000)}`, `"a\\n\\"b\\" ${"x".repeat(58)}"`, `a\\u000a"b"\\u0020${"x".repeat(58)}`]
];

/**
 * Each socket: how to open one, its lines about a text that is no object with a
 * text type and about an unknown type, and a valid message with its effect.
 */
const SOCKETS = {
  "the tunnel": {
    open: (w) => w.connectProxy(),
    noType: (_socket, text) => (NO_OBJECT.includes(text) ? refused("-", "json", "-") : refused("-", "type", "/type")),
    unknownType: (_socket, _quoted, escaped) => refused(escaped, "type", "/type"),
    works(w, socket) {
      socket.receive({ type: "signal", sessionId: "session-1", signal: ANSWER });
      assert.deepEqual(w.signals.at(-1), { sessionId: "session-1", signal: ANSWER });
    }
  },
  "the page's socket": {
    open: (w) => w.openPage(),
    noType: (page) => `${pageName(page)}: message dropped (no type)`,
    unknownType: (page, quoted) => `${pageName(page)}: message dropped (${quoted}: unknown type)`,
    works(w, socket) {
      const proxy = w.connectProxy("proxy-2");
      const offer = { type: "offer", sdp: "v=0", proxyId: "proxy-2" };
      socket.receive(offer);
      assert.deepEqual(proxy.sent, [{ type: "signal", sessionId: socket.sessionId, signal: offer }]);
    }
  }
};

for (const [where, { open, noType, unknownType, works }] of Object.entries(SOCKETS)) {
  test(`a text that is no JSON object with a text type is dropped on ${where}, which goes on working`, { ...BOUND }, (t) => {
    for (const text of NO_TYPE) {
      const w = world(t);
      const socket = open(w);
      socket.receive(text);
      assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] }, text);
      assert.deepEqual(w.lines, [noType(socket, text)], text);
      works(w, socket);
    }
  });

  test(`a type ${where} does not know is dropped, and its line holds 64 characters of it, escaped`, { ...BOUND }, (t) => {
    for (const [type, quoted, escaped] of UNKNOWN_TYPES) {
      const w = world(t);
      const socket = open(w);
      socket.receive(`{"type":${JSON.stringify(type)},"note":"marker-value"}`);
      assert.deepEqual(socket.thrown, []);
      assert.deepEqual(w.lines, [unknownType(socket, quoted, escaped)]);
    }
  });
}

test("only the first dropped message of a connection writes a line on the page's socket", { ...BOUND }, (t) => {
  const w = world(t);
  const { open, works } = SOCKETS["the page's socket"];
  const first = open(w);
  first.receive({ type: "unknown" });
  first.receive("null");
  works(w, first);
  first.receive({ type: "unknown" });
  const second = open(w);
  second.receive("null");
  assert.deepEqual(w.lines.filter((line) => line.includes("dropped")), [
    `${pageName(first)}: message dropped ("unknown": unknown type)`,
    `${pageName(second)}: message dropped (no type)`
  ]);
});

/** A tunnel message without `specversion` that lacks its `sessionId`, and its line. */
const WRONG_SIGNAL = { type: "signal", signal: ANSWER };
const WRONG_SIGNAL_LINE = '[tunnel] "proxy-1": message dropped ("signal": sessionId)';

test("only the first message with a wrong field in a kind without specversion writes a line on the tunnel", { ...BOUND }, (t) => {
  const w = world(t);
  const { open, works } = SOCKETS["the tunnel"];
  const first = open(w);
  first.receive(WRONG_SIGNAL);
  first.receive({ ...STATE, holds: null });
  works(w, first);
  first.receive(WRONG_SIGNAL);
  assert.deepEqual(w.lines, [WRONG_SIGNAL_LINE]);
  open(w).receive({ ...STATE, holds: null });
  assert.deepEqual(w.lines.filter((line) => line.includes("dropped")),
    [WRONG_SIGNAL_LINE, '[tunnel] "proxy-1": message dropped ("proxy-state": holds)']);
});

test("a text the contract refuses and a message with a wrong field are counted apart on the tunnel", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  for (const message of ["null", WRONG_SIGNAL, "null", WRONG_SIGNAL]) socket.receive(message);
  assert.deepEqual(w.lines, [refused("-", "json", "-"), WRONG_SIGNAL_LINE, refused("-", "json", "-")]);
});

test("the line of a dropped message writes the proxy id escaped", { ...BOUND }, (t) => {
  const w = world(t);
  const id = "proxy\n[tunnel] \"other\"";
  w.connectProxy(id).receive(WRONG_SIGNAL);
  assert.deepEqual(w.lines, [`[tunnel] ${JSON.stringify(id)}: message dropped ("signal": sessionId)`]);
});

test("a refused address and a dropped message each write their own first line", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = w.connectProxy();
  socket.receive({ type: "proxy-endpoint", endpoint: 7 });
  socket.receive(WRONG_SIGNAL);
  assert.deepEqual(w.lines, ['[reachability] "proxy-1": endpoint refused (endpoint)', WRONG_SIGNAL_LINE]);
});

test("a tunnel handler that throws is logged once for the connection, and the tunnel goes on working", { ...BOUND }, (t) => {
  const w = world(t);
  const taken = [];
  w.tunnelServer.setEndpointHandler((id, endpoint) => { taken.push(endpoint); });
  w.tunnelServer.setSignalHandler(() => { throw new Error("fake\nfailure"); });
  const socket = w.connectProxy();
  const signal = { type: "signal", sessionId: "session-1", signal: ANSWER };
  socket.receive(signal);
  socket.receive(signal);
  assert.deepEqual({ thrown: socket.thrown, closes: socket.closes }, { thrown: [], closes: [] });
  assert.deepEqual(w.lines, ['[tunnel] "proxy-1": message failed ("signal": "fake\\nfailure")']);
  const endpoint = { externalIp: null, externalPort: 9090, protocol: "TCP" };
  socket.receive({ type: "proxy-endpoint", endpoint });
  assert.deepEqual(taken, [endpoint]);
});

test("a failed message and a dropped one each write their own first line", { ...BOUND }, (t) => {
  for (const failsFirst of [true, false]) {
    const w = world(t);
    w.tunnelServer.setSignalHandler(() => { throw new Error("fake failure"); });
    const socket = w.connectProxy();
    const messages = [{ type: "signal", sessionId: "session-1", signal: ANSWER }, WRONG_SIGNAL];
    const lines = ['[tunnel] "proxy-1": message failed ("signal": "fake failure")', WRONG_SIGNAL_LINE];
    for (const message of failsFirst ? messages : messages.toReversed()) socket.receive(message);
    assert.deepEqual(w.lines, failsFirst ? lines : lines.toReversed());
  }
});

test("a page handler that throws is logged once for the connection, and the socket goes on working", { ...BOUND }, (t) => {
  const w = world(t);
  let failing = true;
  const sent = [];
  const page = w.openPage({
    whenConnected: () => null,
    sendSignal: (proxyId) => {
      if (failing) throw new Error("fake\nfailure");
      return sent.push(proxyId) > 0;
    }
  });
  const offer = { type: "offer", sdp: "v=0", proxyId: "proxy-1" };
  page.receive(offer);
  page.receive(offer);
  assert.deepEqual({ thrown: page.thrown, closes: page.closes }, { thrown: [], closes: [] });
  assert.deepEqual(w.lines, [`${pageName(page)}: message failed ("offer": "fake\\nfailure")`]);
  failing = false;
  page.receive(offer);
  assert.deepEqual(sent, ["proxy-1"]);
});

test("before the proof of its key a proxy's other messages are discarded, only what the contract refuses with a line, and the tunnel stays open", { ...BOUND }, (t) => {
  const w = world(t);
  const socket = fakeSocket();
  const id = `k1-${"0".repeat(64)}`;
  handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, {
    tunnelServer: w.tunnelServer, clientsStore: createProxyClientsStore(), serverToken: "", publicHost: "server.example"
  });
  t.after(() => socket.emit("close", 1000, Buffer.from("")));
  for (const message of [STATE, ...TUNNEL_FIELDS.flatMap((row) => wrongMessages(row))]) socket.receive(message);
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

  /** A client that keeps what it receives; `next` waits for a message, and gives null when the socket closes first. */
  const open = async (path, headers = {}, options = {}) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers, ...options });
    t.after(() => socket.terminate());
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
  const openPage = async () => {
    const page = await open("/ws/browser-signal");
    page.sessionId = (await page.next((message) => message.type === "session")).sessionId;
    return page;
  };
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

  const proxy = await openProxy("proxy-good");
  proxy.say(STATE);
  await settled(proxy);
  const page = await openPage();
  return {
    port, proxy, page, open, openProxy, openPage, ask, settled,
    /** `/healthz` answers, a page is sent to the good proxy for its film, and the two signal each other. */
    async stillWorks() {
      assert.equal((await ask("/healthz")).status, 200, output());
      assert.equal((await ask("/api/proxy-clients/health")).status, 200, output());
      const choice = await ask("/api/proxy-clients/choose", { infoHash: FILM, current: "another" });
      assert.equal(choice.status, 200, JSON.stringify(choice.body));
      assert.deepEqual([choice.body.chosen.id, choice.body.move], ["proxy-good", true]);
      page.say({ type: "offer", sdp: "good-offer", proxyId: "proxy-good" });
      const asked = await proxy.next((message) => message.signal?.sdp === "good-offer");
      assert.equal(asked?.sessionId, page.sessionId, output());
      proxy.say({ type: "signal", sessionId: page.sessionId, signal: { type: "answer", sdp: "good-answer" } });
      assert.deepEqual(await page.next((message) => message.sdp === "good-answer"), { type: "answer", sdp: "good-answer" });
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
    for (const message of wrongMessages(row)) {
      other.say(message.sessionId === "session-1" ? { ...message, sessionId: server.page.sessionId } : message);
    }
  }
  for (const value of Object.values(WRONG)) {
    other.say(eventFrom(proxySource(other.id), "link.ping", value));
    other.say(eventFrom(proxySource(other.id), "link.echo", value, { causationid: randomUUID() }));
    other.say(echo(value, other.id));
    other.say({ ...ping(other.id), source: value });
  }
  for (const endpoint of Object.values(WRONG)) {
    other.say({ type: "proxy-endpoint", endpoint });
    other.say({ type: "proxy-endpoint", endpoint: { externalIp: endpoint, externalPort: 9090, protocol: "TCP" } });
    other.say({ type: "proxy-endpoint", endpoint: { externalIp: null, externalPort: 9090, protocol: endpoint } });
  }
  other.say(ping(other.id));
  // The pong comes after the answers to everything sent before it.
  const answered = Promise.race([once(other.socket, "pong"), once(other.socket, "close")]);
  other.socket.ping();
  await answered;
  assert.equal(other.received.length, 1, "only the valid link.ping is answered");
  await server.stillWorks();
  assert.equal(other.socket.readyState, WebSocket.OPEN);
  assert.deepEqual(server.page.received.map((message) => message?.type), ["session", "answer"]);
});

test("the server works on after a page sent every message with every wrong type", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openPage();
  for (const text of NO_TYPE) other.say(text);
  other.say({ type: "x".repeat(100_000) });
  for (const row of PAGE_FIELDS) {
    for (const message of wrongMessages(row)) other.say(message.proxyId === "proxy-1" ? { ...message, proxyId: "proxy-good" } : message);
  }
  other.say({ type: "candidate", candidate: "last", proxyId: "proxy-good" });
  await Promise.race([server.proxy.next((message) => message.signal?.candidate === "last"), once(other.socket, "close")]);
  await server.stillWorks();
  assert.equal(other.socket.readyState, WebSocket.OPEN);
  assert.deepEqual(
    server.proxy.received.filter((message) => message.type === "signal").map(({ signal }) => signal.candidate ?? signal.sdp),
    ["last", "good-offer"]
  );
});

for (const [name, text] of [
  ["proxy-state", `{"type":"proxy-state","metrics":{"cpuLoad":0.5,"memFree":0.5,"note":${DEEP}},"holds":[]}`],
  ["signal", `{"type":"signal","sessionId":"SESSION","signal":{"type":"answer","sdp":"other","note":${DEEP}}}`]
]) {
  test(`the server works on after a proxy's ${name} with a deeply nested extra field`, { ...WIRE_BOUND }, async (t) => {
    const server = await startServer(t);
    const other = await server.openProxy("proxy-other");
    other.say(text.replace("SESSION", server.page.sessionId));
    await server.settled(other);
    await server.stillWorks();
    assert.equal(other.socket.readyState, WebSocket.OPEN);
  });
}

test("the server works on after a page's offer with a deeply nested extra field", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openPage();
  other.say(`{"type":"offer","sdp":"other","proxyId":"proxy-good","note":${DEEP}}`);
  // An offer for a proxy the server never saw is answered, which says both were read.
  other.say({ type: "offer", sdp: "other", proxyId: "proxy-never-seen" });
  await other.next((message) => message.type === "proxy-offline");
  await server.stillWorks();
  assert.equal(other.socket.readyState, WebSocket.OPEN);
});

test("a page is still sent to a proxy after another proxy named a film by an object", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const other = await server.openProxy("proxy-other");
  other.say({ ...STATE, holds: [{ infoHash: WRONG.object }] });
  await server.settled(other);
  await server.stillWorks();
});

// The size of a message, on every WebSocket route.

/**
 * Each route: how a client opens it, a message it takes with a text of any
 * length in it, and what says that the server has read that message. On the
 * tunnel that is a page of its own (`witness`), which gets the signal.
 */
const ROUTES = {
  "the tunnel": {
    path: "/ws/proxy-tunnel",
    headers: { "x-proxy-id": "proxy-other" },
    witness: (server) => server.openPage(),
    message: (fill, page) => ({ type: "signal", sessionId: page.sessionId, signal: ANSWER, fill }),
    read: (_client, page) => page.next((message) => message.type === "answer")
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
    message: (fill) => ({ type: "offer", sdp: "v=0", proxyId: "proxy-never-seen", fill }),
    read: (client) => client.next((message) => message.type === "proxy-offline")
  },
  "the socket between two instances": {
    path: "/internal/hand-over",
    message: (fill) => ({ type: "hello", fill }),
    read: (client) => client.next((message) => message.type === "state")
  }
};

/** The route's message as UTF-8 of exactly `size` bytes, filled with a character of two bytes. */
function filled({ message }, { witness }, size) {
  const room = size - Buffer.byteLength(JSON.stringify(message("", witness)));
  const bytes = Buffer.from(JSON.stringify(message(`${"x".repeat(room % 2)}${"\u00e9".repeat(Math.floor(room / 2))}`, witness)));
  assert.equal(bytes.length, size);
  return bytes;
}

/** `server.js` with a peer that does not answer, so that it serves and has every route. */
async function startWithEveryRoute(t) {
  return startServer(t, { SERVER_PEER: await silentPeer(t) });
}

/** A client of a route; `closed` resolves with the close, `ended` with its code or, when the socket stays open, null. */
async function openRoute(server, { path, headers, witness }, options) {
  const client = await server.open(path, headers, options);
  const closed = once(client.socket, "close").then(([code, reason]) => ({ code, reason: String(reason) }));
  return {
    ...client,
    witness: await witness?.(server),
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
    const whole = await openRoute(server, route);
    whole.socket.send(filled(route, whole, LARGEST_MESSAGE), { binary: false });
    assert.ok(await route.read(whole, whole.witness));
    const parts = await openRoute(server, route);
    sendFragments(parts.socket, filled(route, parts, LARGEST_MESSAGE), { finished: true });
    assert.ok(await route.read(parts, parts.witness));
  });

  test(`a message of 262145 bytes closes ${where} unread, and every other connection is served`, { ...WIRE_BOUND }, async (t) => {
    const server = await startWithEveryRoute(t);
    const client = await openRoute(server, route);
    const before = client.received.length;
    client.socket.send(filled(route, client, LARGEST_MESSAGE + 1), { binary: false });
    assert.equal(await client.ended(), 1009);
    assert.deepEqual(client.received.slice(before).filter((message) => message.type !== "session" && !isEvent(message, "identity.challenge")), []);
    await server.stillWorks();
    assert.deepEqual(client.witness?.received.slice(1) ?? [], []);
    const again = await openRoute(server, route);
    again.say(route.message("", again.witness));
    assert.ok(await route.read(again, again.witness), "a new connection of the same sender");
  });

  test(`fragments of 262145 bytes together close ${where} before the last one`, { ...WIRE_BOUND }, async (t) => {
    const server = await startWithEveryRoute(t);
    const client = await openRoute(server, route);
    sendFragments(client.socket, filled(route, client, LARGEST_MESSAGE + 1), { finished: false });
    assert.equal(await client.ended(), 1009);
    await server.stillWorks();
  });
}

test("a message is measured by its full size when the client offers compression", { ...WIRE_BOUND }, async (t) => {
  const server = await startWithEveryRoute(t);
  const route = ROUTES["the tunnel"];
  const client = await openRoute(server, route, { perMessageDeflate: { threshold: 0 } });
  client.socket.send(filled(route, client, LARGEST_MESSAGE + 1), { binary: false, compress: true });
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
