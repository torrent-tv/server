import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { requestDemand } from "../public/domain/request-demand.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { bodyFrame, eventFrom, eventsOf, isEvent, proxySource, readFrame } from "./fixtures/contract-events.js";

const PATH = "/api/sources";
const PROXY = proxySource("fake-proxy");
const CHUNK = 64 * 1024;
const BODY = "é".repeat(70_000); // 140,000 UTF-8 bytes, including a short last frame.
const checkpoint = () => new Promise(resolve => setImmediate(resolve));
const held = promise => { promise.catch(() => {}); return promise; };
const payloadSize = text => new TextEncoder().encode(text).length;

async function connect(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.mock.method(console, "debug", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", () => assert.fail("wire scene must not reach network fetch"));

  let now = 100;
  const timeline = [], peers = [], sockets = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    bufferedAmount = 0;
    sent = [];
    beforeSend = null;
    afterSend = null;

    constructor(label) { super(); this.label = label; }
    send(raw) {
      const message = typeof raw === "string" ? JSON.parse(raw) : raw;
      timeline.push({ edge: "invoke", channel: this, message, at: now });
      if (this.readyState !== "open") throw new Error("Fake channel is closed");
      this.beforeSend?.(message);
      this.sent.push(message);
      this.afterSend?.(message);
      timeline.push({ edge: "accepted", channel: this, message, at: now });
      this.dispatchEvent(new Event("sent"));
    }
    open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.dispatchEvent(new Event("close"));
    }
    receive(raw) { this.dispatchEvent(new MessageEvent("message", { data: raw })); }
    answer(id) {
      this.receive(JSON.stringify(eventFrom(PROXY, "http.response", { status: 201, headers: {} }, { causationid: id })));
      this.receive(bodyFrame(1, id, "ok"));
    }
    get requests() { return eventsOf(this.sent, "http.request"); }
    get frames() { return this.sent.filter(message => message instanceof ArrayBuffer).map(readFrame); }
    waitForSent(predicate) {
      if (predicate()) return Promise.resolve();
      return new Promise(resolve => {
        const sent = () => {
          if (!predicate()) return;
          this.removeEventListener("sent", sent);
          resolve();
        };
        this.addEventListener("sent", sent);
      });
    }
    drain() {
      this.bufferedAmount = 0;
      this.dispatchEvent(new Event("bufferedamountlow"));
    }
  }
  class Peer extends EventTarget {
    channels = [];
    connectionState = "new";
    iceConnectionState = "new";

    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: "test-offer" }; }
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
  const globalsBefore = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const savedTrace = { ...waitTrace };
  Object.assign(waitTrace, { enabled: true, current: null, now: () => now,
    emit: record => timeline.push({ record, at: now }) });
  t.mock.method(performance, "now", () => now);
  requestDemand.reset();
  const proxy = new WebRtcProxy("fake-proxy");
  t.after(() => {
    proxy.close();
    waitTrace.actual.close();
    Object.assign(waitTrace, savedTrace);
    requestDemand.reset();
    for (const [key, descriptor] of globalsBefore) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  async function prepareControl(index) {
    const socket = sockets[index], channel = peers[index].channels[0];
    socket.receive({ type: "session", sessionId: `control-session-${index}` });
    await checkpoint();
    const connectionId = socket.sent.find(message => message.type === "offer")?.connectionId;
    assert.ok(connectionId, "control has its own existing signalling offer");
    socket.receive({ type: "answer", sdp: "control-answer", connectionId });
    await checkpoint();
    return channel;
  }

  const ready = held(proxy.connect());
  sockets[0].receive({ type: "session", sessionId: "media-session" });
  await checkpoint();
  sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await checkpoint();
  const media = peers[0].channels[0], control = await prepareControl(1);
  peers[0].connectionState = "connected";
  peers[0].dispatchEvent(new Event("connectionstatechange"));
  media.open();
  control.open();
  await ready;
  const transport = ProxyTransport.fromWebRtc(proxy);

  function opening(id, revision = 4) {
    const frame = { id, revision, kind: "open", startedAt: now };
    waitTrace.begin("torrent-file", now);
    waitTrace.actual.frame(frame);
    waitTrace.attempt(0, now, true);
    return { ...waitTrace.actual.capture(), seekId: viewer.seekId, generation: viewer.generation };
  }

  let viewer = { consumer: "wire-viewer", generation: 7, seekId: null };
  waitTrace.actual.setViewer(() => viewer);
  const scope = opening("wire-original");
  return {
    at(value) { assert.ok(value >= now); now = value; },
    moveViewer(generation, seekId = "wire-seek-after-replacement") { viewer = { ...viewer, generation, seekId }; },
    legacyViewer(seekId) { viewer = { consumer: viewer.consumer, seekId }; },
    opening, scope, timeline, media, control, proxy,
    replaceControl() { control.close(); return prepareControl(2); },
    fetch(options = {}) { return held(transport.fetch(PATH, { method: "POST", ...options })); },
    ledger() { return transport.requestDemandSnapshot(now); }
  };
}

function records(timeline, event, filter = () => true) {
  return timeline.map(entry => entry.record).filter(record => record?.event === event && filter(record));
}

function scopeOf({ page, action, revision, consumer, generation }) {
  return { page, action, revision, consumer, generation };
}

function demandLink(timeline, scope) {
  const links = records(timeline, "opening-link", row => row.row === "A4" && row.phase === "attach" &&
    row.scope?.action === scope.action);
  assert.equal(links.length, 1, "the actual registration demand attaches exactly one scoped opening edge");
  const [link] = links;
  assert.deepEqual(link.scope, scopeOf(scope));
  assert.ok(link.op && link.resource, "demand has an exact physical operation and lifetime");
  assert.ok(link.attempt, "demand captures its original attempt before any transport wait");
  return link;
}

function assertWireContext(native, scope) {
  const header = JSON.parse(native.data.headers["x-ttv-actual-context"]);
  assert.deepEqual(header, { page: scope.page, action: scope.action, revision: scope.revision,
    consumer: scope.consumer, seekId: scope.seekId, request: header.request });
  assert.ok(header.request);
  assert.equal(native.data.headers["x-ttv-opening-generation"], JSON.stringify(scope.generation),
    "the separate diagnostic value is the exact canonical JSON of the captured local generation");
  return header;
}

function sentWitness(timeline, scope, native) {
  const header = assertWireContext(native, scope);
  const witnesses = records(timeline, "opening-witness", row => row.row === "A4" && row.phase === "send");
  assert.equal(witnesses.length, 1, "one A4 send witness represents the successfully accepted native request");
  const [witness] = witnesses;
  assert.deepEqual(witness.scope, scopeOf(scope));
  assert.equal(witness.request, header.request);
  assert.ok(witness.link === header.request || witness.link === native.id, "send uses the exact scope request or native request locator");
  const link = demandLink(timeline, scope);
  assert.equal(witness.attempt, link.attempt);
  const index = timeline.findIndex(entry => entry.record === witness);
  const accepted = timeline.findIndex(entry => entry.edge === "accepted" && entry.message === native);
  assert.ok(accepted !== -1 && accepted < index, "send evidence follows successful native handoff, not invocation");
  assert.equal(witness.at, timeline[accepted].at);
  const cuts = records(timeline, "opening-cut", row => row.kind === "first-dispatch");
  assert.equal(cuts.length, 1);
  const [cut] = cuts;
  assert.deepEqual([cut.scope, cut.attempt, cut.request, cut.link, cut.originAt, cut.at],
    [witness.scope, witness.attempt, header.request, witness.link, scope.originAt, witness.at]);
  assert.ok(witness.sequence < cut.sequence, "first-dispatch includes the matching send witness in its prefix");
  return link;
}

function assertClosed(ledger, outcome, link, receivedBytes = 0) {
  assert.deepEqual(ledger.open, []);
  assert.deepEqual(ledger.closed.map(entry => [entry.method, entry.path, entry.link, entry.outcome, entry.receivedBytes]),
    [["POST", PATH, link, outcome, receivedBytes]]);
}

test("a registration queued behind a replacement is demand until the new control channel accepts its request",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const replacement = await s.replaceControl();
    s.at(130);
    const request = s.fetch();
    const queued = s.timeline.slice();
    const [open] = s.ledger().open;
    assert.deepEqual([open.path, open.link, open.attempt, open.receivedBytes], [PATH, "control", 1, 0]);
    assert.deepEqual([s.control.requests.length, replacement.requests.length, s.media.requests.length], [0, 0, 0]);

    s.moveViewer(9);
    s.at(220);
    replacement.open();
    await replacement.waitForSent(() => replacement.requests.length === 1);
    const [native] = replacement.requests;
    assert.equal(native.data.path, PATH);
    assert.deepEqual([s.control.requests.length, s.media.requests.length], [0, 0]);
    replacement.answer(native.id);
    const response = await request;
    assert.equal(response.status, 201);
    assert.equal(await response.text(), "ok");
    assertClosed(s.ledger(), "completed", "control", 2);

    assertWireContext(native, s.scope);
    assert.deepEqual(records(queued, "opening-witness", row => row.phase === "send"), []);
    assert.deepEqual(records(queued, "opening-cut", row => row.kind === "first-dispatch"), []);
    assert.equal(demandLink(queued, s.scope).at, 130, "demand is captured at the queued call, not on replacement open");
    sentWitness(s.timeline, s.scope, native);
  });

