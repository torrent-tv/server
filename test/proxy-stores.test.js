/**
 * @file What a proxy says of itself is read from its store (torrent-tv/meta#574, stage 5; `proxy-stores`, `proxy-pool`): the
 * pair of stores a tunnel carries begins with its registration and ends with the proxy's last tunnel, a bad store closes the
 * proxy's connections, and a server that leaves says so in its own store. The tunnel route, the tunnel server and the client
 * store are real, wired as `server.js` wires them; the socket is a fake, and the proxy's side of the stores is the contract's.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { MAX_MESSAGE_BYTES } from "@torrent-tv/contract/envelope.js";
import Fastify from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { offerTo } from "./fixtures/connecting-page.js";
import { eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { until } from "./fixtures/signalling-wire.js";
import { TunnelProxy, stateOf, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
/** The time of ten thousand messages; it only turns a hang into a failure. */
const FLOOD_BOUND = { timeout: 60_000 };
const HOST = "webauth.courses";
const FILM = "a".repeat(40);
/** The largest `state` of a proxy, in bytes of its JSON text (`MAX_STATE_BYTES` of the contract). */
const LARGEST_STATE = 65_536;
/** The most bytes a tunnel may have queued when the server sends to it: two messages of the largest size (chosen). */
const MAX_QUEUED = 2 * MAX_MESSAGE_BYTES;

function setup(t) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  }
  const tunnelServer = createProxyTunnelServer();
  const clientsStore = createProxyClientsStore();
  const deps = { tunnelServer, clientsStore };
  const app = Fastify();
  app.get("/health", async (req, reply) => handleApiProxyClientsHealthGet(req, reply, deps));
  app.post("/choose", async (req, reply) => handleApiProxyClientsChoosePost(req, reply, deps));
  t.after(() => app.close());
  return {
    tunnelServer,
    lines,
    /** The lines of the stores that begin so. */
    linesOf: (start) => lines.filter((line) => line.startsWith(start)),
    /** A new tunnel of this proxy; every message on the way has arrived. */
    async connect(proxy = new TunnelProxy()) {
      const socket = tunnelSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": proxy.id, "x-proxy-base-url": "http://192.168.1.5:3000" } },
        { ...deps, serverToken: "", publicHost: HOST });
      proxy.joins(socket);
      await settled();
      return socket;
    },
    chosen: async (body = {}) => (await app.inject({ method: "POST", url: "/choose", payload: body })).json().chosen?.id ?? null,
    listed: async () => (await app.inject({ method: "GET", url: "/health" })).json().clients.map(({ id }) => id)
  };
}

/** A proxy with a key, and the proof it answers a challenge with. */
function keyedProxy() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const proxy = new TunnelProxy({ id: `k1-${createHash("sha256").update(raw).digest("hex")}` });
  const proves = (socket) => {
    const [challenge] = eventsOf(socket.sent, "identity.challenge");
    const text = `torrent-tv proxy tunnel v1\n${challenge.data.nonce}\n${HOST}`;
    socket.receive(eventFrom(proxy.source, "identity.proof", {
      publicKey: raw.toString("base64url"), signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
    }, { causationid: challenge.id }));
  };
  return { proxy, proves };
}

test("the state a proxy wrote before it connected is on the server after its registration", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxy = new TunnelProxy();
  const state = stateOf({ encodeSpeedX: null, takesBodyBytes: 7, takesValues: 8, holds: [{ infoHash: FILM, progress: 0.5, bytes: 1, wholeFiles: [0] }] });
  proxy.write({ state });
  await connect(proxy);
  assert.deepEqual(tunnelServer.stateOf("proxy-1"), { ...state, rttMs: null });
});

test("each change of a proxy's state is on the server", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxy = new TunnelProxy();
  await connect(proxy);
  assert.equal(tunnelServer.stateOf("proxy-1"), null, "a proxy that has written nothing has no state");
  for (const cpuLoad of [0.1, 0.9]) {
    proxy.write({ state: stateOf({ cpuLoad }) });
    await settled();
    assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, cpuLoad);
  }
});

