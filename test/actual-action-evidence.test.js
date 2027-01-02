import assert from "node:assert/strict";
import test from "node:test";
import { WaitTrace, waitTrace } from "../public/domain/wait-trace.js";
import { observeReadiness } from "../public/domain/readiness-observation.js";
import * as age from "../public/domain/progress-snapshot-age.js";
const actualAge = age.actualSnapshotAge;
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { FrameForecastEvidence } from "../public/domain/frame-forecast-evidence.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { Network, ProxyProcess } from "./fixtures/viewing-network.js";

/** Trace the same public wait, frame-owner and transport boundaries used by the page. */
function scene(t, global = false) {
  const clock = { now: 100 };
  const records = [];
  let id = 0;
  const options = { enabled: true, now: () => clock.now, id: () => `wait-${++id}`, emit: value => records.push(value) };
  const saved = { ...waitTrace };
  const trace = global ? waitTrace : new WaitTrace(options);
  if (global) {
    Object.assign(trace, options, { current: null, hlsObservers: new Map(), manifestParseEnds: new Map() });
    t.after(() => Object.assign(trace, saved));
  }
  let seekId = "seek-a";
  trace.actual?.setViewer(() => ({ consumer: "viewer-a", seekId }));
  trace.begin("torrent-file", clock.now);
  trace.attempt(0, clock.now, true);
  const action = { id: "frame-1", kind: "open", revision: 0, startedAt: 100, targetSeconds: null };
  trace.actual?.frame(action, trace.current);
  const rows = (event, phase) => records.filter(row => row.version === 2 && row.event === event && (!phase || row.phase === phase));
  const frame = (next, kind) => trace.actual?.frame(next, trace.current, kind);
  return { trace, clock, records, rows, frame, action, setSeek: value => { seekId = value; } };
}

test("actual evidence joins plain transport identity to one job and its terminal dependency", async t => {
  const s = scene(t, true);
  const headers = [];
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    headers.push(new Headers(options.headers));
    return { ok: true, status: 200, json: async () => ({}) };
  } });
  await transport.fetch("/api/status");
  s.setSeek("seek-b");
  await transport.fetch("/api/status?consumerId=viewer-b");
  const contexts = headers.map(header => JSON.parse(header.get("x-ttv-actual-context") ?? "null"));
  assert.ok(contexts.every(Boolean), "real transport carries request contexts before awaiting");
  assert.deepEqual(contexts.map(value => [value.consumer, value.seekId]), [["viewer-a", "seek-a"], ["viewer-b", "seek-b"]]);
  assert.notEqual(contexts[0].request, contexts[1].request);
  for (const context of contexts) {
    const identities = s.rows("identity").filter(row => row.request === context.request);
    assert.ok(identities.some(row => row.action === context.action && row.consumer === context.consumer && row.seekId === context.seekId));
    const jobs = s.rows("job").filter(row => row.job === context.request);
    assert.deepEqual(jobs.map(row => row.phase), ["begin", "end"]);
    assert.equal(jobs[1].outcome, "success");
    const edges = s.rows("dependency").filter(row => row.job === context.request);
    assert.deepEqual(edges.map(row => row.phase), ["attach", "satisfy"]);
    assert.ok(edges.every(row => row.page === context.page && row.action === context.action));
  }
});

test("actual evidence records cancelled and failed request jobs once and detaches their demand", async t => {
  const s = scene(t, true);
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async path => {
    throw path.endsWith("/cancel") ? abort : new Error("failed");
  } });
  await assert.rejects(transport.fetch("/api/cancel"), { name: "AbortError" });
  await assert.rejects(transport.fetch("/api/fail"), /failed/);
  assert.deepEqual(s.rows("job", "end").map(row => row.outcome), ["cancelled", "failed"],
    "terminal records come from the real transport's rejected promises");
  const retired = s.rows("dependency", "detach");
  assert.equal(retired.length, 2);
  assert.deepEqual(retired.map(row => row.job), s.rows("job", "end").map(row => row.job));
});

const nativeProxy = "11111111-2222-4333-8444-555555555555";
const actualContext = options => JSON.parse(new Headers(options.headers).get("x-ttv-actual-context") ?? "null");
const traceClockFor = (context, epoch = "7") => ({ ...context, owner: nativeProxy, epoch });

function timing(context) {
  return { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 1000,
    snapshotStartedAtProxyMs: 1010, snapshotCompletedAtProxyMs: 1020, responsePreparedAtProxyMs: 1030,
    ...(context ? { traceClock: traceClockFor(context) } : {}) };
}

