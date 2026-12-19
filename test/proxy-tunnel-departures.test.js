/**
 * @file The server states who closed each proxy tunnel (torrent-tv/meta#522):
 * `departed()` of the tunnel server (`cause`: `proxy`, `server` or `lost`),
 * `left` in the answer of `GET /api/proxy-clients/health`, the log line of the
 * close and the entries a new instance adopts at a handover. A proxy that
 * stops itself closes with `(1000, "shutdown")` or `(1011,
 * "torrent-worker-ended")`; the pairs below come from that issue's facts, not
 * from the server code. The unit cases use a fake socket that, like `ws`, emits
 * `close` later and with the reason as a Buffer; the wire cases spawn
 * `server.js` and use a real `ws` client on 127.0.0.1. No torrent is opened.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import getPort from "get-port";
import { WebSocket } from "ws";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const serverEntry = fileURLToPath(new URL("../server.js", import.meta.url));
const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
/** The two closes a proxy sends for its own stop: on SIGINT and SIGTERM, and when its torrent worker ends. */
const OWN_STOPS = [[1000, "shutdown"], [1011, "torrent-worker-ended"]];
const A_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * A fake proxy socket. `close()` only starts a close, as in `ws`: the `close`
 * event follows when the test calls `finishesClose()` (the peer answered) or
 * `peerCloses()` (the peer closed first), with the reason as a Buffer.
 */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.closes = [];
  socket.send = () => {};
  socket.close = (code, reason) => {
    socket.closes.push({ code, reason });
    socket.readyState = 2;
  };
  socket.peerCloses = (code, reason) => {
    socket.readyState = 3;
    socket.emit("close", code, Buffer.from(reason));
  };
  socket.finishesClose = () => {
    const { code, reason } = socket.closes.at(-1);
    socket.peerCloses(code, reason);
  };
  socket.receiveRaw = (text) => { socket.emit("message", Buffer.from(text), false); };
  socket.receive = (message) => { socket.receiveRaw(JSON.stringify(message)); };
  return socket;
}

/** A tunnel server and a way to open a tunnel as a legacy proxy would. */
function setup() {
  const tunnelServer = createProxyTunnelServer();
  const connect = (id, registration) => {
    const socket = fakeSocket();
    tunnelServer.registerConnection(id, socket, registration);
    return socket;
  };
  return { tunnelServer, connect };
}

/** Collect what the server logs with `console.log`, as the lines of a close. */
function collectDisconnected(t) {
  const lines = [];
  t.mock.method(console, "log", (...args) => { lines.push(args.join(" ")); });
  return () => lines.filter((line) => line.startsWith("[tunnel] Proxy disconnected"));
}

/**
 * `departed()` of the tunnel server, ordered by id so that a case does not
 * depend on insertion order; the predicate is passed only when given.
 */
function departedOf(tunnelServer, isKnown) {
  assert.equal(typeof tunnelServer.departed, "function", "the tunnel server has no departed()");
  const entries = isKnown === undefined ? tunnelServer.departed() : tunnelServer.departed(isKnown);
  assert.ok(Array.isArray(entries), "departed() does not return an array");
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
}

for (const [code, reason] of OWN_STOPS) {
  test(`a proxy that closes with its own stop (${code}, "${reason}") is listed as left with cause proxy`, { ...BOUND, todo: "AC-16" }, () => {
    const { tunnelServer, connect } = setup();
    const socket = connect("proxy-1");
    socket.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code, cause: "proxy" }]);
  });
}

test("a proxy whose tunnel is still open is not listed as left", { ...BOUND }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), []);
});

test("every proxy that has left is listed with its own cause", { ...BOUND, todo: "AC-16" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-2").peerCloses(1011, "torrent-worker-ended");
  connect("proxy-3").peerCloses(1006, "");
  connect("proxy-4");
  assert.deepEqual(departedOf(tunnelServer), [
    { id: "proxy-1", code: 1000, cause: "proxy" },
    { id: "proxy-2", code: 1011, cause: "proxy" },
    { id: "proxy-3", code: 1006, cause: "lost" }
  ]);
});

