import test from "node:test";
import assert from "node:assert/strict";
import { validateActualTrace } from "@torrent-tv/contract/actual-trace.js";
import { reconstructDeliveryCut } from "@torrent-tv/contract/delivery-trace-replay.js";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { appendService } from "../public/domain/append-service.js";
import { fragmentService } from "../public/domain/fragment-service.js";
import { createHlsDeliveryObserver } from "../public/domain/hls-delivery-observer.js";
import { reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { createViewingStore } from "../public/domain/viewing-store.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { VIEWER_ID } from "../public/domain/viewer-id.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { fragment } from "./fixtures/mp4-fragment.js";
import { bodyFrame, eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { candidateOf, pageSocketClass } from "./fixtures/page-socket.js";
import { problemAnswer } from "./fixtures/problems.js";
import { settled } from "./fixtures/turns.js";
import { delivery, globals, openViewing, witnessed } from "./fixtures/delivery-observation.js";
import { Network, ProxyProcess } from "./fixtures/viewing-network.js";

const PROXY = proxySource("fake-proxy");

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
    receiveFrame(flags, requestId, payload) {
      this.dispatchEvent(new MessageEvent("message", { data: bodyFrame(flags, requestId, payload) }));
    }
    respond(requestId) {
      this.receive(eventFrom(PROXY, "http.response", { status: 200, headers: {} }, { causationid: requestId }));
    }
    answer(requestId) {
      this.respond(requestId);
      this.receiveFrame(1, requestId, "ok");
    }
    get requests() { return eventsOf(this.sent, "http.request"); }
    get lastRequest() {
      const request = this.requests.at(-1);
      assert.ok(request, `no http.request was sent on ${this.label}`);
      return request;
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
  const globals = { RTCPeerConnection: Peer, WebSocket: pageSocketClass(sockets),
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previousGlobals = {};
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals[key] = globalThis[key];
    globalThis[key] = value;
  }
  const proxy = new WebRtcProxy("fake-proxy");
  const connections = [proxy];
  t.after(() => {
    for (const connection of connections.toReversed()) connection.close();
    for (const [key, value] of Object.entries(previousGlobals)) globalThis[key] = value;
  });
  return { proxy, peers, sockets, debugLines, connections };
}

async function connect(t, state = setup(t), proxy = state.proxy) {
  const socketAt = state.sockets.length;
  const peerAt = state.peers.length;
  const ready = proxy.connect();
  await settled();
  state.sockets[socketAt].answers("media-answer");
  await settled();
  state.peers[peerAt].connected();
  const media = state.peers[peerAt].channels.find(channel => channel.label === "proxy");
  media.open();
  const control = state.peers[peerAt + 1].channels[0];
  assert.deepEqual(state.peers[peerAt + 1].candidates, [], "control candidates wait for their own answer");
  state.sockets[socketAt + 1].answers("control-answer", [candidateOf("candidate:test 1 udp 1 203.0.113.1 1000 typ host")]);
  await settled();
  assert.equal(state.peers[peerAt + 1].remote.sdp, "control-answer");
  assert.equal(state.peers[peerAt + 1].candidates.length, 1);
  assert.deepEqual(state.peers[peerAt].candidates, [], "control candidates never reach the media peer");
  control.open();
  await ready;
  return { ...state, proxy, media, control };
}


const newDemand = () => ({ bytes: 0, link: null });

test("a media request's demand handle follows the bytes of each delivered binary frame", async t => {
  const { proxy, media } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/transcode/rd-binary/seg1.m4s", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  const requestId = media.lastRequest.id;
  assert.equal(demand.bytes, 0);
  media.respond(requestId);
  media.receiveFrame(0, requestId, new Uint8Array(1_000));
  assert.equal(demand.bytes, 1_000);
  media.receiveFrame(1, requestId, new Uint8Array(24));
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
  media.answer(media.lastRequest.id);
  await request;
});

test("a progress request is on the control link", async t => {
  const { proxy, control } = await connect(t);
  const demand = newDemand();
  const request = proxy.fetch("/api/transcode-sessions/rd-session/progress", { demand });
  request.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  assert.equal(demand.link, "control");
  control.answer(control.lastRequest.id);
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
  assert.equal(media.requests.length, 1);
  abort.abort();
  await refused;
});

test("an aborted media request sends http.cancel and closes once as cancelled with the bytes so far", async t => {
  const { proxy, media } = await connect(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const abort = new AbortController();
  const path = "/transcode/rd-abort/seg3.m4s";
  const request = transport.fetch(path, { signal: abort.signal });
  const refused = assert.rejects(request, { name: "AbortError" });
  refused.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  await flush();
  const requestId = media.lastRequest.id;
  media.respond(requestId);
  media.receiveFrame(0, requestId, "abc");
  assert.equal(transport.requestDemandSnapshot(performance.now()).open.find(entry => entry.path === path).receivedBytes, 3);
  abort.abort();
  await refused;
  assert.deepEqual(eventsOf(media.sent, "http.cancel").map(cancel => cancel.causationid), [requestId]);
  media.receiveFrame(1, requestId, "late");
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

test("with waitTrace enabled a client-logs request is on the control link and writes no demand trace line", async t => {
  const { proxy, control, debugLines } = await connect(t);
  const saved = { ...waitTrace };
  t.after(() => Object.assign(waitTrace, saved));
  Object.assign(waitTrace, { enabled: true, emit: () => {} });
  const transport = ProxyTransport.fromWebRtc(proxy);
  const request = transport.fetch("/api/client-logs", { method: "POST", body: "[]" });
  request.catch(() => {});
  await flush();
  const sent = control.lastRequest;
  assert.equal(sent.data.path, "/api/client-logs");
  control.answer(sent.id);
  await request;
  const entry = transport.requestDemandSnapshot(performance.now()).closed.find(item => item.path === "/api/client-logs");
  assert.ok(entry, "the client-logs request is in the ledger");
  assert.equal(entry.link, "control");
  assert.deepEqual(debugLines.filter(line => line.includes("[demand]") && line.includes("client-logs")), []);
});

test("partial and post-cancel media receipt do not become the replacement's usable bytes", { timeout: 4_000 }, async t => {
  const { proxy, media, control } = await connect(t);
  const trace = delivery(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
  const paths = { audio: "/transcode/fixture/segment.m4s", progress: "/api/transcode-sessions/fixture/progress" };
  const fragment = { sn: 0, type: "audio", cc: 2, level: 0 };
  const context = { url: transport.url(paths.audio), responseType: "arraybuffer", frag: fragment };
  const bytes = Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
  const callbacks = [];
  const loader = new Loader();
  const newReply = Promise.withResolvers();
  void newReply.promise.catch(() => {});
  await loader.load(context, {}, { onSuccess: () => callbacks.push("old"), onError: () => callbacks.push("error-old") });
  const oldWire = media.lastRequest.id;

  trace.at(20);
  const progress = transport.fetch(paths.progress);
  void progress.catch(() => {});
  await flush();
  const controlWire = control.lastRequest.id;
  trace.at(30);
  const oldHeader = eventFrom(PROXY, "http.response", { status: 200, headers: { "x-fixture": "hé🎬" } }, { causationid: oldWire });
  const headerBytes = Buffer.byteLength(JSON.stringify(oldHeader));
  assert.ok(headerBytes > JSON.stringify(oldHeader).length, "text encoding, not JavaScript length, determines application bytes");
  media.receive(oldHeader);
  const firstFrame = bodyFrame(0, oldWire, bytes.slice(0, 3));
  media.receiveFrame(0, oldWire, bytes.slice(0, 3));
  assert.equal(transport.requestDemandSnapshot(30).open.find(e => e.path.startsWith(paths.audio)).receivedBytes, 3);
  const halfway = trace.records.slice();
  trace.at(40);
  loader.abort();
  assert.deepEqual(eventsOf(media.sent, "http.cancel").map(e => e.causationid), [oldWire]);
  assert.equal(transport.requestDemandSnapshot(40).closed.find(e => e.path.startsWith(paths.audio)).receivedBytes, 3);

  trace.at(50);
  await loader.load(context, {}, { onSuccess: value => { callbacks.push("current"); newReply.resolve(value); }, onError: newReply.reject });
  const newWire = media.lastRequest.id;
  assert.notEqual(newWire, oldWire);
  media.receiveFrame(1, oldWire, bytes.slice(3));
  assert.deepEqual(callbacks, []);
  trace.at(60);
  control.answer(controlWire);
  assert.equal(await (await progress).text(), "ok");
  trace.at(70);
  media.respond(newWire);
  media.receiveFrame(1, newWire, bytes);
  assert.deepEqual(new Uint8Array((await newReply.promise).data), bytes);
  assert.deepEqual(callbacks, ["current"]);

  const counters = trace.tape("delivery-counter");
  assert.ok(halfway.some(e => e.event === "delivery-counter" && e.layer === "body-received" && e.wire === oldWire && e.bytes === 3),
    "actual receipt is visible before final marker or HLS validation");
  assert.ok(!halfway.some(e => e.event === "delivery-counter" && e.layer === "body-accepted" && e.wire === oldWire));
  assert.ok(halfway.some(e => e.event === "delivery-counter" && e.layer === "application-received" && e.wire === oldWire &&
    e.bytes === headerBytes + firstFrame.byteLength), "application receipt measures exact UTF-8 header and complete native frame");
  const late = witnessed(counters, e => e.layer === "body-received" && e.wire === oldWire && e.bytes === 8 && e.reason === "post-cancel",
    "the late native receive is accounted for on its exact cancelled wire");
  const accepted = witnessed(counters, e => e.layer === "body-accepted" && e.wire === newWire && e.bytes === 8,
    "only the current complete, validated response becomes usable");
  assert.equal(late.association, accepted.association);
  assert.equal(late.lane, accepted.lane);
  assert.notEqual(late.request, accepted.request);
  assert.ok(!counters.some(e => e.layer === "body-accepted" && e.wire === oldWire));
  const controlReceives = counters.filter(e => e.wire === controlWire && e.direction === "down" && e.layer === "body-received");
  assert.ok(controlReceives.some(e => e.bytes === 2 && e.association !== accepted.association),
    "the actual control peer is distinct from the media association");
});

test("a complete retryable audio error body closes the attempt without validated media", { timeout: 4_000 }, async t => {
  const { proxy, media } = await connect(t);
  const trace = delivery(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
  const failed = Promise.withResolvers();
  await new Loader().load({ url: transport.url("/transcode/fixture/segment.m4s"), responseType: "arraybuffer",
    frag: { sn: 0, type: "audio", cc: 2, level: 0 } }, {},
  { onSuccess: () => failed.reject(new Error("retryable error reached the success callback")), onError: (_err, _context, response) => failed.resolve(response) });
  const { id: wire } = media.lastRequest;
  const { headers, body: answer } = problemAnswer(503, null, { canRetry: true });
  trace.at(30);
  media.receive(eventFrom(PROXY, "http.response", { status: 503, headers }, { causationid: wire }));
  media.receiveFrame(1, wire, answer);
  assert.equal((await failed.promise).canRetry, true);
  const counters = trace.tape("delivery-counter");
  assert.ok(counters.some(e => e.wire === wire && e.layer === "body-received" && e.bytes === answer.length),
    "the real retryable error response still occupies the channel");
  assert.ok(!counters.some(e => e.wire === wire && e.layer === "body-accepted"));
  assert.ok(trace.edges("HlsCancel").some(e => e.status === 503 && e.reason === "retryable-response"),
    "HLS retry evidence names a failed physical response, not a successful body");
});


const nativeMedia = (transport, path) => ({ url: transport.url(path), responseType: "arraybuffer",
  frag: { sn: 0, type: "audio", cc: 2, level: 0 } });
const OK_MEDIA = Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
const requestCounter = (e, wire, layer) => e.wire === wire && e.layer === layer;
const WIRE_BOUND = { timeout: 4_000 };

async function loadFromPeer(loader, context, scope) {
  const complete = Promise.withResolvers();
  await loader.load(context, {}, {
    onSuccess: value => complete.resolve({ success: value }),
    onError: (_error, _context, response) => complete.resolve({ refused: response })
  }, scope);
  return complete;
}

test("a real wire identifier does not attribute a sibling channel's frames or headerless media as useful",
  WIRE_BOUND, async t => {
    const { proxy, media, control } = await connect(t);
    const trace = delivery(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
    const context = nativeMedia(transport, "/transcode/fixture/segment.m4s");
    const unmatched = await loadFromPeer(new Loader(), context);
    const { id: unmatchedWire } = media.lastRequest;
    trace.at(20);
    control.respond(unmatchedWire);
    control.receiveFrame(1, unmatchedWire, OK_MEDIA);
    await flush();
    const wrongChannel = trace.records.slice();
    media.respond(unmatchedWire);
    media.receiveFrame(1, unmatchedWire, OK_MEDIA);
    await unmatched.promise;

    trace.at(30);
    const headerless = await loadFromPeer(new Loader(), context);
    const { id: headerlessWire } = media.lastRequest;
    media.receiveFrame(1, headerlessWire, OK_MEDIA);
    assert.deepEqual(new Uint8Array((await headerless.promise).success.data), OK_MEDIA,
      "the established loader callback can validate a complete body even without a peer-attributed header");

    trace.at(40);
    const known = await loadFromPeer(new Loader(), context);
    const { id: knownWire } = media.lastRequest;
    media.respond(knownWire);
    media.receiveFrame(1, knownWire, OK_MEDIA);
    assert.deepEqual(new Uint8Array((await known.promise).success.data), OK_MEDIA);

    const receipts = trace.tape("delivery-counter");
    assert.ok(!wrongChannel.some(e => e.event === "delivery-counter" && e.direction === "down" && e.wire === unmatchedWire),
      "a sibling channel holding the live ID must not contribute any attributed receipt, including FINAL");
    assert.ok(receipts.some(e => requestCounter(e, headerlessWire, "body-received") && e.bytes === OK_MEDIA.byteLength),
      "the correct lane still records the bytes it physically received");
    assert.ok(!receipts.some(e => requestCounter(e, headerlessWire, "body-accepted")),
      "without an attributed native header there is no accepted native transfer");
    assert.ok(receipts.some(e => requestCounter(e, knownWire, "body-accepted") && e.bytes === OK_MEDIA.byteLength),
      "the matched header, lane, final and valid body do permit typed native acceptance");
  });

test("native receipt of malformed HTTP 200 media remains visible but never credits accepted bytes",
  WIRE_BOUND, async t => {
    const { proxy, media } = await connect(t);
    const trace = delivery(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
    const pending = await loadFromPeer(new Loader(), nativeMedia(transport, "/transcode/fixture/segment.m4s"));
    const { id: wire } = media.lastRequest;
    const malformed = fragment({ runs: [{ flags: 0xf01, rows: [[3750, 16, 0, 0]], count: 100_000 }] }, Buffer.alloc(16));
    trace.at(25);
    media.respond(wire);
    media.receiveFrame(1, wire, malformed);
    const result = await pending.promise;
    assert.equal(result.success, undefined);
    assert.equal(result.refused.status, 200);
    assert.match(result.refused.reason, /trun states 100000 samples; its box holds 1/);
    const counters = trace.tape("delivery-counter");
    assert.ok(counters.some(e => requestCounter(e, wire, "body-received") && e.bytes === malformed.byteLength),
      "the malformed bytes were still carried on this wire");
    assert.ok(!counters.some(e => requestCounter(e, wire, "body-accepted")),
      "validation refusal cannot upgrade physical receipt to useful native bytes");
    assert.ok(!trace.edges("B7.a", "body-validated").some(e => e.wire === wire && e.outcome === "success"));
  });

test("an active delivery trace does not recursively observe its own native log upload",
  WIRE_BOUND, async t => {
    const { proxy, control } = await connect(t);
    const trace = delivery(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    trace.action("trace-test-open", 1, 10);
    const ordinary = transport.fetch("/api/transcode-sessions/fixture/progress");
    void ordinary.catch(() => {});
    await flush();
    const progress = control.lastRequest;
    control.answer(progress.id);
    assert.equal(await (await ordinary).text(), "ok");

    trace.at(20);
    const upload = transport.fetch("/api/client-logs", { method: "POST", body: "[]" });
    void upload.catch(() => {});
    await flush();
    const log = control.lastRequest;
    assert.equal(log.data.path, "/api/client-logs");
    assert.notEqual(log.id, progress.id);
    control.answer(log.id);
    assert.equal(await (await upload).text(), "ok");
    assert.ok(transport.requestDemandSnapshot(20).closed.some(e => e.path === "/api/client-logs" && e.link === "control"));
    assert.ok(trace.tape("delivery-counter").some(e => requestCounter(e, progress.id, "body-received") &&
      e.scope?.action === "trace-test-open"), "the same ordinary channel has a witnessed current trace scope");
    assert.ok(!trace.records.some(e => e.event.startsWith("delivery-") && e.wire === log.id && (e.scope || e.request !== undefined)));
    assert.ok(!new Headers(log.data.headers).has("x-ttv-actual-context"), "the log upload must not create a recursive trace locator");
  });

test("a valid native body under another seek locator cannot become scoped delivery for the current seek",
  { timeout: 4_000 }, async t => {
    const { proxy, media } = await connect(t);
    const trace = delivery(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const current = trace.action("active-action", 1, 10);
    const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
    const context = nativeMedia(transport, "/transcode/fixture/segment.m4s");
    const wrong = await loadFromPeer(new Loader(), context, { ...current, seekId: "wrong-wire-seek" });
    const foreign = media.lastRequest;
    const locatorOf = ({ data }) => JSON.parse(new Headers(data.headers).get("x-ttv-actual-context"));
    assert.equal(locatorOf(foreign).seekId, "wrong-wire-seek", "the native request really carries the independently varied locator");
    media.respond(foreign.id);
    media.receiveFrame(1, foreign.id, OK_MEDIA);
    assert.deepEqual(new Uint8Array((await wrong.promise).success.data), OK_MEDIA);

    trace.at(20);
    const right = await loadFromPeer(new Loader(), context, current);
    const matched = media.lastRequest;
    assert.equal(locatorOf(matched).seekId, current.seekId);
    media.respond(matched.id);
    media.receiveFrame(1, matched.id, OK_MEDIA);
    assert.deepEqual(new Uint8Array((await right.promise).success.data), OK_MEDIA);
    const counters = trace.tape("delivery-counter");
    assert.ok(counters.some(e => requestCounter(e, matched.id, "body-accepted") && e.scope.seekId === current.seekId),
      "the positive control binds actual accepted native bytes to the matched current scope");
    assert.ok(!counters.some(e => requestCounter(e, foreign.id, "body-accepted") && e.scope?.seekId === current.seekId),
      "a mismatching seek locator cannot serve the viewer scope even with an otherwise matching wire and valid media");
  });

test("a transport replacement retries the same logical item on the newly adopted seek and native association",
  { timeout: 4_000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const first = await connect(t);
    const secondProxy = new WebRtcProxy("fake-proxy");
    first.connections.push(secondProxy);
    const second = await connect(t, first, secondProxy);
    let store, generation = 1;
    const trace = delivery(t, { readViewer: () => ({ consumer: VIEWER_ID, seekId: store?.viewing.present?.id ?? null, generation }) });
    store = openViewing(t, trace.host, "fixture-source");
    await store.viewing.untilAnswered();
    const originalSeek = store.process.seek.id;
    const transport = ProxyTransport.fromWebRtc(first.proxy);
    const Loader = createWebRtcHlsLoader(transport, VIEWER_ID, store.viewing);
    const context = nativeMedia(transport, "/transcode/fixture/segment.m4s");
    const pending = await loadFromPeer(new Loader(), context);
    const oldWire = first.media.lastRequest.id;
    trace.at(20);
    first.media.respond(oldWire);
    first.media.receiveFrame(0, oldWire, OK_MEDIA.subarray(0, 3));
    generation++;
    const next = store.viewing.seek(6);
    await store.viewing.untilAnswered();
    assert.notEqual(next.id, originalSeek);
    assert.equal(store.process.seek.id, next.id);

    trace.at(30);
    transport.replaceWebRtcProxy(second.proxy);
    first.proxy.retire();
    await flush();
    const replacement = second.media.lastRequest;
    assert.equal(first.media.lastRequest.data.path, replacement.data.path, "the same HLS load is automatically retried, not reselected");
    assert.notEqual(oldWire, replacement.id);
    trace.at(40);
    first.media.receiveFrame(1, oldWire, OK_MEDIA.subarray(3));
    second.media.respond(replacement.id);
    second.media.receiveFrame(1, replacement.id, OK_MEDIA);
    assert.deepEqual(new Uint8Array((await pending.promise).success.data), OK_MEDIA);

    const edges = trace.edges("B7.a", "fragment").filter(e => e.phase === "dispatch");
    const left = witnessed(edges, e => e.scope.seekId === originalSeek && e.scope.generation === 1,
      "the original actual dispatch retains its adopted seek");
    const right = witnessed(edges, e => e.scope.seekId === next.id && e.scope.generation === 2,
      "automatic replacement dispatch cites the newly adopted seek");
    assert.equal(left.item, right.item, "the logical fragment is unchanged although the request and association changed");
    assert.notEqual(left.request, right.request);
    assert.notEqual(left.op, right.op);
    const counters = trace.tape("delivery-counter");
    const before = witnessed(counters, e => requestCounter(e, oldWire, "body-received") && e.bytes === 3,
      "the original connection really delivered a partial body");
    const result = witnessed(counters, e => requestCounter(e, replacement.id, "body-accepted") && e.request === right.request,
      "only the replacement's native response becomes useful");
    assert.notEqual(before.association, result.association);
    assert.ok(!counters.some(e => requestCounter(e, oldWire, "body-accepted")));
    const tail = witnessed(counters, e => requestCounter(e, oldWire, "body-received") &&
      e.mark === "terminal" && e.reason === "post-cancel" && e.at === 40,
      "retiring the old RTC transport must preserve its observed final physical body");
    assert.equal(tail.bytes, OK_MEDIA.byteLength);
    assert.deepEqual([tail.request, tail.association, tail.lane, tail.scope],
      [before.request, before.association, before.lane, before.scope]);
  });

test("a rebuilt control wire uses native channel identity even when its label is unchanged", { timeout: 1_500 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { proxy, control, peers, sockets, media } = await connect(t);
  const trace = delivery(t);
  trace.action("fixture-action", 1, 10);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const resource = "/api/transcode-sessions/fixture/progress";
  const abort = new AbortController();
  const first = transport.fetch(resource, { signal: abort.signal });
  void first.catch(() => {});
  await flush();
  const oldWire = control.lastRequest.id;
  abort.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.deepEqual(eventsOf(control.sent, "http.cancel").map(e => e.causationid), [oldWire]);
  const cutOld = witnessed(trace.edges("Drain", "transfer-cancelled"), e => e.wire === oldWire,
    "the prior control attempt's real abort has a retained observation");
  trace.at(20);
  const nextPeer = peers.length, nextSocket = sockets.length;
  control.close();
  assert.equal(media.readyState, "open", "independent rebuild did not replace the media transport");
  await settled();
  const peer = peers[nextPeer], socket = sockets[nextSocket];
  assert.ok(peer && socket, "actual independent control rebuild created a replacement endpoint");
  socket.answers("control-rebuilt-answer");
  await settled();
  const replacement = peer.channels[0];
  assert.notEqual(replacement, control);
  assert.equal(replacement.label, control.label);
  replacement.open();

  const prefix = trace.records.length;
  trace.at(30);
  replacement.respond(oldWire);
  await flush();
  assert.ok(!trace.records.slice(prefix).some(e => e.wire === oldWire && e.direction === "down"),
    "a rebuilt same-label channel cannot attribute a previous channel's response header");
  trace.at(40);
  replacement.receiveFrame(1, oldWire, "old");
  await flush();
  assert.ok(!trace.records.slice(prefix).some(e => e.wire === oldWire && e.direction === "down"),
    "a rebuilt same-label channel cannot attribute a previous channel's final body");

  const live = transport.fetch(resource);
  void live.catch(() => {});
  await flush();
  const liveWire = replacement.lastRequest.id;
  assert.notEqual(liveWire, oldWire);
  replacement.answer(liveWire);
  assert.equal(await (await live).text(), "ok");
  const current = witnessed(trace.tape("delivery-counter"),
    e => requestCounter(e, liveWire, "body-received") && e.mark === "terminal",
    "the same new channel has a positive, current receipt");
  assert.notEqual(current.association, cutOld.association);
  assert.notEqual(current.lane, cutOld.lane);
});

const REVIEW_TRANSPORT = { timeout: 4_000 };
const REVIEW_ISOLATION = { timeout: 4_000 };

test("review closure: only a native-admitted valid response produces an accepted cut",
  REVIEW_TRANSPORT, async t => {
    const trace = delivery(t, { installTimers: true });
    const { proxy, media, control } = await connect(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
    const context = nativeMedia(transport, "/transcode/review-admission/segment.m4s");
    const send = async (ms, headerLane) => {
      trace.at(ms);
      const pending = await loadFromPeer(new Loader(), context);
      const { id: wire } = media.lastRequest;
      headerLane?.respond(wire);
      media.receiveFrame(1, wire, OK_MEDIA);
      assert.deepEqual(new Uint8Array((await pending.promise).success.data), OK_MEDIA,
        "the native final delivered valid media to the ordinary callback");
      const validated = witnessed(trace.edges("B7.a", "body-validated"), e => e.wire === wire && e.outcome === "success",
        "the successful semantic body validation remains observable");
      assert.equal(trace.edges("Drain", "done-marker").filter(e => e.wire === wire).length, 1);
      return { wire, validated };
    };

    const headerless = await send(20);
    const wrongLane = await send(30, control);
    const matching = await send(40, media);
    const cuts = trace.tape("delivery-cut").filter(e => e.kind === "body-accepted");
    const counters = trace.tape("delivery-counter");
    const admission = trace.edges("Drain", "transfer-accepted");
    for (const { wire, validated } of [headerless, wrongLane, matching]) {
      const expected = wire === matching.wire ? 1 : 0;
      assert.equal(counters.filter(e => requestCounter(e, wire, "body-accepted")).length, expected);
      assert.equal(admission.filter(e => e.wire === wire).length, expected);
      assert.equal(cuts.filter(e => e.request === validated.request).length, expected,
        `the ${expected ? "matching" : "unattributed"} native header must decide the cut independently of valid bytes`);
    }
    assert.equal(counters.find(e => requestCounter(e, matching.wire, "body-accepted")).bytes, OK_MEDIA.byteLength);
  });

test("review closure: two non-final frames expose exact RTC receipts around cancellation without useful bytes",
  REVIEW_TRANSPORT, async t => {
    const trace = delivery(t, { installTimers: true });
    const { proxy, media, control } = await connect(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const path = "/transcode/review-partial/segment.m4s";
    const abort = new AbortController();
    const pending = assert.rejects(transport.fetch(path, { signal: abort.signal }), { name: "AbortError" });
    pending.catch(() => {});
    await flush();
    const { id: wire } = media.lastRequest;
    const dispatch = witnessed(trace.edges("Drain", "request-dispatch"), e => e.wire === wire,
      "the physical RTC request owns the locator and native lane");
    const header = eventFrom(PROXY, "http.response", { status: 200, headers: {} }, { causationid: wire });
    media.receive(header);
    trace.at(20);
    media.receiveFrame(0, wire, "abc");
    assert.equal(transport.requestDemandSnapshot(20).open.find(e => e.path === path).receivedBytes, 3);
    trace.at(30);
    abort.abort();
    await pending;
    trace.at(40);
    control.receiveFrame(0, wire, "wrong lane");
    media.receiveFrame(0, wire, "late");
    assert.deepEqual(eventsOf(media.sent, "http.cancel").map(event => event.causationid), [wire]);
    assert.equal(transport.requestDemandSnapshot(40).closed.find(e => e.path === path).receivedBytes, 3);
    assert.ok(!trace.edges("Drain", "done-marker").some(e => e.wire === wire));
    assert.ok(!trace.tape("delivery-counter").some(e => requestCounter(e, wire, "body-accepted")));
    assert.ok(!trace.tape("delivery-cut").some(e => e.kind === "body-accepted" && e.request === dispatch.request));

    const encodedHeader = Buffer.byteLength(JSON.stringify(header));
    const firstSize = bodyFrame(0, wire, "abc").byteLength;
    const lateSize = bodyFrame(0, wire, "late").byteLength;
    const receipts = trace.edges("Drain", "response-receive").filter(e => e.wire === wire && e.frameKind === "body");
    assert.deepEqual(receipts.map(e => [e.at, e.request, e.association, e.lane, e.sizeBytes, e.reason ?? null]), [
      [20, dispatch.request, dispatch.association, dispatch.lane, firstSize, null],
      [40, dispatch.request, dispatch.association, dispatch.lane, lateSize, "post-cancel"]
    ], "both ordinary frames are real lane-specific receipts; a sibling-lane frame is not");
    assert.equal(receipts[0].op, receipts[1].op);
    for (const receipt of receipts) assert.deepEqual(receipt.scope, dispatch.scope);
    const counts = trace.tape("delivery-counter");
    assert.ok(counts.some(e => requestCounter(e, wire, "application-received") && e.at === 20 && e.bytes === encodedHeader + firstSize));
    assert.ok(counts.some(e => requestCounter(e, wire, "application-received") && e.at === 40 &&
      e.bytes === encodedHeader + firstSize + lateSize && e.reason === "post-cancel"));
  });

test("review closure: ledger release and disposition retain exact identities of two same-path native requests",
  REVIEW_TRANSPORT, async t => {
    const trace = delivery(t, { installTimers: true });
    const { proxy, media } = await connect(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const path = "/transcode/review-ledger/segment.m4s";
    const abort = new AbortController();
    trace.at(20);
    const cancelled = assert.rejects(transport.fetch(path, { signal: abort.signal }), { name: "AbortError" });
    cancelled.catch(() => {});
    await flush();
    const first = media.lastRequest.id;
    trace.at(30);
    const completed = transport.fetch(path);
    completed.catch(() => {});
    await flush();
    const second = media.lastRequest.id;
    const before = transport.requestDemandSnapshot(30).open.filter(entry => entry.path === path);
    assert.equal(before.length, 2);
    assert.notEqual(first, second);

    trace.at(40);
    media.receive(eventFrom(PROXY, "http.response", { status: 503, headers: {} }, { causationid: second }));
    media.receiveFrame(1, second, "pending");
    assert.equal((await completed).status, 503, "an HTTP error response really completed the second transport request");
    trace.at(50);
    abort.abort();
    await cancelled;
    const after = transport.requestDemandSnapshot(50);
    assert.ok(!after.open.some(entry => entry.path === path));
    const ledger = after.closed.filter(entry => entry.path === path);
    assert.deepEqual(ledger.map(entry => entry.outcome).sort(), ["cancelled", "completed"]);
    assert.notEqual(ledger[0].id, ledger[1].id);

    const dispatch = wire => witnessed(trace.edges("Drain", "request-dispatch"), e => e.wire === wire,
      "the independent native dispatch has an exact opaque request");
    const check = (wire, releasedAt, endedAt, cancelled) => {
      const { request, scope } = dispatch(wire);
      const release = witnessed(trace.edges("Demand", "demand-release"), e => e.request === request && e.at === releasedAt,
        "the ledger actually released this exact request, not the other attempt or a generic snapshot");
      const end = witnessed(trace.edges("Demand"), e => e.request === request && e.at === endedAt &&
        (cancelled ? e.outcome === "cancelled" : e.outcome === "success" || e.outcome === "completed"),
      "the terminal ledger reading remains attached to its actual request");
      assert.deepEqual(release.scope, scope);
      assert.deepEqual(end.scope, scope);
      const entry = before.find(entry => entry.releasedAgeMs === 30 - releasedAt);
      assert.ok(entry);
      assert.equal(release.attempt, entry.attempt);
      assert.equal(end.attempt, entry.attempt);
    };
    check(first, 20, 50, true);
    check(second, 30, 40, false);
  });

test("review closure: a diagnostic dispatch throw cannot turn a native send into a rejected HTTP request",
  REVIEW_ISOLATION, async t => {
    const trace = delivery(t, { installTimers: true });
    const { proxy, control } = await connect(t);
    const transport = ProxyTransport.fromWebRtc(proxy);
    const nativeFailure = new Error("native send refused");
    const observerFailure = new Error("diagnostic sink refused");
    const seen = [];
    const fetch = async name => {
      const response = transport.fetch(`/api/review-isolation/${name}`, { method: "POST", body: "test body" });
      const result = response.then(value => value.text(), error => error);
      await flush();
      return { result };
    };

    waitTrace.enabled = false;
    const baseline = await fetch("disabled");
    control.answer(control.lastRequest.id);
    assert.equal(await baseline.result, "ok");
    const baselineFrames = control.sent.filter(value => value instanceof ArrayBuffer || ArrayBuffer.isView(value)).length;

    waitTrace.enabled = true;
    const observer = waitTrace.delivery;
    const write = observer.write.bind(observer);
    t.mock.method(observer, "write", (event, record) => {
      if (event === "delivery-edge" && record.row === "Drain" && record.kind === "request-dispatch") {
        seen.push(record.wire);
        throw observerFailure;
      }
      return write(event, record);
    });

    const sent = await fetch("observer-throws");
    const wire = control.lastRequest.id;
    control.answer(wire);
    t.mock.method(control, "send", () => { throw nativeFailure; });
    const refused = await fetch("native-throws");
    assert.equal(await refused.result, nativeFailure, "a real native send failure retains its original error");
    control.send.mock.restore();

    assert.deepEqual(seen, [wire], "the fault was injected only after the tested native request had sent");
    assert.equal(await sent.result, "ok", "observer failure cannot settle the real native response promise for the caller");
    assert.equal(control.sent.filter(value => value instanceof ArrayBuffer || ArrayBuffer.isView(value)).length, baselineFrames + 1,
      "the successful native path still sends its request body once");
    assert.equal(control.readyState, "open");
    assert.equal(trace.edges("Drain", "transfer-cancelled").length, 0);
  });

async function replicaReporter(t) {
  let viewing;
  const trace = delivery(t, { installTimers: true,
    readViewer: () => ({ consumer: VIEWER_ID, seekId: viewing?.present?.id ?? null, generation: 1 }) });
  const { host } = trace;
  const storeLogs = [];
  viewing = createViewingStore({ createReader, createWriter, log: line => storeLogs.push(line),
    createMaterialReplicas: () => ({ named() {}, receive() {}, disconnected() {}, use() {}, closeFile() {} }),
    now: Date.now, randomUUID: () => crypto.randomUUID(), setTimer: host.setTimeout, clearTimer: host.clearTimeout });
  const process = new ProxyProcess({ now: Date.now });
  process.probes = false;
  const network = new Network();
  network.arrive(process);
  globals(t, { window: globalThis, location: new URL("https://report.invalid"),
    WebSocket: network.WebSocket, RTCPeerConnection: network.RTCPeerConnection });
  const proxy = new WebRtcProxy("fake-proxy", null, true, { viewing });
  t.after(() => { stopNetReporter(); proxy.close(); process.viewing.close(); });
  viewing.openFile({ sourceKey: "review-source", fileIndex: 4, positionSeconds: 5, paused: false });
  await proxy.connect();
  await viewing.untilAnswered();
  trace.action();
  const transport = ProxyTransport.fromWebRtc(proxy);
  return { trace, viewing, proxy, transport, process, storeLogs, control: network.open("control").at(-1) };
}

const REPORT_STREAMS = { forwardLimitSeconds: 30,
  streams: { video: { state: "PARSED", sn: 0, releasedAgeMs: 1 }, audio: { state: "IDLE", sn: null, releasedAgeMs: null } } };

function startReplicaReporter({ viewing, transport }, getPositionSeconds, extra = {}) {
  startNetReporter({ viewing, transport, sessionId: "review-session", getPositionSeconds,
    getBufferedAheadSec: () => 0, getRequestStreams: () => REPORT_STREAMS, ...extra });
}

function reportWires(control) {
  return control.sent.filter(raw => typeof raw === "string").map(raw => JSON.parse(raw)).flatMap(event => {
    if (!event.type.endsWith("viewer.sync")) return [];
    const [, kind, payload] = event.data;
    const values = kind === 0 ? payload?.[0] : kind === 3 ? payload?.[1]?.[0] : null;
    const value = values?.report?.[0];
    return typeof value === "string" && value.startsWith("\uFFFD")
      ? [{ id: event.id, report: JSON.parse(value.slice(1)) }] : [];
  });
}

test("review closure: the real replica coalesces only the earlier unsent distinct captured report",
  REVIEW_ISOLATION, async t => {
    const rig = await replicaReporter(t);
    const { viewing, trace, process, control } = rig;
    let place = 5;
    startReplicaReporter(rig, () => place);
    await flush();
    await flush();
    const sent = reportWires(control);
    assert.equal(sent.length, 1, "the real control channel already sent the first capture");
    const first = sent[0];
    assert.equal(process.viewing.reports.length, 1, "the first real report was adopted before A and B");

    const before = trace.records.length;
    const captures = [];
    viewing.together(() => {
      trace.at(20);
      place = 7;
      reportNow();
      trace.at(30);
      place = 9;
      reportNow();
      captures.push(...trace.edges("C2", "report-capture").filter(e => e.at >= 20));
      assert.deepEqual(reportWires(control).map(e => e.id), [first.id], "the actual synchronizer has not flushed its outer store change");
    });
    await flush();
    await flush();
    const [firstWire, secondWire] = reportWires(control);
    assert.deepEqual(reportWires(control).map(e => e.report.positionSeconds), [5, 9],
      "native wire packets contain only the initial report and the last distinct captured report");
    assert.equal(secondWire.report.captureCompletedAtBrowser - firstWire.report.captureCompletedAtBrowser, 20);
    assert.deepEqual(process.viewing.reports.map(e => e.positionSeconds), [5, 9]);
    assert.deepEqual(captures.map(e => e.at), [20, 30], "A and B actually had different capture-clock readings");
    const [a, b] = captures;
    assert.notEqual(a.op, b.op);
    const later = trace.records.slice(before);
    assert.ok(later.some(e => e.op === a.op && e.row === "C2" && e.phase === "discard" && e.reason === "coalesced"),
      "distinct accepted-but-unsent A is coalesced and keeps its own capture identity");
    assert.ok(later.some(e => e.op === b.op && e.kind === "replica-wire" && e.wire === secondWire.id),
      "B's exact capture owns the native envelope that was sent");
    assert.ok(!later.some(e => e.op === a.op && e.kind === "replica-wire"));
    assert.ok(!later.some(e => e.wire === first.id && e.reason === "coalesced"));
    const initial = trace.edges("C2", "replica-wire").find(e => e.wire === first.id);
    assert.ok(initial);
    assert.ok(!later.some(e => e.op === initial.op && e.reason === "coalesced"), "a report that already went out does not coalesce later");
  });

test("review closure: the real report writer distinguishes full and reduced publication and wire values",
  REVIEW_ISOLATION, async t => {
    const rig = await replicaReporter(t);
    const { trace, process, control, transport, storeLogs } = rig;
    const path = "/transcode/review-reduced/waiting.m4s";
    const controller = new AbortController();
    let place = 5;
    let invalidRanges = false;
    startReplicaReporter(rig, () => place, { getBufferedRanges: () => invalidRanges ? { video: [{ start: "unknown", end: 8 }], audio: [] } : { video: [], audio: [] } });
    await flush();
    await flush();
    process.hold(/^GET \/transcode\/review-reduced\/waiting\.m4s$/);
    const pending = assert.rejects(transport.fetch(path, { signal: controller.signal }), { name: "AbortError" });
    pending.catch(() => {});
    t.after(() => controller.abort());
    await flush();
    assert.ok(transport.requestDemandSnapshot(20).open.some(e => e.path === path));
    trace.at(20);
    for (const track of ["video", "audio"]) for (const kind of ["init", "media"]) {
      for (let fragmentSequence = 0; fragmentSequence < 128; fragmentSequence++) {
        const reading = { track, kind, fragmentSequence, fragmentId: "🧩".repeat(128), bytes: 8,
          elapsedMs: 1, completedAt: 20, fragmentStartSeconds: fragmentSequence * 4 };
        assert.equal(appendService.record(reading), true);
        assert.equal(fragmentService.record(reading), true);
      }
    }
    place = 12;
    reportNow();
    await flush();
    await flush();
    controller.abort();
    await pending;
    trace.at(30);
    invalidRanges = true;
    place = 20;
    reportNow();
    await flush();
    await flush();

    const [full, reduced] = reportWires(control);
    assert.equal(reportWires(control).length, 2);
    assert.deepEqual([full.report.positionSeconds, reduced.report.positionSeconds], [5, 12]);
    assert.ok(storeLogs.some(line => line.includes("fact=report") && line.includes("reason=size")),
      "the actual writer refused the oversized full report, not its reduced value");
    for (const field of ["appendService", "fragmentService", "requestDemand"]) {
      assert.ok(field in full.report, `full wire value carries ${field}`);
      assert.ok(!(field in reduced.report), `reduced wire must not acquire omitted ${field}`);
      assert.ok(!(field in process.viewing.reports.at(-1)), `the decoded replica also omits ${field}`);
    }
    const [a, b, refused] = trace.edges("C2", "report-capture");
    assert.ok(a && b && refused && new Set([a.op, b.op, refused.op]).size === 3);
    assert.ok(trace.edges("C2", "report-published").some(e => e.op === refused.op && e.outcome === "refused" && !e.reportMode),
      "the real writer rejected both forms when an essential range field could not be accepted");
    assert.ok(!trace.edges("C2", "replica-wire").some(e => e.op === refused.op));
    for (const [mode, capture, wire] of [["full", a, full.id], ["reduced", b, reduced.id]]) {
      assert.ok(trace.edges("C2", "report-published").some(e => e.op === capture.op && e.outcome === "success" && e.reportMode === mode),
        `the publication identifies the actual ${mode} value accepted by the writer`);
      assert.ok(trace.edges("C2", "replica-wire").some(e => e.op === capture.op && e.wire === wire && e.reportMode === mode),
        `the native envelope identifies the actual ${mode} payload`);
    }
  });

test("review closure: a diagnostic failure on a real replica dispatch never closes its successful native lane",
  REVIEW_ISOLATION, async t => {
    const rig = await replicaReporter(t);
    const { control, process } = rig;
    const observer = waitTrace.delivery;
    const watchReport = observer.wireReport.bind(observer);
    const observed = [];
    t.mock.method(observer, "wireReport", (key, fields) => {
      observed.push(fields.wire);
      if (observed.length === 2) throw new Error("fixture replica observation failed");
      return watchReport(key, fields);
    });

    let place = 5;
    startReplicaReporter(rig, () => place);
    await flush();
    await flush();
    assert.deepEqual(process.viewing.reports.map(e => e.positionSeconds), [5]);
    rig.trace.at(20);
    place = 7;
    reportNow();
    await flush();
    await flush();
    assert.deepEqual(observed, reportWires(control).map(e => e.id), "the fault followed the real native send for the second report");
    assert.equal(observed.length, 2);
    assert.equal(control.readyState, "open", "the diagnostic fault is not a genuine native send failure");
    assert.deepEqual(process.viewing.reports.map(e => e.positionSeconds), [5, 7]);
  });

test("R5 browser replay joins the current loader item to its exact independent ledger release and disposition",
  { timeout: 4_000 }, async t => {
    const { proxy, media } = await connect(t);
    const trace = delivery(t);
    trace.action();
    const transport = ProxyTransport.fromWebRtc(proxy);
    const Loader = createWebRtcHlsLoader(transport, trace.viewing.consumer);
    const owner = createHlsDeliveryObserver(waitTrace.delivery);
    const bytes = Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
    const fragmentContext = sn => ({ url: transport.url(`/transcode/r5-demand/segment-${sn}.m4s`),
      responseType: "arraybuffer", frag: { sn, type: "main", cc: 0, level: 0 } });
    const [item, unrelated, marker] = [0, 1, 2].map(fragmentContext);
    const start = async context => {
      const loader = new Loader();
      loader.deliveryPlayer = owner;
      t.after(() => loader.abort());
      const result = Promise.withResolvers();
      await loader.load(context, {}, { onSuccess: value => result.resolve({ data: value.data }),
        onError: error => result.resolve({ code: error.code }) });
      return { loader, wire: media.lastRequest.id, result: result.promise };
    };
    const answer = ({ wire }, status, body, headers = {}) => {
      media.receive(eventFrom(PROXY, "http.response", { status, headers }, { causationid: wire }));
      media.receiveFrame(1, wire, body);
    };
    const emittedCut = async (context, at) => {
      trace.at(at);
      const markerLoad = await start(context);
      answer(markerLoad, 200, bytes);
      assert.deepEqual(new Uint8Array((await markerLoad.result).data), bytes);
      return witnessed(trace.tape("delivery-cut"), row => row.kind === "body-accepted" && row.at === at,
        "the independent marker is a real loader cut, not a fabricated replay record");
    };

    trace.at(20);
    const old = await start(item);
    trace.at(30);
    const current = await start(item);
    const bothOpen = transport.requestDemandSnapshot(30).open.filter(entry => entry.path.includes("/r5-demand/segment-0."));
    assert.equal(bothOpen.length, 2, "the real ledger holds both same-item requests concurrently");
    assert.notEqual(old.wire, current.wire);
    trace.at(40);
    old.loader.abort();
    assert.ok(eventsOf(media.sent, "http.cancel").some(e => e.causationid === old.wire));
    trace.at(50);
    const other = await start(unrelated);
    const refusal = problemAnswer(503, null, { canRetry: false });
    answer(other, 503, refusal.body, refusal.headers);
    assert.equal((await other.result).code, 503, "the real loader refused the other request");

    const pendingCut = await emittedCut(marker, 60);
    trace.at(70);
    answer(current, 200, bytes);
    assert.deepEqual(new Uint8Array((await current.result).data), bytes);
    const finishedCut = await emittedCut(fragmentContext(3), 80);

    const releases = trace.edges("Demand", "demand-release");
    const checkOccurrence = ({ wire }, outcome, releaseAt, endAt) => {
      const dispatch = witnessed(trace.edges("Drain", "request-dispatch"), e => e.wire === wire && e.phase === "dispatch",
        "the item owner observed the actual native request occurrence");
      const release = witnessed(releases, e => e.request === dispatch.request && e.phase === "release",
        "the real ledger independently released that opaque request");
      const terminal = witnessed(releases, e => e.op === release.op && e.outcome === outcome,
        "the actual ledger terminal has the original disposition on the same operation");
      for (const row of [release, terminal]) {
        assert.deepEqual(row.scope, dispatch.scope);
        assert.equal(row.request, dispatch.request);
        assert.equal(row.attempt, dispatch.attempt);
        assert.equal("item" in row || "player" in row || "selection" in row, false,
          "the request ledger cannot invent an HLS item, player, or selection");
      }
      assert.deepEqual([release.at, terminal.at], [releaseAt, endAt]);
      return { dispatch, release, terminal };
    };
    const earlier = checkOccurrence(old, "cancelled", 20, 40);
    const later = checkOccurrence(current, "success", 30, 70);
    const refused = checkOccurrence(other, "success", 50, 50);
    assert.equal(earlier.dispatch.item, later.dispatch.item);
    assert.notEqual(refused.dispatch.item, later.dispatch.item);
    assert.notEqual(earlier.release.request, later.release.request);
    assert.notEqual(earlier.release.attempt, later.release.attempt);
    assert.equal(later.release.attempt, bothOpen.find(entry => entry.releasedAgeMs === 0).attempt);
    assert.ok(trace.edges("HlsCancel", "loader-refusal").some(e => e.request === refused.release.request && e.outcome === "refused"),
      "an HTTP refusal is a completed ledger transport, not a successful media attempt");

    const actual = trace.records.filter(row => row.version === 2 && row.producer === "browser");
    for (const row of actual) assert.equal(validateActualTrace(row), null, row.event);
    const project = (tape, cut) => {
      const result = reconstructDeliveryCut(tape, { ...cut.scope, cut: cut.cut });
      assert.equal(result.cut?.cut, cut.cut);
      return witnessed(result.items, value => value.item === later.dispatch.item, "replay retains the real current item");
    };
    const ref = row => ({ owner: row.incarnation, sequence: row.sequence });
    for (const [cut, state, evidence] of [
      [pendingCut, "active", [later.release]],
      [finishedCut, "completed", [later.release, later.terminal]]
    ]) {
      const projected = project(actual, cut);
      assert.equal(projected.transfer.currentAttempt?.attempt, later.release.attempt);
      assert.ok(projected.transfer.attempts.some(e => e.request === earlier.release.request &&
        e.relation !== "current" && e.state === "cancelled"), "old cancellation remains a competing or historical attempt");
      assert.equal(projected.demand.state, state, "replay joins the real request/attempt/scope release without a repeated item");
      assert.deepEqual(projected.demand.evidence, evidence.map(ref), "only the exact current ledger operation proves the disposition");
    }
    for (const [meaning, replacement] of [
      ["no ledger release: an unrelated demand observation", { ...later.release, kind: "demand-snapshot", phase: "observe" }],
      ["the wrong attempt on the same request", { ...later.release, attempt: earlier.release.attempt }],
      ["the wrong request on the same attempt", { ...later.release, request: earlier.release.request }],
      ["the wrong scope on the same request and attempt", { ...later.release,
        scope: { ...later.release.scope, revision: later.release.scope.revision + 1 } }]
    ]) {
      assert.equal(validateActualTrace(replacement), null, meaning);
      const negative = actual.map(row => row === later.release ? replacement : row);
      const projected = project(negative, pendingCut);
      assert.equal(projected.transfer.currentAttempt?.attempt, later.release.attempt);
      assert.deepEqual(projected.demand, { state: "unknown", reason: "missing-row-evidence", evidence: [] }, meaning);
    }
  });

test("R8 native receive witnesses share the sparse ordinary frame cadence and separate final marker", { ...WIRE_BOUND }, async t => {
  const trace = delivery(t, { installTimers: true });
  const { proxy, media } = await connect(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
  const pending = await loadFromPeer(new Loader(), nativeMedia(transport, "/transcode/r8-cadence/segment.m4s"));
  const { id: wire } = media.lastRequest;
  const packet = new Uint8Array(65_536);
  new DataView(packet.buffer).setUint32(0, packet.length);
  packet.set([102, 114, 101, 101], 4);
  const encoded = bodyFrame(0, wire, packet).byteLength;
  const header = eventFrom(PROXY, "http.response", { status: 200, headers: {} }, { causationid: wire });
  media.receive(header);

  for (let ordinal = 1; ordinal <= 8; ordinal++) {
    trace.at(20 + ordinal);
    media.receiveFrame(0, wire, packet);
  }
  assert.ok(!trace.edges("Drain", "done-marker").some(e => e.wire === wire));
  assert.ok(!trace.tape("delivery-counter").some(e => requestCounter(e, wire, "body-accepted")));
  trace.at(40);
  media.receiveFrame(1, wire, new Uint8Array(0));
  const { success } = await pending.promise;
  assert.equal(success.data.byteLength, 8 * packet.length);
  const receipts = trace.edges("Drain", "response-receive").filter(e => e.wire === wire);
  assert.equal(receipts.filter(e => e.frameKind === "header").length, 1);
  assert.equal(trace.edges("Drain", "done-marker").filter(e => e.wire === wire && e.at === 40).length, 1);
  assert.ok(trace.tape("delivery-counter").some(e => requestCounter(e, wire, "body-accepted") && e.bytes === 8 * packet.length));
  const dispatch = witnessed(trace.edges("Drain", "request-dispatch"), e => e.wire === wire, "the real request dispatched");
  const body = receipts.filter(e => e.frameKind === "body");
  assert.ok(body.every(e => e.lane === dispatch.lane && e.association === dispatch.association && e.sizeBytes === encoded));
  assert.deepEqual(body.map(e => e.at), [21, 22, 24, 28], "only the ordinary body frames sampled by both owners are exact peer witnesses");
});

test("R8 an admitted old body keeps its exact receipt but publishes no cut after a real action revision", { ...WIRE_BOUND }, async t => {
  const trace = delivery(t, { installTimers: true });
  const { proxy, media } = await connect(t);
  const transport = ProxyTransport.fromWebRtc(proxy);
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
  trace.action("fixture-action", 3, 10);
  const late = await loadFromPeer(new Loader(), nativeMedia(transport, "/transcode/r8-stale/old.m4s"));
  const oldWire = media.lastRequest.id;
  media.respond(oldWire);
  trace.at(20);
  trace.action("fixture-action", 4, 10);
  const current = await loadFromPeer(new Loader(), nativeMedia(transport, "/transcode/r8-stale/current.m4s"));
  const newWire = media.lastRequest.id;
  media.respond(newWire);
  trace.at(25);
  media.receiveFrame(1, oldWire, OK_MEDIA);
  assert.deepEqual(new Uint8Array((await late.promise).success.data), OK_MEDIA);
  trace.at(30);
  media.receiveFrame(1, newWire, OK_MEDIA);
  assert.deepEqual(new Uint8Array((await current.promise).success.data), OK_MEDIA);
  const old = witnessed(trace.edges("Drain", "transfer-accepted"), e => e.wire === oldWire && e.scope.revision === 3,
    "late physical acceptance retains its entered scope");
  const next = witnessed(trace.edges("Drain", "transfer-accepted"), e => e.wire === newWire && e.scope.revision === 4,
    "the current physical acceptance remains distinct");
  const revising = witnessed(trace.tape("action"), e => e.phase === "revise" && e.revision === 4, "the real action revised");
  assert.ok(revising.sequence < old.sequence);
  const cuts = trace.tape("delivery-cut").filter(e => e.kind === "body-accepted");
  assert.ok(cuts.some(e => e.request === next.request && e.scope.revision === 4 && e.sequence > next.sequence));
  assert.ok(!cuts.some(e => e.request === old.request), "a late old-revision physical receipt cannot publish a current-action cut");
});