test("prediction receipt accepts its exact current viewer but not a foreign consumer", { timeout: 5000 }, async t => {
  const s = scene(t, true);
  const process = new ProxyProcess();
  process.probes = false;
  process.answerWith(/^GET \/api\/transcode-sessions\/[^/]+\/progress$/, ({ query: search }) => {
    const query = new URLSearchParams(search);
    return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ frameForecast: {
      endpoint: "first-advancing-audio-ready-frame", phase: "active",
      action: { id: query.get("frameAction"), revision: Number(query.get("frameRevision")) },
      requestRevision: Number(query.get("frameRequest")), state: "unknown", reason: "source-measurement-unavailable",
      pointMs: null, sourceKey: "fixture", fileIndex: 0, seekId: "seek-a" } }) };
  });
  const network = new Network();
  network.arrive(process);
  /* test-double: {"collaborator":"Browser RTC and signalling sockets","reason":"unavailable-dependency","evidence":"Node has no native RTCPeerConnection; the existing Network connects the exact real WebRtcProxy to ProxyProcess without sockets or torrents.","preserves":"Actual WebRTC signalling, data-channel protocol, request headers and response identity."} */
  const globals = { RTCPeerConnection: network.RTCPeerConnection, WebSocket: network.WebSocket,
    location: new URL("https://player.invalid"), window: globalThis };
  const saved = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  /* test-double: {"collaborator":"WebRTC timer scheduler","reason":"uncontrolled-nondeterminism","evidence":"The actual connection schedules heartbeat and timeout tasks independently of the in-memory message turns.","preserves":"Real connection tasks with no wall-clock race or sleep."} */
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 11, 25) });
  const proxy = new WebRtcProxy(process.id);
  t.after(() => {
    proxy.close();
    process.viewing.close();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  await proxy.connect();
  assert.ok(proxy.isOpen, "the production WebRtcProxy opened its in-memory channel");
  const transport = ProxyTransport.fromWebRtc(proxy);
  const scope = { action: s.action, sourceKey: "fixture", fileIndex: 0, playbackEpoch: 1,
    transport, connection: transport.connection };
  const evidence = new FrameForecastEvidence(() => scope);
  const read = async consumerId => {
    const query = new URLSearchParams({ consumerId });
    const request = evidence.begin(query, { phase: "active", seekId: "seek-a", sourceKey: "fixture", fileIndex: 0 });
    assert.ok(request && evidence.current(request));
    const response = await transport.fetch(`/api/transcode-sessions/fixture/progress?${query}`);
    const { frameForecast } = await response.json();
    const admitted = evidence.receive(request, frameForecast, null);
    assert.equal(admitted?.reason, "source-measurement-unavailable", "the real product owner admits this exact frame response");
    return { response, request };
  };
  const matched = await read("viewer-a");
  const foreign = await read("viewer-b");
  const contexts = process.progressReads.map(request => actualContext(request));
  assert.equal(contexts.length, 2);
  const [ours, theirs] = contexts;
  assert.deepEqual(ours, { page: s.trace.actual.capture().page, action: s.action.id, revision: s.action.revision,
    consumer: "viewer-a", seekId: "seek-a", request: ours.request });
  assert.deepEqual(theirs, { ...ours, consumer: "viewer-b", request: theirs.request });
  assert.notEqual(ours.request, theirs.request);
  assert.notEqual(matched.request.requestRevision, foreign.request.requestRevision);
  assert.equal(s.trace.actual.capture().consumer, "viewer-a");
  for (const context of contexts) assert.ok(s.rows("identity").some(row => row.request === context.request &&
    row.frameScope && row.consumer === context.consumer), "the real transport records its native frame request identity");

  assert.equal(typeof s.trace.actual.predictionContext, "function", "the prediction receipt lookup must be exposed by the trace owner");
  assert.deepEqual(s.trace.actual.predictionContext(matched.response, matched.request), ours);
  assert.equal(s.trace.actual.predictionContext(matched.response, foreign.request), null, "a different request revision cannot donate the receipt");
  assert.equal(s.trace.actual.predictionContext(foreign.response, foreign.request), null,
    "even an admitted response for the matching action, revision and seek cannot donate a foreign viewer's receipt");
});

test("actual evidence records same-request clock brackets and frame request mapping from real response", async t => {
  const s = scene(t, true);
  const fakeResponse = { ok: true, status: 200 };
  let context;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    context = actualContext(options);
    s.clock.now = 200;
    return fakeResponse;
  } });
  const scope = s.action;
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  s.trace.actual?.clock(response, timing(context), { action: scope, requestRevision: 5, seekId: "seek-a" }, { action: scope, requestRevision: 5, seekId: "seek-a" });
  const clock = s.rows("clock").at(-1);
  assert.ok(clock, "the real received transport response becomes a captured age record");
  assert.deepEqual([clock.sentAt, clock.receiptAt, clock.ageMinMs, clock.ageMaxMs], [100, 200, 10, 90]);
  const request = s.rows("identity").find(row => row.frameScope);
  assert.ok(request, "frame forecast request must be explicitly joined to the transport identity");
  assert.equal(request.request, clock.request);
  assert.equal(request.action, clock.action);
  assert.deepEqual([clock.page, clock.revision, clock.seekId], [request.page, request.revision, request.seekId],
    "the actual clock record joins the complete request scope");
  assert.equal(clock.seekId, "seek-a");
  assert.equal(clock.owner, nativeProxy);
  assert.equal(clock.consumer, context.consumer);
});


/** A response through the actual transport, sampled at separate route/clock and opening boundaries. */
async function witnessScene(t, alter = value => value) {
  const s = scene(t, true);
  s.trace.actual.setViewer(() => ({ consumer: "viewer-a", seekId: "seek-a", generation: 1 }));
  let context;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    context = actualContext(options);
    s.clock.now = 105;
    options.actualTraceOpening?.dispatch("transport");
    s.clock.now = 190;
    return { ok: true, status: 200 };
  } });
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5", { waitProcess: "A12" });
  s.clock.now = 200;
  const scope = { action: s.action, requestRevision: 5, seekId: "seek-a" };
  const measure = alter(timing(context));
  s.trace.actual.clock(response, measure, scope, scope);
  s.clock.now = 205;
  s.trace.actual.opening.response(response)?.finish("success");
  return { ...s, context, response, measure, scope };
}

test("actual clock witnesses carry captured tuple and exact boundaries distinct from ordinary opening marks", async t => {
  const s = await witnessScene(t);
  const ordinary = s.rows("opening-witness").filter(row => row.request === s.context.request);
  assert.deepEqual(ordinary.filter(row => ["send", "receipt"].includes(row.phase)).map(row => [row.phase, row.at]),
    [["send", 105], ["receipt", 205]], "ordinary opening witnesses retain independently measured boundaries");
  const witnesses = s.rows("clock-witness");
  assert.deepEqual(witnesses.map(row => [row.phase, row.boundaryAt, row.at]), [["send", 100, 200], ["receipt", 200, 200]],
    "dedicated marks must retain exact captured times without publishing before remote identity arrives");
  const row = s.rows("clock").at(-1);
  const tuple = value => [value.page, value.action, value.revision, value.consumer, value.seekId, value.request];
  assert.deepEqual(witnesses.map(tuple), [tuple(s.context), tuple(s.context)]);
  assert.deepEqual(tuple(row), tuple(s.context));
  assert.ok(witnesses.every(mark => mark.owner === nativeProxy && mark.epoch === "7" &&
    mark.incarnation === s.context.page && mark.sequence < row.sequence));
  assert.deepEqual([row.owner, row.epoch, row.sentAt, row.receiptAt, row.receivedAt, row.preparedAt, row.ageMinMs, row.ageMaxMs],
    [nativeProxy, "7", 100, 200, 1000, 1030, 10, 90]);
});

test("reusing a captured reply does not emit a second dedicated clock witness pair", async t => {
  const s = await witnessScene(t);
  s.clock.now = 250;
  s.trace.actual.clock(s.response, s.measure, s.scope, s.scope);
  assert.deepEqual(s.rows("clock-witness").map(row => row.phase), ["send", "receipt"]);
});

