/**
 * @file What still arrives on a connection the server replaced: a signal and
 * an answer are taken, and what the proxy says of itself is not
 * (torrent-tv/meta#574, criterion 2.6; `proxy-pool`). The unit cases use the
 * real tunnel server with fake sockets; the last two run `server.js` as a
 * child process with `ws` clients on 127.0.0.1.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import getPort from "get-port";
import { WebSocket } from "ws";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";

const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
const NOW = 1_000_000;

const stateWith = (cpuLoad, infoHash = "a".repeat(40)) => ({
  type: "proxy-state",
  metrics: { cpuLoad, memFree: 0.5 },
  holds: [{ infoHash, progress: 1, bytes: 1 }]
});
const ENDPOINT = { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" };
const SIGNAL = { type: "signal", sessionId: "session-1", signal: { type: "answer", sdp: "v=0" } };

/** A fake `ws` socket that, like a real one, still gives on messages after `close` until `end`. */
function fakeSocket() {
  const socket = new EventEmitter();
  Object.assign(socket, { readyState: 1, sent: [] });
  socket.send = (data) => { socket.sent.push(JSON.parse(data)); };
  socket.close = () => { socket.readyState = 2; };
  socket.receive = (message) => { socket.emit("message", Buffer.from(JSON.stringify(message))); };
  socket.end = () => {
    socket.readyState = 3;
    socket.emit("close", 1000, Buffer.from("replaced"));
  };
  return socket;
}

function setup(t) {
  const lines = [];
  t.mock.method(console, "log", (line) => { lines.push(line); });
  // The time of a question never runs out here.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Date, "now", () => NOW);
  const tunnelServer = createProxyTunnelServer();
  const taken = { endpoints: [], signals: [] };
  tunnelServer.setEndpointHandler((_id, endpoint) => { taken.endpoints.push(endpoint); });
  tunnelServer.setSignalHandler((sessionId, signal) => { taken.signals.push({ sessionId, signal }); });
  return {
    tunnelServer,
    taken,
    lines,
    connect() {
      const socket = fakeSocket();
      tunnelServer.registerConnection("proxy-1", socket);
      return socket;
    }
  };
}

test("a state on a replaced connection leaves the state the newer one gave", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const [first, second, third] = [connect(), connect(), connect()];
  third.receive(stateWith(0.3));
  first.receive(stateWith(0.1));
  second.receive(stateWith(0.2));
  assert.equal(tunnelServer.stateOf("proxy-1").metrics.cpuLoad, 0.3);
  third.receive(stateWith(0.4));
  assert.equal(tunnelServer.stateOf("proxy-1").metrics.cpuLoad, 0.4);
});

test("a state on a replaced connection is not taken before the newer one has said its own", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const first = connect();
  connect();
  first.receive(stateWith(0.1));
  assert.equal(tunnelServer.stateOf("proxy-1"), null);
});

test("what a proxy said before it connected again stays until the newer connection sends its own", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const first = connect();
  first.receive(stateWith(0.1));
  first.receive({ type: "rtt-echo", sentAt: NOW - 40 });
  const second = connect();
  first.end();
  const known = tunnelServer.stateOf("proxy-1");
  assert.deepEqual([known?.metrics.cpuLoad, known?.rttMs], [0.1, 40]);
  second.receive(stateWith(0.2));
  second.receive({ type: "rtt-echo", sentAt: NOW - 50 });
  const said = tunnelServer.stateOf("proxy-1");
  assert.deepEqual([said.metrics.cpuLoad, said.rttMs], [0.2, 50]);
});

test("an rtt-echo on a replaced connection leaves the round trip of the newer one", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const [first, second] = [connect(), connect()];
  second.receive(stateWith(0.2));
  second.receive({ type: "rtt-echo", sentAt: NOW - 40 });
  first.receive({ type: "rtt-echo", sentAt: NOW - 900 });
  assert.equal(tunnelServer.stateOf("proxy-1").rttMs, 40);
});