const refusedRequests = [
  ["a pre-aborted request", async s => {
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(s.fetch({ signal: abort.signal }), { name: "AbortError" });
    // Stage 3 closes the existing ledger in the already-aborted call, before
    // the transport can assign a route. Diagnostics still must not prove a send.
    return { outcome: "cancelled", attempts: 0, ledgerLink: null };
  }],
  ["a request aborted during the control wait", async s => {
    const replacement = await s.replaceControl();
    const abort = new AbortController();
    const request = s.fetch({ signal: abort.signal });
    abort.abort();
    await assert.rejects(request, { name: "AbortError" });
    replacement.open();
    await checkpoint();
    assert.deepEqual(replacement.requests, []);
    return { outcome: "cancelled", attempts: 0 };
  }],
  ["a request whose replacement control holder rejects readiness", async s => {
    const replacement = await s.replaceControl();
    const request = s.fetch();
    replacement.close();
    await assert.rejects(request, { message: "Control data channel closed." });
    assert.equal(s.media.readyState, "open");
    return { outcome: "failed", attempts: 0 };
  }],
  ["a request on a closed connection", async s => {
    s.proxy.close();
    await assert.rejects(s.fetch(), { message: "Data channel is not open." });
    return { outcome: "failed", attempts: 0 };
  }],
  ["a request whose native header send throws", async s => {
    const refusal = new Error("native request send refused");
    s.control.beforeSend = message => { if (isEvent(message, "http.request")) throw refusal; };
    await assert.rejects(s.fetch({ body: "é" }), error => error === refusal);
    return { outcome: "failed", attempts: 1 };
  }]
];