for (const [label, change] of [
  ["legacy missing echo", value => { delete value.traceClock; }],
  ["missing owner", value => { delete value.traceClock.owner; }],
  ["unknown owner", value => { value.traceClock.owner = "unknown"; }],
  ["bad owner", value => { value.traceClock.owner = "https://proxy.invalid"; }],
  ["wrong page", value => { value.traceClock.page = "foreign-page"; }],
  ["wrong action", value => { value.traceClock.action = "foreign-action"; }],
  ["wrong revision", value => { value.traceClock.revision++; }],
  ["wrong consumer", value => { value.traceClock.consumer = "viewer-b"; }],
  ["wrong seek", value => { value.traceClock.seekId = "seek-b"; }],
  ["wrong request", value => { value.traceClock.request = "request-foreign"; }],
  ["wrong epoch", value => { value.traceClock.epoch = "8"; }],
  ["invalid epoch", value => { value.traceClock.epoch = "-1"; }],
  ["unexpected private field", value => { value.traceClock.url = "https://private.invalid"; }]
]) {
  test(`actual clock cannot infer native proxy evidence from ${label}`, async t => {
    const s = await witnessScene(t, value => { change(value); return value; });
    const row = s.rows("clock").at(-1);
    assert.ok(row, "incomplete knowledge remains observable");
    assert.equal(row.owner, "unknown");
    assert.equal(row.reason, "missing-identity");
    assert.equal(row.ageMinMs, undefined);
    assert.equal(row.ageMaxMs, undefined);
    assert.equal(s.rows("clock-witness").length, 0);
    assert.equal(row.request, s.context.request);
  });
}

test("actual clock does not assign proxy age to a worker snapshot with another clock epoch", async t => {
  const s = await witnessScene(t, value => ({ ...value, snapshotClockEpoch: 8 }));
  const row = s.rows("clock").at(-1);
  assert.equal(row.reason, "clock-epoch");
  assert.equal(row.ageMinMs, undefined);
  assert.equal(row.ageMaxMs, undefined);
  assert.equal(row.owner, nativeProxy, "the route identity is known even though the snapshot domain is incompatible");
});

/** Advance the browser clock only while publishing the completed observation. */
async function advancingPublicationScene(t, hasIdentity) {
  const s = scene(t, true);
  let context;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    context = actualContext(options);
    s.clock.now = 190;
    return { ok: true, status: 200 };
  } });
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  const scope = { action: s.action, requestRevision: 5, seekId: "seek-a" };
  const measure = timing(hasIdentity ? context : undefined);
  let publication = 200;
  Object.defineProperty(s.clock, "now", { configurable: true, get: () => publication++ });
  try {
    s.trace.actual.clock(response, measure, scope, scope);
  } finally {
    Object.defineProperty(s.clock, "now", { configurable: true, writable: true, value: publication });
  }
  return { ...s, context };
}

test("actual clock preserves captured witness boundaries on an advancing publication clock", async t => {
  const s = await advancingPublicationScene(t, true);
  const witnesses = s.rows("clock-witness");
  const row = s.rows("clock").at(-1);
  assert.deepEqual(witnesses.map(mark => [mark.phase, mark.boundaryAt]), [["send", 100], ["receipt", 200]],
    "both captured witnesses must be accepted even when publication advances");
  assert.ok(row, "the clock must also survive advancing publication time");
  const tuple = value => [value.page, value.action, value.revision, value.consumer, value.seekId, value.request];
  assert.deepEqual(witnesses.map(tuple), [tuple(s.context), tuple(s.context)]);
  assert.deepEqual(tuple(row), tuple(s.context));
  assert.ok(witnesses.every(mark => mark.owner === nativeProxy && mark.epoch === "7" &&
    mark.incarnation === s.context.page && mark.at >= mark.boundaryAt));
  assert.ok(witnesses[0].at > 200 && witnesses[0].at < witnesses[1].at && witnesses[1].at < row.at);
  assert.ok(witnesses[0].sequence < witnesses[1].sequence && witnesses[1].sequence < row.sequence);
  assert.deepEqual([row.owner, row.epoch, row.sentAt, row.receiptAt, row.receivedAt, row.preparedAt, row.ageMinMs, row.ageMaxMs],
    [nativeProxy, "7", 100, 200, 1000, 1030, 10, 90]);
  assert.equal(s.rows("loss").length, 0);
});

test("actual clock retains missing-identity evidence on an advancing publication clock", async t => {
  const s = await advancingPublicationScene(t, false);
  const row = s.rows("clock").at(-1);
  assert.ok(row, "the unknown clock must also survive advancing publication time");
  assert.deepEqual([row.page, row.action, row.revision, row.consumer, row.seekId, row.request],
    [s.context.page, s.context.action, s.context.revision, s.context.consumer, s.context.seekId, s.context.request]);
  assert.deepEqual([row.owner, row.reason, row.sentAt, row.receiptAt], ["unknown", "missing-identity", 100, 200]);
  assert.ok(row.at > row.receiptAt);
  assert.equal(row.ageMinMs, undefined);
  assert.equal(row.ageMaxMs, undefined);
  assert.equal(s.rows("clock-witness").length, 0);
  assert.equal(s.rows("loss").length, 0);
});

test("actual evidence marks a late receipt stale instead of relabelling it to a new action", async t => {
  const s = scene(t, true);
  let answer;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: () => new Promise(resolve => { answer = resolve; }) });
  const pending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  s.clock.now = 150;
  const replacement = { ...s.action, id: "frame-2", startedAt: 150 };
  s.frame(replacement);
  s.clock.now = 200;
  answer({ ok: true, status: 200 });
  const response = await pending;
  const old = { action: s.action, requestRevision: 5, seekId: "seek-a" };
  s.trace.actual?.clock(response, timing(), old, old, { current: false });
  const clock = s.rows("clock").at(-1);
  assert.equal(clock?.action, s.action.id, "receipt must retain the original action when it crosses replacement");
  assert.deepEqual([clock?.revision, clock?.seekId], [s.action.revision, "seek-a"], "old receipt retains original revision and seek");
  assert.equal(clock.reason, "stale-revision");
  assert.equal(clock.ageMinMs, undefined);
  assert.ok(s.rows("action", "end").some(row => row.action === s.action.id && row.outcome === "superseded"));
  assert.ok(!s.rows("action", "end").some(row => row.action === replacement.id));
});