const OTHER_CLOSES = [
  [1006, ""],
  [1001, "going away"],
  [1000, "replaced"],
  [1000, ""],
  [1011, ""],
  [1011, "shutdown"],
  [1000, "torrent-worker-ended"],
  [1006, "shutdown"],
  [1001, "torrent-worker-ended"],
  [1000, "Shutdown"],
  [1000, "shutdown now"],
  [1000, "now shutdown"],
  [1011, "torrent-worker-ended "]
];

for (const [code, reason] of OTHER_CLOSES) {
  test(`any other close by the peer is left with cause lost: (${code}, "${reason}")`, { ...BOUND, todo: "AC-16" }, () => {
    const { tunnelServer, connect } = setup();
    const socket = connect("proxy-1");
    socket.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code, cause: "lost" }]);
  });
}

test("a close the server started with closeAll(1012, \"server restart\") is left with cause server", { ...BOUND, todo: "AC-16" }, () => {
  const { tunnelServer, connect } = setup();
  const socket = connect("proxy-1");
  tunnelServer.closeAll(1012, "server restart");
  assert.deepEqual(socket.closes, [{ code: 1012, reason: "server restart" }]);
  socket.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1012, cause: "server" }]);
});

for (const [code, reason] of [[1006, ""], [1000, "shutdown"], [1011, "torrent-worker-ended"]]) {
  test(`a close the server started stays cause server when the proxy's own close ends it with (${code}, "${reason}")`, { ...BOUND, todo: "AC-16" }, () => {
    const { tunnelServer, connect } = setup();
    const socket = connect("proxy-1");
    tunnelServer.closeAll(1012, "server restart");
    socket.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code, cause: "server" }]);
  });
}

test("a connection the server replaced makes no entry when it finishes closing", { ...BOUND }, () => {
  const { tunnelServer, connect } = setup();
  const first = connect("proxy-1");
  const second = connect("proxy-1");
  assert.deepEqual(first.closes, [{ code: 1000, reason: "replaced" }]);
  first.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), []);
  assert.equal(tunnelServer.isConnected("proxy-1"), true);
  assert.equal(second.readyState, 1);
});

for (const [code, reason] of [[1006, ""], [1000, "shutdown"], [1011, "torrent-worker-ended"]]) {
  test(`a connection the server replaced makes no entry when it closes later with (${code}, "${reason}")`, { ...BOUND }, () => {
    const { tunnelServer, connect } = setup();
    const first = connect("proxy-1");
    connect("proxy-1");
    first.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), []);
  });
}

test("a replaced connection closing late does not change the entry of the current tunnel", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = setup();
  const first = connect("proxy-1");
  const second = connect("proxy-1");
  second.peerCloses(1006, "");
  first.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1006, cause: "lost" }]);
});

test("a refused newcomer makes no entry and leaves the verified connection alone", { ...BOUND }, () => {
  const { tunnelServer, connect } = setup();
  const verified = connect("proxy-1", { verified: true });
  const refused = connect("proxy-1");
  assert.deepEqual(refused.closes, [{ code: 1008, reason: "identity proof failed" }]);
  refused.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), []);
  assert.equal(tunnelServer.isConnected("proxy-1"), true);
  assert.equal(verified.readyState, 1);
});

test("a proxy that registers again has its entry removed", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), []);
});

test("a proxy that registers again removes its own entry and no other", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-2").peerCloses(1006, "");
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-2", code: 1006, cause: "lost" }]);
});

test("a stop followed by a registration and a 1006 close shows lost with the 1006", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-1").peerCloses(1006, "");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1006, cause: "lost" }]);
});

test("an entry stays for as long as the proxy has not registered again", { ...BOUND, todo: "AC-17" }, (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.after(() => mock.timers.reset());
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  mock.timers.tick(A_YEAR_MS);
  mock.timers.tick(A_YEAR_MS);
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
});

/** The unit cases of `departed(isKnown)`: two proxies have left, `proxy-1` with its own stop. */
function twoProxiesLeft() {
  const setupResult = setup();
  setupResult.connect("proxy-1").peerCloses(1000, "shutdown");
  setupResult.connect("proxy-2").peerCloses(1006, "");
  return setupResult;
}