for (const [title, refuse] of refusedRequests) {
  test(`${title} leaves demand but no first-dispatch or upload evidence`,
    { timeout: 1_000 }, async t => {
      const s = await connect(t);
      const { outcome, attempts, ledgerLink = "control" } = await refuse(s);
      assert.equal(s.timeline.filter(entry => entry.edge === "invoke" && isEvent(entry.message, "http.request")).length, attempts);
      assert.ok(!s.timeline.some(entry => entry.edge === "accepted" && isEvent(entry.message, "http.request")));
      assertClosed(s.ledger(), outcome, ledgerLink);

      assert.deepEqual(records(s.timeline, "opening-witness", row => row.row === "A4" && row.phase === "send"), []);
      assert.deepEqual(records(s.timeline, "opening-cut", row => row.kind === "first-dispatch"), []);
      assert.deepEqual(records(s.timeline, "opening-work", row => row.row === "A4" && row.unit === "bytes" && row.done > 0), []);
      demandLink(s.timeline, s.scope);
    });
}

function bodyProof(s, native, expected) {
  const measured = records(s.timeline, "opening-work", row => row.row === "A4" && row.unit === "bytes" && row.done > 0);
  assert.ok(measured.length, "A4 observes positive accepted UTF-8 payload bytes in the actual body send path");
  const demand = sentWitness(s.timeline, s.scope, native);
  let accepted = 0;
  let acceptedAt;
  let previous = 0;
  for (const entry of s.timeline) {
    if (entry.edge === "accepted" && entry.message instanceof ArrayBuffer) {
      const frame = readFrame(entry.message);
      if (frame.id === native.id) {
        accepted += frame.payload.length;
        acceptedAt = entry.at;
      }
    }
    if (!measured.includes(entry.record)) continue;
    const record = entry.record;
    assert.deepEqual([record.op, record.resource], [demand.op, demand.resource],
      "accepted bytes belong to the exact original request, including after a later opening");
    assert.equal(record.provenance, "measured");
    assert.equal(record.done, accepted, "only successfully accepted frame payload counts, not declaration or a failed invocation");
    assert.ok(record.done >= previous, "cumulative accepted body bytes never move backwards");
    if (record.done > previous) assert.equal(record.at, acceptedAt, "new progress is timed at the native payload acceptance");
    if (record.total !== undefined) assert.equal(record.total, native.data.bodyBytes);
    if (record.remaining !== undefined) assert.equal(record.remaining, native.data.bodyBytes - record.done);
    previous = record.done;
  }
  assert.deepEqual([...new Set(measured.map(row => row.done))], expected);
}

