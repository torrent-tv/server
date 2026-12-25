import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";

// The red phase has no module yet: an absent observation/forecast must fail the
// behavioural assertion, not abort the runner before any test is evaluated.
const moduleUrl = new URL("../public/domain/first-advancing-frame.js", import.meta.url);
const domain = existsSync(moduleUrl) ? await import(moduleUrl) : {};
const forecast = facts => domain.forecastFirstAdvancingFrame?.(facts) ?? {};
const action = { id: "open-1", revision: 1, kind: "open", startedAt: 0, targetSeconds: null };
const scope = { id: action.id, revision: action.revision };
const seek = { ...action, id: "seek-1", kind: "seek", targetSeconds: 20 };
const seekScope = { id: seek.id, revision: seek.revision };

function observation({ current = action, audioDecodedBaseline = 100 } = {}) {
  const emitted = [];
  const observer = domain.observeFirstAdvancingFrame?.({ action: current, audioDecodedBaseline,
    onComplete: result => emitted.push(result) });
  return { emitted, observer, frame: sample => observer?.frame(sample) ?? null };
}

function sample(at, mediaTime, presentedFrames, overrides = {}) {
  return { scope, at, mediaTime, presentedFrames, paused: false, seeking: false, held: false,
    audioRequirement: "required", videoRanges: [{ start: 0, end: 100 }],
    audioRanges: [{ start: 0, end: 100 }], audioDecodedBytes: 150, ...overrides };
}

function result(current, frameAt, confirmedAt, mediaTime, presentedFrames, audioRequired = true) {
  return { action: current, frameAt, confirmedAt, elapsedMs: frameAt - current.startedAt,
    mediaTime, presentedFrames, audioRequired, audioReady: true };
}

test("video without required audio and a frame exactly at its range end cannot complete", () => {
  const run = observation();
  const audioRanges = [{ start: 2, end: 3 }];
  run.frame(sample(40, 0.1, 1, { audioRanges: [] }));
  run.frame(sample(80, 0.2, 2, { audioRanges: [] }));
  run.frame(sample(120, 1.99, 3, { audioRanges }));
  assert.deepEqual(run.emitted, []);
  run.frame(sample(160, 2, 4, { audioRanges }));
  run.frame(sample(200, 3, 5, { audioRanges }));
  assert.deepEqual(run.emitted, [], "the upper bound is excluded and interrupts the candidate");
  run.frame(sample(240, 3.04, 6, { audioRanges: [{ start: 3, end: 4 }] }));
  assert.deepEqual(run.emitted, []);
  assert.deepEqual(run.frame(sample(280, 3.08, 7, { audioRanges: [{ start: 3, end: 4 }] })),
    result(action, 240, 280, 3.04, 6));
  run.frame(sample(320, 3.12, 8));
  assert.deepEqual(run.emitted, [result(action, 240, 280, 3.04, 6)]);
});

test("a paused target supplies a baseline, never the canonical timestamp", () => {
  const run = observation({ current: seek });
  run.frame(sample(100, 20, 1, { scope: seekScope, paused: true }));
  assert.deepEqual(run.emitted, []);
  assert.deepEqual(run.frame(sample(140, 20.04, 2, { scope: seekScope })),
    result(seek, 140, 140, 20.04, 2));
});

for (const [label, invalid] of [
  ["seeking", { seeking: true }], ["held", { held: true }],
  ["unknown inventory", { audioRequirement: "unknown" }],
  ["missing selected audio range", { audioRanges: null }],
  ["uncovered video", { videoRanges: [{ start: 0, end: 1 }] }],
  ["unavailable decoder", { audioDecodedBytes: null }],
  ["old source decoder bytes", { audioDecodedBytes: 100 }],
  ["nonfinite PTS", { mediaTime: NaN }],
  ["nonfinite frame counter", { presentedFrames: NaN }],
  ["nonfinite sample mark", { at: NaN }]
]) {
  test(`${label} is not evidence for the current advancing frame`, () => {
    const run = observation();
    run.frame(sample(40, 2, 1, invalid));
    run.frame(sample(80, 2.04, 2, invalid));
    assert.deepEqual(run.emitted, []);
    run.frame(sample(120, 2.08, 3));
    assert.deepEqual(run.emitted, [], "invalid sample cannot be a candidate");
    assert.deepEqual(run.frame(sample(160, 2.12, 4)), result(action, 120, 160, 2.08, 3));
  });
}

