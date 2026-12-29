import assert from "node:assert/strict";
import test from "node:test";
import { WaitTrace, waitTrace } from "../public/domain/wait-trace.js";
import * as age from "../public/domain/progress-snapshot-age.js";
const actualAge = age.actualSnapshotAge;
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";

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
  let generation = 7;
  trace.actual?.setViewer(() => ({ consumer: "viewer-a", generation }));
  trace.begin("torrent-file", clock.now);
  trace.attempt(0, clock.now, true);
  const action = { id: "frame-1", kind: "open", revision: 0, startedAt: 100, targetSeconds: null };
  trace.actual?.frame(action, trace.current);
  const rows = (event, phase) => records.filter(row => row.version === 2 && row.event === event && (!phase || row.phase === phase));
  const frame = (next, kind) => trace.actual?.frame(next, trace.current, kind);
  return { trace, clock, records, rows, frame, action, setGeneration: value => { generation = value; } };
}

test("actual evidence joins plain transport identity to one job and its terminal dependency", async t => {
  const s = scene(t, true);
  const headers = [];
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
    headers.push(new Headers(options.headers));
    return { ok: true, status: 200, json: async () => ({}) };
  } });
  await transport.fetch("/api/status");
  s.setGeneration(8);
  await transport.fetch("/api/status?consumerId=viewer-b&generation=9");
  const contexts = headers.map(header => JSON.parse(header.get("x-ttv-actual-context") ?? "null"));
  assert.ok(contexts.every(Boolean), "real transport carries request contexts before awaiting");
  assert.deepEqual(contexts.map(value => [value.consumer, value.generation]), [["viewer-a", 7], ["viewer-b", 9]]);
  assert.notEqual(contexts[0].request, contexts[1].request);
  for (const context of contexts) {
    const identities = s.rows("identity").filter(row => row.request === context.request);
    assert.ok(identities.some(row => row.action === context.action && row.consumer === context.consumer && row.generation === context.generation));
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

function timing() {
  return { generation: 7, clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 1000,
    snapshotStartedAtProxyMs: 1010, snapshotCompletedAtProxyMs: 1020, responsePreparedAtProxyMs: 1030 };
}

test("actual evidence records same-request clock brackets and frame request mapping from real response", async t => {
  const s = scene(t, true);
  const fakeResponse = { ok: true, status: 200 };
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => {
    s.clock.now = 200;
    return fakeResponse;
  } });
  const scope = s.action;
  const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5");
  s.trace.actual?.clock(response, timing(), { action: scope, requestRevision: 5, generation: 7 }, { action: scope, requestRevision: 5, generation: 7 });
  const clock = s.rows("clock").at(-1);
  assert.ok(clock, "the real received transport response becomes a captured age record");
  assert.deepEqual([clock.sentAt, clock.receiptAt, clock.ageMinMs, clock.ageMaxMs], [100, 200, 10, 90]);
  const request = s.rows("identity").find(row => row.frameScope);
  assert.ok(request, "frame forecast request must be explicitly joined to the transport identity");
  assert.equal(request.request, clock.request);
  assert.equal(request.action, clock.action);
  assert.deepEqual([clock.page, clock.revision, clock.generation], [request.page, request.revision, request.generation],
    "the actual clock record joins the complete request scope");
  assert.equal(clock.owner, "proxy");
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
  const old = { action: s.action, requestRevision: 5, generation: 7 };
  s.trace.actual?.clock(response, timing(), old, old, { current: false });
  const clock = s.rows("clock").at(-1);
  assert.equal(clock?.action, s.action.id, "receipt must retain the original action when it crosses replacement");
  assert.deepEqual([clock?.revision, clock?.generation], [s.action.revision, 7], "old receipt retains original revision and generation");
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
  const wrong = { action: revised, requestRevision: 5, generation: 7 };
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

test("actual evidence retains HLS reissued demand's captured action across a changed page action",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const attempts = [];
    let secondStarted;
    const second = new Promise(resolve => { secondStarted = resolve; });
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: (_path, options) => new Promise((resolve, reject) => {
      attempts.push({ headers: new Headers(options.headers), resolve, reject });
      options.actualTraceWire?.(`wire-${attempts.length}`);
      if (attempts.length === 2) secondStarted();
    }) });
    const Loader = createWebRtcHlsLoader(transport, "viewer-a", () => 7);
    const loader = new Loader();
    const result = new Promise((resolve, reject) => loader.load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" },
      {}, { onSuccess: resolve, onError: reject }));
    assert.equal(attempts.length, 1);
    s.clock.now = 150;
    s.frame({ ...s.action, id: "frame-2", startedAt: 150 });
    attempts[0].reject(Object.assign(new Error("replaced"), { name: "TransportReplacedError" }));
    await second;
    attempts[1].resolve({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) });
    await result;
    const contexts = attempts.map(row => JSON.parse(row.headers.get("x-ttv-actual-context") ?? "null"));
    assert.ok(contexts.every(Boolean), "both real loader attempts carry a scoped context");
    assert.deepEqual(contexts.map(value => value.action), ["frame-1", "frame-1"], "the old demand cannot acquire a replacement's identity");
    assert.notEqual(contexts[0].request, contexts[1].request, "transport incarnations remain distinct");
    assert.deepEqual(s.rows("job", "end").map(row => row.outcome), ["cancelled", "success"]);
    assert.deepEqual(s.rows("identity").filter(row => row.transport).map(row => row.transport), ["wire-1", "wire-2"]);
  });

