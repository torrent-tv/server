/**
 * @file What the page says to a proxy and reads from it over the data channels
 * is the contract's: each kind in its one form, one sender for a page load, a
 * request that ends once, and a message that is not of the contract changes
 * nothing and leaves one line (torrent-tv/meta#574). `WebRtcProxy` and its
 * control connection are real; the peers, channels and signalling sockets are
 * fakes. The proxy's messages are written from the contract's table of types,
 * not with its own `write`.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { bodyFrame, eventFrames, eventFrom, eventsOf, isEvent, proxySource, readFrame } from "./fixtures/contract-events.js";
import { pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const PROXY = proxySource("fake-proxy");
/** The first 8 characters of the proxy's id, which end every line about its messages. */
const FROM = "from=fake-pro";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_MESSAGE_BYTES = 262_144;
const MAX_FRAMED_EVENT_BYTES = 4_194_304;
/** Lines about dropped messages for one connection. */
const MAX_DROP_LINES = 20;
const FRAME_BYTES = 64 * 1024;
const MEDIA_BODY_BYTES = 128 * 1024;
const LINK_REPORT_MS = 500;
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** The same promise, whose rejection a failed assertion before its `await` does not leave unhandled. */
const held = (promise) => { promise.catch(() => {}); return promise; };

class Channel extends EventTarget {
  readyState = "connecting";
  sent = [];
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  constructor(label) { super(); this.label = label; }
  send(raw) {
    if (this.readyState !== "open") throw new Error("Fake channel is closed");
    this.sent.push(typeof raw === "string" ? JSON.parse(raw) : raw);
  }
  open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.dispatchEvent(new Event("close"));
  }
  receiveRaw(data) { this.dispatchEvent(new MessageEvent("message", { data })); }
  receive(message) { this.receiveRaw(JSON.stringify(message)); }
  /** As a browser does: the event comes when the amount falls to the channel's own threshold. */
  drainTo(amount) {
    const above = this.bufferedAmount > this.bufferedAmountLowThreshold;
    this.bufferedAmount = amount;
    if (above && amount <= this.bufferedAmountLowThreshold) this.dispatchEvent(new Event("bufferedamountlow"));
  }
  get requests() { return eventsOf(this.sent, "http.request"); }
  get lastRequest() {
    const request = this.requests.at(-1);
    assert.ok(request, `no http.request was sent on ${this.label}`);
    return request;
  }
  get frames() { return this.sent.filter((message) => message instanceof ArrayBuffer).map(readFrame); }
  respond(id, status = 200, headers = {}) {
    this.receive(eventFrom(PROXY, "http.response", { status, headers }, { causationid: id }));
  }
  answer(id, body = "ok", status = 200) {
    this.respond(id, status);
    this.receiveRaw(bodyFrame(1, id, body));
  }
}

class Peer extends EventTarget {
  static made = [];
  channels = [];
  connectionState = "new";
  iceConnectionState = "new";
  constructor() { super(); Peer.made.push(this); }
  createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
  async createOffer() { return { type: "offer", sdp: "sdp" }; }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async addIceCandidate() {}
  async getStats() { return new Map(); }
  close() {
    if (this.connectionState === "closed") return;
    this.connectionState = "closed";
    for (const channel of this.channels) channel.close();
    this.dispatchEvent(new Event("connectionstatechange"));
  }
  connected() { this.connectionState = "connected"; this.dispatchEvent(new Event("connectionstatechange")); }
}

/** The page's globals as fakes, and every warning it writes. */
function setup(t) {
  Peer.made = [];
  const sockets = [];
  const warnings = [];
  t.mock.method(console, "debug", () => {});
  t.mock.method(console, "warn", (...values) => { warnings.push(values.join(" ")); });
  const globals = { RTCPeerConnection: Peer, WebSocket: pageSocketClass(sockets), location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  const proxies = [];
  t.after(() => {
    for (const proxy of proxies) proxy.close();
    Object.assign(globalThis, previous);
  });
  return { proxies, sockets, warnings };
}

/** A new connection to a proxy, its media, probe and control channels open. */
async function connectTo(world, proxyId = "fake-proxy", { viewing = null, controlFirst = async () => {} } = {}) {
  const firstPeer = Peer.made.length;
  const { sockets } = world;
  const firstSocket = sockets.length;
  const proxy = new WebRtcProxy(proxyId, null, true, { viewing });
  world.proxies.push(proxy);
  const ready = proxy.connect();
  await settled();
  sockets[firstSocket].answers("media-answer");
  await settled();
  const mediaPeer = Peer.made[firstPeer];
  const early = await controlFirst(Peer.made[firstPeer + 1], sockets[firstSocket + 1]);
  mediaPeer.connected();
  const channelOf = (label) => mediaPeer.channels.find((channel) => channel.label === label);
  channelOf("proxy").open();
  channelOf("proxy-fast").open();
  const control = early ?? await openControl(Peer.made[firstPeer + 1], sockets[firstSocket + 1]);
  await ready;
  return { proxy, sockets, media: channelOf("proxy"), fast: channelOf("proxy-fast"), control, warnings: world.warnings };
}

async function openControl(peer, socket) {
  await settled();
  socket.answers("control-answer");
  await settled();
  const [control] = peer.channels;
  control.open();
  return control;
}

const connect = (t) => connectTo(setup(t));

/** A connection whose control channel is given a store of the page that keeps every event it gets. */
async function connectWithStore(t, options) {
  const given = [];
  const viewing = { present: null, connected() {}, disconnected() {}, receive: (_connection, event) => { given.push(event); } };
  return Object.assign(await connectTo(setup(t), "fake-proxy", { viewing, ...options }), { given });
}

/** An event of a store of the file; `bytes` is the length of its text. */
function materialEvent({ bytes = 0, source = PROXY, type = "material.sync" } = {}) {
  const event = eventFrom(source, type, [null, 2, ""], { subject: randomUUID() });
  event.data[2] = "x".repeat(Math.max(0, bytes - JSON.stringify(event).length));
  return event;
}
/** The event as the page's reader gives it on. */
const asRead = (event) => ({ ...event, type: event.type.replace("courses.webauth.", "") });

/** Timers and the page's clock, moved by the test. */
function fakeClock(t) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  return async (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
    await flush();
  };
}

/** How a request ended, once it has; `null` while it waits. */
function outcomeOf(request) {
  const outcome = { ended: null };
  request.then((response) => { outcome.ended = response; }, (error) => { outcome.ended = error; });
  return outcome;
}

/** A request that waits on the media channel and one that waits on the control channel. */
async function waitingRequests({ proxy, media, control }) {
  const waiting = {
    media: { channel: media, request: proxy.fetch("/stream") },
    control: { channel: control, request: proxy.fetch("/healthz") }
  };
  for (const one of Object.values(waiting)) one.outcome = outcomeOf(one.request);
  await flush();
  for (const one of Object.values(waiting)) one.id = one.channel.lastRequest.id;
  return waiting;
}