test("an address on a replaced connection is not taken", { ...BOUND }, (t) => {
  const { taken, connect } = setup(t);
  const [first, second] = [connect(), connect()];
  first.receive({ type: "proxy-endpoint", endpoint: ENDPOINT });
  assert.deepEqual(taken.endpoints, []);
  second.receive({ type: "proxy-endpoint", endpoint: ENDPOINT });
  assert.deepEqual(taken.endpoints, [ENDPOINT]);
});

/** What has become of a question by now: its offer, "ended" without one, or "open". */
const outcome = (answered) => Promise.race([
  answered.then(({ offer }) => offer, () => "ended"),
  new Promise((resolve) => { setImmediate(resolve, "open"); })
]);

const answerTo = (socket, copy) => ({ type: "can-serve-response", requestId: socket.sent.at(-1).requestId, offer: { copy, transcode: [] } });

test("an answer on a replaced connection ends a question asked on it", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const first = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  connect();
  first.receive(answerTo(first, [480]));
  assert.deepEqual(await outcome(answered), { copy: [480], transcode: [] });
});

test("an answer on a replaced connection ends a question asked on the newer one", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const [first, second] = [connect(), connect()];
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  first.receive(answerTo(second, [480]));
  assert.deepEqual(await outcome(answered), { copy: [480], transcode: [] });
});

test("an answer on the newer connection ends a question asked on the replaced one", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const first = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  connect().receive(answerTo(first, [720]));
  assert.deepEqual(await outcome(answered), { copy: [720], transcode: [] });
});

test("a question ends when the replaced connection it was asked on closes, and one asked on the newer stays open", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const first = connect();
  const onFirst = tunnelServer.requestCanServe("proxy-1", {});
  const second = connect();
  const onSecond = tunnelServer.requestCanServe("proxy-1", {});
  assert.equal(await outcome(onFirst), "open");
  first.end();
  assert.deepEqual([await outcome(onFirst), await outcome(onSecond)], ["ended", "open"]);
  second.receive(answerTo(second, [720]));
  assert.deepEqual(await outcome(onSecond), { copy: [720], transcode: [] });
});

test("a question ends when the only connection of its proxy closes", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const only = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  only.end();
  assert.equal(await outcome(answered), "ended");
});

test("a signal on a replaced connection is given on as one on the newer is", { ...BOUND }, (t) => {
  const { taken, connect } = setup(t);
  const [first, second] = [connect(), connect()];
  first.receive(SIGNAL);
  second.receive(SIGNAL);
  const given = { sessionId: SIGNAL.sessionId, signal: SIGNAL.signal };
  assert.deepEqual(taken.signals, [given, given]);
});

test("what a replaced connection says of its proxy is not taken after the newer one has closed", { ...BOUND }, (t) => {
  const { tunnelServer, taken, connect } = setup(t);
  const [first, second] = [connect(), connect()];
  second.end();
  for (const message of [stateWith(0.1), { type: "proxy-endpoint", endpoint: ENDPOINT }]) first.receive(message);
  assert.equal(tunnelServer.stateOf("proxy-1"), null);
  assert.deepEqual(taken.endpoints, []);
});

test("a signal and an answer on a replaced connection are taken after the newer one has closed", { ...BOUND }, async (t) => {
  const { tunnelServer, taken, connect } = setup(t);
  const first = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  connect().end();
  first.receive(SIGNAL);
  first.receive(answerTo(first, [480]));
  assert.equal(taken.signals.length, 1);
  assert.deepEqual(await outcome(answered), { copy: [480], transcode: [] });
});

test("a message dropped on a replaced connection writes no line", { ...BOUND }, (t) => {
  const { lines, connect } = setup(t);
  const first = connect();
  connect();
  lines.length = 0;
  for (const message of [
    stateWith(0.1), { type: "rtt-echo", sentAt: NOW - 40 },
    { type: "proxy-endpoint", endpoint: ENDPOINT }, { type: "proxy-endpoint", endpoint: 7 }
  ]) first.receive(message);
  assert.deepEqual(lines, []);
});