test("departed(isKnown) leaves out the proxies the predicate does not know and asks about each entry", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer } = twoProxiesLeft();
  const asked = [];
  const entries = departedOf(tunnelServer, (id) => { asked.push(id); return id === "proxy-1"; });
  assert.deepEqual(entries, [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
  assert.deepEqual(asked.sort(), ["proxy-1", "proxy-2"]);
});

test("an entry the predicate does not know is removed for good", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer } = twoProxiesLeft();
  departedOf(tunnelServer, (id) => id === "proxy-1");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
});

test("the entries the predicate knows are kept for later calls", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer } = twoProxiesLeft();
  const both = [{ id: "proxy-1", code: 1000, cause: "proxy" }, { id: "proxy-2", code: 1006, cause: "lost" }];
  assert.deepEqual(departedOf(tunnelServer, () => true), both);
  assert.deepEqual(departedOf(tunnelServer), both);
});

test("every entry the predicate does not know is removed, whatever its close, not only the first", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1006, "");
  connect("proxy-2").peerCloses(1001, "going away");
  connect("proxy-3").peerCloses(1006, "");
  assert.deepEqual(departedOf(tunnelServer, (id) => id === "proxy-3"), [{ id: "proxy-3", code: 1006, cause: "lost" }]);
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-3", code: 1006, cause: "lost" }]);
});

test("a proxy whose entry the predicate dropped has none when it registers again", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = twoProxiesLeft();
  departedOf(tunnelServer, (id) => id === "proxy-1");
  connect("proxy-2");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
});

test("a proxy whose entry the predicate dropped is listed again by its next close", { ...BOUND, todo: "AC-17" }, () => {
  const { tunnelServer, connect } = twoProxiesLeft();
  departedOf(tunnelServer, () => false);
  connect("proxy-2").peerCloses(1001, "going away");
  assert.deepEqual(departedOf(tunnelServer, () => true), [{ id: "proxy-2", code: 1001, cause: "lost" }]);
});

/** The answer of the health route for this store and tunnel server. */
async function healthOf({ clientsStore, tunnelServer }) {
  const reply = { send(body) { reply.body = body; return reply; } };
  await handleApiProxyClientsHealthGet({ headers: {}, ip: "127.0.0.1" }, reply, { clientsStore, tunnelServer });
  return reply.body;
}

test("an entry is freed once the store has forgotten the proxy", { ...BOUND, todo: "AC-17" }, async (t) => {
  mock.timers.enable({ apis: ["Date"] });
  t.after(() => mock.timers.reset());
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  clientsStore.upsertClient({ id: "proxy-1", name: "proxy-1", baseUrl: "" });
  const socket = fakeSocket();
  tunnelServer.registerConnection("proxy-1", socket);
  socket.peerCloses(1000, "shutdown");
  assert.deepEqual((await healthOf({ clientsStore, tunnelServer })).left, [{ id: "proxy-1", code: 1000, cause: "proxy" }]);
  // The store forgets a proxy that has been away for its idle limit; a long time passes.
  mock.timers.tick(A_YEAR_MS);
  await healthOf({ clientsStore, tunnelServer });
  assert.deepEqual((await healthOf({ clientsStore, tunnelServer })).left, []);
  assert.deepEqual(departedOf(tunnelServer), []);
});

/** Open a tunnel through the route, as a proxy of a legacy id does, and collect the "disconnected" log lines. */
function openRouteTunnel(t) {
  const disconnected = collectDisconnected(t);
  const socket = fakeSocket();
  handleWsProxyTunnel(socket, { headers: { "x-proxy-id": "proxy-1" } }, {
    tunnelServer: createProxyTunnelServer(),
    clientsStore: createProxyClientsStore(),
    serverToken: ""
  });
  return { socket, disconnected };
}

test("the close of a proxy tunnel is logged with its code, its quoted reason and its cause", { ...BOUND, todo: "AC-19" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1000, "shutdown");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown", cause proxy)']);
});

test("a proxy that sent no state is logged with no memFree", { ...BOUND, todo: "AC-19" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1006, "");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost)']);
});

test("a reason with a quote and line breaks is logged whole, escaped, as one line", { ...BOUND, todo: "AC-19" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1001, ' a"b\nc\n');
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1001, " a\\"b\\nc\\n", cause lost)']);
});