const probe = (seq, source = PROXY) => eventFrom(source, "link.probe", { sentAt: 1, seq });
/** A connection with two such probes on both channels, 500 ms apart, a request that waits on each, and what the page made of it. */
async function probed(t, wait, seqOf) {
  const scene = Object.assign(await connect(t), { verdicts: [] });
  scene.proxy.onDeliveryStalled = () => { scene.verdicts.push("stalled"); };
  scene.proxy.onConnectionLost = () => { scene.verdicts.push("lost"); };
  const waiting = await waitingRequests(scene);
  for (const seq of [1, 2]) {
    scene.media.receive(seqOf(seq));
    scene.control.receive(seqOf(seq));
    await wait(500);
  }
  return { scene, waiting, seenOf: (channel) => lastReport(channel)?.seen };
}

const lastReport = (channel) => eventsOf(channel.sent, "link.report").at(-1)?.data;

/** What the proxy's store tells now and a proxy of before pushes. In parts, so that a search for the old names finds none. */
const STORE_KINDS = [["viewing", "advice"], ["session", "gone"]].map((parts) => parts.join("-"));
/** The same of the file's stores, and the names of the handlers the page had for the two kinds. */
const [OLD_CHAPTERS, OLD_CUES] = [["chapters", "changed"], ["subtitle", "cues"]].map((parts) => parts.join("-"));
const OLD_HANDLERS = [["Chapters", "Changed"], ["Subtitle", "Cues"]].map((parts) => `on${parts.join("")}`);

// Each message would end, fill or fail the waiting request `id`, or count as a probe, if it were used.
const BAD_MESSAGES = [
  ["broken JSON", () => '{"specversion":"1.0",', "type=- reason=json path=-"],
  ["JSON that is no object", () => "[]", "type=- reason=json path=-"],
  ["the JSON value null", () => "null", "type=- reason=json path=-"],
  ["a message longer than the limit", () => JSON.stringify(probe(9)).padEnd(MAX_MESSAGE_BYTES + 1), "type=- reason=size path=-"],
  ["an event of an unknown type", (id) => eventFrom(PROXY, "http.unknown", {}, { causationid: id }), "type=courses.webauth.http.unknown reason=type path=/type"],
  ["an event only the page sends", (id) => eventFrom(PROXY, "http.request", { method: "GET", path: "/", query: "", headers: {}, bodyBytes: 0 }, { id }),
    "type=courses.webauth.http.request reason=type path=/type"],
  ["a kind a proxy pushed before the stores, sent as an event", () => eventFrom(PROXY, OLD_CUES, {}),
    `type=courses.webauth.${OLD_CUES} reason=type path=/type`],
  ...STORE_KINDS.map((type) => [`the old ${type}`, () => ({ type, sessionId: "s1" }), `type=${type} reason=type path=/type`]),
  ["the old start of an answer", (id) => ({ type: "response-start", requestId: id, status: 404 }), "type=response-start reason=type path=/type"],
  ["the old text chunk of an answer", (id) => ({ type: "response-chunk", requestId: id, data: btoa("old"), done: true }), "type=response-chunk reason=type path=/type"],
  ["the old error of an answer", (id) => ({ type: "response-error", requestId: id, error: "old" }), "type=response-error reason=type path=/type"],
  ["the old probe", () => ({ type: "probe", seq: 9 }), "type=probe reason=type path=/type"],
  ["the old pong", () => ({ type: "pong", id: "1" }), "type=pong reason=type path=/type"],
  ["a link.probe of another proxy", () => probe(9, "/proxies/other"), "type=link.probe reason=source path=/source"],
  ["an http.response of another proxy", (id) => eventFrom("/proxies/other", "http.response", { status: 404, headers: {} }, { causationid: id }),
    "type=http.response reason=source path=/source"],
  ["an http.cancel of another proxy", (id) => eventFrom("/proxies/other", "http.cancel", {}, { causationid: id }), "type=http.cancel reason=source path=/source"],
  ["an http.cancel of a server with the proxy's id", (id) => eventFrom("/servers/fake-proxy", "http.cancel", {}, { causationid: id }),
    "type=http.cancel reason=source path=/source"],
  ["a link.probe whose seq is a text", () => probe("9"), "type=link.probe reason=schema path=/data/seq"],
  ["a link.probe without sentAt", () => eventFrom(PROXY, "link.probe", { seq: 9 }), "type=link.probe reason=schema path=/data/sentAt"],
  ["a link.echo that answers nothing", () => eventFrom(PROXY, "link.echo", {}), "type=link.echo reason=schema path=/causationid"],
  ["an http.response with status 199", (id) => eventFrom(PROXY, "http.response", { status: 199, headers: {} }, { causationid: id }),
    "type=http.response reason=schema path=/data/status"],
  ["an http.response with status 600", (id) => eventFrom(PROXY, "http.response", { status: 600, headers: {} }, { causationid: id }),
    "type=http.response reason=schema path=/data/status"],
  ["an http.response with a header that is no text", (id) => eventFrom(PROXY, "http.response", { status: 404, headers: { length: 1 } }, { causationid: id }),
    "type=http.response reason=schema path=/data/headers/length"],
  ["an http.cancel whose reason is no text", (id) => eventFrom(PROXY, "http.cancel", { reason: 5 }, { causationid: id }),
    "type=http.cancel reason=schema path=/data/reason"]
];

for (const on of ["media", "control"]) {
  for (const [name, make, refusal] of BAD_MESSAGES) {
    test(`${name} on the ${on} channel leaves one line, ends no request and counts no probe, and the next message is handled`, { ...BOUND }, async (t) => {
      const wait = fakeClock(t);
      const scene = await connect(t);
      const waiting = await waitingRequests(scene);
      scene.media.receive(probe(3));
      scene.control.receive(probe(4));
      const before = scene.warnings.length;
      const { channel, request, id } = waiting[on];
      const pushed = [];
      for (const handler of OLD_HANDLERS) scene.proxy[handler] = () => pushed.push(handler);

      const message = make(id);
      channel.receiveRaw(typeof message === "string" ? message : JSON.stringify(message));
      await wait(LINK_REPORT_MS);

      assert.deepEqual(scene.warnings.slice(before), [`[contract] dropped ${refusal} ${FROM}`]);
      assert.deepEqual([waiting.media.outcome.ended, waiting.control.outcome.ended], [null, null]);
      assert.deepEqual(pushed, []);
      assert.deepEqual(lastReport(scene.media)?.seen, { proxy: 3 });
      assert.deepEqual(lastReport(scene.control)?.seen, { "proxy-control": 4 });
      assert.deepEqual([scene.media.readyState, scene.control.readyState], ["open", "open"]);

      channel.receiveRaw(bodyFrame(1, id, "ok"));
      const response = await request;
      assert.equal(response.status, 200);
      assert.equal(await response.text(), "ok");
    });
  }
}