/** Start `server.js`; the proxy `proxy-1` can then connect to it. */
async function startServer(t) {
  const port = await getPort();
  const env = { ...process.env, PORT: String(port), SERVER_CACHE_DIR: "", TMDB_READ_TOKEN: "" };
  delete env.SERVER_PEER;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.js", import.meta.url))], { env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exited;
  });
  await new Promise((resolve) => {
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (/\] serving v/.test(output)) resolve();
    });
  });
  const open = async (path, headers = {}) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    t.after(() => socket.terminate());
    await once(socket, "open");
    return socket;
  };
  /** The server has read everything the socket sent: its ping is answered. */
  const settled = async (socket) => {
    const answered = once(socket, "message");
    socket.send(JSON.stringify({ type: "ping" }));
    await answered;
  };
  const post = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    return response.json();
  };
  return { open, connect: () => open("/ws/proxy-tunnel", { "x-proxy-id": "proxy-1" }), settled, post };
}

test("the server offers a proxy by what its newer tunnel said, not by what still came on the earlier one", { ...WIRE_BOUND }, async (t) => {
  const { connect, settled, post } = await startServer(t);
  const [earlierFilm, newerFilm] = ["a".repeat(40), "b".repeat(40)];

  const first = await connect();
  await settled(first);
  // It does not read the server's close yet, so what it sends comes before its own.
  first.pause();
  const second = await connect();
  second.send(JSON.stringify(stateWith(0.2, newerFilm)));
  await settled(second);
  first.send(JSON.stringify(stateWith(0.1, earlierFilm)));
  const closed = once(first, "close");
  first.resume();
  assert.equal((await closed)[0], 1000);

  const holds = async (infoHash) => (await post("/api/proxy-clients/choose", { infoHash })).chosen.holdsThisFilm;
  assert.deepEqual({ earlier: await holds(earlierFilm), newer: await holds(newerFilm) }, { earlier: false, newer: true });
});

test("the server gives on the answers to an offer and a question that came on the earlier tunnel", { ...WIRE_BOUND }, async (t) => {
  const { open, connect, settled, post } = await startServer(t);
  const collect = (socket) => {
    const received = [];
    socket.on("message", (data) => { received.push(JSON.parse(String(data))); });
    /** Resolves with the first message of that type, received already or later. */
    return async (type) => {
      while (!received.some((message) => message.type === type)) await once(socket, "message");
      return received.find((message) => message.type === type);
    };
  };
  const first = await connect();
  const asked = collect(first);
  await settled(first);
  const page = await open("/ws/browser-signal");
  const given = [];
  page.on("message", (data) => { given.push(JSON.parse(String(data))); });
  page.send(JSON.stringify({ type: "offer", sdp: "offer", proxyId: "proxy-1" }));
  const { sessionId } = await asked("signal");
  const question = post("/api/proxy-clients/can-serve", { mediaInfo: { height: 720 } });
  const { requestId } = await asked("can-serve-request");

  // It does not read the server's close yet, so its answers come before its own.
  first.pause();
  await settled(await connect());
  first.send(JSON.stringify({ type: "signal", sessionId, signal: { type: "answer", sdp: "answer" } }));
  first.send(JSON.stringify({ type: "can-serve-response", requestId, offer: { copy: [720], transcode: [] } }));
  const closed = once(first, "close");
  first.resume();
  assert.equal((await closed)[0], 1000);

  // The reply to an offer for a proxy that is not there comes after everything given to the page before.
  page.send(JSON.stringify({ type: "offer", sdp: "offer", proxyId: "nobody" }));
  while (!given.some(({ type }) => type === "proxy-offline")) await once(page, "message");
  const { clients } = await question;
  assert.deepEqual(
    { page: given.filter(({ type }) => type === "answer"), clients: clients.map(({ id, offer }) => ({ id, offer })) },
    { page: [{ type: "answer", sdp: "answer" }], clients: [{ id: "proxy-1", offer: { copy: [720], transcode: [] } }] }
  );
});