/** What a proxy sends as its state: `metrics` as the raw JSON text of the metrics object. */
const stateWith = (metricsJson) => `{"type":"proxy-state","metrics":${metricsJson},"holds":[]}`;

test("the last memFree a proxy stated is logged at its close", { ...BOUND, todo: "AC-19" }, (t) => {
  const disconnected = collectDisconnected(t);
  const { connect } = setup();
  const socket = connect("proxy-1");
  socket.receiveRaw(stateWith('{"memFree":0.052}'));
  socket.peerCloses(1006, "");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost, memFree 0.052)']);
});

test("of two states the later memFree is the one logged", { ...BOUND, todo: "AC-19" }, (t) => {
  const disconnected = collectDisconnected(t);
  const { connect } = setup();
  const socket = connect("proxy-1");
  socket.receiveRaw(stateWith('{"memFree":0.5}'));
  socket.receiveRaw(stateWith('{"memFree":0.052}'));
  socket.peerCloses(1006, "");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost, memFree 0.052)']);
});

test("a memFree of zero is logged", { ...BOUND, todo: "AC-19" }, (t) => {
  const disconnected = collectDisconnected(t);
  const { connect } = setup();
  const socket = connect("proxy-1");
  socket.receiveRaw(stateWith('{"memFree":0}'));
  socket.peerCloses(1006, "");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost, memFree 0)']);
});

for (const [what, metrics] of [
  ["a string", '{"memFree":"0.052"}'],
  ["null", '{"memFree":null}'],
  ["a number too large to be finite", '{"memFree":1e999}'],
  ["a boolean", '{"memFree":true}'],
  ["an object", '{"memFree":{"value":0.1}}'],
  ["missing", "{}"]
]) {
  test(`a memFree that is ${what} is not logged`, { ...BOUND, todo: "AC-19" }, (t) => {
    const disconnected = collectDisconnected(t);
    const { connect } = setup();
    const socket = connect("proxy-1");
    socket.receiveRaw(stateWith(metrics));
    socket.peerCloses(1006, "");
    assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost)']);
  });
}

test("a replaced old socket is logged with cause server and makes no second line", { ...BOUND, todo: "AC-19" }, (t) => {
  const disconnected = collectDisconnected(t);
  const { connect } = setup();
  const first = connect("proxy-1");
  connect("proxy-1");
  first.finishesClose();
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1000, "replaced", cause server)']);
});

test("a refused socket is logged with cause server", { ...BOUND, todo: "AC-19" }, (t) => {
  const disconnected = collectDisconnected(t);
  const { connect } = setup();
  connect("proxy-1", { verified: true });
  const refused = connect("proxy-1");
  refused.finishesClose();
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1008, "identity proof failed", cause server)']);
});

/** The unit cases of `adoptDeparted`: what a new instance takes from the old one's `serve` message. */
const adopted = { id: "proxy-9", code: 1006, cause: "lost" };

function adopt(tunnelServer, entries) {
  assert.equal(typeof tunnelServer.adoptDeparted, "function", "the tunnel server has no adoptDeparted()");
  tunnelServer.adoptDeparted(entries);
}

function adoptingServer(entries) {
  const { tunnelServer, connect } = setup();
  adopt(tunnelServer, entries);
  return { tunnelServer, connect };
}

test("adopted entries are listed with their id, code and cause", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer } = adoptingServer([adopted, { id: "proxy-8", code: 1012, cause: "server" }, { id: "proxy-7", code: 1000, cause: "proxy" }]);
  assert.deepEqual(departedOf(tunnelServer), [
    { id: "proxy-7", code: 1000, cause: "proxy" },
    { id: "proxy-8", code: 1012, cause: "server" },
    adopted
  ]);
});

test("an adopted entry carries nothing but id, code and cause", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer } = adoptingServer([{ ...adopted, reason: "secret", extra: 1 }]);
  assert.deepEqual(departedOf(tunnelServer), [adopted]);
});

test("a proxy connected to the new instance is not adopted", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-9");
  adopt(tunnelServer, [adopted, { id: "proxy-8", code: 1006, cause: "lost" }]);
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-8", code: 1006, cause: "lost" }]);
});

test("a proxy that already has an entry keeps it when another is adopted", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-9").peerCloses(1000, "shutdown");
  adopt(tunnelServer, [adopted]);
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-9", code: 1000, cause: "proxy" }]);
});