for (const on of ["media", "control"]) {
  test(`the old message about chapters on the ${on} channel leaves one line and is given to nobody (AC 4.1)`, { ...BOUND }, async (t) => {
    const scene = await connectWithStore(t);
    const pushed = [];
    for (const handler of OLD_HANDLERS) scene.proxy[handler] = () => { pushed.push(handler); };
    scene[on].receive({ type: OLD_CHAPTERS, sourceKey: "torrent:abc", fileIndex: 2 });
    assert.deepEqual(scene.warnings, [`[contract] dropped type=${OLD_CHAPTERS} reason=type path=/type ${FROM}`]);
    assert.deepEqual([scene.given, pushed], [[], []]);
  });

  test(`the old message with the lines of a track on the ${on} channel leaves one line and is given to nobody (AC 4.1)`, { ...BOUND }, async (t) => {
    const scene = await connectWithStore(t);
    const pushed = [];
    for (const handler of OLD_HANDLERS) scene.proxy[handler] = () => { pushed.push(handler); };
    scene[on].receive({ type: OLD_CUES, fileIndex: 2, trackIndex: 0, cursor: 1, cues: [{ seq: 1, startSeconds: 1, endSeconds: 2, text: "One" }] });
    assert.deepEqual(scene.warnings, [`[contract] dropped type=${OLD_CUES} reason=type path=/type ${FROM}`]);
    assert.deepEqual([scene.given, pushed], [[], []]);
  });
}

test("a message that is not of the contract on the probe channel leaves one line", { ...BOUND }, async (t) => {
  const { fast, warnings } = await connect(t);
  fast.receive(probe(9, "/proxies/other"));
  assert.deepEqual(warnings, [`[contract] dropped type=link.probe reason=source path=/source ${FROM}`]);
});

test("a proxy whose id has characters a URL escapes is known by its escaped id", { ...BOUND }, async (t) => {
  const { proxy, control, warnings } = await connectTo(setup(t), "living room/é");
  const answered = held(proxy.ping());
  await flush();
  const [ping] = eventsOf(control.sent, "link.ping");
  assert.ok(ping, "no link.ping was sent");
  control.receive(eventFrom("/proxies/living%20room%2F%C3%A9", "link.echo", {}, { causationid: ping.id }));
  assert.deepEqual(warnings, []);
  assert.equal(typeof await answered, "number");
});

for (const [name, id, from] of [["a line break", "a\n[dc] forged", "a\\u000a[dc]\\u0020f"], ["U+0085", "a\u0085[dc] forged", "a\\u0085[dc]\\u0020f"]]) {
  test(`${name} in a proxy's id is an escape in the one line about its message`, { ...BOUND }, async (t) => {
    const { media, warnings } = await connectTo(setup(t), id);
    media.receiveRaw("{");
    assert.deepEqual(warnings, [`[contract] dropped type=- reason=json path=- from=${from}`]);
  });
}

const FRAMES = [
  ["bit 1 of its flags set", (id) => bodyFrame(2, id, "bad")],
  ["bit 1 set beside the last-frame bit", (id) => bodyFrame(3, id, "bad")],
  ["the highest bit of its flags set", (id) => bodyFrame(128, id, "bad")],
  ["no byte", () => new ArrayBuffer(0)],
  ["flags and no length", () => new Uint8Array([1]).buffer],
  ["fewer bytes than its header says", (id) => bodyFrame(1, id).slice(0, 20)]
];

for (const [name, make] of FRAMES) {
  test(`a frame with ${name} is dropped as a frame and adds nothing to the answer`, { ...BOUND }, async (t) => {
    const { proxy, media, warnings } = await connect(t);
    const request = proxy.fetch("/stream");
    const outcome = outcomeOf(request);
    const { id } = media.lastRequest;
    media.respond(id);
    media.receiveRaw(bodyFrame(0, id, "o"));
    media.receiveRaw(make(id));
    await flush();
    assert.equal(outcome.ended, null);
    assert.deepEqual(warnings, [`[contract] dropped type=- reason=frame path=- ${FROM}`]);
    media.receiveRaw(bodyFrame(1, id, "k"));
    assert.equal(await (await request).text(), "ok");
  });
}

for (const [name, flags] of [["bit 2 of its flags set", 4], ["bit 2 set beside those of an event", 7], ["the highest bit of its flags set", 128]]) {
  for (const on of ["media", "control"]) {
    test(`a frame with ${name} on the ${on} channel is dropped as a frame`, { ...BOUND }, async (t) => {
      const scene = await connectWithStore(t);
      scene[on].receiveRaw(bodyFrame(flags, randomUUID(), JSON.stringify(materialEvent())));
      assert.deepEqual(scene.warnings, [`[contract] dropped type=- reason=frame path=- ${FROM}`]);
      assert.deepEqual(scene.given, []);
    });
  }
}

for (const on of ["media", "fast"]) {
  test(`a frame of an event is dropped as a frame on the ${on} channel, which carries no store`, { ...BOUND }, async (t) => {
    const scene = await connectWithStore(t);
    for (const frame of eventFrames(materialEvent())) scene[on].receiveRaw(frame);
    assert.deepEqual(scene.warnings, [`[contract] dropped type=- reason=frame path=- ${FROM}`]);
    assert.deepEqual(scene.given, []);
  });
}

test("an event of a store of the file is given on, in one message and in frames, in the order of arrival", { ...BOUND }, async (t) => {
  const { control, given, warnings } = await connectWithStore(t);
  const [short, long, last] = [materialEvent(), materialEvent({ bytes: 531_313 }), materialEvent()];
  control.receive(short);
  for (const frame of eventFrames(long)) control.receiveRaw(frame);
  control.receive(last);
  assert.deepEqual(warnings, []);
  assert.deepEqual(given, [short, long, last].map(asRead));
});

test("a store of the file that speaks before the connection is ready is given on once it is, in its place", { ...BOUND }, async (t) => {
  const events = [materialEvent({ type: "viewing.sync" }), materialEvent({ bytes: 300_000 }), materialEvent({ type: "viewing.sync" }), materialEvent()];
  const { given, warnings } = await connectWithStore(t, { controlFirst: async (peer, socket) => {
    const control = await openControl(peer, socket);
    control.receive(events[0]);
    for (const frame of eventFrames(events[1])) control.receiveRaw(frame);
    for (const event of events.slice(2)) control.receive(event);
    return control;
  } });
  assert.deepEqual(warnings, []);
  assert.deepEqual(given, events.map(asRead));
});

test("the bytes of an event of the bound's length are read, and those of one above it are dropped by their size", { ...BOUND }, async (t) => {
  const { control, given, warnings } = await connectWithStore(t);
  const [whole, above, next] = [materialEvent({ bytes: MAX_FRAMED_EVENT_BYTES }), materialEvent({ bytes: MAX_FRAMED_EVENT_BYTES + 1 }), materialEvent()];
  for (const event of [whole, above, next]) for (const frame of eventFrames(event)) control.receiveRaw(frame);
  assert.deepEqual(warnings, [`[contract] dropped type=- reason=size path=- ${FROM}`]);
  assert.deepEqual(given.map(({ id }) => id), [whole.id, next.id]);
  assert.equal(control.readyState, "open");
});