test("actual evidence records scope mismatch when a receipt is attributed to another revision", async t => {
  const s = scene(t, true);
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => {
    s.clock.now = 200;
    return { ok: true, status: 200 };
  } });
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  const revised = { ...s.action, revision: 1 };
  s.frame(revised);
  const wrong = { action: revised, requestRevision: 5, seekId: "seek-a" };
  s.trace.actual?.clock(response, timing(), wrong, wrong);
  const clock = s.rows("clock").at(-1);
  assert.equal(clock?.reason, "revision-mismatch", "matching a request number alone does not join a different frame revision");
  assert.equal(clock.ageMinMs, undefined);
});

test("actual evidence names the absence of a required worker clock bracket", () => {
  const value = { requestId: 5, snapshotRequestId: 5, revision: 0, snapshotRevision: 0,
    requestClockEpoch: 7, snapshotClockEpoch: 7, requestStartedAt: 100, responseReceivedAt: 200,
    requestReceivedAtProxy: 1000, snapshotStartedAtProxy: 1010, snapshotCompletedAtProxy: 1020,
    responsePreparedAtProxy: 1030, workerRequired: true };
  assert.equal(actualAge?.(value)?.reason, "worker-bracket-unavailable");
  assert.equal(actualAge({ ...value, workerRequired: false }).minimumAgeMs, 10);
});

test("actual evidence relates prior picker input and selected playlist choice, with distinct terminal marks", () => {
  const clock = { now: 100 }, records = [];
  const trace = new WaitTrace({ enabled: true, now: () => clock.now, emit: row => records.push(row) });
  trace.begin("torrent-file", 100);
  const initial = records.find(row => row.version === 2 && row.event === "input" && row.phase === "begin");
  clock.now = 400;
  trace.attempt(1, 400, false);
  const selected = records.findLast(row => row.version === 2 && row.event === "input" && row.phase === "begin");
  trace.actual?.frame({ id: "selected", kind: "open", revision: 0, startedAt: 400 }, trace.current);
  const identities = records.filter(row => row.version === 2 && row.event === "identity" && row.action === "selected");
  assert.ok(initial && selected, "both real picker and selected-file input have marks");
  assert.notEqual(initial.input, selected.input);
  assert.deepEqual(new Set(identities.map(row => row.input).filter(Boolean)), new Set([initial.input, selected.input]));
  assert.equal(records.find(row => row.version === 2 && row.event === "input" && row.input === initial.input && row.phase === "end")?.outcome, "success");
  assert.equal(records.find(row => row.version === 2 && row.event === "action")?.originAt, 400);
});

test("actual evidence records failed or cancelled input and closes a stream without fabricating a frame", () => {
  const records = [];
  let now = 100;
  const trace = new WaitTrace({ enabled: true, now: () => now, emit: row => records.push(row) });
  trace.begin("torrent-file", now);
  now = 130;
  trace.finish("error");
  now = 150;
  trace.begin("magnet", now);
  now = 180;
  trace.finish("cancelled-by-viewer");
  const beforePageClose = records.filter(row => row.version === 2 && row.event === "input" && row.phase === "end");
  now = 200;
  trace.actual?.close();
  const rows = records.filter(row => row.version === 2);
  const terminal = rows.filter(row => row.event === "input" && row.phase === "end");
  assert.deepEqual(terminal.map(row => row.outcome), ["failed", "cancelled"], "no-frame failure and cancellation both retire their starting marks");
  assert.deepEqual(beforePageClose.map(row => row.outcome), ["failed", "cancelled"], "explicit viewer cancellation is recorded before page teardown");
  assert.equal(beforePageClose[1].endedAt, 180);
  assert.equal(rows.filter(row => row.event === "action" && row.outcome === "success").length, 0);
  assert.equal(rows.at(-1).event, "stream");
  assert.equal(rows.at(-1).phase, "end");
  assert.equal(rows.at(-1).highWater, rows.at(-1).sequence);
});

test("actual evidence records unique overlay and source relations and refuses duplicate observations", t => {
  const s = scene(t);
  s.trace.actual?.overlay(8);
  s.trace.actual?.overlay(8);
  s.trace.actual?.bind({ source: "fixture-source", file: 2 });
  s.trace.actual?.bind({ source: "fixture-source", file: 2 });
  const identity = s.rows("identity");
  assert.equal(identity.filter(row => row.overlaySequence === 8).length, 1, "observing the same overlay sequence creates only one edge");
  assert.equal(identity.filter(row => row.source === "fixture-source").length, 1);
  assert.equal(identity.filter(row => row.file === 2).length, 1);
});

/** The viewer's store as the media loader reads it: the present seek and the wait for its answer. */
function loaderStore(id) {
  return { present: { id }, untilAnswered: async () => {} };
}

/** A transport whose requests the test settles one by one; `sent(n)` resolves once the n-th is sent. */
function heldTransport() {
  const attempts = [];
  const waiting = new Map();
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: (_path, options) => new Promise((resolve, reject) => {
    attempts.push({ headers: new Headers(options.headers), resolve, reject });
    options.actualTraceWire?.(`wire-${attempts.length}`);
    waiting.get(attempts.length)?.();
  }) });
  const sent = count => new Promise(resolve => {
    if (attempts.length >= count) resolve();
    else waiting.set(count, resolve);
  });
  return { transport, attempts, sent };
}

const contextOf = attempt => JSON.parse(attempt.headers.get("x-ttv-actual-context") ?? "null");
const replaced = () => Object.assign(new Error("replaced"), { name: "TransportReplacedError" });
const answered = () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) });