test("an adopted entry is not pruned by a predicate that does not know the proxy, an own entry is", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer, connect } = adoptingServer([adopted]);
  connect("proxy-1").peerCloses(1006, "");
  assert.deepEqual(departedOf(tunnelServer, () => false), [adopted]);
  assert.deepEqual(departedOf(tunnelServer), [adopted]);
});

test("an adopted entry goes when that proxy registers at the new instance", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer, connect } = adoptingServer([adopted, { id: "proxy-8", code: 1006, cause: "lost" }]);
  connect("proxy-9");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-8", code: 1006, cause: "lost" }]);
});

test("a proxy whose entry was adopted and that registers and leaves again has an own entry", { ...BOUND, todo: "AC-20" }, () => {
  const { tunnelServer, connect } = adoptingServer([adopted]);
  connect("proxy-9").peerCloses(1000, "shutdown");
  assert.deepEqual(departedOf(tunnelServer, () => false), []);
  connect("proxy-9").peerCloses(1000, "shutdown");
  assert.deepEqual(departedOf(tunnelServer, () => true), [{ id: "proxy-9", code: 1000, cause: "proxy" }]);
});

const MALFORMED_ENTRIES = [
  ["a number as id", { id: 9, code: 1006, cause: "lost" }],
  ["no id", { code: 1006, cause: "lost" }],
  ["a string as code", { id: "x", code: "1006", cause: "lost" }],
  ["a fractional code", { id: "x", code: 1006.5, cause: "lost" }],
  ["an infinite code", { id: "x", code: Number.POSITIVE_INFINITY, cause: "lost" }],
  ["no code", { id: "x", cause: "lost" }],
  ["a cause outside the three", { id: "x", code: 1006, cause: "unknown" }],
  ["a cause in another case", { id: "x", code: 1006, cause: "Lost" }],
  ["a cause with a space", { id: "x", code: 1006, cause: "lost " }],
  ["a cause that is the old own stop", { id: "x", code: 1006, cause: "own stop" }],
  ["a number as cause", { id: "x", code: 1006, cause: 1 }],
  ["an array as cause", { id: "x", code: 1006, cause: ["lost"] }],
  ["no cause", { id: "x", code: 1006 }],
  ["null", null],
  ["a string", "proxy-1"],
  ["a number", 5],
  ["an array", [{ id: "x", code: 1006, cause: "lost" }]]
];

for (const [what, entry] of MALFORMED_ENTRIES) {
  test(`an entry that is ${what} is not adopted and the valid ones beside it are`, { ...BOUND, todo: "AC-20" }, () => {
    const { tunnelServer } = adoptingServer([entry, adopted]);
    assert.deepEqual(departedOf(tunnelServer), [adopted]);
  });
}

for (const [what, value] of [["undefined", undefined], ["null", null], ["a string", "proxy-9"], ["a number", 5], ["an object", { id: "proxy-9", code: 1006, cause: "lost" }], ["an object of entries", { first: adopted }], ["an empty array", []]]) {
  test(`adoptDeparted(${what}) adopts nothing and does not throw`, { ...BOUND, todo: "AC-20" }, () => {
    const { tunnelServer } = adoptingServer(value);
    assert.deepEqual(departedOf(tunnelServer), []);
  });
}