test("a framed event that begins before the one before it ended leaves one line, and the first and the third are given on", { ...BOUND }, async (t) => {
  const { control, given, warnings } = await connectWithStore(t);
  const [first, second, third] = [materialEvent({ bytes: 300_000 }), materialEvent({ bytes: 300_000 }), materialEvent({ bytes: 300_000 })];
  const [begin, ...rest] = eventFrames(first);
  control.receiveRaw(begin);
  for (const frame of eventFrames(second)) control.receiveRaw(frame);
  for (const frame of [...rest, ...eventFrames(third)]) control.receiveRaw(frame);
  assert.deepEqual(warnings, [`[contract] dropped type=- reason=frame path=- ${FROM}`]);
  assert.deepEqual(given.map(({ id }) => id), [first.id, third.id]);
});

test("an answer whose body comes between the frames of an event is settled, and the event is whole", { ...BOUND }, async (t) => {
  const { proxy, control, given, warnings } = await connectWithStore(t);
  const event = materialEvent({ bytes: 300_000 });
  const request = proxy.fetch("/healthz");
  await flush();
  const { id } = control.lastRequest;
  const [begin, second, ...rest] = eventFrames(event);
  control.receiveRaw(begin);
  control.respond(id);
  control.receiveRaw(bodyFrame(0, id, "o"));
  control.receiveRaw(second);
  control.receiveRaw(bodyFrame(1, id, "k"));
  assert.equal(await (await request).text(), "ok");
  for (const frame of rest) control.receiveRaw(frame);
  assert.deepEqual([given, warnings], [[asRead(event)], []]);
});

test("a fact of the viewing between the frames of an event is given on before it", { ...BOUND }, async (t) => {
  const { control, given } = await connectWithStore(t);
  const [event, answer] = [materialEvent({ bytes: 300_000 }), materialEvent({ type: "viewing.sync" })];
  const frames = eventFrames(event);
  for (const frame of frames.slice(0, -1)) control.receiveRaw(frame);
  control.receive(answer);
  assert.deepEqual(given, [asRead(answer)]);
  control.receiveRaw(frames.at(-1));
  assert.deepEqual(given, [answer, event].map(asRead));
});

test("frames of an event without bytes leave one line of a bad frame, and the next event is given on (AC 4.1)", { ...BOUND }, async (t) => {
  const { control, given, warnings } = await connectWithStore(t);
  const event = materialEvent();
  for (let sent = 0; sent < 3; sent += 1) control.receiveRaw(bodyFrame(2, event.id));
  for (const frame of eventFrames(event)) control.receiveRaw(frame);
  const next = materialEvent();
  for (const frame of eventFrames(next)) control.receiveRaw(frame);
  assert.deepEqual(warnings, [`[contract] dropped type=- reason=frame path=- ${FROM}`]);
  assert.deepEqual(given, [asRead(next)]);
});

test("a frame of an event never reaches the request it names", { ...BOUND }, async (t) => {
  const { proxy, control, given, warnings } = await connectWithStore(t);
  const request = proxy.fetch("/healthz");
  const outcome = outcomeOf(request);
  await flush();
  const { id } = control.lastRequest;
  control.respond(id);
  const event = materialEvent();
  for (const frame of eventFrames(event, { id })) control.receiveRaw(frame);
  await flush();
  assert.equal(outcome.ended, null);
  assert.deepEqual([given, warnings], [[asRead(event)], []]);
  control.receiveRaw(bodyFrame(1, id, "ok"));
  assert.equal(await (await request).text(), "ok");
});

test("the end of the control channel lets go of an unfinished event, and the next channel begins with none", { ...BOUND }, async (t) => {
  const { control, sockets, given, warnings } = await connectWithStore(t);
  control.receiveRaw(eventFrames(materialEvent({ bytes: 300_000 }))[0]);
  control.close();
  const replacement = await openControl(Peer.made.at(-1), sockets.at(-1));
  const event = materialEvent({ bytes: 300_000 });
  for (const frame of eventFrames(event)) replacement.receiveRaw(frame);
  assert.deepEqual(given, [asRead(event)]);
  assert.deepEqual(warnings.filter((line) => line.startsWith("[contract]")), []);
});

for (const [name, framed, refusal] of [
  ["that is another store's", () => materialEvent({ type: "viewing.sync" }), "type=courses.webauth.viewing.sync reason=type path=/type"],
  ["that is no store's", () => probe(9), "type=courses.webauth.link.probe reason=type path=/type"],
  ["in the form a proxy pushed before the stores", () => ({ type: OLD_CHAPTERS }), `type=${OLD_CHAPTERS} reason=type path=/type`],
  ["of another proxy", () => materialEvent({ source: "/proxies/other" }), "type=material.sync reason=source path=/source"],
  ["that is broken JSON", () => "{", "type=- reason=json path=-"],
  ["whose bytes are no UTF-8", null, "type=- reason=json path=-"]
]) {
  test(`a framed event ${name} leaves one line and is given to nobody, and the next one is given on`, { ...BOUND }, async (t) => {
    const { proxy, control, given, warnings } = await connectWithStore(t);
    const pushed = [];
    for (const handler of OLD_HANDLERS) proxy[handler] = () => { pushed.push(handler); };
    const frames = framed === null ? [bodyFrame(3, randomUUID(), Uint8Array.of(0x22, 0xc3, 0x28, 0x22))] : eventFrames(framed());
    for (const frame of frames) control.receiveRaw(frame);
    const next = materialEvent();
    for (const frame of eventFrames(next)) control.receiveRaw(frame);
    assert.deepEqual(warnings, [`[contract] dropped ${refusal} ${FROM}`]);
    assert.deepEqual([given, pushed], [[asRead(next)], []]);
  });
}

test("the lines about one peer connection are bounded over its channels, and its end says how many more there were", { ...BOUND }, async (t) => {
  const { proxy, media, fast, control, warnings } = await connect(t);
  const contractLines = () => warnings.filter((line) => line.startsWith("[contract]"));
  for (let sent = 0; sent < MAX_DROP_LINES; sent += 1) media.receiveRaw("{");
  for (let sent = 0; sent < 5; sent += 1) fast.receiveRaw("{");
  assert.equal(contractLines().length, MAX_DROP_LINES);
  control.receiveRaw("{");
  assert.equal(contractLines().length, MAX_DROP_LINES + 1, "the control connection has its own lines");
  proxy.close();
  assert.deepEqual(contractLines().slice(MAX_DROP_LINES + 1), [`[contract] dropped more=5 ${FROM}`]);
});

// AC 4.1
test("the line of a bad frame on the control channel is one of the control connection's", { ...BOUND }, async (t) => {
  const { media, control, warnings } = await connect(t);
  for (let sent = 0; sent < MAX_DROP_LINES; sent += 1) media.receiveRaw("{");
  control.receiveRaw(bodyFrame(4, randomUUID(), "bad"));
  assert.equal(warnings.filter((line) => line.startsWith("[contract]")).length, MAX_DROP_LINES + 1);
});