test("a small UTF-8 body is credited only after its whole native payload frame is accepted",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const body = "é🌀";
    const request = s.fetch({ body });
    await s.control.waitForSent(() => s.control.frames.length === 1);
    const [native] = s.control.requests;
    const [frame] = s.control.frames;
    assert.equal(native.data.bodyBytes, 6);
    assert.deepEqual([frame.id, frame.flags, new TextDecoder().decode(frame.payload)], [native.id, 1, body]);
    assert.deepEqual(s.media.requests, []);
    s.control.answer(native.id);
    assert.equal((await request).status, 201);
    assertClosed(s.ledger(), "completed", "control", 2);

    bodyProof(s, native, [6]);
  });

for (const end of ["completed", "throw", "abort"]) {
  const title = end === "completed" ? "a buffered large request credits successive exact chunks through the short last frame" :
    `a buffered large request preserves only the accepted prefix after ${end === "throw" ? "a later send throws" : "abort"}`;
  test(title, { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const abort = new AbortController();
    const refusal = new Error("native second payload send refused");
    const high = 2 * 1024 * 1024;
    s.media.bufferedAmount = high;
    s.media.afterSend = message => { if (message instanceof ArrayBuffer) s.media.bufferedAmount = high; };
    const request = s.fetch({ body: BODY, signal: abort.signal });
    await s.media.waitForSent(() => s.media.requests.length === 1);
    const [native] = s.media.requests;
    assert.equal(native.data.bodyBytes, 140_000);
    assert.deepEqual(s.media.frames, []);
    assert.deepEqual(s.control.requests, []);

    s.at(160);
    s.media.drain();
    await s.media.waitForSent(() => s.media.frames.length === 1);
    const expected = [[native.id, 0, CHUNK]];
    assert.deepEqual(s.media.frames.map(frame => [frame.id, frame.flags, frame.payload.length]), expected);
    if (end === "completed") {
      s.at(200);
      const newScope = s.opening("wire-later", 5);
      assert.notEqual(newScope.action, s.scope.action);
      s.at(240);
      s.media.drain();
      await s.media.waitForSent(() => s.media.frames.length === 2);
      s.at(310);
      s.media.drain();
      await s.media.waitForSent(() => s.media.frames.length === 3);
      expected.push([native.id, 0, CHUNK], [native.id, 1, 140_000 - 2 * CHUNK]);
      s.media.answer(native.id);
      assert.equal(await (await request).text(), "ok");
      assertClosed(s.ledger(), "completed", "media", 2);
    } else if (end === "throw") {
      s.media.beforeSend = message => { if (message instanceof ArrayBuffer) throw refusal; };
      s.media.drain();
      await assert.rejects(request, error => error === refusal);
      assert.equal(s.timeline.filter(entry => entry.edge === "invoke" && entry.message instanceof ArrayBuffer).length, 2);
      assertClosed(s.ledger(), "failed", "media");
    } else {
      abort.abort();
      await assert.rejects(request, { name: "AbortError" });
      s.media.drain();
      await checkpoint();
      assert.equal(s.timeline.filter(entry => entry.edge === "invoke" && entry.message instanceof ArrayBuffer).length, 1);
      assert.deepEqual(eventsOf(s.media.sent, "http.cancel").map(row => row.causationid), [native.id]);
      assertClosed(s.ledger(), "cancelled", "media");
    }
    assert.deepEqual(s.media.frames.map(frame => [frame.id, frame.flags, frame.payload.length]), expected);
    bodyProof(s, native, end === "completed" ? [CHUNK, 2 * CHUNK, payloadSize(BODY)] : [CHUNK]);
  });
}