test("a proxy with a key gets nothing of a store before its proof, and its state is on the server after it", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const { proxy, proves } = keyedProxy();
  proxy.write({ state: stateOf() });
  const socket = await connect(proxy);
  assert.deepEqual(socket.sent.map(({ type }) => type), ["courses.webauth.identity.challenge"]);
  proves(socket);
  await settled();
  assert.deepEqual(tunnelServer.stateOf(proxy.id)?.metrics, stateOf().metrics);
  assert.deepEqual(proxy.first, { leaving: false });
});

test("the pair of a proxy ends with its last tunnel, with one line", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const proxy = new TunnelProxy({ id: "proxy-with-a-long-id" });
  const state = stateOf({ holds: Array.from({ length: 20 }, () => ({ infoHash: FILM, progress: 1, bytes: 1 })) });
  proxy.write({ state });
  const older = await connect(proxy);
  const newer = await connect(proxy);
  older.ends(1000, "replaced");
  await settled();
  assert.deepEqual(linesOf("[sync] store dropped"), []);
  assert.ok(tunnelServer.stateOf(proxy.id));
  newer.ends();
  await settled();
  const dropped = linesOf("[sync] store dropped");
  assert.equal(dropped.length, 1, dropped.join("\n"));
  assert.match(dropped[0], /^\[sync\] store dropped proxy=proxy-wi bytes=[1-9]\d*$/);
  // The replica is counted too, with what the proxy said.
  assert.ok(Number(dropped[0].split("bytes=")[1]) > JSON.stringify(state).length, dropped[0]);
  assert.equal(tunnelServer.stateOf(proxy.id), null);
});

test("a proxy is connected and can be chosen while the older of its two tunnels closes and after it has closed", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, chosen } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateOf() });
  const older = await connect(proxy);
  await connect(proxy);
  assert.deepEqual(older.closes, [{ code: 1000, reason: "replaced" }]);
  assert.equal(older.readyState, 2);
  assert.deepEqual([tunnelServer.isConnected("proxy-1"), await chosen()], [true, "proxy-1"]);
  older.ends(1000, "replaced");
  assert.deepEqual([tunnelServer.isConnected("proxy-1"), await chosen()], [true, "proxy-1"]);
  assert.deepEqual(tunnelServer.stateOf("proxy-1")?.metrics, stateOf().metrics);
});

test("a proxy whose only open tunnel closed is not connected while an older one is still closing", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const proxy = new TunnelProxy();
  const older = await connect(proxy);
  (await connect(proxy)).ends();
  assert.equal(tunnelServer.isConnected("proxy-1"), false);
  older.ends(1000, "replaced");
  await settled();
  assert.equal(linesOf("[sync] store dropped").length, 1);
});

test("a proxy that restarted is known by its new store", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const gone = new TunnelProxy();
  gone.write({ state: stateOf({ cpuLoad: 0.9 }) });
  await connect(gone);
  const restarted = new TunnelProxy();
  restarted.write({ state: stateOf({ cpuLoad: 0.1 }) });
  await connect(restarted);
  assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, 0.1);
  assert.equal(linesOf("[sync] replaced type=proxy.sync").length, 1);
});

