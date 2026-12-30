import test from "node:test";
import assert from "node:assert/strict";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

/** A server that never answers and a peer that connects to nothing. */
function fakeSignalling(t) {
  const names = ["WebSocket", "RTCPeerConnection", "location"];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const sockets = [];
  const peers = [];
  class Peer extends EventTarget {
    connectionState = "new";
    iceConnectionState = "new";
    iceGatheringState = "new";
    signalingState = "stable";
    localDescription = null;
    closed = 0;
    constructor() { super(); peers.push(this); }
    createDataChannel(label) {
      return Object.assign(new EventTarget(), { label, readyState: "connecting", bufferedAmount: 0, send() {}, close() {} });
    }
    async createOffer() { return { type: "offer", sdp: "offer" }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async getStats() { return new Map(); }
    close() { this.closed += 1; }
  }
  const values = [pageSocketClass(sockets), Peer, { protocol: "https:", host: "test.invalid" }];
  for (const [index, name] of names.entries()) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[index] });
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return { sockets, peers };
}

test("closing an unfinished connection rejects it even without a socket close event", async t => {
  const { sockets, peers } = fakeSignalling(t);
  const controller = new AbortController();
  const proxy = new WebRtcProxy("fake");
  const pending = proxy.connect(undefined, { signal: controller.signal });
  proxy.close();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(sockets[0].closes.length, 1);
  assert.ok(peers.every(({ closed }) => closed === 1));
  controller.abort();
  assert.equal(sockets[0].closes.length, 1, "The cancellation listener must have been removed.");
});

test("cancelling connection preparation closes fake signalling and rejects immediately", async t => {
  const { sockets, peers } = fakeSignalling(t);
  const controller = new AbortController();
  const proxy = new WebRtcProxy("fake");
  const pending = proxy.connect(undefined, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(sockets[0].closes.length, 1);
  assert.ok(peers.every(({ closed }) => closed === 1));
});

test("cancelling a connection whose offer the server has closes its peer and opens no other socket", async t => {
  const { sockets, peers } = fakeSignalling(t);
  const controller = new AbortController();
  const proxy = new WebRtcProxy("fake");
  const pending = proxy.connect(undefined, { signal: controller.signal });
  const refused = assert.rejects(pending, { name: "AbortError" });
  await settled();
  const { offer } = sockets[0];
  controller.abort();
  await refused;
  await settled();
  assert.equal(offer?.proxyId, "fake");
  assert.deepEqual([sockets.length, sockets[0].closes.length, sockets[0].readyState], [1, 1, 3]);
  assert.deepEqual(peers.map(({ closed }) => closed), [1]);
});

test("a full server ends the connection before its owner does, and a cancellation after that changes nothing", async t => {
  const { sockets, peers } = fakeSignalling(t);
  const controller = new AbortController();
  const proxy = new WebRtcProxy("fake");
  const pending = proxy.connect(undefined, { signal: controller.signal });
  const refused = assert.rejects(pending, { code: "SERVER_FULL" });
  await settled();
  sockets[0].drops(1013, "server full");
  await refused;
  proxy.close();
  controller.abort();
  await settled();
  assert.deepEqual([sockets.length, peers.map(({ closed }) => closed)], [1, [1]]);
});

test("already cancelled preparation creates no signalling socket", async t => {
  const { sockets, peers } = fakeSignalling(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(new WebRtcProxy("fake").connect(undefined, { signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual([sockets.length, peers.length], [0, 0]);
});