test("the native bridge carries independent current seek and canonical generation without fallback or opt-out leakage",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    async function send() {
      const expected = s.control.requests.length + 1;
      const request = s.fetch();
      await s.control.waitForSent(() => s.control.requests.length === expected);
      const native = s.control.requests.at(-1);
      s.control.answer(native.id);
      assert.equal((await request).status, 201);
      return native;
    }
    const first = await send();
    s.at(180);
    s.moveViewer("opening-generation-b", "actual-seek-b");
    const next = s.opening("wire-second", 5);
    const second = await send();

    s.legacyViewer("actual-seek-legacy-only");
    const legacy = await send();
    const legacyContext = JSON.parse(legacy.data.headers["x-ttv-actual-context"]);
    assert.deepEqual(legacyContext, { page: next.page, action: next.action, revision: next.revision,
      consumer: next.consumer, seekId: "actual-seek-legacy-only", request: legacyContext.request });
    assert.equal(legacy.data.headers["x-ttv-opening-generation"], undefined,
      "a provider which only supplies the existing seek has no opening generation to invent");

    for (const invalid of [null, [], {}, -1, 0.5, "invalid/string"]) {
      s.moveViewer(invalid, "actual-seek-legacy-only");
      const native = await send();
      const context = JSON.parse(native.data.headers["x-ttv-actual-context"]);
      assert.equal(context.seekId, "actual-seek-legacy-only");
      assert.ok(!Object.hasOwn(context, "generation"));
      assert.equal(native.data.headers["x-ttv-opening-generation"], undefined, "invalid diagnostic input cannot authorize a value");
    }

    waitTrace.enabled = false;
    s.moveViewer(19, "actual-seek-disabled");
    const disabled = await send();
    assert.equal(disabled.data.headers["x-ttv-actual-context"], undefined);
    assert.equal(disabled.data.headers["x-ttv-opening-generation"], undefined);
    waitTrace.enabled = true;
    const a = assertWireContext(first, s.scope);
    const b = assertWireContext(second, next);
    assert.deepEqual([a.seekId, s.scope.generation, b.seekId, next.generation],
      [null, 7, "actual-seek-b", "opening-generation-b"]);
    assert.notEqual(a.request, b.request);
    assert.notEqual(a.action, b.action);
  });

test("the separate generation header stays off registry and external fetch, while compatible proxy HTTP carries its exact context",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const received = [];
    t.mock.method(globalThis, "fetch", async (path, options) => {
      received.push({ path, headers: new Headers(options.headers) });
      return new Response("{}", { status: 200 });
    });

    assert.equal((await waitTrace.fetch("/api/proxy-clients/choose", { method: "POST" }, "A2.1")).status, 200);
    assert.equal((await waitTrace.fetch("https://external.invalid/fixture", { method: "HEAD" })).status, 200);
    const http = ProxyTransport.fromHttp("https://compatible-proxy.invalid");
    assert.equal((await http.fetch(PATH, { method: "POST" })).status, 200);
    assert.deepEqual(received.map(item => item.path), [
      "/api/proxy-clients/choose", "https://external.invalid/fixture", "https://compatible-proxy.invalid/api/sources"
    ]);
    assert.ok(received.slice(0, 2).every(item => !item.headers.has("x-ttv-opening-generation")));

    const headers = received[2].headers;
    const context = JSON.parse(headers.get("x-ttv-actual-context"));
    assert.deepEqual(context, { page: s.scope.page, action: s.scope.action, revision: s.scope.revision,
      consumer: s.scope.consumer, seekId: null, request: context.request });
    assert.equal(headers.get("x-ttv-opening-generation"), JSON.stringify(7));
  });