for (const [name, forge, line] of [
  ["a fact its store does not have", (proxy) => proxy.forges("state", stateOf(), 1, { as: "strange" }), "fact=strange reason=foreign"],
  ["a state that is no object", (proxy) => proxy.forges("state", stateOf(), 7), "fact=state reason=schema"],
  ["a state with a field it does not have", (proxy) => proxy.forges("state", stateOf(), { ...stateOf(), more: 1 }), "fact=state reason=schema"],
  ["a metric that is a text", (proxy) => proxy.forges("state", stateOf(), { metrics: { cpuLoad: "0.5" }, holds: [] }), "fact=state reason=schema"],
  ["a film named by an object", (proxy) => proxy.forges("state", stateOf(), { ...stateOf(), holds: [{ infoHash: {}, progress: 1, bytes: 1 }] }), "fact=state reason=schema"]
]) {
  test(`a proxy that writes ${name} loses its replica and its tunnel, and another proxy keeps both`, { ...BOUND }, async (t) => {
    const { tunnelServer, connect, linesOf } = setup(t);
    const proxy = new TunnelProxy();
    const other = new TunnelProxy({ id: "proxy-2" });
    other.write({ state: stateOf() });
    const socket = await connect(proxy);
    const otherSocket = await connect(other);
    forge(proxy);
    await settled();
    assert.deepEqual(linesOf("[sync] refused"), [`[sync] refused type=proxy.sync source=/proxies/proxy-1 ${line}`]);
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "bad store" }]);
    assert.equal(tunnelServer.stateOf("proxy-1"), null);
    assert.equal(tunnelServer.isConnected("proxy-1"), false);
    assert.deepEqual([otherSocket.closes, tunnelServer.stateOf("proxy-2")?.metrics], [[], stateOf().metrics]);
  });
}

test("what a proxy had sent behind a bad fact has no effect", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const proxy = new TunnelProxy();
  const socket = await connect(proxy);
  socket.receiveText(proxy.foreignChange());
  proxy.write({ state: stateOf() });
  await settled();
  assert.equal(linesOf("[sync] refused").length, 1);
  assert.equal(tunnelServer.stateOf("proxy-1"), null);
});

test("ten thousand foreign facts sent without waiting leave no replica, one line and a closed tunnel", { ...FLOOD_BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateOf() });
  const socket = await connect(proxy);
  assert.ok(tunnelServer.stateOf("proxy-1"), "the server had its state");
  for (let sent = 0; sent < 10_000; sent += 1) socket.receiveText(proxy.foreignChange(`foreign-${sent}`));
  await settled();
  assert.equal(tunnelServer.stateOf("proxy-1"), null);
  assert.deepEqual(linesOf("[sync] refused"), ["[sync] refused type=proxy.sync source=/proxies/proxy-1 fact=foreign-0 reason=foreign"]);
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "bad store" }]);
});

/** A state whose JSON text has exactly the largest size: films, and whole files that fill the rest. */
function largestState() {
  const holds = [];
  const film = () => ({ infoHash: String(holds.length).padStart(40, "0"), progress: 1, bytes: 1, wholeFiles: [] });
  const size = () => JSON.stringify({ ...stateOf(), holds }).length;
  while (size() < LARGEST_STATE - 200) holds.push(film());
  const { wholeFiles } = holds[0];
  wholeFiles.push(0);
  while (size() <= LARGEST_STATE - 2) wholeFiles.push(0);
  if (size() < LARGEST_STATE) wholeFiles[0] = 10;
  assert.equal(size(), LARGEST_STATE);
  return { ...stateOf(), holds };
}

test("a proxy whose state has 65 536 bytes is connected, listed and known by it", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const proxy = new TunnelProxy();
  const state = largestState();
  proxy.write({ state });
  const socket = await connect(proxy);
  assert.deepEqual([socket.closes, tunnelServer.isConnected("proxy-1"), await listed()], [[], true, ["proxy-1"]]);
  assert.deepEqual(tunnelServer.stateOf("proxy-1")?.holds, state.holds);
});

test("a round trip is taken from the newest tunnel only", { ...BOUND }, async (t) => {
  t.mock.method(Date, "now", () => 1_000_000);
  const { tunnelServer, connect, linesOf } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateOf() });
  const echo = (ms) => eventFrom(proxySource("proxy-1"), "link.echo", { sentAt: 1_000_000 - ms }, { causationid: randomUUID() });
  const older = await connect(proxy);
  const newer = await connect(proxy);
  newer.receive(echo(40));
  older.receive(echo(900));
  assert.equal(tunnelServer.stateOf("proxy-1")?.rttMs, 40);
  assert.deepEqual(linesOf("[contract]"), []);
});