function loadSegment(transport, store) {
  const Loader = createWebRtcHlsLoader(transport, "viewer-a", store);
  return new Promise((resolve, reject) => new Loader().load(
    { url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, { onSuccess: resolve, onError: reject }));
}

test("actual evidence retains HLS reissued demand's captured action across a changed page action",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const { transport, attempts, sent } = heldTransport();
    const store = loaderStore("seek-a");
    const result = loadSegment(transport, store);
    await sent(1);
    s.clock.now = 150;
    s.frame({ ...s.action, id: "frame-2", startedAt: 150 });
    s.setSeek("seek-b");
    store.present = { id: "seek-b" };
    attempts[0].reject(replaced());
    await sent(2);
    attempts[1].resolve(answered());
    await result;
    const contexts = attempts.map(contextOf);
    assert.ok(contexts.every(Boolean), "both real loader attempts carry a scoped context");
    assert.deepEqual(contexts.map(value => [value.action, value.revision, value.seekId]),
      [["frame-1", 0, "seek-a"], ["frame-1", 0, "seek-a"]], "the old demand cannot acquire a replacement's identity");
    assert.notEqual(contexts[0].request, contexts[1].request, "transport incarnations remain distinct");
    assert.deepEqual(s.rows("job", "end").map(row => row.outcome), ["cancelled", "success"]);
    assert.deepEqual(s.rows("identity").filter(row => row.transport).map(row => row.transport), ["wire-1", "wire-2"]);
  });

test("actual evidence gives a media request that waited for the seek's answer the action of the moment it is sent",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const { transport, attempts, sent } = heldTransport();
    let answerSeek;
    const answer = new Promise(resolve => { answerSeek = resolve; });
    s.setSeek("seek-b");
    const result = loadSegment(transport, { present: { id: "seek-b" }, untilAnswered: () => answer });
    s.clock.now = 150;
    s.frame({ ...s.action, revision: 1 });
    assert.equal(attempts.length, 0, "nothing is sent before the answer");
    answerSeek();
    await sent(1);
    attempts[0].resolve(answered());
    await result;
    const context = contextOf(attempts[0]);
    assert.ok(context, "the request carries a scoped context");
    assert.deepEqual([context.action, context.revision, context.seekId], ["frame-1", 1, "seek-b"]);
  });

test("actual evidence keeps a media request sent with no observed action outside a later one when it is sent again",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    s.trace.actual.finish("success");
    const { transport, attempts, sent } = heldTransport();
    const result = loadSegment(transport, loaderStore("seek-a"));
    await sent(1);
    s.frame({ ...s.action, id: "frame-2", startedAt: 150 });
    attempts[0].reject(replaced());
    await sent(2);
    attempts[1].resolve(answered());
    await result;
    assert.deepEqual(attempts.map(contextOf), [null, null]);
    assert.equal(s.rows("job", "begin").length, 0);
  });

test("actual evidence states no seek, in a written key, before the page has given its viewer",
  () => {
    const trace = new WaitTrace({ enabled: true, now: () => 100, emit: () => {} });
    trace.actual.frame({ id: "frame-1", kind: "open", revision: 0, startedAt: 100 }, null);
    const context = trace.actual.request("/api/status")?.context;
    assert.ok(context, "a request of an observed action has a context");
    assert.ok(Object.hasOwn(context, "seekId"));
    assert.equal(context.seekId, null);
  });

/** Send one request under the seek `sent`, and give its answer to the clock with these two scopes. */
async function clockedAnswer(s, sent, requestScope, forecastScope) {
  s.setSeek(sent);
  let context;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    context = actualContext(options);
    s.clock.now += 100;
    return { ok: true, status: 200 };
  } });
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  const frame = { action: s.action, requestRevision: 5 };
  s.trace.actual.clock(response, timing(context), { ...frame, ...requestScope }, { ...frame, ...forecastScope });
  return s.rows("clock").at(-1);
}

test("actual evidence gives no age to an answer whose request scope or forecast has another seek, null included",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const under = seekId => ({ seekId });
    const cases = [
      ["the forecast names an earlier seek", "seek-b", under("seek-b"), under("seek-a")],
      ["the forecast names no seek", "seek-b", under("seek-b"), under(null)],
      ["the request scope has an earlier seek", "seek-b", under("seek-a"), under("seek-b")],
      ["the request scope has no seek", "seek-b", under(null), under("seek-b")],
      ["sent before any seek, the forecast names one", null, under(null), under("seek-a")],
      ["sent before any seek, the request scope has one", null, under("seek-a"), under(null)],
      ["sent before any seek, the forecast says nothing", null, under(null), {}],
      ["sent before any seek, the request scope says nothing", null, {}, under(null)]
    ];
    for (const [name, sent, requestScope, forecastScope] of cases) {
      const clock = await clockedAnswer(s, sent, requestScope, forecastScope);
      assert.ok(clock, `${name}: the answer leaves a clock`);
      assert.deepEqual([clock.seekId, clock.reason, clock.ageMinMs, clock.ageMaxMs],
        [sent, "request-mismatch", undefined, undefined], name);
    }
  });

test("actual evidence states the age of an answer to a request sent before the first seek",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const clock = await clockedAnswer(s, null, { seekId: null }, { seekId: null });
    assert.ok(clock, "the answer leaves a clock");
    assert.deepEqual([clock.seekId, clock.reason, clock.ageMinMs, clock.ageMaxMs], [null, undefined, 10, 90]);
  });

/**
 * One progress read of the real session under the seek `seek-a`, whose answer names `answerSeek`.
 * `beforeAnswer` runs while the request is under way.
 */
async function progressRead(s, { answerSeek, waited = true, beforeAnswer = () => {} }) {
  const scope = { action: s.action, sourceKey: "fixture", fileIndex: 0, playbackEpoch: 1 };
  const answered = scope.action;
  const viewing = { present: { id: "seek-a" } };
  const session = new TorrentSession(() => {}, { viewing, frameEvidence: new FrameForecastEvidence(() => waited ? scope : null) });
  const progressUrl = "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer-a";
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (path, options) => {
    const params = new URL(path, "https://proxy.invalid").searchParams;
    beforeAnswer(viewing, scope);
    s.clock.now = 200;
    return { ok: true, status: 200, json: async () => ({
      state: "running", seekId: answerSeek, snapshotTransport: timing(actualContext(options)),
      frameForecast: { endpoint: "first-advancing-audio-ready-frame",
        action: { id: answered.id, revision: answered.revision },
        requestRevision: Number(params.get("frameRequest")), sourceKey: scope.sourceKey,
        fileIndex: scope.fileIndex, seekId: answerSeek, phase: "active", state: "available", reason: null, pointMs: null }
    }) };
  } });
  session.activeProgressPoll = { progressUrl, fetchFn: path => transport.fetch(path) };
  const progress = await session.fetchActiveTranscodeProgress();
  return { progress, mark: s.rows("clock").at(-1) };
}

