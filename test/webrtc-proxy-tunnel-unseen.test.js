/**
 * @file `WebRtcProxy.reportTunnelUnseen()` tells the proxy, in one message on
 * its open control channel, that the server does not list it
 * (torrent-tv/meta#541). The message is one-way: nothing is awaited, no
 * request is created, and a closed channel or a failing send is not an error.
 * The peer, the signalling sockets and the data channels are fakes.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { bodyFrame, eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";

const BOUND = { timeout: 5_000 };
const PROXY = proxySource("fake-proxy");
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A `WebRtcProxy` over a fake peer, fake signalling sockets and fake channels. */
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
    receiveFrame(flags, requestId, payload) {
      this.dispatchEvent(new MessageEvent("message", { data: bodyFrame(flags, requestId, payload) }));
    }
    answer(requestId) {
      this.receive(eventFrom(PROXY, "http.response", { status: 200, headers: {} }, { causationid: requestId }));
      this.receiveFrame(1, requestId, "ok");
    }
    get requests() { return eventsOf(this.sent, "http.request"); }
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

/** A connection with a media channel and an independent control channel, both open. */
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
  const media = state.peers[0].channels.find((channel) => channel.label === "proxy");
  media.open();
  const control = state.peers[1].channels[0];
  const connectionId = state.sockets[1].sent.find((message) => message.type === "offer" && message.connectionId).connectionId;
  state.sockets[1].receive({ type: "answer", sdp: "control-answer", connectionId });
  await flush();
  control.open();
  await ready;
  return { ...state, media, control };
}

test("the hint is exactly one link.tunnel-unseen event on the open control channel, and nothing is awaited", BOUND, async (t) => {
  const { proxy, media, control } = await connect(t);
  const mediaBefore = media.sent.length;
  const controlBefore = control.sent.length;
  const result = proxy.reportTunnelUnseen();
  assert.equal(result, undefined);
  const [hint, ...more] = control.sent.slice(controlBefore);
  assert.equal(hint?.type, "courses.webauth.link.tunnel-unseen");
  assert.deepEqual(hint.data, {});
  assert.deepEqual(more, []);
  assert.equal(media.sent.length, mediaBefore);
});

test("the hint arms no timer", BOUND, async (t) => {
  const { proxy } = await connect(t);
  const calls = [];
  for (const name of ["setTimeout", "setInterval"]) {
    const original = globalThis[name];
    t.mock.method(globalThis, name, (...args) => { calls.push(name); return original(...args); });
  }
  proxy.reportTunnelUnseen();
  assert.deepEqual(calls, []);
});

test("a request in flight on the control channel still completes after the hint", BOUND, async (t) => {
  const { proxy, control } = await connect(t);
  const forecast = proxy.fetch("/api/viewers/viewer/forecast");
  forecast.catch(() => {});
  await flush();
  const [request] = control.requests;
  assert.ok(request);
  proxy.reportTunnelUnseen();
  assert.deepEqual(control.requests, [request], "the hint is not a request");
  control.answer(request.id);
  assert.equal(await (await forecast).text(), "ok");
});

test("a closed control channel gets no hint and the call does not throw", BOUND, async (t) => {
  const { proxy, media, control, debugLines } = await connect(t);
  control.close();
  const mediaBefore = media.sent.length;
  const controlBefore = control.sent.length;
  const linesBefore = debugLines.length;
  assert.doesNotThrow(() => proxy.reportTunnelUnseen());
  assert.equal(control.sent.length, controlBefore);
  assert.equal(debugLines.length, linesBefore, "a closed channel is not a failure to report");
  assert.equal(media.sent.length, mediaBefore);
});

test("a connection that never opened gets no hint and the call does not throw", BOUND, (t) => {
  const { proxy, sockets } = setup(t);
  assert.doesNotThrow(() => proxy.reportTunnelUnseen());
  assert.deepEqual(sockets.flatMap((socket) => socket.sent), []);
});

test("a send that throws is caught and debug-logged, and the call does not throw", BOUND, async (t) => {
  const { proxy, media, control, debugLines } = await connect(t);
  control.send = () => { throw new Error("send refused"); };
  const mediaBefore = media.sent.length;
  assert.doesNotThrow(() => proxy.reportTunnelUnseen());
  assert.ok(debugLines.some((line) => line.includes("send refused")), "the failure is debug-logged");
  assert.equal(media.sent.length, mediaBefore);
});
