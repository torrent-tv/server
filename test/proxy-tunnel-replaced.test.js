/**
 * @file What still arrives on a connection the server replaced: a signal, an
 * answer and an event of the proxy's store are taken, and a `link.echo` is not
 * (torrent-tv/meta#574, criteria 2.6 and 5.2; `proxy-pool`). The unit cases use the
 * real tunnel server with fake sockets; the last two run `server.js` as a
 * child process with `ws` clients on 127.0.0.1.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { eventFrom, isEvent, proxySource } from "./fixtures/contract-events.js";
import { startServerProcess } from "./fixtures/server-process.js";
import { TunnelProxy, stateOf, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled as arrived } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
const NOW = 1_000_000;

const stateWith = (cpuLoad, infoHash = "a".repeat(40)) => stateOf({ cpuLoad, holds: [{ infoHash, progress: 1, bytes: 1 }] });
const PROXY = proxySource("proxy-1");
const echo = (sentAt) => eventFrom(PROXY, "link.echo", { sentAt }, { causationid: randomUUID() });
const ENDPOINT = { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" };
const SIGNAL = { type: "signal", sessionId: "session-1", signal: { type: "answer", sdp: "v=0" } };

function setup(t) {
  const lines = [];
  for (const level of ["log", "warn"]) t.mock.method(console, level, (line) => { lines.push(line); });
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
      const socket = tunnelSocket();
      tunnelServer.registerConnection("proxy-1", socket);
      return socket;
    }
  };
}

test("what a proxy writes is taken from its older tunnel while the newer one does not carry its store yet", { ...BOUND }, async (t) => {
  const { tunnelServer, taken, connect } = setup(t);
  const proxy = new TunnelProxy();
  proxy.joins(connect());
  await arrived();
  connect();
  proxy.write({ state: stateWith(0.1), endpoint: ENDPOINT });
  await arrived();
  assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, 0.1);
  assert.deepEqual(taken.endpoints, [ENDPOINT]);
});

test("a change that both tunnels of a proxy carry is taken once", { ...BOUND }, async (t) => {
  const { tunnelServer, taken, connect } = setup(t);
  const proxy = new TunnelProxy();
  for (const socket of [connect(), connect()]) proxy.joins(socket);
  await arrived();
  proxy.write({ state: stateWith(0.3), endpoint: ENDPOINT });
  await arrived();
  assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, 0.3);
  assert.deepEqual(taken.endpoints, [ENDPOINT]);
});

test("the state of a proxy that restarted is not replaced by what the older one's tunnel still brings", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const [gone, restarted] = [new TunnelProxy(), new TunnelProxy()];
  gone.joins(connect());
  await arrived();
  restarted.write({ state: stateWith(0.3) });
  restarted.joins(connect());
  await arrived();
  gone.write({ state: stateWith(0.1) });
  await arrived();
  assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, 0.3);
});

test("what a proxy said stays through the renewal of its tunnel", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateWith(0.1) });
  const first = proxy.joins(connect());
  await arrived();
  first.receive(echo(NOW - 40));
  const second = connect();
  first.ends(1000, "replaced");
  const known = tunnelServer.stateOf("proxy-1");
  assert.deepEqual([known?.metrics.cpuLoad, known?.rttMs], [0.1, 40]);
  proxy.joins(second);
  await arrived();
  second.receive(echo(NOW - 50));
  assert.deepEqual([tunnelServer.stateOf("proxy-1").metrics.cpuLoad, tunnelServer.stateOf("proxy-1").rttMs], [0.1, 50]);
});

test("a link.echo on a replaced connection leaves the round trip of the newer one", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateWith(0.2) });
  const [first, second] = [proxy.joins(connect()), proxy.joins(connect())];
  await arrived();
  second.receive(echo(NOW - 40));
  first.receive(echo(NOW - 900));
  assert.equal(tunnelServer.stateOf("proxy-1")?.rttMs, 40);
});

/** What has become of a question by now: its offer, "ended" without one, or "open". */
const outcome = (answered) => Promise.race([
  answered.then(({ offer }) => offer, () => "ended"),
  new Promise((resolve) => { setImmediate(resolve, "open"); })
]);