test("every proxy reads that the server leaves, that it stays, and that it leaves again", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxies = [new TunnelProxy(), new TunnelProxy({ id: "proxy-2" })];
  for (const proxy of proxies) await connect(proxy);
  for (const step of ["leave", "stay", "leave"]) {
    assert.equal(typeof tunnelServer[step], "function", `the tunnel server has no ${step}()`);
    tunnelServer[step]();
    await settled();
  }
  assert.deepEqual(proxies.map((proxy) => proxy.valuesOf("leaving")), [[false, true, false, true], [false, true, false, true]]);
});

test("a proxy that is proven while the server leaves reads it in the first content of the store", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const { proxy, proves } = keyedProxy();
  const socket = await connect(proxy);
  assert.equal(typeof tunnelServer.leave, "function", "the tunnel server has no leave()");
  tunnelServer.leave();
  proves(socket);
  await settled();
  assert.deepEqual(proxy.first, { leaving: true });
});

test("the second tunnel of a proxy that is proven while the server leaves reads it too", { ...BOUND }, async (t) => {
  const { tunnelServer, connect } = setup(t);
  const { proxy, proves } = keyedProxy();
  proves(await connect(proxy));
  await settled();
  const second = await connect(proxy);
  assert.equal(typeof tunnelServer.leave, "function", "the tunnel server has no leave()");
  tunnelServer.leave();
  proves(second);
  await settled();
  assert.deepEqual(proxy.valuesOf("leaving"), [false, true]);
  assert.equal(tunnelServer.isConnected(proxy.id), true);
});

test("a proxy that registers anew before the server has written the offers keeps its new stores", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, linesOf } = setup(t);
  const socket = await connect();
  tunnelServer.offersChanged("proxy-1");
  socket.ends();
  const next = new TunnelProxy();
  next.write({ state: stateOf() });
  await connect(next);
  assert.deepEqual(tunnelServer.stateOf("proxy-1")?.metrics, stateOf().metrics);
  assert.equal(linesOf("[sync] store dropped").length, 1);
});

// A client that does not read.

const notReading = (queued) => new RegExp(`^\\[tunnel\\] Proxy "?proxy-1"?: not reading, queued=${queued} limit=${MAX_QUEUED}$`);

for (const [what, send] of [
  ["a change of a store", (tunnelServer) => { tunnelServer.leave(); }],
  ["the probe of a ping", (_tunnelServer, socket) => { socket.receive(eventFrom(proxySource("proxy-1"), "link.ping", {})); }]
]) {
  test(`a tunnel with more than the bound queued gets no ${what.replace(/^(a|the) /, "")}, and is ended with one line`, { ...BOUND }, async (t) => {
    const { tunnelServer, connect, linesOf } = setup(t);
    const socket = await connect();
    socket.bufferedAmount = MAX_QUEUED;
    const before = socket.sent.length;
    send(tunnelServer, socket);
    await settled();
    assert.equal(socket.sent.length, before + 1, "at the bound it still sends");
    assert.equal(socket.terminations, 0);

    socket.bufferedAmount = MAX_QUEUED + 1;
    tunnelServer.stay();
    send(tunnelServer, socket);
    await settled();
    assert.equal(socket.sent.length, before + 1, "above the bound it sends nothing");
    assert.deepEqual([socket.terminations, socket.closes], [1, []]);
    const lines = linesOf("[tunnel] Proxy").filter((line) => line.includes("not reading"));
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.match(lines[0], notReading(MAX_QUEUED + 1));
    assert.equal(tunnelServer.isConnected("proxy-1"), false);
    assert.equal(linesOf("[sync] store dropped").length, 1);
  });
}