test("actual evidence uses the active progress producer's own accepted request and capture brackets", async t => {
  const s = scene(t, true);
  const scope = { action: s.action, sourceKey: "fixture", fileIndex: 0, playbackEpoch: 1 };
  const session = new TorrentSession(() => {}, () => scope);
  const progressUrl = "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer-a&generation=0";
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async path => {
    const params = new URL(path, "https://proxy.invalid").searchParams;
    s.clock.now = 200;
    return { ok: true, status: 200, json: async () => ({
      state: "running", snapshotTransport: { ...timing(), generation: 0 },
      frameForecast: { endpoint: "first-advancing-audio-ready-frame",
        action: { id: scope.action.id, revision: scope.action.revision },
        requestRevision: Number(params.get("frameRequest")), sourceKey: scope.sourceKey,
        fileIndex: scope.fileIndex, generation: 0, phase: "active", state: "available", reason: null, pointMs: null }
    }) };
  } });
  session.activeProgressPoll = { progressUrl, fetchFn: path => transport.fetch(path) };
  await session.fetchActiveTranscodeProgress();
  const mark = s.rows("clock").at(-1);
  assert.equal(mark?.action, s.action.id, "the real active progress producer records its response");
  assert.deepEqual([mark.revision, mark.generation], [s.action.revision, 0], "the real active progress request binds revision and generation");
  assert.equal(mark.ageMinMs, 10);
  assert.equal(mark.ageMaxMs, 90);
});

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
      const scope = { action: s.action, requestRevision: 5, generation: 7 };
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

test("actual evidence keeps reused frame-query names in their captured revision and generation across late receipt",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const attempts = [];
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: (_path, options) => new Promise(resolve => {
      const header = new Headers(options.headers).get("x-ttv-actual-context");
      attempts.push({ resolve, context: JSON.parse(header ?? "null") });
    }) });
    const previous = { action: s.action, requestRevision: 5, generation: 7 };
    const oldPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5&generation=7");
    s.clock.now = 150;
    const renewed = { ...s.action, revision: 1 };
    s.frame(renewed);
    s.setGeneration(8);
    const current = { action: renewed, requestRevision: 5, generation: 8 };
    const currentPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=1&frameRequest=5&generation=8");
    s.clock.now = 200;
    attempts[0].resolve({ ok: true, status: 200 });
    const oldResponse = await oldPending;
    s.trace.actual?.clock(oldResponse, timing(), previous, previous, { current: false });
    s.clock.now = 250;
    attempts[1].resolve({ ok: true, status: 200 });
    const currentResponse = await currentPending;
    s.trace.actual?.clock(currentResponse, { ...timing(), generation: 8 }, current, current);
    const observations = s.rows("clock");
    assert.equal(observations.length, 2, "the actual producer emits both receipts separately despite reused frame request number");
    const context = value => [value.page, value.action, value.revision, value.generation, value.request];
    assert.deepEqual(observations.map(context), attempts.map(row => context(row.context)),
      "each serialized clock is joined to the exact issued request scope including revision and generation");
    assert.notEqual(observations[0].request, observations[1].request);
    assert.equal(observations[0].reason, "stale-revision");
    assert.equal(observations[0].ageMinMs, undefined);
    assert.equal(observations[1].reason, undefined);
    assert.deepEqual([observations[1].ageMinMs, observations[1].ageMaxMs], [10, 90]);

    // A reply with the same query/revision but a foreign generation is not a
    // valid observation of the request that reached this transport.
    s.clock.now = 300;
    const wrongPending = transport.fetch("/api/status?frameAction=frame-1&frameRevision=1&frameRequest=5&generation=8");
    s.clock.now = 400;
    attempts[2].resolve({ ok: true, status: 200 });
    const wrongResponse = await wrongPending;
    s.trace.actual?.clock(wrongResponse, { ...timing(), generation: 8 }, current, { ...current, generation: 7 });
    const wrong = s.rows("clock").at(-1);
    assert.deepEqual(context(wrong), context(attempts[2].context), "mismatched response cannot rewrite the original issued generation");
    assert.ok(typeof wrong.reason === "string" && wrong.reason.length > 0, "a foreign forecast generation has an explicit invalid reason");
    assert.equal(wrong.ageMinMs, undefined);
    assert.equal(wrong.ageMaxMs, undefined);
  });

test("actual evidence refuses a foreign requested generation even when the response matches the transport",
  { timeout: 10000 }, async t => {
    const s = scene(t, true);
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => {
      s.clock.now = 200;
      return { ok: true, status: 200 };
    } });
    const response = await transport.fetch("/api/status?frameAction=frame-1&frameRevision=0&frameRequest=5&generation=7");
    const captured = { action: s.action, requestRevision: 5, generation: 7 };
    s.trace.actual?.clock(response, timing(), { ...captured, generation: 8 }, captured);
    const clock = s.rows("clock").at(-1);
    assert.equal(clock?.generation, 7, "the receipt retains the generation that was issued");
    assert.ok(typeof clock?.reason === "string" && clock.reason.length > 0,
      "a mismatched forecast request generation cannot price the actual observation");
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
