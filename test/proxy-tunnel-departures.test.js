/**
 * @file The server states how each proxy tunnel closed (torrent-tv/meta#522):
 * `departed()` of the tunnel server, `left` in the answer of
 * `GET /api/proxy-clients/health` and the log line of the close. A proxy that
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
  return socket;
}

/** A tunnel server and a way to open a tunnel as a legacy proxy would. */
function setup() {
  const tunnelServer = createProxyTunnelServer();
  const connect = (id) => {
    const socket = fakeSocket();
    tunnelServer.registerConnection(id, socket);
    return socket;
  };
  return { tunnelServer, connect };
}

/** `departed()` of the tunnel server, ordered by id so that a case does not depend on insertion order. */
function departedOf(tunnelServer) {
  assert.equal(typeof tunnelServer.departed, "function", "the tunnel server has no departed()");
  const entries = tunnelServer.departed();
  assert.ok(Array.isArray(entries), "departed() does not return an array");
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
}

for (const [code, reason] of OWN_STOPS) {
  test(`a proxy that closes with its own stop (${code}, "${reason}") is listed as left with ownStop true`, { ...BOUND, todo: "AC-1" }, () => {
    const { tunnelServer, connect } = setup();
    const socket = connect("proxy-1");
    socket.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code, ownStop: true }]);
  });
}

test("a proxy whose tunnel is still open is not listed as left", { ...BOUND, todo: "AC-1" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), []);
});

test("every proxy that has left is listed", { ...BOUND, todo: "AC-1" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-2").peerCloses(1011, "torrent-worker-ended");
  connect("proxy-3");
  assert.deepEqual(departedOf(tunnelServer), [
    { id: "proxy-1", code: 1000, ownStop: true },
    { id: "proxy-2", code: 1011, ownStop: true }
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
  test(`any other close is left with ownStop false: (${code}, "${reason}")`, { ...BOUND, todo: "AC-2" }, () => {
    const { tunnelServer, connect } = setup();
    const socket = connect("proxy-1");
    socket.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code, ownStop: false }]);
  });
}

test("any other close is left with ownStop false: a close the server started with closeAll(1012, \"server restart\")", { ...BOUND, todo: "AC-2" }, () => {
  const { tunnelServer, connect } = setup();
  const socket = connect("proxy-1");
  tunnelServer.closeAll(1012, "server restart");
  assert.deepEqual(socket.closes, [{ code: 1012, reason: "server restart" }]);
  socket.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1012, ownStop: false }]);
});

test("a connection the server replaced makes no entry when it finishes closing", { ...BOUND, todo: "AC-3" }, () => {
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
  test(`a connection the server replaced makes no entry when it closes later with (${code}, "${reason}")`, { ...BOUND, todo: "AC-3" }, () => {
    const { tunnelServer, connect } = setup();
    const first = connect("proxy-1");
    connect("proxy-1");
    first.peerCloses(code, reason);
    assert.deepEqual(departedOf(tunnelServer), []);
  });
}

test("a replaced connection closing late does not change the entry of the current tunnel", { ...BOUND, todo: "AC-3" }, () => {
  const { tunnelServer, connect } = setup();
  const first = connect("proxy-1");
  const second = connect("proxy-1");
  second.peerCloses(1006, "");
  first.finishesClose();
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1006, ownStop: false }]);
});

test("a proxy that registers again has its entry removed", { ...BOUND, todo: "AC-3" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, ownStop: true }]);
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), []);
});

test("a proxy that registers again removes its own entry and no other", { ...BOUND, todo: "AC-3" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-2").peerCloses(1006, "");
  connect("proxy-1");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-2", code: 1006, ownStop: false }]);
});

test("a stop followed by a registration and a 1006 close shows the 1006", { ...BOUND, todo: "AC-3" }, () => {
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  connect("proxy-1").peerCloses(1006, "");
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1006, ownStop: false }]);
});

test("an entry stays for as long as the proxy has not registered again", { ...BOUND, todo: "AC-3" }, (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.after(() => mock.timers.reset());
  const { tunnelServer, connect } = setup();
  connect("proxy-1").peerCloses(1000, "shutdown");
  mock.timers.tick(A_YEAR_MS);
  mock.timers.tick(A_YEAR_MS);
  assert.deepEqual(departedOf(tunnelServer), [{ id: "proxy-1", code: 1000, ownStop: true }]);
});