const answerTo = (socket, copy) => ({ type: "can-serve-response", requestId: socket.sent.findLast(({ type }) => type === "can-serve-request").requestId, offer: { copy, transcode: [] } });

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
  first.ends(1000, "replaced");
  assert.deepEqual([await outcome(onFirst), await outcome(onSecond)], ["ended", "open"]);
  second.receive(answerTo(second, [720]));
  assert.deepEqual(await outcome(onSecond), { copy: [720], transcode: [] });
});

test("a question ends when the only connection of its proxy closes", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const only = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  only.ends(1000, "replaced");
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

test("a signal and an answer on a replaced connection are taken after the newer one has closed", { ...BOUND }, async (t) => {
  const { tunnelServer, taken, connect } = setup(t);
  const first = connect();
  const answered = tunnelServer.requestCanServe("proxy-1", {});
  connect().ends(1000, "replaced");
  first.receive(SIGNAL);
  first.receive(answerTo(first, [480]));
  assert.equal(taken.signals.length, 1);
  assert.deepEqual(await outcome(answered), { copy: [480], transcode: [] });
});

test("a link.echo on a replaced connection writes no line", { ...BOUND }, (t) => {
  const { lines, connect } = setup(t);
  const first = connect();
  connect();
  lines.length = 0;
  first.receive(echo(NOW - 40));
  assert.deepEqual(lines, []);
});

/** Start `server.js`; `connect` opens a tunnel of `proxy-1`, which carries the stores of the process of it that is given. */
async function startServer(t) {
  const env = { ...process.env, SERVER_CACHE_DIR: "", TMDB_READ_TOKEN: "" };
  delete env.SERVER_PEER;
  const { port } = await startServerProcess(t, { env });
  const open = async (path, headers = {}, proxy = null) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    t.after(() => socket.terminate());
    proxy?.uses(socket);
    await once(socket, "open");
    return socket;
  };
  /** The server has read everything the proxy sent: its link.ping is answered. */
  const settled = async (socket) => {
    const answered = new Promise((resolve) => {
      socket.on("message", function read(data) {
        if (!isEvent(JSON.parse(String(data)), "link.probe")) return;
        socket.off("message", read);
        resolve();
      });
    });
    socket.send(JSON.stringify(eventFrom(PROXY, "link.ping", {})));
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
  return { open, connect: (proxy) => open("/ws/proxy-tunnel", { "x-proxy-id": "proxy-1" }, proxy), settled, post };
}

test("the server offers a proxy that restarted by its new store, not by what still came on the earlier tunnel", { ...WIRE_BOUND }, async (t) => {
  const { connect, settled, post } = await startServer(t);
  const [earlierFilm, newerFilm] = ["a".repeat(40), "b".repeat(40)];
  const holds = async (infoHash) => (await post("/api/proxy-clients/choose", { infoHash, current: "another" })).move;

  const gone = new TunnelProxy();
  const restarted = new TunnelProxy();
  gone.write({ state: stateWith(0.1) });
  restarted.write({ state: stateWith(0.2, newerFilm) });
  const first = await connect(gone);
  await settled(first);
  // It does not read the server's close yet, so what it sends comes before its own.
  first.pause();
  await connect(restarted);
  const deadline = Date.now() + 5_000;
  while (!await holds(newerFilm)) assert.ok(Date.now() < deadline, "the state in the newer store never reached the choice");
  gone.write({ state: stateWith(0.1, earlierFilm) });
  const closed = once(first, "close");
  first.resume();
  assert.equal((await closed)[0], 1000);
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
    { page: given.filter(({ type }) => type === "answer"), clients },
    { page: [{ type: "answer", sdp: "answer" }], clients: [{ id: "proxy-1" }] }
  );
});