test("a frame count and PTS must both advance before the earlier eligible frame is established", () => {
  const run = observation();
  run.frame(sample(40, 2, 1));
  run.frame(sample(80, 2, 1));
  run.frame(sample(120, 2.04, 1));
  run.frame(sample(160, 2.04, 1));
  assert.deepEqual(run.emitted, []);
  run.frame(sample(200, 2.08, 2));
  run.frame(sample(240, 2.12, 3));
  assert.equal(run.emitted.length, 1);
  assert.ok(run.emitted[0].confirmedAt >= 200);
});

test("frame count and PTS must independently advance: a stationary PTS cannot complete", () => {
  const run = observation();
  run.frame(sample(40, 2, 1));
  run.frame(sample(80, 2, 2));
  assert.deepEqual(run.emitted, [], "a larger presented-frame count with unchanged PTS is not advancing playback");
  run.frame(sample(120, 2.04, 3));
  assert.equal(run.emitted.length, 1);
  assert.equal(run.emitted[0].confirmedAt, 120);
});

test("interruptions revoke a pending candidate and cancellation revokes the whole observer", () => {
  const run = observation();
  run.frame(sample(40, 2, 1));
  run.observer?.interrupt();
  run.frame(sample(80, 2.04, 2));
  assert.deepEqual(run.emitted, []);
  assert.deepEqual(run.frame(sample(120, 2.08, 3)), result(action, 80, 120, 2.04, 2));
  const obsolete = observation();
  obsolete.frame(sample(40, 2, 1));
  obsolete.observer?.cancel();
  obsolete.frame(sample(80, 2.04, 2));
  assert.deepEqual(obsolete.emitted, []);
});

test("a revised attempt rejects its predecessor's callbacks and retains the original action origin", () => {
  const revised = { ...action, revision: 2 };
  const revisedScope = { id: revised.id, revision: revised.revision };
  const run = observation({ current: revised });
  run.frame(sample(40, 2, 1));
  run.frame(sample(80, 2.04, 2));
  assert.deepEqual(run.emitted, []);
  run.frame(sample(120, 2.08, 3, { scope: revisedScope }));
  assert.deepEqual(run.frame(sample(160, 2.12, 4, { scope: revisedScope })),
    result(revised, 120, 160, 2.08, 3));
});

test("a decoder counter reset cannot be mistaken for decoding in this revision", () => {
  const run = observation();
  run.frame(sample(40, 2, 1, { audioDecodedBytes: 150 }));
  run.frame(sample(80, 2.04, 2, { audioDecodedBytes: 0 }));
  assert.deepEqual(run.emitted, []);
  run.frame(sample(120, 2.08, 3, { audioDecodedBytes: 10 }));
  assert.deepEqual(run.frame(sample(160, 2.12, 4, { audioDecodedBytes: 10 })),
    result(action, 120, 160, 2.08, 3));
});

test("a missing decoder baseline establishes no retroactive proof of current audio", () => {
  const run = observation({ audioDecodedBaseline: null });
  run.frame(sample(40, 2, 1, { audioDecodedBytes: 100 }));
  run.frame(sample(80, 2.04, 2, { audioDecodedBytes: 100 }));
  assert.deepEqual(run.emitted, []);
  run.frame(sample(120, 2.08, 3, { audioDecodedBytes: 101 }));
  assert.deepEqual(run.frame(sample(160, 2.12, 4, { audioDecodedBytes: 101 })),
    result(action, 120, 160, 2.08, 3));
});

test("a declared video-only action can complete without audio ranges or decoded bytes", () => {
  const run = observation({ audioDecodedBaseline: null });
  const videoOnly = { audioRequirement: "absent", audioRanges: null, audioDecodedBytes: null };
  run.frame(sample(40, 2, 1, videoOnly));
  assert.deepEqual(run.frame(sample(80, 2.04, 2, videoOnly)), result(action, 40, 80, 2, 1, false));
});

const notRequired = (forScope = scope) => ({ state: "not-required", scope: forScope });
const done = (at, forScope = scope) => ({ state: "done", at, scope: forScope });
const exact = (at, forScope = scope) => ({ state: "forecast", scope: forScope, earliestAt: at, latestAt: at,
  evidence: { kind: "exact", source: "synthetic-owner" } });
const service = (ms, forScope = scope) => ({ state: "service", scope: forScope, earliestMs: ms, latestMs: ms,
  evidence: { kind: "exact", source: "synthetic-service" } });
const unknown = (reason, forScope = scope) => ({ state: "unknown", scope: forScope, reason });