/** Open a tunnel through the route, as a proxy of a legacy id does, and collect the "disconnected" log lines. */
function openRouteTunnel(t) {
  const lines = [];
  t.mock.method(console, "log", (...args) => { lines.push(args.join(" ")); });
  const socket = fakeSocket();
  handleWsProxyTunnel(socket, { headers: { "x-proxy-id": "proxy-1" } }, {
    tunnelServer: createProxyTunnelServer(),
    clientsStore: createProxyClientsStore(),
    serverToken: ""
  });
  return { socket, disconnected: () => lines.filter((line) => line.startsWith("[tunnel] Proxy disconnected")) };
}

test("the close of a proxy tunnel is logged with its code and its quoted reason", { ...BOUND, todo: "AC-5" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1000, "shutdown");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown")']);
});

test("a close with no reason is logged with an empty quoted reason", { ...BOUND, todo: "AC-5" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1006, "");
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1006, "")']);
});

test("a reason with a quote and line breaks is logged whole, escaped, as one line", { ...BOUND, todo: "AC-5" }, (t) => {
  const { socket, disconnected } = openRouteTunnel(t);
  socket.peerCloses(1001, ' a"b\nc\n');
  assert.deepEqual(disconnected(), ['[tunnel] Proxy disconnected: "proxy-1" (code 1001, " a\\"b\\nc\\n")']);
});

async function waitFor(until, what, limit = 30_000) {
  const deadline = Date.now() + limit;
  while (!(await until())) {
    if (Date.now() > deadline) throw new Error(`${what} never happened`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

/** `server.js` on a free loopback port, a way to open tunnels as a proxy and to read its answer and output. */
async function startServer(t) {
  const port = await getPort();
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, PORT: String(port), SERVER_SLOT: "a", SERVER_CACHE_DIR: "", TMDB_READ_TOKEN_FILE: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const output = [];
  child.stdout.on("data", (data) => output.push(String(data)));
  child.stderr.on("data", (data) => output.push(String(data)));
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { return false; }
  }, `the server listening\n${output.join("")}`);
  return {
    log: () => output.join(""),
    async health() {
      const text = await (await fetch(`http://127.0.0.1:${port}/api/proxy-clients/health`)).text();
      return { text, body: JSON.parse(text) };
    },
    async connect(id) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/proxy-tunnel`, {
        headers: { "x-proxy-id": id, "x-proxy-name": id, "x-proxy-base-url": "http://192.168.1.7:9090" }
      });
      sockets.push(socket);
      await once(socket, "open");
      await waitFor(async () => (await this.health()).body.clients.some((client) => client.id === id), `${id} listed`);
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

test("the pool answer lists a proxy that stopped itself in left, without the reason, until it connects again", { ...WIRE_BOUND, todo: "AC-4" }, async (t) => {
  const server = await startServer(t);
  const first = await server.connect("proxy-1");
  let answer = await server.health();
  assert.deepEqual(answer.body.clients.map((client) => client.id), ["proxy-1"]);
  assert.deepEqual(answer.body.left, [], answer.text);

  await server.close(first, "proxy-1", 1000, "shutdown");
  answer = await server.health();
  assert.deepEqual(answer.body, { clients: [], left: [{ id: "proxy-1", code: 1000, ownStop: true }] });
  assert.ok(!answer.text.includes("shutdown"), answer.text);

  await server.connect("proxy-1");
  answer = await server.health();
  assert.deepEqual(answer.body.clients.map((client) => client.id), ["proxy-1"]);
  assert.deepEqual(answer.body.left, [], answer.text);
});

test("the pool answer lists a proxy that lost its connection in left with code 1006 and ownStop false", { ...WIRE_BOUND, todo: "AC-4" }, async (t) => {
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  await server.drop(socket, "proxy-1");
  const answer = await server.health();
  assert.deepEqual(answer.body, { clients: [], left: [{ id: "proxy-1", code: 1006, ownStop: false }] }, answer.text);
});

test("the server logs the code and the reason of a proxy tunnel's close", { ...WIRE_BOUND, todo: "AC-5" }, async (t) => {
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  await server.close(socket, "proxy-1", 1000, "shutdown");
  assert.ok(
    server.log().includes('[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown")\n'),
    server.log()
  );
});