test("an authoritative seek change invalidates a held opening demand even when the generation and action stay the same",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const actual = waitTrace.actual;
    s.moveViewer(7, "seek-before-held-demand");
    const before = actual.capture();
    const heldDemand = actual.opening?.capture();
    const sameAuthority = actual.opening?.capture();
    s.at(180);
    s.moveViewer(7, "seek-after-held-demand");
    const after = actual.capture();
    assert.deepEqual(scopeOf(after), scopeOf(before));
    assert.deepEqual([before.seekId, after.seekId], ["seek-before-held-demand", "seek-after-held-demand"]);

    const registration = s.fetch();
    await s.control.waitForSent(() => s.control.requests.length === 1);
    const [native] = s.control.requests;
    const context = JSON.parse(native.data.headers["x-ttv-actual-context"]);
    assert.deepEqual(context, { page: after.page, action: after.action, revision: after.revision,
      consumer: after.consumer, seekId: after.seekId, request: context.request });
    s.control.answer(native.id);
    assert.equal((await registration).status, 201);
    assertClosed(s.ledger(), "completed", "control", 2);

    assert.ok(heldDemand, "the current observer captured the original real demand before the seek changed");
    assert.deepEqual(heldDemand.scope, scopeOf(before));
    assert.equal(heldDemand.legacyScope.seekId, before.seekId);
    assert.equal(actual.opening.isCurrent(heldDemand), false,
      "unchanged diagnostic generation cannot make an earlier authoritative seek current");
    const current = actual.opening.capture();
    const sameCurrentAuthority = actual.opening.capture();
    assert.deepEqual(current.scope, heldDemand.scope);
    assert.equal(current.attempt, heldDemand.attempt, "this comparison isolates only the authoritative seek change");
    assert.equal(current.legacyScope.seekId, after.seekId);
    assert.equal(actual.opening.isCurrent(current), true, "the real current seek still authorizes current observation");
    assert.equal(native.data.headers["x-ttv-opening-generation"], JSON.stringify(after.generation));

    assert.ok(sameAuthority && sameCurrentAuthority);
    assert.equal(actual.opening.sameOpeningDemand(heldDemand, sameAuthority), true,
      "separate captures of the same original authority remain one related demand");
    assert.equal(actual.opening.sameOpeningDemand(current, sameCurrentAuthority), true,
      "the genuine new authority still compares positively with its own current demand");
    assert.equal(actual.opening.sameOpeningDemand(heldDemand, current), false,
      "same opening generation, attempt, revision and action cannot relate a different authoritative seek");
  });

test("combining a held old seek demand with the new valid legacy context cannot bridge a generation or credit that request",
  { timeout: 1_000 }, async t => {
    const s = await connect(t);
    const actual = waitTrace.actual;
    s.moveViewer(7, "seek-predecessor");
    const before = actual.capture();
    const heldDemand = actual.opening?.capture();
    s.at(190);
    s.moveViewer(7, "seek-successor");
    const after = actual.capture();
    assert.deepEqual(scopeOf(after), scopeOf(before));
    assert.notEqual(after.seekId, before.seekId);

    const start = s.timeline.length;
    const mixed = actual.request(PATH, after, "A4", heldDemand);
    assert.ok(mixed);
    const expected = { page: after.page, action: after.action, revision: after.revision,
      consumer: after.consumer, seekId: after.seekId, request: mixed.context.request };
    assert.deepEqual(mixed.context, expected);
    // Send the existing valid legacy request, with the actual observer's returned
    // headers, over the native control channel. The optional bridge is not a
    // playback authority.
    const responsePromise = held(s.proxy.fetch(PATH, { method: "POST", headers: mixed.header, actualTraceWire: mixed.wire }));
    await s.control.waitForSent(() => s.control.requests.length === 1);
    const [native] = s.control.requests;
    assert.deepEqual(JSON.parse(native.data.headers["x-ttv-actual-context"]), expected);
    s.control.answer(native.id);
    const response = await responsePromise;
    assert.equal(response.status, 201);
    mixed.end("success", response);
    assert.equal(await response.text(), "ok");

    assert.ok(heldDemand, "the earlier independent demand really existed");
    assert.equal(heldDemand.legacyScope.seekId, before.seekId);
    assert.deepEqual(heldDemand.scope, scopeOf(after));
    assert.ok(mixed.openingGeneration === undefined || mixed.openingGeneration === null,
      "a new ordinary seek cannot be bridged to the wrong held opening demand");
    assert.equal(native.data.headers["x-ttv-opening-generation"], undefined);
    const typed = s.timeline.slice(start).map(entry => entry.record).filter(row => row?.event?.startsWith("opening-"));
    assert.ok(!typed.some(row => row.request === expected.request || row.row === "A4" &&
      ["opening-op", "opening-link", "opening-witness", "opening-work"].includes(row.event)),
    "the mixed seek pair creates no typed request operation or credit");
  });