function schedule(overrides = {}) {
  return { action, now: 0, required: { video: exact(70), audio: exact(110), metadata: done(0),
    gate: exact(140), holds: exact(120), report: notRequired() }, permission: service(20), presentation: service(15),
    ...overrides };
}

function assertPoint(facts, release, finish) {
  assert.deepEqual(forecast(facts), { state: "forecast", earliestAt: finish, latestAt: finish,
    pointMs: finish - facts.now, reason: null, releaseEarliestAt: release, releaseLatestAt: release });
}

test("parallel video, audio, gate and independent hold join before one serial permission and presentation tail", () => {
  assertPoint(schedule(), 140, 175);
});

test("another hold can be the last required predecessor rather than the gate", () => {
  const facts = schedule();
  facts.required.gate = exact(90);
  assertPoint(facts, 120, 155);
});


function prepared(now = 0) {
  return { action: seek, now, required: { video: done(now, seekScope), audio: done(now, seekScope),
    metadata: done(0, seekScope), gate: notRequired(seekScope), holds: notRequired(seekScope), report: notRequired(seekScope) },
    permission: done(0, seekScope), presentation: service(40, seekScope) };
}

test("a prepared hold-free seek joins only its remaining presentation, independent of report debounce", () => {
  assertPoint(prepared(), 0, 40);
});

test("unprepared seek cannot omit the necessary report 180 ms from the current snapshot", () => {
  const facts = prepared(120);
  facts.required.report = exact(300, seekScope);
  assertPoint(facts, 300, 340);
});

test("a real hold on a prepared seek waits until that hold ends before its remaining presentation", () => {
  const facts = prepared();
  facts.required.holds = exact(200, seekScope);
  assertPoint(facts, 200, 240);
});

test("an overlapping absolute permission finish is joined rather than added as serial duration", () => {
  assertPoint(schedule({ permission: exact(130) }), 140, 155);
});

test("a bounded equal interval is not a justified exact point", () => {
  const facts = schedule({ presentation: { ...service(15), evidence: { kind: "bounded", source: "synthetic" } } });
  assert.deepEqual(forecast(facts), { state: "forecast", earliestAt: 175, latestAt: 175,
    pointMs: null, reason: null, releaseEarliestAt: 140, releaseLatestAt: 140 });
});

test("bounded independent and serial intervals preserve both bounds without a point", () => {
  const facts = schedule({ presentation: { ...service(15), latestMs: 25,
    evidence: { kind: "bounded", source: "synthetic-service" } } });
  facts.required.gate = { ...exact(140), latestAt: 160, evidence: { kind: "bounded", source: "gate" } };
  assert.deepEqual(forecast(facts), { state: "forecast", earliestAt: 175, latestAt: 205,
    pointMs: null, reason: null, releaseEarliestAt: 140, releaseLatestAt: 160 });
});

function assertUnavailable(facts, reason, state = "unknown", release = 140) {
  assert.deepEqual(forecast(facts), { state, earliestAt: null, latestAt: null, pointMs: null, reason,
    releaseEarliestAt: release, releaseLatestAt: release });
}

test("supported readiness without presentation service names the missing service and retains release bounds", () => {
  assertUnavailable(schedule({ presentation: unknown("decode-presentation-service-unavailable") }),
    "decode-presentation-service-unavailable");
});

test("viewer permission is external even while ordinary service is unavailable", () => {
  assertUnavailable(schedule({ permission: { state: "external", scope, reason: "autoplay-user-gesture" },
    presentation: unknown("decode-presentation-service-unavailable") }), "autoplay-user-gesture", "external");
});

for (const [label, value] of [
  ["missing", undefined], ["wrong revision", exact(150, { ...scope, revision: 2 })],
  ["malformed", { ...exact(150), earliestAt: NaN }],
  ["unsupported evidence", { ...exact(150), evidence: { kind: "exact", source: "" } }],
  ["impossible observed mark", done(1)]
]) {
  test(`a ${label} video fact is unavailable, rather than zero work`, () => {
    const facts = schedule();
    facts.required.video = value;
    assertUnavailable(facts, "video-fact-unavailable", "unknown", null);
  });
}

test("an elapsed forecast is not an observed completion", () => {
  const facts = schedule({ now: 71 });
  assertUnavailable(facts, "video-fact-unavailable", "unknown", null);
});

test("an unknown track fact takes precedence over a later missing service", () => {
  const facts = schedule({ presentation: unknown("decode-presentation-service-unavailable") });
  facts.required.audio = unknown("audio-range-unavailable");
  assertUnavailable(facts, "audio-range-unavailable", "unknown", null);
});