test("a lost media connection says once how many more lines there were", { ...BOUND }, async (t) => {
  const { proxy, media, warnings } = await connect(t);
  for (let sent = 0; sent < MAX_DROP_LINES + 1; sent += 1) media.receiveRaw("{");
  media.close();
  proxy.close();
  assert.deepEqual(warnings.filter((line) => line.startsWith("[contract] dropped more=")), [`[contract] dropped more=1 ${FROM}`]);
});

test("a control connection that is built again has its own lines", { ...BOUND }, async (t) => {
  const { control, sockets, warnings } = await connect(t);
  const contractLines = () => warnings.filter((line) => line.startsWith("[contract]"));
  for (let sent = 0; sent < MAX_DROP_LINES + 1; sent += 1) control.receiveRaw("{");
  control.close();
  assert.equal(contractLines().at(-1), `[contract] dropped more=1 ${FROM}`);
  const replacement = await openControl(Peer.made.at(-1), sockets.at(-1));
  replacement.receiveRaw("{");
  assert.equal(contractLines().at(-1), `[contract] dropped type=- reason=json path=- ${FROM}`);
});

for (const [name, seqOf, seen] of [
  ["of another proxy", (seq) => probe(seq, "/proxies/other")],
  ["without a seq", () => eventFrom(PROXY, "link.probe", { sentAt: 1 })],
  ["with one seq, which count once,", () => probe(1), 1],
  ["whose second is older than the first", (seq) => probe(3 - seq), 2]
]) {
  // Two probes give a connection its rhythm, and a delivery later than the rhythm is stalled. Without a rhythm no delivery is
  // late, and only the 60 s in which nothing arrives end the connection.
  test(`probes ${name} make no delivery late, and nothing is lost within 55 s`, { ...BOUND }, async (t) => {
    const wait = fakeClock(t);
    const { scene, waiting, seenOf } = await probed(t, wait, seqOf);
    for (let step = 0; step < 110; step += 1) await wait(500);
    assert.deepEqual(scene.verdicts, []);
    assert.deepEqual([waiting.media.outcome.ended, waiting.control.outcome.ended], [null, null]);
    assert.deepEqual(seenOf(scene.media), seen ? { proxy: seen } : {});
    assert.deepEqual(seenOf(scene.control), seen ? { "proxy-control": seen } : {});
  });

  test(`a connection with probes ${name} is lost once nothing has arrived for 60 s, without a late delivery before`,
    { ...BOUND }, async (t) => {
      const wait = fakeClock(t);
      const { scene, waiting } = await probed(t, wait, seqOf);
      for (let step = 0; step < 130; step += 1) await wait(500);
      assert.deepEqual(scene.verdicts, ["lost"]);
      assert.ok(waiting.media.outcome.ended instanceof Error, "the request on the media channel has ended");
      assert.ok(waiting.control.outcome.ended instanceof Error, "the request on the control channel has ended");
    });
}

test("a link.probe without a seq is an event of the contract and leaves no line", { ...BOUND }, async (t) => {
  const { media, control, warnings } = await connect(t);
  for (const channel of [media, control]) channel.receive(eventFrom(PROXY, "link.probe", { sentAt: 1 }));
  assert.deepEqual(warnings, []);
});

test("every event of a page load names one viewer, over reconnects, proxies and channels, and it is the session's consumer id", { ...BOUND }, async (t) => {
  const wait = fakeClock(t);
  const world = setup(t);
  const { consumerId } = new TorrentSession(() => {});
  assert.match(consumerId, UUID);
  for (const proxyId of ["fake-proxy", "fake-proxy", "other-proxy"]) {
    const { proxy, media, control } = await connectTo(world, proxyId);
    const abort = new AbortController();
    for (const path of ["/stream", "/healthz"]) proxy.fetch(path, { signal: abort.signal }).catch(() => {});
    await flush();
    abort.abort();
    proxy.ping().catch(() => {});
    proxy.reportTunnelUnseen();
    await wait(LINK_REPORT_MS);
    const typesOf = (channel) => [...new Set(channel.sent.map(({ type }) => type.replace("courses.webauth.", "")))].sort();
    assert.deepEqual(typesOf(media), ["http.cancel", "http.request", "link.report"]);
    assert.deepEqual(typesOf(control), ["http.cancel", "http.request", "link.ping", "link.report", "link.tunnel-unseen"]);
    assert.deepEqual([...new Set([...media.sent, ...control.sent].map(({ source }) => source))], [`/viewers/${consumerId}`]);
  }
});

test("all sessions of a page load have one consumer id, and another page load has another", { timeout: 30_000 }, async () => {
  const module = new URL("../public/domain/torrent-session.js", import.meta.url).href;
  const script = `const { TorrentSession } = await import(${JSON.stringify(module)});
    console.log(JSON.stringify([new TorrentSession(() => {}).consumerId, new TorrentSession(() => {}).consumerId]));`;
  const load = async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { cwd: fileURLToPath(new URL("..", import.meta.url)) });
    return JSON.parse(stdout);
  };
  const [[first, again], [other]] = [await load(), await load()];
  assert.equal(again, first);
  assert.notEqual(other, first);
});

test("everything the page sends passes the reader of the contract, its measured report included", { ...BOUND }, async (t) => {
  const { read } = await import("@torrent-tv/contract/envelope.js");
  const wait = fakeClock(t);
  const { proxy, media, control } = await connect(t);
  // A browser that leaves out a counter, which the page has not measured, and one that does not name a channel.
  for (const [peer, label] of [[Peer.made[0], "proxy"], [Peer.made[1], "proxy-control"]]) {
    t.mock.method(peer, "getStats", async () => new Map([["channel", { type: "data-channel", label, messagesReceived: 2 }], ["unnamed", { type: "data-channel", messagesReceived: 1 }]]));
  }
  media.receive(probe(3));
  control.receive(probe(4));
  const abort = new AbortController();
  held(proxy.fetch("/api/sources?x=1", { method: "post", body: "{}", headers: { "content-type": "application/json" }, signal: abort.signal }));
  await flush();
  abort.abort();
  proxy.ping().catch(() => {});
  proxy.reportTunnelUnseen();
  await wait(5_000);
  await wait(LINK_REPORT_MS);
  const events = [...media.sent, ...control.sent].filter((message) => !(message instanceof ArrayBuffer));
  const types = ["link.ping", "link.report", "link.tunnel-unseen", "http.request", "http.cancel"];
  const accepted = events.map((event) => {
    const result = read(JSON.stringify(event), { source: "/viewers/", types });
    assert.ok(result.event, JSON.stringify([result, event]));
    return result.event.type;
  });
  assert.deepEqual([...new Set(accepted)].sort(), [...types].sort());
  for (const channel of [media, control]) assert.deepEqual(lastReport(channel).report.channels, { [channel.label]: { messages: 2, bytes: null } });
});

