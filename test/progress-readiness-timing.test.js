import assert from "node:assert/strict";
import test from "node:test";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { FrameForecastEvidence } from "../public/domain/frame-forecast-evidence.js";

// The timing a progress answer carries for the readiness observation (torrent-tv/meta#261): the request's two moments on
// the page's clock, its time at the proxy, and the age bounds of the stated delay. The production `TorrentSession` asks a
// fake proxy on a fake clock; no network or torrent is involved.

/** The answer to a progress request sent at 1000 and received at 1100, with these proxy marks. */
async function progressWith(t, snapshotTransport) {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const session = new TorrentSession(() => {});
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer&generation=0",
    fetchFn: async () => {
      now = 1100;
      return { ok: true, status: 200, json: async () => ({ state: "running",
        playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 2 }, snapshotTransport }) };
    }
  };
  return session.fetchActiveTranscodeProgress();
}

// Received at 50 and answered at 80 on the proxy's clock. The delay counts from 55, before the snapshot mark at 70.
const MARKS = { generation: 0, clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 50, delayStatedAtProxyMs: 55,
  snapshotAtProxyMs: 70, responsePreparedAtProxyMs: 80 };

test("a progress answer states its two moments on the page's clock and its time at the proxy", async t => {
  const { readinessTiming } = await progressWith(t, MARKS);

  assert.equal(readinessTiming?.requestedAtMs, 1000);
  assert.equal(readinessTiming.receivedAtMs, 1100);
  assert.equal(readinessTiming.proxyMs, 30);
});

test("the age of the stated delay counts from the moment the proxy stated it, not from its snapshot", async t => {
  const progress = await progressWith(t, MARKS);

  assert.deepEqual(progress.readinessTiming?.statedAgeRangeMs, { minimumAgeMs: 25, maximumAgeMs: 95, measuredAtBrowser: 1100 });
  assert.deepEqual(progress.snapshotAgeRangeMs, { minimumAgeMs: 10, maximumAgeMs: 80, measuredAtBrowser: 1100 },
    "the snapshot keeps its own age");
});

test("a proxy that does not say when it stated the delay leaves its age unknown", async t => {
  const { readinessTiming } = await progressWith(t, { ...MARKS, delayStatedAtProxyMs: undefined });

  assert.equal(readinessTiming?.receivedAtMs, 1100, "the page's own moments are still stated");
  assert.equal(readinessTiming.statedAgeRangeMs ?? null, null);
});

test("the age of the stated delay does not depend on the clock of the snapshot", async t => {
  const { readinessTiming } = await progressWith(t, { ...MARKS, snapshotClockEpoch: 8 });

  assert.deepEqual(readinessTiming?.statedAgeRangeMs, { minimumAgeMs: 25, maximumAgeMs: 95, measuredAtBrowser: 1100 });
});

for (const mark of ["requestReceivedAtProxyMs", "responsePreparedAtProxyMs"]) {
  test(`without ${mark} the time at the proxy is unknown`, async t => {
    const { readinessTiming } = await progressWith(t, { ...MARKS, [mark]: undefined });

    assert.equal(readinessTiming?.proxyMs, null);
  });
}

const SCOPE = { action: { id: "frame-1", revision: 0, kind: "open", startedAt: 900, targetSeconds: null },
  sourceKey: "fixture", fileIndex: 0, playbackEpoch: 1 };
const progressUrl = "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer&generation=0";
const response = body => ({ ok: true, status: 200, json: async () => body });
function frameAnswer(scope, requestRevision) {
  return { endpoint: "first-advancing-audio-ready-frame", action: { id: scope.action.id, revision: scope.action.revision },
    requestRevision, sourceKey: scope.sourceKey, fileIndex: scope.fileIndex, generation: 0, phase: "active",
    state: "available", reason: null, pointMs: null };
}

test("an active progress read states the current action and attempt without relabelling a generation", async () => {
  let requested;
  const session = new TorrentSession(() => {}, () => SCOPE);
  session.activeProgressPoll = { progressUrl, fetchFn: async url => {
    requested = new URL(url);
    return response({ state: "running", frameForecast: frameAnswer(SCOPE, Number(requested.searchParams.get("frameRequest"))), snapshotTransport: MARKS });
  } };
  await session.fetchActiveTranscodeProgress();
  assert.equal(requested.searchParams.get("generation"), "0");
  assert.equal(requested.searchParams.get("frameAction"), SCOPE.action.id);
  assert.equal(requested.searchParams.get("frameRevision"), "0");
  assert.match(requested.searchParams.get("frameRequest") ?? "", /^\d+$/);
});

test("a progress body parsed after replacing the attempt cannot provide forecast evidence even with the same generation",
  { timeout: 10000 }, async () => {
    let scope = SCOPE;
    let parseStarted;
    let resolveBody;
    const parsed = new Promise(resolve => { parseStarted = resolve; });
    const body = new Promise(resolve => { resolveBody = resolve; });
    const session = new TorrentSession(() => {}, () => scope);
    session.activeProgressPoll = { progressUrl, fetchFn: async url => ({ ok: true, status: 200, json: () => {
      parseStarted(new URL(url));
      return body;
    } }) };
    const old = session.fetchActiveTranscodeProgress();
    const requested = await parsed;
    scope = { ...SCOPE, playbackEpoch: 2, action: { ...SCOPE.action, revision: 1 } };
    resolveBody({ state: "running", frameForecast: frameAnswer(SCOPE, Number(requested.searchParams.get("frameRequest"))), snapshotTransport: MARKS });
    const result = await old;
    assert.equal(result, null, "obsolete attempt's progress must not survive asynchronous JSON parsing");
    assert.equal(session.viewGeneration, 0, "this is not the pre-existing generation guard");
  });