test("actual evidence uses the active progress producer's own accepted request and capture brackets",
  async t => {
    const s = scene(t, true);
    const { mark } = await progressRead(s, { answerSeek: "seek-a" });
    assert.equal(mark?.action, s.action.id, "the real active progress producer records its response");
    assert.deepEqual([mark.revision, mark.seekId], [s.action.revision, "seek-a"], "the real active progress request binds revision and seek");
    assert.equal(mark.ageMinMs, 10);
    assert.equal(mark.ageMaxMs, 90);
  });

for (const [name, read] of [
  ["that names an earlier seek", { answerSeek: "seek-old" }],
  ["that arrives after another seek was written", { answerSeek: "seek-a", beforeAnswer: viewing => { viewing.present = { id: "seek-b" }; } }]
]) {
  test(`actual evidence records a dropped progress answer ${name} with the seek it was asked under and no age`,
    async t => {
      const s = scene(t, true);
      const { progress, mark } = await progressRead(s, read);
      assert.equal(progress, null, "the answer says nothing of the place the viewer is at");
      assert.ok(mark, "the dropped answer still leaves a clock");
      assert.deepEqual([mark.seekId, mark.reason, mark.ageMinMs, mark.ageMaxMs], ["seek-a", "stale-revision", undefined, undefined]);
    });
}

for (const [name, read] of [
  ["that names the seek written while it was under way, with no frame waited for",
    { answerSeek: "seek-b", waited: false, beforeAnswer: viewing => { viewing.present = { id: "seek-b" }; } }],
  ["that arrives after the frame action was revised under the same seek",
    { answerSeek: "seek-a", beforeAnswer: (_viewing, scope) => { scope.action = { ...scope.action, revision: scope.action.revision + 1 }; } }]
]) {
  test(`actual evidence records a progress answer ${name} as stale and with no age`, { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const { mark } = await progressRead(s, read);
    assert.ok(mark, "the answer leaves a clock");
    assert.deepEqual([mark.seekId, mark.reason, mark.ageMinMs, mark.ageMaxMs], ["seek-a", "stale-revision", undefined, undefined]);
  });
}

test("actual evidence retires a finished action without attributing later plain transport work to it", async t => {
  const s = scene(t, true);
  s.clock.now = 150;
  s.trace.actual?.finish("success", 140);
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    assert.equal(new Headers(options.headers).get("x-ttv-actual-context"), null, "background work has no completed action scope");
    return { ok: true, status: 200 };
  } });
  await transport.fetch("/api/status");
  assert.equal(s.rows("action", "end").filter(row => row.outcome === "success").length, 1);
  assert.equal(s.rows("job", "begin").length, 0);
});

test("actual evidence coalesces repeated observations of the same original input mark", () => {
  const clock = { now: 100 }, records = [];
  const trace = new WaitTrace({ enabled: true, now: () => clock.now, emit: row => records.push(row) });
  trace.begin("torrent-file", 100);
  // Loading receives the same original picker mark after parsing. Repeating
  // that fact is not another viewer action or another source input.
  clock.now = 200;
  trace.actual?.input("open", 100);
  trace.actual?.input("open", 100);
  trace.actual?.frame({ id: "frame-1", kind: "open", revision: 0, startedAt: 100 }, trace.current);
  const begins = records.filter(row => row.version === 2 && row.event === "input" && row.phase === "begin");
  assert.equal(begins.length, 1, "re-observation does not manufacture input actions");
  assert.equal(begins[0].originAt, 100);
});

test("actual evidence uses a fresh private alias after a different source or after source removal", t => {
    const s = scene(t);
    const rawA = "torrent:private-first-source";
    const rawB = "torrent:private-second-source";
    s.trace.actual?.source(rawA);
    const first = s.rows("identity").findLast(row => row.source)?.source;
    s.trace.actual?.source(rawB);
    const second = s.rows("identity").findLast(row => row.source)?.source;
    s.trace.actual?.source(null);
    s.trace.actual?.source(rawB);
    const restarted = s.rows("identity").findLast(row => row.source)?.source;
    assert.ok(typeof first === "string" && typeof second === "string" && typeof restarted === "string",
      "all selected sources have an explicit opaque identity");
    assert.equal(new Set([first, second, restarted]).size, 3, "a replacement and a removed source do not inherit another source's alias");
    assert.ok(!JSON.stringify(s.records.filter(row => row.version === 2)).includes(rawA));
    assert.ok(!JSON.stringify(s.records.filter(row => row.version === 2)).includes(rawB));
  });

test("actual evidence labels unrepresentable proxy clock epochs unavailable instead of losing the observation", async t => {
    const s = scene(t, true);
    for (const epoch of [-1, 1e21]) {
      const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => {
        s.clock.now += 100;
        return { ok: true, status: 200 };
      } });
      const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
      const scope = { action: s.action, requestRevision: 5, seekId: "seek-a" };
      s.trace.actual?.clock(response, { ...timing(), clockEpoch: epoch, snapshotClockEpoch: epoch }, scope, scope);
      const mark = s.rows("clock").at(-1);
      assert.equal(mark?.epoch, "unknown", "clock epoch must be bounded and nonnegative");
      assert.equal(mark.reason, "clock-epoch");
      assert.equal(mark.ageMinMs, undefined);
      assert.equal(mark.ageMaxMs, undefined);
    }
    assert.equal(s.rows("clock").length, 2, "both invalid readings leave a clock observation with explicit reason");
  });

test("actual evidence rejects an otherwise ordered but negative monotonic clock interval", () => {
    const value = { requestId: 5, snapshotRequestId: 5, revision: 0, snapshotRevision: 0,
      requestClockEpoch: 7, snapshotClockEpoch: 7, requestStartedAt: 100, responseReceivedAt: 200,
      requestReceivedAtProxy: -1000, snapshotStartedAtProxy: -990, snapshotCompletedAtProxy: -980,
      responsePreparedAtProxy: -970 };
    assert.equal(actualAge?.(value)?.reason, "invalid-interval", "clock ordering alone cannot admit a negative monotonic mark");
  });

