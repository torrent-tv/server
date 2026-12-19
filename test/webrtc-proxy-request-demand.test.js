import test from "node:test";
import assert from "node:assert/strict";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { waitTrace } from "../public/domain/wait-trace.js";

const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const debugLines = [];
  t.mock.method(console, "debug", (...values) => debugLines.push(values.join(" ")));
  const peers = [];
  const sockets = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    sent = [];
    bufferedAmount = 0;
    constructor(label) { super(); this.label = label; }
    send(raw) {
      if (this.readyState !== "open") throw new Error("Fake channel is closed");
      this.sent.push(typeof raw === "string" ? JSON.parse(raw) : raw);
    }
    open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.dispatchEvent(new Event("close"));
    }
    receiveBinary(flags, requestId, payload) {
      const id = new TextEncoder().encode(requestId);
      const frame = new Uint8Array(2 + id.length + payload.length);
      frame[0] = flags;
      frame[1] = id.length;
      frame.set(id, 2);
      frame.set(payload, 2 + id.length);
      this.dispatchEvent(new MessageEvent("message", { data: frame.buffer }));
    }
    answer(requestId) {
      this.receive({ type: "response-start", requestId, status: 200 });
      this.receive({ type: "response-chunk", requestId, data: btoa("ok"), done: true });
    }
  }
  class Peer extends EventTarget {
    channels = [];
    candidates = [];
    connectionState = "new";
    iceConnectionState = "new";
    closed = 0;
    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: "a=sctp-init:test\r\nother\r\n" }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remote = description; }
    async addIceCandidate(candidate) { this.candidates.push(candidate); }
    async getStats() { return new Map(); }
    close() {
      if (this.closed) return;
      this.closed++;
      this.connectionState = "closed";
      for (const channel of this.channels) channel.close();
      this.dispatchEvent(new Event("connectionstatechange"));
    }
    connected() { this.connectionState = "connected"; this.dispatchEvent(new Event("connectionstatechange")); }
  }
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { super(); sockets.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  const globals = { RTCPeerConnection: Peer, WebSocket: Socket,
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previousGlobals = {};
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals[key] = globalThis[key];
    globalThis[key] = value;
  }
  const proxy = new WebRtcProxy("fake-proxy");
  t.after(() => {
    proxy.close();
    for (const [key, value] of Object.entries(previousGlobals)) globalThis[key] = value;
  });
  return { proxy, peers, sockets, debugLines };
}

async function connect(t) {
  const state = setup(t);
  const ready = state.proxy.connect();
  state.sockets[0].receive({ type: "session", sessionId: "session" });
  await flush();
  state.sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await flush();
  state.sockets[1].receive({ type: "session", sessionId: "control-session" });
  await flush();
  state.peers[0].connected();
  const media = state.peers[0].channels.find(channel => channel.label === "proxy");
  media.open();
  const control = state.peers[1].channels[0];
  const connectionId = state.sockets[1].sent.find(message => message.type === "offer" && message.connectionId).connectionId;
  state.sockets[1].receive({ type: "candidate", connectionId, candidate: "candidate:test 1 udp 1 203.0.113.1 1000 typ host", mid: "0" });
  await flush();
  assert.deepEqual(state.peers[1].candidates, [], "control candidates wait for their own answer");
  state.sockets[1].receive({ type: "answer", sdp: "control-answer", connectionId });
  await flush();
  assert.equal(state.peers[1].remote.sdp, "control-answer");
  assert.equal(state.peers[1].candidates.length, 1);
  assert.deepEqual(state.peers[0].candidates, [], "control candidates never reach the media peer");
  control.open();
  await ready;
  return { ...state, media, control };
}


const newDemand = () => ({ bytes: 0, link: null });

test("a media request's demand handle follows the bytes of each delivered JSON chunk", async t => {
  const { proxy, media } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/transcode/rd-json/seg0.m4s", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  const { requestId } = media.sent.at(-1);
  assert.equal(demand.bytes, 0);
  media.receive({ type: "response-start", requestId, status: 200 });
  media.receive({ type: "response-chunk", requestId, data: btoa("abcd") });
  assert.equal(demand.bytes, 4);
  media.receive({ type: "response-chunk", requestId, data: btoa("ef"), done: true });
  assert.equal(demand.bytes, 6);
  await request;
});

test("a media request's demand handle follows the bytes of each delivered binary frame", async t => {
  const { proxy, media } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/transcode/rd-binary/seg1.m4s", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  const { requestId } = media.sent.at(-1);
  media.receive({ type: "response-start", requestId, status: 200 });
  media.receiveBinary(0, requestId, new Uint8Array(1_000));
  assert.equal(demand.bytes, 1_000);
  media.receiveBinary(1, requestId, new Uint8Array(24));
  assert.equal(demand.bytes, 1_024);
  await request;
});