for (const missing of ["clockEpoch", "snapshotClockEpoch"]) {
  test(`a progress snapshot without ${missing} cannot be used to bind a forecast capture`, async t => {
    const progress = await progressWith(t, { ...MARKS, [missing]: undefined });
    assert.equal(progress.snapshotAgeRangeMs ?? null, null);
  });
}

const captureAge = { minimumAgeMs: 10, maximumAgeMs: 80, measuredAtBrowser: 1100 };
function scopedEvidence() {
  let scope = { ...SCOPE, transport: {}, connection: {} };
  const owner = new FrameForecastEvidence(() => scope);
  const request = (phase = "active", extra = {}) => owner.begin(new URLSearchParams(), { phase, generation: 0, ...extra });
  const answer = (request, overrides = {}) => ({ ...frameAnswer(request, request.requestRevision), phase: request.phase, ...overrides });
  return { owner, scope, request, answer, replace: value => { scope = value; } };
}

test("current scope is checked after the request and a closed request cannot publish", () => {
  for (const change of [{ sourceKey: "other" }, { fileIndex: 1 }, { playbackEpoch: 2 }, { transport: {} },
    { connection: {} }, { action: { ...SCOPE.action, revision: 1 } }, { action: { ...SCOPE.action, id: "frame-2" } }]) {
    const { owner, scope, request, answer, replace } = scopedEvidence();
    const issued = request();
    assert.equal(owner.receive(issued, answer(issued), captureAge).state, "available");
    replace({ ...scope, ...change });
    assert.equal(owner.latest(), null);
    assert.equal(owner.receive(issued, answer(issued), captureAge), null);
  }
  const { owner, request, answer } = scopedEvidence();
  let active = true;
  const issued = request("active", { current: () => active });
  active = false;
  assert.equal(owner.receive(issued, answer(issued), captureAge), null);
});

test("only valid requests for the selected file, source and current phase are scoped", () => {
  const { scope, request, replace } = scopedEvidence();
  for (const extra of [{ generation: -1 }, { generation: 1.5 }, { current: () => false }, { sourceKey: "other" }, { fileIndex: 1 }]) {
    assert.equal(request("active", extra), null);
  }
  assert.equal(request("bogus"), null);
  for (const invalid of [{ action: { ...SCOPE.action, id: "invalid" } }, { action: { ...SCOPE.action, revision: -1 } },
    { sourceKey: "" }, { fileIndex: -1 }, { playbackEpoch: -1 }]) {
    replace({ ...scope, ...invalid });
    assert.equal(request(), null);
  }
  replace(scope);
  assert.ok(request());
});

test("duplicate, older, backwards-phase and stale capture responses cannot replace newer available evidence", () => {
  const { owner, request, answer } = scopedEvidence();
  const older = request("file");
  const current = request("active");
  const capture = { clockEpoch: 7, completedAt: 70 };
  assert.equal(owner.receive(current, answer(current), captureAge, capture).state, "available");
  assert.equal(owner.receive(current, answer(current, { state: "unknown" }), captureAge, capture), null);
  assert.equal(owner.receive(older, answer(older), captureAge), null);
  const oldSamePhase = request("active");
  const newSamePhase = request("active");
  assert.equal(owner.receive(newSamePhase, answer(newSamePhase), captureAge, capture).state, "available");
  assert.equal(owner.receive(oldSamePhase, answer(oldSamePhase, { state: "unknown" }), captureAge), null);
  const lateSource = request("source");
  assert.equal(owner.receive(lateSource, answer(lateSource), captureAge), null);
  const replay = request("active");
  assert.equal(owner.receive(replay, answer(replay), captureAge, { clockEpoch: 7, completedAt: 69 }), null);
  const newer = request("active");
  assert.equal(owner.receive(newer, answer(newer, { state: "unknown", reason: "source-lost" }), captureAge).reason, "source-lost");
  assert.equal(owner.latest().evidence.state, "unknown");
});

test("an answer must echo the original action, request, source, file, generation and phase without a numeric proxy point", () => {
  const { request, answer, owner } = scopedEvidence();
  for (const mismatch of [{ endpoint: "partial-fragment" }, { action: { ...SCOPE.action, revision: 1 } },
    { sourceKey: "other" }, { fileIndex: 1 }, { generation: 1 }, { phase: "source" }, { pointMs: 150 }, { requestRevision: 0 }]) {
    const issued = request();
    const result = owner.receive(issued, answer(issued, mismatch), captureAge);
    assert.equal(result.state, "unknown", JSON.stringify(mismatch));
    assert.equal(result.reason, "proxy-frame-evidence-unavailable");
    assert.equal(result.pointMs, null);
  }
  const issued = request();
  assert.equal(owner.receive(issued, answer(issued), null).state, "unknown", "no capture age means no usable evidence");
  const current = request();
  assert.equal(owner.receive(current, answer(current), captureAge).state, "available");
});