test("actual evidence keeps reused frame-query names in their captured revision and seek across late receipt",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const attempts = [];
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: (_path, options) => new Promise(resolve => {
      const header = new Headers(options.headers).get("x-ttv-actual-context");
      attempts.push({ resolve, context: JSON.parse(header ?? "null") });
    }) });
    const previous = { action: s.action, requestRevision: 5, seekId: "seek-a" };
    const oldPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
    s.clock.now = 150;
    const renewed = { ...s.action, revision: 1 };
    s.frame(renewed);
    s.setSeek("seek-b");
    const current = { action: renewed, requestRevision: 5, seekId: "seek-b" };
    const currentPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=1&frameRequest=5");
    s.clock.now = 200;
    attempts[0].resolve({ ok: true, status: 200 });
    const oldResponse = await oldPending;
    s.trace.actual?.clock(oldResponse, timing(), previous, previous, { current: false });
    s.clock.now = 250;
    attempts[1].resolve({ ok: true, status: 200 });
    const currentResponse = await currentPending;
    s.trace.actual?.clock(currentResponse, timing(attempts[1].context), current, current);
    const observations = s.rows("clock");
    assert.equal(observations.length, 2, "the actual producer emits both receipts separately despite reused frame request number");
    const context = value => [value.page, value.action, value.revision, value.seekId, value.request];
    assert.deepEqual(observations.map(context), attempts.map(row => context(row.context)),
      "each serialized clock is joined to the exact issued request scope including revision and seek");
    assert.deepEqual(observations.map(row => row.seekId), ["seek-a", "seek-b"]);
    assert.notEqual(observations[0].request, observations[1].request);
    assert.equal(observations[0].reason, "stale-revision");
    assert.equal(observations[0].ageMinMs, undefined);
    assert.equal(observations[1].reason, undefined);
    assert.deepEqual([observations[1].ageMinMs, observations[1].ageMaxMs], [10, 90]);

    // A reply with the same query/revision but a foreign seek is not a
    // valid observation of the request that reached this transport.
    s.clock.now = 300;
    const wrongPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=1&frameRequest=5");
    s.clock.now = 400;
    attempts[2].resolve({ ok: true, status: 200 });
    const wrongResponse = await wrongPending;
    s.trace.actual?.clock(wrongResponse, timing(), current, { ...current, seekId: "seek-a" });
    const wrong = s.rows("clock").at(-1);
    assert.deepEqual(context(wrong), context(attempts[2].context), "mismatched response cannot rewrite the original issued seek");
    assert.ok(typeof wrong.reason === "string" && wrong.reason.length > 0, "a foreign forecast seek has an explicit invalid reason");
    assert.equal(wrong.ageMinMs, undefined);
    assert.equal(wrong.ageMaxMs, undefined);
  });

test("actual evidence refuses a foreign requested seek even when the response matches the transport",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => {
      s.clock.now = 200;
      return { ok: true, status: 200 };
    } });
    const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
    const captured = { action: s.action, requestRevision: 5, seekId: "seek-a" };
    s.trace.actual?.clock(response, timing(), { ...captured, seekId: "seek-b" }, captured);
    const clock = s.rows("clock").at(-1);
    assert.equal(clock?.seekId, "seek-a", "the receipt retains the seek that was issued");
    assert.ok(typeof clock?.reason === "string" && clock.reason.length > 0,
      "a mismatched forecast request seek cannot price the actual observation");
    assert.equal(clock.ageMinMs, undefined);
    assert.equal(clock.ageMaxMs, undefined);
  });
test("actual evidence reopens a terminal action only after an exact explicit retry",
  t => {
    const scenarios = [
      { outcome: "timeout", marker: null },
      { outcome: "timeout", marker: { id: "foreign" } },
      { outcome: "timeout", marker: { revision: 3 } },
      { outcome: "timeout", marker: { startedAt: 99 } },
      ...["success", "cancelled", "superseded"].map(outcome => ({ outcome, marker: {} }))
    ];
    for (const { outcome, marker } of scenarios) {
      const s = scene(t);
      s.clock.now = 150;
      s.trace.actual?.finish(outcome);
      assert.equal(s.rows("action", "end").at(-1)?.outcome, outcome);
      if (marker !== null) s.trace.actual?.manualRetry?.({ ...s.action, ...marker });
      s.clock.now = 200;
      s.frame({ ...s.action, revision: 1 });
      assert.equal(s.rows("action", "revise").length, 0,
        `terminal ${outcome} cannot reopen without the exact eligible Retry`);
    }
  });

test("actual evidence rejects stale or wrong-origin presentations after a manual retry",
  t => {
    for (const outcome of ["failed", "timeout", "no-frame"]) {
      const s = scene(t);
      s.clock.now = 150;
      s.trace.actual?.finish(outcome);
      assert.equal(s.rows("action", "end").at(-1)?.outcome, outcome);
      s.trace.actual?.manualRetry?.(s.action);
      s.clock.now = 200;
      s.frame({ ...s.action, revision: 0 });
      s.frame({ ...s.action, revision: 1, startedAt: 99 });
      assert.equal(s.rows("action", "revise").length, 0,
        "neither stale revision nor altered origin may consume the retry");
      s.frame({ ...s.action, revision: 2 });
      const retry = s.rows("action", "revise").at(-1);
      assert.equal(retry?.kind, "retry");
      assert.equal(retry?.revision, 2);
      assert.equal(retry?.originAt, s.action.startedAt);
      s.clock.now = 250;
      s.trace.actual?.finish("success");
      assert.deepEqual(s.rows("action", "end").map(row => row.outcome), [outcome, "success"]);
    }
  });