async function waitFor(until, what, limit = 30_000) {
  const deadline = Date.now() + limit;
  while (!(await until())) {
    if (Date.now() > deadline) throw new Error(`${what} never happened`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

/** `server.js` on a free loopback port, a way to open tunnels as a proxy and to read its answer and output. */
async function startServer(t) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, PORT: String(await getPort()), SERVER_SLOT: "a", SERVER_CACHE_DIR: "", TMDB_READ_TOKEN_FILE: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const output = [];
  child.stdout.on("data", (data) => output.push(String(data)));
  child.stderr.on("data", (data) => output.push(String(data)));
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  });
  // The server takes the next free port when the one it was given has been taken meanwhile, so the port is the one it reports.
  const listening = /\[server\] Listening on http:\/\/localhost:(\d+)/;
  await waitFor(() => listening.test(output.join("")), `the server listening\n${output.join("")}`);
  const port = Number(listening.exec(output.join(""))[1]);
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { return false; }
  }, `the server answering\n${output.join("")}`);
  return {
    child,
    log: () => output.join(""),
    async health() {
      const text = await (await fetch(`http://127.0.0.1:${port}/api/proxy-clients/health`)).text();
      return { text, body: JSON.parse(text) };
    },
    /** A proxy that sends `x-proxy-name` is listed in `clients`; one that sends none is only registered in the tunnel server. */
    async connect(id, { named = true } = {}) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/proxy-tunnel`, {
        headers: { "x-proxy-id": id, ...(named ? { "x-proxy-name": id } : {}), "x-proxy-base-url": "http://192.168.1.7:9090" }
      });
      sockets.push(socket);
      await once(socket, "open");
      if (named) {
        await waitFor(async () => (await this.health()).body.clients.some((client) => client.id === id), `${id} listed`);
      } else {
        await waitFor(() => output.join("").includes(`[tunnel] Proxy connected: ${JSON.stringify(id)}`), `${id} connected\n${output.join("")}`);
      }
      return socket;
    },
    /** Wait until the server has logged the close of that proxy's tunnel. */
    async closeLogged(id) {
      const line = new RegExp(`\\[tunnel\\] Proxy disconnected: ${JSON.stringify(id)}.*\\n`);
      await waitFor(() => line.test(output.join("")), `the close of ${id} logged\n${output.join("")}`);
    },
    /** Close as the proxy does, with a close frame, and wait until the server has logged it. */
    async close(socket, id, code, reason) {
      const closed = once(socket, "close");
      socket.close(code, reason);
      await closed;
      await this.closeLogged(id);
    },
    /** Lose the connection with no close frame, and wait until the server has logged it. */
    async drop(socket, id) {
      socket.terminate();
      await this.closeLogged(id);
    }
  };
}

test("the pool answer lists a proxy that stopped itself in left with cause proxy, without the reason, until it connects again", { ...WIRE_BOUND, todo: "AC-18" }, async (t) => {
  const server = await startServer(t);
  const first = await server.connect("proxy-1");
  let answer = await server.health();
  assert.deepEqual(answer.body.clients.map((client) => client.id), ["proxy-1"]);
  assert.deepEqual(answer.body.left, [], answer.text);

  await server.close(first, "proxy-1", 1000, "shutdown");
  answer = await server.health();
  assert.deepEqual(answer.body, { clients: [], left: [{ id: "proxy-1", code: 1000, cause: "proxy" }] });
  assert.ok(!answer.text.includes("shutdown"), answer.text);

  await server.connect("proxy-1");
  answer = await server.health();
  assert.deepEqual(answer.body.clients.map((client) => client.id), ["proxy-1"]);
  assert.deepEqual(answer.body.left, [], answer.text);
});

test("the pool answer lists a proxy that lost its connection in left with code 1006 and cause lost", { ...WIRE_BOUND, todo: "AC-18" }, async (t) => {
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  await server.drop(socket, "proxy-1");
  const answer = await server.health();
  assert.deepEqual(answer.body, { clients: [], left: [{ id: "proxy-1", code: 1006, cause: "lost" }] }, answer.text);
});

test("left lists the proxy that sent a name and leaves out the one that sent none", { ...WIRE_BOUND, todo: "AC-18" }, async (t) => {
  const server = await startServer(t);
  const named = await server.connect("proxy-named");
  const nameless = await server.connect("proxy-nameless", { named: false });
  await server.close(named, "proxy-named", 1000, "shutdown");
  await server.close(nameless, "proxy-nameless", 1000, "shutdown");
  const answer = await server.health();
  assert.deepEqual(answer.body, { clients: [], left: [{ id: "proxy-named", code: 1000, cause: "proxy" }] }, answer.text);
});

test("the server logs the code, the reason and the cause of a proxy tunnel's close", { ...WIRE_BOUND, todo: "AC-19" }, async (t) => {
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  await server.close(socket, "proxy-1", 1000, "shutdown");
  assert.equal(
    server.log().split("\n").filter((line) => line.startsWith('[tunnel] Proxy disconnected: "proxy-1"')).join("\n"),
    '[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown", cause proxy)',
    server.log()
  );
});