test("a segment request is on the media link", async t => {
  const { proxy, media } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/transcode/rd-link/seg2.m4s", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  assert.equal(demand.link, "media");
  media.answer(media.sent.at(-1).requestId);
  await request;
});

test("a progress request is on the control link", async t => {
  const { proxy, control } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/api/transcode-sessions/rd-session/progress", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  assert.equal(demand.link, "control");
  control.answer(control.sent.at(-1).requestId);
  await request;
});

test("a request body large enough for the media association puts its demand on the media link", async t => {
  const { proxy, media } = await connect(t);
  const demand = newDemand();
  const abort = new AbortController();
  const request = proxy.fetch("/api/sources", { method: "POST", body: "x".repeat(140_000), signal: abort.signal, demand });
  const refused = assert.rejects(request, { name: "AbortError" });
  refused.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  assert.equal(demand.link, "media");
  assert.ok(media.sent.some(message => message.type === "request-start"));
  abort.abort();
  await refused;
});

test("an aborted media request sends request-cancel and closes once as cancelled with the bytes so far", async t => {
  const { proxy, media } = await connect(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const abort = new AbortController();
  const path = "/transcode/rd-abort/seg3.m4s";
  const request = transport.fetch(path, { signal: abort.signal });
  const refused = assert.rejects(request, { name: "AbortError" });
  refused.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  const { requestId } = media.sent.at(-1);
  media.receive({ type: "response-start", requestId, status: 200 });
  media.receive({ type: "response-chunk", requestId, data: btoa("abc") });
  assert.equal(transport.requestDemandSnapshot(performance.now()).open.find(entry => entry.path === path).receivedBytes, 3);
  abort.abort();
  await refused;
  assert.ok(media.sent.some(message => message.type === "request-cancel" && message.requestId === requestId));
  media.receive({ type: "response-chunk", requestId, data: btoa("late"), done: true });
  await flush();
  const { open, closed } = transport.requestDemandSnapshot(performance.now());
  assert.deepEqual(open.filter(entry => entry.path === path), []);
  const entries = closed.filter(entry => entry.path === path);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].outcome, "cancelled");
  assert.equal(entries[0].receivedBytes, 3);
  assert.equal(entries[0].link, "media");
});

for (const [name, path] of [["a segment", "/transcode/rd-closed/seg5.m4s"], ["a progress request", "/api/transcode-sessions/rd-closed/progress"]]) {
  test(`${name} refused because the data channel is closed is closed with its link, not null`, async t => {
    const { proxy, media, control } = await connect(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    media.close();
    control.close();
    await flush();
    assert.equal(proxy.isOpen, false);
    await assert.rejects(transport.fetch(path), Error);
    const entry = transport.requestDemandSnapshot(performance.now()).closed.find(item => item.path === path);
    assert.ok(entry, "the refused request is in closed");
    assert.equal(entry.link, path.startsWith("/transcode/") ? "media" : "control");
  });
}

test("a request refused because the data channel is closed is closed with outcome failed", async t => {
  const { proxy, media, control } = await connect(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  media.close();
  control.close();
  await flush();
  const path = "/transcode/rd-failed/seg6.m4s";
  await assert.rejects(transport.fetch(path), Error);
  assert.equal(transport.requestDemandSnapshot(performance.now()).closed.find(item => item.path === path).outcome, "failed");
});

test("with waitTrace enabled a client-logs request is on the control link and writes no demand trace line", { todo: "S-AC-1" }, async t => {
  const { proxy, control, debugLines } = await connect(t);
  const saved = { ...waitTrace };
  t.after(() => Object.assign(waitTrace, saved));
  Object.assign(waitTrace, { enabled: true, emit: () => {} });
  const transport = ProxyTransport.fromWebRtc(proxy);
  const request = transport.fetch("/api/client-logs", { method: "POST", body: "[]" });
  request.catch(() => {});
  await flush();
  const sent = control.sent.at(-1);
  assert.equal(sent.path, "/api/client-logs");
  control.answer(sent.requestId);
  await request;
  const entry = transport.requestDemandSnapshot(performance.now()).closed.find(item => item.path === "/api/client-logs");
  assert.ok(entry, "the client-logs request is in the ledger");
  assert.equal(entry.link, "control");
  assert.deepEqual(debugLines.filter(line => line.includes("[demand]") && line.includes("client-logs")), []);
});