test("a proxy whose client does not read is ended while its queue is within the bound and one message", { timeout: 30_000 }, async (t) => {
  const { tunnelServer, linesOf } = setup(t);
  // The offers of 32 pages: one message of some 120 000 bytes at each change.
  const offers = new Map(Array.from({ length: 32 }, () => offerTo("proxy-1", { description: { type: "offer", sdp: "x".repeat(3_500) } }))
    .map((offer) => [offer.id, offer]));
  tunnelServer.setPageStores({ offersFor: () => offers, offered() {}, full() {}, answered() {}, proxyChanged() {}, count: () => ({ sockets: 0, offers: 0 }) });
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  await once(server, "listening");
  const accepted = once(server, "connection");
  const proxy = new TunnelProxy();
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => { client.terminate(); });
  client.on("error", () => {});
  proxy.uses(client);
  const [socket] = await accepted;
  tunnelServer.registerConnection("proxy-1", socket);
  await until(() => Object.keys(proxy.facts.offers ?? {}).length === offers.size, "the offers at the proxy");

  client.pause();
  const [first] = offers.values();
  for (let change = 1; change <= 500 && socket.readyState === WebSocket.OPEN; change += 1) {
    offers.set(first.id, { ...first, candidates: [{ candidate: `candidate:${change}`, sdpMid: "0" }] });
    tunnelServer.offersChanged("proxy-1");
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
    assert.ok(socket.bufferedAmount <= MAX_QUEUED + MAX_MESSAGE_BYTES, `the queue has ${socket.bufferedAmount} bytes`);
  }
  await until(() => !tunnelServer.isConnected("proxy-1"), "the end of the tunnel");
  const lines = linesOf("[tunnel] Proxy").filter((line) => line.includes("not reading"));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], notReading("[1-9]\\d*"));
});

// One tunnel has one store of the proxy.

test("a proxy.sync with another subject than the first of its tunnel closes it before the replica", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, lines, linesOf } = setup(t);
  const proxy = new TunnelProxy();
  proxy.write({ state: stateOf({ cpuLoad: 0.1 }) });
  const socket = await connect(proxy);
  t.after(() => { socket.ends(); });
  const { receiveText } = socket;
  let last = null;
  socket.receiveText = (text) => {
    if (JSON.parse(text).type.endsWith(".proxy.sync")) last = JSON.parse(text);
    receiveText(text);
  };
  proxy.write({ state: stateOf({ cpuLoad: 0.9 }) });
  await settled();
  assert.equal(tunnelServer.stateOf("proxy-1")?.metrics.cpuLoad, 0.9, "a further event of the same store is taken");
  assert.deepEqual(socket.closes, []);

  const subject = randomUUID();
  // The proxy answers nothing more: it would answer for its own store, and each answer would replace the replica again.
  socket.removeAllListeners("sent");
  socket.receive({ ...last, subject });
  await settled();
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "another store" }]);
  assert.deepEqual(linesOf("[sync] replaced"), []);
  assert.deepEqual(lines.filter((line) => line.includes(subject)), [], "a line holds the refused subject");

  // Its stores end with that event, not with the close, which has not arrived.
  assert.equal(socket.readyState, 2);
  proxy.write({ state: stateOf({ cpuLoad: 0.5 }) });
  await settled();
  assert.equal(tunnelServer.stateOf("proxy-1"), null, "what comes on that tunnel after it is not taken");
  assert.equal(linesOf("[sync] store dropped").length, 1);
});

// A close with bytes still queued.

/** Two proxies with a tunnel each, `left` bytes queued on the second when the server closes both in the same way. */
const QUEUED_AT_A_CLOSE = [["proxy-1", 0], ["proxy-2", 1]];