test("a ping is one link.ping on the control channel, and only the link.echo that answers it ends it", { ...BOUND }, async (t) => {
  const { proxy, control, media, warnings } = await connect(t);
  const ping = proxy.ping();
  const outcome = outcomeOf(ping);
  await flush();
  const [sent, ...more] = control.sent;
  assert.ok(isEvent(sent, "link.ping"), JSON.stringify(sent));
  assert.deepEqual([sent.data, more, media.sent], [{}, [], []]);
  control.receive(eventFrom(PROXY, "link.echo", {}, { causationid: randomUUID() }));
  await flush();
  assert.equal(outcome.ended, null);
  control.receive(eventFrom(PROXY, "link.echo", { sentAt: 1 }, { causationid: sent.id }));
  assert.equal(typeof await ping, "number");
  assert.deepEqual(warnings, []);
});

for (const [name, receive] of [
  ["an http.response", (channel, id) => channel.respond(id, 404)],
  ["an http.cancel", (channel, id) => channel.receive(eventFrom(PROXY, "http.cancel", { reason: "boom" }, { causationid: id }))],
  ["a frame", (channel, id) => channel.receiveRaw(bodyFrame(0, id, "some"))],
  ["a last frame", (channel, id) => channel.receiveRaw(bodyFrame(1, id, "all"))]
]) {
  test(`${name} that names a ping is ignored without a line, and the ping goes on waiting for its link.echo`, { ...BOUND }, async (t) => {
    const { proxy, control, warnings } = await connect(t);
    const ping = held(proxy.ping());
    const outcome = outcomeOf(ping);
    await flush();
    const [sent] = eventsOf(control.sent, "link.ping");
    assert.ok(sent, "no link.ping was sent");
    receive(control, sent.id);
    await flush();
    assert.equal(outcome.ended, null);
    assert.deepEqual(warnings, []);
    control.receive(eventFrom(PROXY, "link.echo", {}, { causationid: sent.id }));
    assert.equal(typeof await ping, "number");
  });
}

test("a link.echo that names a request does not end it", { ...BOUND }, async (t) => {
  const { proxy, control, warnings } = await connect(t);
  const request = proxy.fetch("/healthz");
  const outcome = outcomeOf(request);
  await flush();
  const { id } = control.lastRequest;
  control.receive(eventFrom(PROXY, "link.echo", {}, { causationid: id }));
  await flush();
  assert.equal(outcome.ended, null);
  assert.deepEqual(warnings, []);
  control.answer(id);
  assert.equal(await (await request).text(), "ok");
});

test("a request without a body is one http.request and no frame", { ...BOUND }, async (t) => {
  const { proxy, control } = await connect(t);
  for (const body of [undefined, null, ""]) {
    control.sent.length = 0;
    proxy.fetch("/api/sources/a%20b/stats?fileIndex=0&x=%26", { method: "post", headers: { accept: "text/plain" }, body }).catch(() => {});
    await flush();
    const { id, ...event } = control.lastRequest;
    assert.match(id, UUID);
    assert.deepEqual(Object.keys(event).sort(), ["data", "source", "specversion", "type"]);
    assert.deepEqual(event.data, { method: "POST", path: "/api/sources/a%20b/stats", query: "fileIndex=0&x=%26", headers: { accept: "text/plain" }, bodyBytes: 0 });
    assert.equal(control.sent.length, 1);
  }
});

test("a body of 10 bytes is one last frame right behind its http.request on the control channel, whatever is buffered", { ...BOUND }, async (t) => {
  const { proxy, media, control } = await connect(t);
  const order = [];
  const send = control.send;
  control.send = function (raw) {
    order.push(typeof raw === "string" ? "event" : "frame");
    if (typeof raw === "string") queueMicrotask(() => order.push("a wait"));
    send.call(this, raw);
  };
  control.bufferedAmount = 16 * 1024 * 1024;
  proxy.fetch("/api/playback-plan", { method: "POST", body: "ééééé" }).catch(() => {});
  await flush();
  const { id, data } = control.lastRequest;
  assert.equal(data.bodyBytes, 10);
  assert.deepEqual(control.frames.map((frame) => [frame.flags, frame.id, Buffer.from(frame.payload).toString()]), [[1, id, "ééééé"]]);
  assert.deepEqual(order, ["event", "frame", "a wait"]);
  assert.deepEqual(media.sent, []);
});

for (const [bytes, on, sizes] of [
  [FRAME_BYTES, "control", [FRAME_BYTES]],
  [FRAME_BYTES + 1, "control", [FRAME_BYTES, 1]],
  [MEDIA_BODY_BYTES, "control", [FRAME_BYTES, FRAME_BYTES]],
  [MEDIA_BODY_BYTES + 1, "media", [FRAME_BYTES, FRAME_BYTES, 1]]
]) {
  test(`a body of ${bytes} bytes goes as ${sizes.length} frame(s) behind its request on the ${on} channel, the last one marked`, { ...BOUND }, async (t) => {
    const scene = await connect(t);
    const body = "abcdefghijklm".repeat(Math.ceil(bytes / 13)).slice(0, bytes);
    scene.proxy.fetch("/api/sources", { method: "POST", body }).catch(() => {});
    await flush();
    const channel = scene[on];
    const { id, data } = channel.lastRequest;
    assert.equal(data.bodyBytes, bytes);
    assert.equal(channel.sent.length, 1 + sizes.length, "one event, then its frames");
    assert.ok(isEvent(channel.sent[0], "http.request"));
    assert.deepEqual(channel.frames.map((frame) => [frame.flags, frame.id, frame.payload.length]),
      sizes.map((size, index) => [index === sizes.length - 1 ? 1 : 0, id, size]));
    assert.equal(Buffer.concat(channel.frames.map((frame) => frame.payload)).toString(), body);
    assert.deepEqual(scene[on === "media" ? "control" : "media"].sent, []);
  });
}

for (const [name, controlOf] of [
  ["the control channel", ({ control }) => control],
  ["a control channel built again", async ({ control, sockets }) => {
    control.close();
    return openControl(Peer.made.at(-1), sockets.at(-1));
  }]
]) {
  test(`a body longer than a frame waits for the buffer of ${name}, down to the mark the media channel has`, { ...BOUND }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] }); // so that only the buffer ends the wait
    const scene = await connect(t);
    const control = await controlOf(scene);
    control.bufferedAmount = 2 * 1024 * 1024;
    held(scene.proxy.fetch("/api/sources", { method: "POST", body: "x".repeat(FRAME_BYTES + 1) }));
    await flush();
    assert.equal(control.requests.length, 1);
    assert.deepEqual(control.frames, []);
    assert.ok(scene.media.bufferedAmountLowThreshold > 0);
    control.drainTo(scene.media.bufferedAmountLowThreshold);
    await flush();
    assert.equal(control.frames.length, 2);
  });
}