test("actual evidence page closure retires outstanding requests before the stream ends",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const requests = [];
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: (_path, options) => new Promise((resolve, reject) => {
      requests.push({ context: JSON.parse(new Headers(options.headers).get("x-ttv-actual-context")), wire: options.actualTraceWire, resolve, reject });
    }) });
    const captured = s.trace.actual.capture();
    const completed = transport.fetch("/api/completed");
    requests[0].resolve({ ok: true, status: 200 });
    await completed;
    const pending = ["/api/late", "/api/cancelled", "/api/failed"].map(path => transport.fetch(path));
    assert.equal(requests.length, 4);
    assert.ok(requests.every(request => request.context), "each observed request carries a context");
    s.clock.now = 200;
    // The existing non-persisted pagehide listener calls this close boundary.
    s.trace.actual.close();
    const recordsAtClose = s.records.filter(row => row.version === 2);
    const [done, ...open] = requests.map(request => request.context.request);
    const terminals = recordsAtClose.filter(row => row.event === "job" && row.phase === "end");
    assert.deepEqual(terminals.map(row => [row.job, row.outcome]),
      [[done, "success"], ...open.map(id => [id, "cancelled"])],
      "the closing page retires each pending observation without rewriting completed work");
    for (const id of open) {
      assert.deepEqual(recordsAtClose.filter(row => row.event === "dependency" && row.job === id).map(row => row.phase),
        ["attach", "detach"]);
    }
    assert.deepEqual(recordsAtClose.filter(row => row.event === "dependency" && row.job === done).map(row => row.phase),
      ["attach", "satisfy"]);
    assert.equal(recordsAtClose.at(-1).event, "stream");
    assert.equal(recordsAtClose.at(-1).phase, "end");
    assert.equal(recordsAtClose.at(-1).highWater, recordsAtClose.at(-1).sequence);

    s.clock.now = 250;
    requests[1].wire("late-wire");
    const response = { ok: true, status: 200 };
    requests[1].resolve(response);
    requests[2].reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    requests[3].reject(new Error("failed"));
    const settled = await Promise.allSettled(pending);
    assert.deepEqual(settled.map(row => row.status), ["fulfilled", "rejected", "rejected"]);
    assert.equal(settled[0].value, response, "closing diagnostic evidence cannot change transport results");
    s.trace.actual.close();
    // A reissued operation may still carry an old captured scope. The close
    // must not attach a new actual context header to its real transport.
    let postCloseHeaders;
    const postClose = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
      postCloseHeaders = new Headers(options.headers);
      return response;
    } });
    assert.equal(await postClose.fetch("/api/reissued", { actualTraceScope: captured }), response);
    assert.equal(postCloseHeaders.get("x-ttv-actual-context"), null,
      "a captured scope cannot start new evidence after the page closes");
    const finalRows = s.records.filter(row => row.version === 2);
    assert.deepEqual(finalRows, recordsAtClose, "late callbacks and repeated close cannot resurrect the closed stream");
    const { reconstructActualTrace } = await import("@torrent-tv/contract/envelope.js");
    const replay = reconstructActualTrace(JSON.parse(JSON.stringify(finalRows)));
    assert.equal(replay.complete, true, JSON.stringify(replay.reasons));
  });

test("actual evidence page closure does not open a disabled trace", async t => {
  const saved = { ...waitTrace };
  const records = [];
  Object.assign(waitTrace, { enabled: false, now: () => 100, current: null, emit: row => records.push(row) });
  t.after(() => Object.assign(waitTrace, saved));
  const response = { ok: true, status: 200 };
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => response });
  assert.equal(await transport.fetch("/api/untraced"), response);
  waitTrace.actual.close();
  assert.deepEqual(records, []);
});

test("the opening release names the exact evaluated response after a revision",
  async t => {
    const s = scene(t, true);
    const original = { ...s.action, revision: 3 };
    s.frame(original);
    const gate = observeReadiness({ gate: "start", trace: s.trace, log() {}, action: original });
    const cancelled = observeReadiness({ gate: "seek", trace: s.trace, log() {}, action: original });
    s.clock.now = 110;
    gate.scheduled({ at: 150, by: "cadence" });
    cancelled.scheduled({ at: 160, by: "cadence" });
    const prior = s.rows("readiness-observation", "scheduled").find(row => row.gate === "start");
    assert.equal(prior?.revision, 3);

    s.clock.now = 120;
    const revised = { ...original, revision: 4 };
    s.frame(revised);
    s.setSeek("seek-b");
    assert.deepEqual([s.trace.actual.capture().action, s.trace.actual.capture().revision], [original.id, 4]);
    s.clock.now = 130;
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => ({ ok: true, status: 200 }) });
    gate.asking(s.clock.now);
    gate.sent(s.clock.now);
    const response = await transport.fetch("/api/transcode-sessions/fixture/progress");
    s.clock.now = 140;
    const progress = { playbackReadiness: { ready: true, delaySeconds: 0, reason: "safe-now" } };
    s.trace.actual.readinessAnswer(response, progress, null, "accepted", s.clock.now);
    s.clock.now = 145;
    const request = s.trace.actual.readinessEvaluation(progress, "start", "release", "safe-now", s.clock.now);
    gate.answered({ at: 140, progress, evaluatedAt: s.clock.now });
    s.clock.now = 150;
    gate.released(s.clock.now, request);

    s.clock.now = 155;
    s.frame({ ...revised, id: "next-frame", revision: 0, kind: "seek", startedAt: s.clock.now });
    s.setSeek("seek-c");
    s.clock.now = 160;
    s.frame({ ...revised, id: "later-frame", revision: 0, kind: "seek", startedAt: s.clock.now });
    s.setSeek("seek-d");
    s.clock.now = 165;
    cancelled.woken({ at: s.clock.now, by: "media-arrived" });
    cancelled.ended("cancelled");
    const scope = row => [row.page, row.action, row.revision, row.consumer, row.seekId];
    const cancelledRows = s.rows("readiness-observation").filter(row => row.gate === "seek");
    assert.deepEqual(cancelledRows.map(row => row.phase), ["scheduled", "woken", "ended"]);
    assert.deepEqual(cancelledRows.map(scope), cancelledRows.map(() => scope(prior)),
      "the delayed wake and cancellation retain the original gate scope after two replacements");

    const evaluated = s.rows("readiness-observation", "evaluated").find(row => row.gate === "start");
    const released = s.rows("readiness-observation", "released").find(row => row.gate === "start");
    assert.ok(evaluated?.request && released?.request, "the evaluation and release both name a response");
    const received = s.rows("readiness-observation", "received").find(row => row.request === evaluated.request);
    const requested = s.rows("readiness-observation", "requested").find(row => row.request === evaluated.request);
    assert.ok(requested && received, "the evaluated request was actually sent and received");
    const identity = row => [...scope(row), row.request];
    assert.deepEqual([evaluated.action, evaluated.revision, evaluated.seekId, evaluated.verdict],
      [original.id, 4, "seek-b", "release"]);
    assert.deepEqual(identity(requested), identity(evaluated));
    assert.deepEqual(identity(received), identity(evaluated));
    assert.ok(requested.at <= received.at && received.at <= evaluated.at && evaluated.at <= released.at);
    assert.deepEqual(identity(released), identity(evaluated), "the release must name the exact evaluated response revision");
  });
