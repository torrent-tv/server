import assert from "node:assert/strict";
import test from "node:test";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { FrameForecastEvidence } from "../public/domain/frame-forecast-evidence.js";
import { problemResponse } from "./fixtures/problems.js";

// The timing a progress answer carries for the readiness observation (torrent-tv/meta#261): the request's two moments on
// the page's clock, its time at the proxy, and the age bounds of the stated delay. The production `TorrentSession` asks a
// fake proxy on a fake clock; no network or torrent is involved.

/** The answer to a progress request sent at 1000 and received at 1100, with these proxy marks. */
async function progressWith(t, snapshotTransport, readiness = {}) {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const session = new TorrentSession(() => {});
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer",
    fetchFn: async () => {
      now = 1100;
      return { ok: true, status: 200, json: async () => ({ state: "running",
        playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 2, ...readiness }, snapshotTransport }) };
    }
  };
  return session.fetchActiveTranscodeProgress();
}

// Received at 50 and answered at 80 on the proxy's clock. The delay counts from 55, before the snapshot mark at 70.
const MARKS = { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 50, delayStatedAtProxyMs: 55,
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
const SEEK = "seek-1";
/** A session whose viewer has made `SEEK`, reading forecasts for the scope `getScope` gives. */
const sessionOver = getScope => new TorrentSession(() => {},
  { viewing: { present: { id: SEEK } }, frameEvidence: new FrameForecastEvidence(getScope) });
const progressUrl = "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer";
const response = body => ({ ok: true, status: 200, json: async () => body });
function frameAnswer(scope, requestRevision) {
  return { endpoint: "first-advancing-audio-ready-frame", action: { id: scope.action.id, revision: scope.action.revision },
    requestRevision, sourceKey: scope.sourceKey, fileIndex: scope.fileIndex, seekId: SEEK, phase: "active",
    state: "available", reason: null, pointMs: null };
}

test("an active progress read states the current action and attempt and leaves the seek to the answer", async () => {
  let requested;
  const session = sessionOver(() => SCOPE);
  session.activeProgressPoll = { progressUrl, fetchFn: async url => {
    requested = new URL(url);
    return response({ state: "running", seekId: SEEK, frameForecast: frameAnswer(SCOPE, Number(requested.searchParams.get("frameRequest"))), snapshotTransport: MARKS });
  } };
  await session.fetchActiveTranscodeProgress();
  assert.equal(requested.searchParams.has("generation"), false);
  assert.equal(requested.searchParams.get("frameAction"), SCOPE.action.id);
  assert.equal(requested.searchParams.get("frameRevision"), "0");
  assert.match(requested.searchParams.get("frameRequest") ?? "", /^\d+$/);
});

test("a progress body parsed after replacing the attempt cannot provide forecast evidence even under the same seek",
  { timeout: 10000 }, async () => {
    let scope = SCOPE;
    let parseStarted;
    let resolveBody;
    const parsed = new Promise(resolve => { parseStarted = resolve; });
    const body = new Promise(resolve => { resolveBody = resolve; });
    const session = sessionOver(() => scope);
    session.activeProgressPoll = { progressUrl, fetchFn: async url => ({ ok: true, status: 200, json: () => {
      parseStarted(new URL(url));
      return body;
    } }) };
    const old = session.fetchActiveTranscodeProgress();
    const requested = await parsed;
    scope = { ...SCOPE, playbackEpoch: 2, action: { ...SCOPE.action, revision: 1 } };
    resolveBody({ state: "running", seekId: SEEK, frameForecast: frameAnswer(SCOPE, Number(requested.searchParams.get("frameRequest"))), snapshotTransport: MARKS });
    const result = await old;
    assert.equal(result, null, "obsolete attempt's progress must not survive asynchronous JSON parsing");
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
  const request = (phase = "active", extra = {}) => owner.begin(new URLSearchParams(), { phase, seekId: SEEK, ...extra });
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
  for (const extra of [{ seekId: "" }, { seekId: undefined }, { current: () => false }, { sourceKey: "other" }, { fileIndex: 1 }]) {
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

test("an answer must echo the original action, request, source, file, seek and phase without a numeric proxy point", () => {
  const { request, answer, owner } = scopedEvidence();
  for (const mismatch of [{ endpoint: "partial-fragment" }, { action: { ...SCOPE.action, revision: 1 } },
    { sourceKey: "other" }, { fileIndex: 1 }, { seekId: "seek-2" }, { phase: "source" }, { pointMs: 150 }, { requestRevision: 0 }]) {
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

test("the age of what the page itself measured counts to the arrival of the answer, on the page's own clock", async t => {
  const at = performance.timeOrigin;
  const progress = await progressWith(t, MARKS, { inputCaptures: {
    link: { validity: "valid", clockEpoch: at, startedAt: at + 600, completedAt: at + 700 } } });

  const { minimumAgeMs, maximumAgeMs } = progress.inputCaptureAgesMs.link.age;
  assert.deepEqual([minimumAgeMs, maximumAgeMs].map(Math.round), [400, 500]);
});

/** The page's session and the one reader of its forecasts, over a viewer whose present seek the test sets. */
function readingUnder(seekId, answer) {
  const viewing = { present: seekId === null ? null : { id: seekId }, whenAnswered: async () => {}, set: () => true };
  const evidence = new FrameForecastEvidence(() => SCOPE);
  const session = new TorrentSession(() => {}, { viewing, frameEvidence: evidence });
  const read = () => {
    session.activeProgressPoll = { progressUrl, fetchFn: async url => answer(Number(new URL(url).searchParams.get("frameRequest"))) };
    return session.fetchActiveTranscodeProgress();
  };
  return { session, viewing, evidence, read };
}
// Answered at the moment of receipt: the clock is the real one here, and an answer cannot take longer at the proxy than its request took.
const AT_ONCE = { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 50, delayStatedAtProxyMs: 50, snapshotAtProxyMs: 50,
  responsePreparedAtProxyMs: 50 };
/** A running session's answer that names `seekId`, with a forecast for the request `frameRequest`. */
const runningUnder = (seekId, frameRequest) => ({ state: "running", seekId,
  frameForecast: { ...frameAnswer(SCOPE, frameRequest), seekId }, snapshotTransport: AT_ONCE });

test("a progress answer that names the present seek is given, with its forecast", async () => {
  const { evidence, read } = readingUnder(SEEK, frameRequest => response(runningUnder(SEEK, frameRequest)));
  const progress = await read();
  assert.equal(progress.frameForecast.state, "available");
  assert.equal(progress.frameForecast.seekId, SEEK);
  assert.equal(evidence.latest().evidence.state, "available");
});

for (const [name, seekId] of [["another seek", "seek-0"], ["no seek", undefined]]) {
  test(`a progress answer that names ${name} is dropped with its forecast`, async () => {
    const { evidence, read } = readingUnder(SEEK, frameRequest => response(runningUnder(seekId, frameRequest)));
    assert.equal(await read(), null);
    assert.equal(evidence.latest(), null);
  });
}

for (const [name, named] of [["the seek it was asked under", SEEK], ["the new seek", "seek-2"]]) {
  test(`the answer to a progress request asked before a seek provides no forecast when it names ${name}`, async () => {
    const { viewing, evidence, read } = readingUnder(SEEK, frameRequest => {
      viewing.present = { id: "seek-2" };
      return response(runningUnder(named, frameRequest));
    });
    assert.equal(await read(), null);
    assert.equal(evidence.latest(), null);
  });
}

test("a forecast is dropped at the next seek, before anything is asked under it", async () => {
  const { viewing, evidence, read } = readingUnder(SEEK, frameRequest => response(runningUnder(SEEK, frameRequest)));
  await read();
  assert.notEqual(evidence.latest(), null);
  viewing.present = { id: "seek-2" };
  assert.equal(evidence.latest(), null);
});

test("before a file is open a forecast is asked for and taken without a seek, and not from an answer that names one", () => {
  const { owner, request, answer } = scopedEvidence();
  const named = request("file", { seekId: null });
  assert.ok(named, "the request is made without a seek");
  assert.equal(owner.receive(named, answer(named), captureAge).state, "unknown");
  const unnamed = request("file", { seekId: null });
  const evidence = owner.receive(unnamed, answer(unnamed, { seekId: null }), captureAge);
  assert.deepEqual([evidence.state, evidence.seekId], ["available", null]);
});

test("a progress answer that is no object is told as such and takes back the forecast before it", async t => {
  const warned = [];
  t.mock.method(console, "warn", line => { warned.push(line); });
  let body;
  const { evidence, read } = readingUnder(SEEK, frameRequest => response(body === undefined ? runningUnder(SEEK, frameRequest) : body));
  for (const other of [null, "running", 7]) {
    // A readable answer between two of them, so that each is told anew.
    body = undefined;
    await read();
    assert.equal(evidence.latest().evidence.state, "available");
    warned.length = 0;
    body = other;
    assert.equal(await read(), null);
    assert.equal(evidence.latest().evidence.state, "unknown", JSON.stringify(other));
    assert.equal(warned.length, 1);
    assert.match(warned[0], /: the answer was not an object$/);
  }
});

test("a session that is given no reader of forecasts asks for none", async () => {
  let requested;
  const session = new TorrentSession(() => {}, { viewing: { present: { id: SEEK } } });
  session.activeProgressPoll = { progressUrl, fetchFn: async url => {
    requested = new URL(url);
    return response(runningUnder(SEEK, 1));
  } };
  const progress = await session.fetchActiveTranscodeProgress();
  assert.deepEqual([...requested.searchParams.keys()], ["consumer"]);
  assert.equal("frameForecast" in progress, false);
});

/** Starts a session whose playlist is ready at the first ask, and gives what its wait for it told the page. */
async function progressOfPlaylistWait(beforeAnswer = () => {}) {
  const { session, viewing, evidence } = readingUnder(SEEK);
  // The reports of the viewer run on timers of their own and are not looked at here.
  session.reportViewer = () => {};
  const told = [];
  const transport = { url: path => `https://proxy.invalid${path}`, fetch: async path => {
    const { pathname, searchParams } = new URL(path, "https://proxy.invalid");
    if (pathname === "/api/transcode-sessions") return Response.json({ sessionId: "session", playlistPath: "/index.m3u8" });
    if (pathname === "/index.m3u8") return new Response("#EXTM3U\n#EXTINF:4,\nsegment.m4s\n");
    assert.equal(pathname, "/api/transcode-sessions/session/progress");
    beforeAnswer(viewing);
    return Response.json(runningUnder(SEEK, Number(searchParams.get("frameRequest"))));
  } };
  const started = await session.tryCreateTranscodeSession(transport, SCOPE.sourceKey, SCOPE.fileIndex, progress => { told.push(progress); });
  assert.equal(started.sessionId, "session");
  return { told, evidence };
}

test("the wait for the playlist tells the progress of the present seek with its forecast", { timeout: 10_000 }, async () => {
  const { told, evidence } = await progressOfPlaylistWait();
  assert.deepEqual(told.map(({ frameForecast }) => frameForecast.state), ["available"]);
  assert.equal(evidence.latest().evidence.seekId, SEEK);
});

test("the wait for the playlist goes on over a seek and tells nothing of the progress asked before it", { timeout: 10_000 }, async () => {
  const { told, evidence } = await progressOfPlaylistWait(viewing => { viewing.present = { id: "seek-2" }; });
  assert.deepEqual(told, []);
  assert.equal(evidence.latest(), null);
});

test("while no seek is made an answer that names none is given, with its forecast", async () => {
  const { read } = readingUnder(null, frameRequest => response(runningUnder(null, frameRequest)));
  const { frameForecast } = await read();
  assert.deepEqual([frameForecast.state, frameForecast.seekId], ["available", null]);
});

for (const [name, named, isGiven] of [["is given when it names the new seek", "seek-2", true], ["is dropped when it names the seek before", SEEK, false]]) {
  test(`without a reader of forecasts, a progress answer that crossed a seek ${name}`, async () => {
    const viewing = { present: { id: SEEK } };
    const session = new TorrentSession(() => {}, { viewing });
    session.activeProgressPoll = { progressUrl, fetchFn: async () => {
      viewing.present = { id: "seek-2" };
      return response({ state: "running", seekId: named });
    } };
    assert.equal((await session.fetchActiveTranscodeProgress())?.state, isGiven ? "running" : undefined);
  });
}

test("the answer to a progress request of a session that was replaced meanwhile provides no forecast", async () => {
  const { session, evidence, read } = readingUnder(SEEK, frameRequest => {
    session.activeProgressPoll = { ...session.activeProgressPoll };
    return response(runningUnder(SEEK, frameRequest));
  });
  assert.equal(await read(), null);
  assert.equal(evidence.latest(), null);
});

test("a 409 to a request of an attempt since replaced, under the same seek, is not written as a refusal", async t => {
  const warned = t.mock.method(console, "warn", () => {});
  let scope = SCOPE;
  const session = sessionOver(() => scope);
  session.activeProgressPoll = { progressUrl, fetchFn: async () => {
    scope = { ...SCOPE, playbackEpoch: 2 };
    return problemResponse(409);
  } };
  assert.equal(await session.fetchActiveTranscodeProgress(), null);
  assert.equal(warned.mock.callCount(), 0);
});