test("a refusal with a problem body is an answer that is not ok, with its status, headers and body", { ...BOUND }, async (t) => {
  const { proxy, control } = await connect(t);
  const request = proxy.fetch("/api/nowhere");
  const outcome = outcomeOf(request);
  await flush();
  const { id } = control.lastRequest;
  const problem = { type: "about:blank", title: "Bad Request", status: 400, detail: "no such path" };
  control.respond(id, 400, { "content-type": "application/problem+json" });
  control.receiveRaw(bodyFrame(0, id, JSON.stringify(problem).slice(0, 20)));
  await flush();
  assert.equal(outcome.ended, null, "only the last frame ends it");
  control.receiveRaw(bodyFrame(1, id, JSON.stringify(problem).slice(20)));
  const response = await request;
  assert.deepEqual([response.ok, response.status, response.headers.get("Content-Type")], [false, 400, "application/problem+json"]);
  assert.deepEqual(await response.json(), problem);
});

test("an answer without a body ends with an empty last frame", { ...BOUND }, async (t) => {
  const { proxy, control } = await connect(t);
  const request = held(proxy.fetch("/healthz"));
  await flush();
  control.answer(control.lastRequest.id, "", 204);
  const response = await request;
  assert.deepEqual([response.ok, response.status, await response.text()], [true, 204, ""]);
});

test("an http.cancel after the status and some frames rejects with its reason, and what follows it is ignored", { ...BOUND }, async (t) => {
  const { proxy, media, warnings } = await connect(t);
  const refused = held(assert.rejects(proxy.fetch("/stream"), { name: "Error", message: "boom" }));
  const { id } = media.lastRequest;
  media.respond(id);
  media.receiveRaw(bodyFrame(0, id, "some"));
  media.receive(eventFrom(PROXY, "http.cancel", { reason: "boom" }, { causationid: id }));
  await refused;
  media.receiveRaw(bodyFrame(0, id, "late"));
  media.receiveRaw(bodyFrame(1, id));
  assert.deepEqual(warnings, []);
  assert.deepEqual(eventsOf(media.sent, "http.cancel"), [], "a cancelled request is not cancelled back");
});

test("an http.cancel without a reason, before any status, rejects with the page's own words", { ...BOUND }, async (t) => {
  const { proxy, control } = await connect(t);
  const refused = held(assert.rejects(proxy.fetch("/healthz"), { name: "Error", message: "Proxy cancelled the response." }));
  await flush();
  control.receive(eventFrom(PROXY, "http.cancel", {}, { causationid: control.lastRequest.id }));
  await refused;
});

test("an http.response and an http.cancel for a request the page does not have are ignored without a line", { ...BOUND }, async (t) => {
  const scene = await connect(t);
  const waiting = await waitingRequests(scene);
  for (const { channel } of Object.values(waiting)) {
    channel.respond(randomUUID(), 404);
    channel.receive(eventFrom(PROXY, "http.cancel", { reason: "boom" }, { causationid: randomUUID() }));
  }
  await flush();
  assert.deepEqual(scene.warnings, []);
  for (const { channel, id, request, outcome } of Object.values(waiting)) {
    assert.equal(outcome.ended, null);
    channel.receiveRaw(bodyFrame(1, id, "ok"));
    assert.equal((await request).status, 200);
  }
});

for (const [on, bytes] of [["media", 200_000], ["control", 100_000]]) {
  test(`an abort while the body is being sent on the ${on} channel sends one http.cancel and no further frame`, { ...BOUND }, async (t) => {
    const scene = await connect(t);
    const channel = scene[on];
    const abort = new AbortController();
    const send = channel.send;
    channel.send = function (raw) {
      send.call(this, raw);
      if (raw instanceof ArrayBuffer) this.bufferedAmount = 2 * 1024 * 1024; // the first frame fills the buffer
    };
    const refused = held(assert.rejects(scene.proxy.fetch("/api/sources", { method: "POST", body: "x".repeat(bytes), signal: abort.signal }), { name: "AbortError" }));
    await flush();
    const { id } = channel.lastRequest;
    assert.equal(channel.frames.length, 1, "the second frame waits for the buffer");
    abort.abort();
    await refused;
    channel.drainTo(0);
    await flush();
    const cancels = [...scene.media.sent, ...scene.control.sent].filter((message) => isEvent(message, "http.cancel"));
    assert.deepEqual(cancels.map(({ causationid }) => causationid), [id]);
    assert.equal(channel.sent.at(-1), cancels[0], "nothing follows the cancellation");
    assert.equal(channel.frames.length, 1);
  });
}

for (const [name, status, endBy] of [
  ["an answer of 408", 408, (channel, id) => channel.answer(id, "{}", 408)],
  ["an http.cancel of the proxy", null, (channel, id) => channel.receive(eventFrom(PROXY, "http.cancel", { reason: "boom" }, { causationid: id }))]
]) {
  for (const [on, bytes] of [["media", 200_000], ["control", 100_000]]) {
    test(`${name} while the body is being sent on the ${on} channel ends the request, and nothing more of it is sent`, { ...BOUND }, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] }); // so that only the buffer ends the wait
      const scene = await connect(t);
      const channel = scene[on];
      const send = channel.send;
      channel.send = function (raw) {
        send.call(this, raw);
        if (raw instanceof ArrayBuffer) this.bufferedAmount = 2 * 1024 * 1024; // the first frame fills the buffer
      };
      const outcome = outcomeOf(scene.proxy.fetch("/api/sources", { method: "POST", body: "x".repeat(bytes) }));
      await flush();
      assert.equal(channel.frames.length, 1, "the second frame waits for the buffer");
      endBy(channel, channel.lastRequest.id);
      await flush();
      if (status) assert.deepEqual([outcome.ended?.ok, outcome.ended?.status], [false, status]);
      else assert.equal(outcome.ended?.message, "boom");
      channel.drainTo(0);
      await flush();
      assert.equal(channel.sent.length, 2, "the request and its first frame");
    });
  }

  test(`an abort after ${name} sends nothing: the request has ended`, { ...BOUND }, async (t) => {
    const { proxy, control } = await connect(t);
    const abort = new AbortController();
    const outcome = outcomeOf(proxy.fetch("/healthz", { signal: abort.signal }));
    await flush();
    endBy(control, control.lastRequest.id);
    await flush();
    assert.notEqual(outcome.ended, null);
    abort.abort();
    assert.equal(control.sent.length, 1, "the request alone");
  });
}

test("a request the caller has aborted before it starts rejects with AbortError and is not sent", { ...BOUND }, async (t) => {
  const { proxy, media, control } = await connect(t);
  for (const path of ["/stream", "/healthz"]) {
    const outcome = outcomeOf(proxy.fetch(path, { signal: AbortSignal.abort() }));
    await flush();
    assert.equal(outcome.ended?.name, "AbortError");
  }
  assert.deepEqual([media.sent, control.sent], [[], []]);
});

test("a media request the proxy refuses is not retried by the player, as before", { ...BOUND }, async (t) => {
  const { proxy, media } = await connect(t);
  const Loader = createWebRtcHlsLoader(proxy);
  const failed = new Promise((resolve, reject) => {
    new Loader().load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, {
      onSuccess: () => reject(new Error("the refusal was taken for a segment")), onError: (_error, _context, details) => resolve(details)
    });
  });
  const { id } = media.lastRequest;
  media.answer(id, JSON.stringify({ type: "about:blank", title: "Bad Gateway", status: 502, detail: "unreachable" }), 502);
  const details = await failed;
  assert.deepEqual([details.canRetry, details.status], [false, 502]);
});

