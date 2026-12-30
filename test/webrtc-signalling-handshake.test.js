/**
 * @file The page's signalling as the media peer and the control peer of one `WebRtcProxy` use it (torrent-tv/meta#574, stage 5;
 * `signalling-stores`): each with an offer and a socket of its own. The peers and the sockets are fakes, the stores are the
 * contract's. No network and no torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { CONNECT_TIMEOUT_MS } from "../public/domain/connect-deadline.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { candidateOf, pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 10_000 };
const PUBLIC = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const PRIVATE = "candidate:2 1 udp 1 192.168.1.20 4001 typ host";
const LINK_LOCAL_V6 = "candidate:3 1 udp 1 fe80::1 4002 typ host";
const OFFER_SDP = "v=0\r\na=sctp-init:abc123\r\nm=application\r\na=sctp-port:5000\r\n";
const MEDIA = 0, CONTROL = 1;
const BACKOFF_MS = 2_000;
/** The bytes of JSON text an offer may have (`bounds.js` of the contract). */
const LARGEST_OFFER = 4_000;

/** A `WebRtcProxy` that connects over fakes. `server.isThere`: whether the next socket is accepted. */
async function connecting(t, { allowPrivate = true, localPort = null, server = { isThere: true } } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const peers = [], sockets = [], lines = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    bufferedAmount = 0;
    constructor(label) { super(); this.label = label; }
    send() {}
    open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
    close() { this.readyState = "closed"; }
  }
  class Peer extends EventTarget {
    channels = [];
    candidates = [];
    remotes = [];
    connectionState = "new";
    iceGatheringState = "new";
    isClosed = false;
    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: OFFER_SDP }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remotes.push(description); }
    async addIceCandidate({ candidate, sdpMid }) { this.candidates.push({ candidate, sdpMid }); }
    async getStats() { return new Map(); }
    close() { this.connectionState = "closed"; this.isClosed = true; }
    /** The browser finds these candidates. */
    finds(...candidates) {
      this.iceGatheringState = "gathering";
      for (const candidate of candidates) {
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: { candidate, sdpMid: "0", sdpMLineIndex: 0 } }));
      }
    }
    /** The browser has found all. */
    foundAll() {
      this.iceGatheringState = "complete";
      this.dispatchEvent(new Event("icegatheringstatechange"));
      this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
    }
    connects() {
      this.connectionState = "connected";
      this.dispatchEvent(new Event("connectionstatechange"));
      this.channels[0].open();
    }
  }
  t.mock.method(console, "debug", (...parts) => { lines.push(parts.join(" ")); });
  const sessionsNamed = [];
  const globals = { RTCPeerConnection: Peer, WebSocket: pageSocketClass(sockets, { accepts: () => server.isThere }),
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis,
    __ttvClientLogger: { setSignalSession: (id) => { sessionsNamed.push(id); } } };
  const before = new Map(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const proxy = new WebRtcProxy("fake-proxy", localPort, allowPrivate);
  t.after(() => {
    proxy.close();
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const outcome = { state: "waiting" };
  proxy.connect().then(() => { outcome.state = "connected"; }, (error) => { Object.assign(outcome, { state: "failed", error }); });
  await settled();
  return { proxy, peers, sockets, lines, outcome, server, sessionsNamed,
    pass: async (ms) => {
      t.mock.timers.tick(ms);
      await settled();
    } };
}

/** The media peer has its answer, so that the control peer has made its offer. */
async function withControl(t, options) {
  const state = await connecting(t, options);
  assertOffered(state, MEDIA);
  state.sockets[MEDIA].answers("media-answer");
  await settled();
  assertOffered(state, CONTROL);
  return state;
}

function assertOffered({ sockets }, which) {
  assert.ok(sockets[which]?.offer, `the server has the offer of socket ${which + 1}`);
}

const texts = (candidates) => candidates.map(({ candidate }) => candidate);

test("the media peer offers over a socket of its own as soon as the page connects", { ...BOUND }, async (t) => {
  const { sockets, peers } = await connecting(t);
  assert.deepEqual(sockets.map(({ url }) => url), ["wss://test.invalid/ws/browser-signal"]);
  assert.equal(peers.length, 1);
  assertOffered({ sockets }, MEDIA);
  const { proxyId, role } = sockets[MEDIA].offer;
  assert.deepEqual({ proxyId, role }, { proxyId: "fake-proxy", role: "media" });
});

test("the control peer offers over a socket of its own once the media peer has its answer", { ...BOUND }, async (t) => {
  const state = await connecting(t);
  assertOffered(state, MEDIA);
  assert.deepEqual([state.peers.length, state.sockets.length], [1, 1]);
  state.sockets[MEDIA].answers("media-answer");
  await settled();
  assert.deepEqual([state.peers.length, state.sockets.length], [2, 2]);
  assertOffered(state, CONTROL);
  const { proxyId, role, id } = state.sockets[CONTROL].offer;
  assert.deepEqual({ proxyId, role }, { proxyId: "fake-proxy", role: "control" });
  assert.notEqual(id, state.sockets[MEDIA].offer.id);
  assert.deepEqual(state.peers[MEDIA].remotes, [{ type: "answer", sdp: "media-answer" }]);
});

for (const [name, which] of [["media", MEDIA], ["control", CONTROL]]) {
  test(`the ${name} offer drops a=sctp-init from what the server gets and keeps it locally`, { ...BOUND }, async (t) => {
    const { sockets, peers } = await withControl(t);
    const { sdp } = sockets[which].offer.description;
    assert.ok(sdp.includes("a=sctp-port:5000"));
    assert.equal(sdp.includes("sctp-init"), false);
    assert.ok(peers[which].local.sdp.includes("a=sctp-init:abc123"));
  });

  test(`the ${name} peer's local candidates stand in its offer, in order, and in no other`, { ...BOUND }, async (t) => {
    const { sockets, peers } = await withControl(t);
    peers[which].finds(PRIVATE);
    await settled();
    assert.deepEqual(sockets[which].offer.candidates, [candidateOf(PRIVATE)]);
    peers[which].finds(PUBLIC);
    await settled();
    assert.deepEqual(sockets[which].offer.candidates, [candidateOf(PRIVATE), candidateOf(PUBLIC)]);
    assert.deepEqual(sockets[1 - which].offer.candidates, []);
  });

  test(`the ${name} peer applies its answer and then the candidates of that answer`, { ...BOUND }, async (t) => {
    const { sockets, peers } = await withControl(t);
    sockets[which].answers(`${name}-answer`, [candidateOf(PUBLIC), candidateOf(PRIVATE, "1")]);
    await settled();
    assert.deepEqual(peers[which].remotes, [{ type: "answer", sdp: `${name}-answer` }]);
    assert.deepEqual(peers[which].candidates, [candidateOf(PUBLIC), candidateOf(PRIVATE, "1")]);
    assert.deepEqual(peers[1 - which].candidates, []);
  });

  test(`a ${name} attempt by public addresses only applies no local candidate`, { ...BOUND }, async (t) => {
    const { sockets, peers } = await withControl(t, { allowPrivate: false });
    sockets[which].answers(`${name}-answer`, [PRIVATE, PUBLIC].map((candidate) => candidateOf(candidate)));
    await settled();
    sockets[which].answers(`${name}-answer`, [PRIVATE, PUBLIC, LINK_LOCAL_V6].map((candidate) => candidateOf(candidate)));
    await settled();
    assert.deepEqual(texts(peers[which].candidates), [PUBLIC]);
  });
}

test("an attempt by public addresses only still keeps the proxy's address for the permission probe", { ...BOUND }, async (t) => {
  const { sockets, proxy } = await connecting(t, { allowPrivate: false, localPort: 9090 });
  assert.equal(proxy.lanProbeUrl, null);
  assertOffered({ sockets }, MEDIA);
  sockets[MEDIA].answers("media-answer", [candidateOf(PRIVATE)]);
  await settled();
  assert.equal(proxy.lanProbeUrl, "http://192.168.1.20:9090/healthz");
});

/** A candidate of 200 characters. */
const longCandidate = (type, port) => `candidate:${port} 1 udp 1 203.0.113.7 ${port} typ ${type} `.padEnd(200, "x");

test("an offer has at most 4 000 bytes: the newest candidates of the type host are left out first, with one line at the end of the gathering",
  { ...BOUND }, async (t) => {
    const { sockets, peers, lines } = await connecting(t);
    assertOffered({ sockets }, MEDIA);
    const hosts = Array.from({ length: 12 }, (_, at) => longCandidate("host", 4_000 + at));
    const others = Array.from({ length: 12 }, (_, at) => longCandidate("srflx", 5_000 + at));
    peers[MEDIA].finds(...hosts, ...others);
    await settled();
    const kept = texts(sockets[MEDIA].offer.candidates);
    const size = Buffer.byteLength(JSON.stringify(sockets[MEDIA].offer));
    const one = Buffer.byteLength(JSON.stringify(candidateOf(hosts[0]))) + 1;
    assert.ok(size <= LARGEST_OFFER && size > LARGEST_OFFER - one, `${size} bytes`);
    const keptHosts = kept.filter((candidate) => hosts.includes(candidate));
    assert.deepEqual(kept.filter((candidate) => others.includes(candidate)), others, "every other candidate stays");
    assert.deepEqual(keptHosts, hosts.slice(0, keptHosts.length), "the oldest of the type host stay");
    const said = () => lines.filter((line) => line.includes("candidates left out"));
    assert.deepEqual(said(), [], "nothing is said before the gathering has ended");
    // One that the store refuses takes no place, so it counts for nothing in the line.
    peers[MEDIA].finds(PUBLIC.padEnd(513, "x"));
    await settled();
    peers[MEDIA].foundAll();
    await settled();
    assert.deepEqual(said(), [`[signal] candidates left out host=${hosts.length - keptHosts.length} other=0`]);
  });

test("a gathering whose candidates all fit makes no line", { ...BOUND }, async (t) => {
  const { sockets, peers, lines } = await connecting(t);
  peers[MEDIA].finds(PRIVATE, PUBLIC);
  peers[MEDIA].foundAll();
  await settled();
  assert.equal(sockets[MEDIA].offer?.candidates.length, 2);
  assert.deepEqual(lines.filter((line) => line.includes("candidates left out")), []);
});

test("a candidate the store refuses is left out, and the offer stands and goes on", { ...BOUND }, async (t) => {
  const { sockets, peers, outcome } = await connecting(t);
  const refused = PUBLIC.padEnd(513, "x");
  peers[MEDIA].finds(PRIVATE, refused);
  await settled();
  assert.deepEqual(sockets[MEDIA].offer?.candidates, [candidateOf(PRIVATE)]);
  peers[MEDIA].finds(PUBLIC);
  await settled();
  assert.deepEqual(sockets[MEDIA].offer.candidates, [candidateOf(PRIVATE), candidateOf(PUBLIC)]);
  assert.equal(outcome.state, "waiting");
});

test("each offer is taken back when the channel of its own peer opens, and both sockets stay open", { ...BOUND }, async (t) => {
  const { sockets, peers, outcome } = await withControl(t);
  sockets[CONTROL].answers("control-answer");
  await settled();
  peers[MEDIA].connects();
  await settled();
  assert.deepEqual(sockets.map(({ isTakenBack }) => isTakenBack), [true, false]);
  peers[MEDIA].finds(PUBLIC);
  peers[CONTROL].connects();
  await settled();
  assert.deepEqual(sockets.map(({ isTakenBack }) => isTakenBack), [true, true], "a candidate found later makes no offer again");
  assert.deepEqual(sockets.map(({ readyState }) => readyState), [1, 1]);
  assert.equal(outcome.state, "connected");
});

test("the page's log names the connection by the id of the media offer", { ...BOUND }, async (t) => {
  const { proxy, sockets, sessionsNamed, lines } = await withControl(t);
  assert.equal(proxy.signalSessionId, sockets[MEDIA].offer.id);
  assert.equal(sessionsNamed.at(-1), sockets[MEDIA].offer.id);
  assert.ok(lines.includes(`[ice] signalling session ${sockets[MEDIA].offer.id}`), lines.join("\n"));
});

test("the page's log names the control connection by the id of its offer, also in the counters of its transport", { ...BOUND }, async (t) => {
  const samples = [];
  t.mock.method(globalThis, "setInterval", (act) => { samples.push(act); return 0; });
  const { sockets, peers, lines } = await withControl(t);
  const { id } = sockets[CONTROL].offer;
  sockets[CONTROL].answers("control-answer");
  await settled();
  for (const peer of peers) peer.connects();
  await settled();
  for (const sample of samples) sample();
  await settled();
  for (const start of [`[ice-control] offer=${id}`, `[ice-control] ${id} state=connected`, `[dc-control-transport] offer=${id} `]) {
    assert.ok(lines.some((line) => line.startsWith(start)), `${start}\n${lines.join("\n")}`);
  }
});

test("the control connection's signalling writes its lines too: what its offer left out and that its socket closed", { ...BOUND }, async (t) => {
  const { sockets, peers, lines } = await withControl(t);
  peers[CONTROL].finds(...Array.from({ length: 24 }, (_, at) => longCandidate("host", 4_000 + at)));
  await settled();
  peers[CONTROL].foundAll();
  sockets[CONTROL].drops(1006);
  await settled();
  const said = lines.filter((line) => line.startsWith("[signal]"));
  assert.equal(said.length, 2, said.join("\n"));
  assert.match(said[0], /^\[signal\] candidates left out host=\d+ other=0$/);
  assert.equal(said[1], `[signal] socket closed code=1006; another in ${BACKOFF_MS} ms`);
});

test("a page whose sockets the server closes with 1012 before each answer connects in the same attempt with the same peers", { ...BOUND }, async (t) => {
  const { sockets, peers, outcome } = await connecting(t);
  assertOffered({ sockets }, MEDIA);
  sockets[0].drops(1012, "server restart");
  await settled();
  assertOffered({ sockets }, 1);
  sockets[1].answers("media-answer");
  await settled();
  assertOffered({ sockets }, 2);
  sockets[2].drops(1012, "server restart");
  await settled();
  assertOffered({ sockets }, 3);
  assert.equal(sockets[3].offer.id, sockets[2].offers[0].id);
  sockets[3].answers("control-answer");
  await settled();
  for (const peer of peers) peer.connects();
  await settled();
  assert.equal(outcome.state, "connected", String(outcome.error));
  assert.equal(peers.length, 2);
});

test("an attempt no server accepts ends as one that timed out", { ...BOUND }, async (t) => {
  const { sockets, outcome, pass } = await connecting(t, { server: { isThere: false } });
  let passed = 0;
  for (; passed + BACKOFF_MS < CONNECT_TIMEOUT_MS; passed += BACKOFF_MS) await pass(BACKOFF_MS);
  assert.equal(outcome.state, "waiting", String(outcome.error));
  const { length } = sockets;
  assert.ok(length > 1, "the page asked again");
  await pass(CONNECT_TIMEOUT_MS - passed);
  assert.equal(outcome.state, "failed");
  assert.match(outcome.error.message, /timed out/);
  await pass(CONNECT_TIMEOUT_MS);
  assert.ok(sockets.length <= length + 1, "no socket is opened after the attempt");
});

for (const [name, which] of [["media", MEDIA], ["control", CONTROL]]) {
  test(`a proxy that is full for the ${name} connection ends the attempt with that error and closes every peer`, { ...BOUND }, async (t) => {
    const state = which === MEDIA ? await connecting(t) : await withControl(t);
    assertOffered(state, which);
    state.sockets[which].drops(1013, "proxy full");
    await settled();
    assert.equal(state.outcome.state, "failed");
    assert.equal(state.outcome.error.code, "PROXY_FULL");
    assert.equal(state.outcome.error.message, "The proxy has no place for another connection.");
    state.proxy.close();
    assert.ok(state.peers.every(({ isClosed }) => isClosed));
  });
}

for (const [name, which] of [["media", MEDIA], ["control", CONTROL]]) {
  test(`a server that is full for the ${name} connection ends the attempt with that error and closes every peer`, { ...BOUND }, async (t) => {
    const state = which === MEDIA ? await connecting(t) : await withControl(t);
    assertOffered(state, which);
    state.sockets[which].drops(1013, "server full");
    await settled();
    assert.equal(state.outcome.state, "failed");
    const { code, message, canRetry } = state.outcome.error;
    assert.deepEqual({ code, message, canRetry }, { code: "SERVER_FULL", message: "The server is full, try again.", canRetry: true });
    state.proxy.close();
    assert.ok(state.peers.every(({ isClosed }) => isClosed));
  });
}