/** A `proxy.sync` with another subject than the tunnel's first one, which the proxy sends from now on. */
async function sendsAnotherStore(socket, proxy) {
  const { receiveText } = socket;
  let last = null;
  socket.receiveText = (text) => {
    if (JSON.parse(text).type.endsWith(".proxy.sync")) last = JSON.parse(text);
    receiveText(text);
  };
  proxy.write({ state: stateOf({ cpuLoad: 0.9 }) });
  await settled();
  socket.removeAllListeners("sent");
  socket.receive({ ...last, subject: randomUUID() });
}

for (const [what, code, reason, act] of [
  ["replaced", 1000, "replaced", ({ connect, proxy }) => connect(proxy)],
  ["closed for a bad fact", 1008, "bad store", ({ proxy }) => { proxy.forges("state", stateOf({ cpuLoad: 0.5 }), 7); }],
  ["closed for another store", 1008, "another store", ({ socket, proxy }) => sendsAnotherStore(socket, proxy)],
  ["closed with all the others", 1012, "server restart", ({ tunnelServer, proxy }) => {
    if (proxy.id === "proxy-1") tunnelServer.closeAll(1012, "server restart");
  }]
]) {
  test(`a tunnel that is ${what} with a byte queued is terminated, and one with none is closed with ${code}`, { ...BOUND }, async (t) => {
    const { tunnelServer, connect, linesOf } = setup(t);
    const tunnels = [];
    for (const [id, queued] of QUEUED_AT_A_CLOSE) {
      const proxy = new TunnelProxy({ id });
      proxy.write({ state: stateOf() });
      const socket = await connect(proxy);
      socket.bufferedAmount = queued;
      tunnels.push({ tunnelServer, connect, proxy, socket, queued });
    }
    // `closeAll` closes both at once, so the queues are set before the first act.
    for (const tunnel of tunnels) await act(tunnel);
    await settled();

    for (const { proxy, socket, queued } of tunnels) {
      assert.deepEqual([socket.terminations, socket.closes], queued ? [1, []] : [0, [{ code, reason }]], `with ${queued} bytes queued`);
      socket.ends(code, reason);
      await settled();
      const isReplaced = what === "replaced";
      assert.equal(tunnelServer.isConnected(proxy.id), isReplaced);
      assert.equal(tunnelServer.stateOf(proxy.id) !== null, isReplaced);
    }
    assert.equal(linesOf("[sync] store dropped").length, what === "replaced" ? 0 : 2);
    assert.deepEqual(linesOf("[tunnel] Proxy").filter((line) => line.includes("not reading")), []);
  });
}

test("a replaced tunnel whose client does not read is gone from the server at once", { timeout: 30_000 }, async (t) => {
  const { tunnelServer, linesOf } = setup(t);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  await once(server, "listening");
  const accepted = once(server, "connection");
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => { client.terminate(); });
  client.on("error", () => {});
  await once(client, "open");
  const [socket] = await accepted;
  tunnelServer.registerConnection("proxy-1", socket);

  client.pause();
  // Each ping is answered with a probe: they fill the queue to half of its bound, far above what a close frame adds.
  const ping = Buffer.from(JSON.stringify(eventFrom(proxySource("proxy-1"), "link.ping", {})));
  for (let sent = 1; socket.bufferedAmount <= MAX_QUEUED / 2; sent += 1) {
    assert.ok(sent <= 200_000, "the client takes all that is sent");
    socket.emit("message", ping, false);
    if (sent % 100 === 0) await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.equal(socket.readyState, WebSocket.OPEN);
  tunnelServer.registerConnection("proxy-1", tunnelSocket());
  // Far below the 30 s that `close` of `ws` waits for a close frame of the client.
  if (server.clients.has(socket)) await once(socket, "close", { signal: AbortSignal.timeout(5_000) });
  assert.equal(server.clients.has(socket), false);
  assert.equal(tunnelServer.isConnected("proxy-1"), true);
  assert.deepEqual(linesOf("[tunnel] Proxy").filter((line) => line.includes("not reading")), []);
});