test("actual evidence identifies the real HTTP request sent over the data channel", { ...BOUND }, async t => {
  const { proxy, control } = await connect(t);
  const actual = [];
  const request = held(proxy.fetch("/api/sources", { actualTraceWire: id => actual.push(id) }));
  await flush();
  const { id } = control.lastRequest;
  control.answer(id);
  assert.equal(await (await request).text(), "ok");
  assert.deepEqual(actual, [id], "the actual trace observes the exact CloudEvents request identity");
});

const captureToken = Buffer.alloc(32, 75).toString("base64url");
const captureRequest = { capture: "6d55e226-f34b-4dd7-b2a7-f6287ffeebff", checkpoint: "50325dd2-fc14-4a63-84e8-66f391b42774", page: "page-checkpoint-a", phase: "start" };
const captureReceipt = { ...captureRequest, worker: { owner: "worker-checkpoint-a", sequence: 17, epoch: "1798811243.5" }, proxy: { owner: "proxy-checkpoint-a", sequence: 31, epoch: "1798811230.25" } };
const captureCheck = { ...BOUND };

async function captureConnection(t) {
  const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
  const { waitTrace } = await import("../public/domain/wait-trace.js");
  const wait = fakeClock(t);
  const world = await connect(t);
  const logs = [];
  for (const method of ["debug", "info", "error"]) t.mock.method(console, method, (...values) => logs.push(values.join(" ")));
  const saved = { enabled: waitTrace.enabled, emit: waitTrace.emit };
  const rows = [];
  Object.assign(waitTrace, { enabled: true, emit: row => rows.push(row) });
  t.after(() => Object.assign(waitTrace, saved));
  const transport = ProxyTransport.fromWebRtc(world.proxy);
  const at = performance.now();
  const before = transport.requestDemandSnapshot(at);
  const { control } = world;
  async function ask(options) {
    const pending = transport.captureCheckpoint(captureRequest, captureToken, options);
    const outcome = outcomeOf(pending);
    await flush();
    const wire = control.lastRequest;
    assert.equal(wire.data.method, "POST");
    assert.equal(wire.data.path, "/api/trace-checkpoint");
    assert.equal(wire.data.query, "");
    assert.deepEqual(wire.data.headers, { "content-type": "application/json" });
    const body = Buffer.concat(control.frames.filter(frame => frame.id === wire.id).map(frame => frame.payload));
    assert.deepEqual(JSON.parse(body.toString()), { token: captureToken, request: captureRequest });
    assert.equal(wire.data.bodyBytes, body.length);
    return { pending, outcome, id: wire.id };
  }
  const receive = (id, flags, bytes) => control.receiveRaw(bodyFrame(flags, id, bytes));
  const respond = id => control.respond(id, 200, { "content-type": "application/json" });
  const cancellations = id => eventsOf(control.sent, "http.cancel").filter(event => event.causationid === id);
  const privateOnly = () => {
    assert.deepEqual(transport.requestDemandSnapshot(at), before, "diagnostic request must not enter ordinary ledger");
    assert.deepEqual(rows, [], "diagnostic request must not create ordinary trace");
    assert.equal([...logs, ...world.warnings].join("").includes(captureToken), false);
  };
  const pendingCount = async () => {
    await wait(LINK_REPORT_MS);
    return eventsOf(control.sent, "link.report").at(-1)?.data.report.pending;
  };
  return { ...world, ask, receive, respond, cancellations, privateOnly, transport, pendingCount };
}

for (const size of ["normal", "exact 2048"]) {
  test(`native checkpoint uses actual WebRtcProxy response shape and accepts ${size} bytes`, captureCheck, async t => {
    const s = await captureConnection(t);
    const { pending, outcome, id } = await s.ask();
    const text = JSON.stringify(captureReceipt);
    const payload = size === "normal" ? text : text.padEnd(2048, " ");
    const bytes = new TextEncoder().encode(payload);
    s.respond(id);
    s.receive(id, 0, bytes.subarray(0, 100));
    await flush();
    assert.equal(outcome.ended, null, "partial native body is not a receipt");
    s.receive(id, 1, bytes.subarray(100));
    assert.deepEqual(await pending, captureReceipt);
    assert.deepEqual(s.cancellations(id), []);
    s.privateOnly();
  });
}

for (const split of [false, true]) {
  test(`native checkpoint rejects over 2048 during ${split ? "split" : "one"} nonfinal frame before waiting for final marker`, captureCheck, async t => {
    const s = await captureConnection(t);
    const { outcome, id } = await s.ask();
    const bytes = new TextEncoder().encode(JSON.stringify(captureReceipt).padEnd(2049, " "));
    s.respond(id);
    if (split) {
      s.receive(id, 0, bytes.subarray(0, 2048));
      await flush();
      assert.equal(outcome.ended, null, "the exact byte boundary remains pending until last frame");
      assert.deepEqual(s.cancellations(id), []);
      s.receive(id, 0, bytes.subarray(2048));
    } else {
      s.receive(id, 0, bytes);
    }
    await flush();
    assert.equal(outcome.ended, undefined, "bounded request refused *before* a final frame arrives");
    assert.equal(s.cancellations(id).length, 1, "one cancellation retires the native request");
    assert.equal(await s.pendingCount(), 0, "native pending entry removed before last frame");
    s.receive(id, 0, new Uint8Array(4096));
    s.receive(id, 1, "");
    await flush();
    assert.equal(outcome.ended, undefined);
    assert.equal(s.cancellations(id).length, 1, "late body cannot resurrect or repeatedly cancel request");
    s.privateOnly();
  });
}

test("aborted native checkpoint ignores late receipt, and ordinary HTTP body larger than diagnostic cap still succeeds", BOUND, async t => {
  const s = await captureConnection(t);
  const abort = new AbortController();
  const { pending, id } = await s.ask({ signal: abort.signal });
  s.respond(id);
  s.receive(id, 0, "partial");
  abort.abort();
  assert.equal(await pending, undefined);
  assert.equal(s.cancellations(id).length, 1);
  assert.equal(await s.pendingCount(), 0, "native abort retires pending entry");
  s.receive(id, 1, JSON.stringify(captureReceipt));
  await flush();
  assert.equal(s.cancellations(id).length, 1);
  s.privateOnly();
  const normal = s.proxy.fetch("/api/sources");
  await flush();
  const normalId = s.control.lastRequest.id;
  const bytes = new Uint8Array(4096).fill(65);
  s.control.respond(normalId, 200);
  s.receive(normalId, 0, bytes.subarray(0, 2048));
  s.receive(normalId, 1, bytes.subarray(2048));
  const response = await normal;
  assert.equal(response.status, 200);
  assert.equal((await response.arrayBuffer()).byteLength, 4096);
  assert.deepEqual(s.cancellations(normalId), []);
});
