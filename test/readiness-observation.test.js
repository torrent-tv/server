import assert from "node:assert/strict";
import test from "node:test";
import { loadObservation, observationLine, observedLine, progressAnswer } from "./fixtures/readiness-observation.js";

// When the page will see that playback is ready (torrent-tv/meta#261): the proxy states when the media is ready, and
// `public/domain/readiness-observation.js` adds the request in flight, the next ask of the gate and the measured time of
// an answer. The module is pure: every moment here is said by the test, in milliseconds on one clock.

/** The viewer's choice of an embedded track of the film, and what an answer that weighed it says of it. */
const chosen = trackIndex => ({ state: "chosen", fileIndex: 0, trackIndex });
const naming = (trackIndex, stated = { ready: true }) => ({ fileIndex: 0, trackIndex, ...stated });

/** One gate run with every line it logs. */
async function begin(gate) {
  const { observeReadiness } = await loadObservation();
  const lines = [];
  const traced = [];
  const trace = { event: (name, fields) => { traced.push({ name, fields }); } };
  return { observation: observeReadiness({ gate, log: line => lines.push(String(line)), trace }), lines, traced };
}

/** Says one read of the gate: asked, sent and answered. */
function read(observation, { requestedAt, evaluatedAt, ...answer }) {
  observation.asking(requestedAt);
  observation.sent(requestedAt);
  const progress = progressAnswer({ requestedAt, ...answer });
  observation.answered({ at: answer.receivedAt, progress, evaluatedAt });
  return progress;
}

/**
 * A gate run whose first read, sent at 0, is a fresh forecast. It spends its 60 ms round trip at the proxy, so the ready
 * moment is exact, `readyAt`; the verdict comes `pageMs` after the receipt, so an answer takes 60 ms and `pageMs`.
 */
async function measured(gate, { readyAt, pageMs = 40, readiness = {} }) {
  const run = await begin(gate);
  read(run.observation, { requestedAt: 0, receivedAt: 60, proxyMs: 60, evaluatedAt: 60 + pageMs,
    readiness: { delaySeconds: readyAt / 1000, ...readiness } });
  return run;
}

function assertForecast(result, { path, earliestMs, latestMs = earliestMs }) {
  assert.equal(result.unknown ?? null, null);
  assert.deepEqual({ path: result.path, earliestMs: Math.round(result.earliestMs), latestMs: Math.round(result.latestMs) },
    { path, earliestMs, latestMs });
}

function assertUnknown(result, name) {
  assert.equal(result.unknown, name);
  assert.equal(Number.isFinite(result.earliestMs), false, "no earliest number");
  assert.equal(Number.isFinite(result.latestMs), false, "no latest number");
}

test("each gate gives its loop the two periods it asks and checks by", async () => {
  for (const gate of ["start", "seek"]) {
    const { observation } = await begin(gate);
    assert.equal(observation.askEveryMs, 1500);
    assert.equal(observation.checkEveryMs, 250);
  }
});

// --- which ask sees readiness ------------------------------------------------------------------------------------

for (const by of ["cadence", "stated-delay"]) {
  test(`readiness before the next ask is seen by that ask, scheduled by ${by}`, async () => {
    const { observation } = await measured("seek", { readyAt: 300 });
    observation.scheduled({ at: 800, by });

    assertForecast(observation.forecast(100), { path: by, earliestMs: 800 });
  });
}

for (const [name, sentAt] of [["after the ready moment", 400], ["exactly at the ready moment", 300]]) {
  test(`a request in flight sent ${name} sees readiness, less the time it has been away`, async () => {
    const { observation } = await measured("seek", { readyAt: 300 });
    observation.asking(sentAt);
    observation.sent(sentAt);

    assertForecast(observation.forecast(sentAt + 40), { path: "in-flight", earliestMs: 60 });
  });
}

// Sent at 2000 and evaluated one answer time later, the start gate passes every 250 ms from there and asks at its first
// pass at or after 3500.
for (const [name, pageMs, earliestMs] of [
  ["the first pass after the period", 40, 1660],
  ["a pass exactly at the period", 190, 1710]
]) {
  test(`a start request sent too early is followed by an ask at ${name}`, async () => {
    const { observation } = await measured("start", { readyAt: 2050, pageMs });
    observation.asking(2000);
    observation.sent(2000);

    assertForecast(observation.forecast(2040), { path: "cadence", earliestMs });
  });
}

test("a seek request sent too early is followed by an ask one cadence after its answer when readiness is further than that", async () => {
    const { observation } = await measured("seek", { readyAt: 3550, pageMs: 0 });
    observation.asking(2000);
    observation.sent(2000);

    // Answered at 2060, asked again at 3560, answered at 3620.
    assertForecast(observation.forecast(2030), { path: "cadence", earliestMs: 1590 });
  });

test("a start request sent too early by more than one period is followed by as many asks as readiness takes", async () => {
  const { observation } = await measured("start", { readyAt: 4000 });
  observation.asking(2000);
  observation.sent(2000);

  // Asked at 2000, 3600 and 5200, the first at or after 4000, evaluated at 5300.
  assertForecast(observation.forecast(2040), { path: "cadence", earliestMs: 3260 });
});

// Sent at 2000, answered at 2060 and evaluated at 2100. Each answer states the wait that remained at its snapshot, and the
// next ask is that wait after its receipt, or 1500 ms when the wait is longer.
for (const [name, readyAt, path, earliestMs] of [
  ["less than a cadence", 2700, "stated-delay", 860],
  ["exactly a cadence", 3500, "cadence", 1660],
  ["exactly the time to the next ask", 3560, "cadence", 1660],
  ["two cadences and a remainder", 5820, "stated-delay", 3980]
]) {
  test(`a seek request sent too early by ${name} is followed by the asks of the gate's own rule`, async () => {
    const { observation } = await measured("seek", { readyAt });
    observation.asking(2000);
    observation.sent(2000);

    assertForecast(observation.forecast(2000), { path, earliestMs });
  });
}

test("with bounds seen by two different asks the path is the later one's and the line states both bounds", async () => {
  const { observation, lines } = await begin("seek");
  // Ready between 2020 and 2120; an answer takes 40 ms at the proxy, 100 in transit and 10 in the page.
  read(observation, { requestedAt: 0, receivedAt: 140, proxyMs: 40, statedAfterMs: 20, evaluatedAt: 150,
    readiness: { delaySeconds: 2 } });
  observation.asking(2050);
  observation.sent(2050);

  // The request in flight may reach the proxy at 2150. Sent at once it is 70 ms early, so the next ask is at 2260.
  assertForecast(observation.forecast(2050), { path: "stated-delay", earliestMs: 150, latestMs: 360 });
  assert.deepEqual(observationLine(lines.at(-1)),
    { gate: "seek", path: "stated-delay", unknown: "none", earliestMs: 150, latestMs: 360 });
});

for (const [gate, earliestMs] of [["start", 1600], ["seek", 1560]]) {
  test(`between an answer that was not ready and the next schedule the ${gate} gate forecasts the ask its own rule sets`, async () => {
    const { observation } = await measured(gate, { readyAt: 0 });

    assertForecast(observation.forecast(100), { path: "cadence", earliestMs });
  });
}

test("an ask that is due and has not been sent is forecast from now", async () => {
  const { observation } = await measured("seek", { readyAt: 300 });
  observation.scheduled({ at: 800, by: "cadence" });

  assertForecast(observation.forecast(900), { path: "cadence", earliestMs: 100 });
});

test("an answer that takes longer than the last one did is forecast for now, not for the past", async () => {
  const { observation } = await measured("seek", { readyAt: 300 });
  observation.asking(400);
  observation.sent(400);

  assertForecast(observation.forecast(900), { path: "in-flight", earliestMs: 0 });
});

for (const [gate, by] of [["seek", "media-arrived"], ["start", "buffer-grown"]]) {
  test(`an event at the ${gate} gate (${by}) leaves nothing of the wait for the next ask`, async () => {
    const { observation } = await measured(gate, { readyAt: 150 });
    observation.scheduled({ at: 1600, by: "cadence" });
    observation.woken({ at: 200, by });

    assertForecast(observation.forecast(200), { path: "event", earliestMs: 100 });
  });
}

test("the start gate sees readiness between its passes at the first pass that asks", async () => {
  const { observation } = await measured("start", { readyAt: 1300 });
  observation.scheduled({ at: 1600, by: "cadence" });

  assertForecast(observation.forecast(100), { path: "cadence", earliestMs: 1600 });
});

test("a scheduled ask of the start gate that comes too early is followed by the next one by the same rule",
  async () => {
    const { observation } = await measured("start", { readyAt: 1700 });
    observation.scheduled({ at: 1600, by: "cadence" });

    // Asked at 1600, evaluated at 1700, passes every 250 ms, asked again at 3200.
    assertForecast(observation.forecast(100), { path: "cadence", earliestMs: 3200 });
  });

// The answer's age is 20 to 120 ms at its receipt at 140, so the ready moment has a range of 100 ms, the transit. An
// answer takes 40 ms at the proxy, 100 in transit and 10 in the page. The asks are at 1650 and 3300.
for (const [name, delaySeconds, earliestMs, latestMs] of [
  ["starts before the ask and ends after it", 1.6, 1650, 3300],
  ["starts while the request may still be on its way to the proxy", 1.7, 1650, 3300],
  ["starts after the request has reached the proxy", 1.8, 3300, 3300]
]) {
  test(`the two bounds follow from the two ends of a ready moment that ${name}`, async () => {
    const { observation } = await begin("start");
    read(observation, { requestedAt: 0, receivedAt: 140, proxyMs: 40, statedAfterMs: 20, evaluatedAt: 150,
      readiness: { delaySeconds } });
    observation.scheduled({ at: 1650, by: "cadence" });

    assertForecast(observation.forecast(150), { path: "cadence", earliestMs, latestMs });
  });
}

// --- the time of an answer ---------------------------------------------------------------------------------------

/** A run whose first read is a fresh forecast with 300 ms at the proxy, ready at 5000. */
async function afterFreshRun() {
  const run = await begin("seek");
  read(run.observation, { requestedAt: 0, receivedAt: 300, proxyMs: 300, evaluatedAt: 300, readiness: { delaySeconds: 5 } });
  return run;
}

test("after a kept answer the proxy time stays the fresh run's and the transit and page times are the kept answer's", async () => {
    const { observation } = await afterFreshRun();
    read(observation, { requestedAt: 1000, receivedAt: 1070, proxyMs: 20, evaluatedAt: 1080,
      readiness: { delaySeconds: 2, stored: { ageMs: 1000 } } });
    observation.scheduled({ at: 3100, by: "stated-delay" });

    // 300 at the proxy, 50 in transit, 10 in the page.
    assertForecast(observation.forecast(1100), { path: "stated-delay", earliestMs: 2360 });
  });

for (const reason of ["forecast-running", "viewer-not-waiting"]) {
  test(`an answer without a forecast (${reason}) keeps the ready moment and the fresh run's proxy time`,
    async () => {
      const { observation } = await afterFreshRun();
      read(observation, { requestedAt: 1000, receivedAt: 1085, proxyMs: 5, evaluatedAt: 1090,
        readiness: { delaySeconds: null, reason } });
      observation.scheduled({ at: 5000, by: "cadence" });

      // 300 at the proxy, 80 in transit, 5 in the page.
      assertForecast(observation.forecast(1090), { path: "cadence", earliestMs: 4295 });
    });
}

test("a later fresh run replaces the earlier one's proxy time and is not averaged with it", async () => {
  const { observation } = await afterFreshRun();
  read(observation, { requestedAt: 1000, receivedAt: 1100, proxyMs: 100, evaluatedAt: 1100, readiness: { delaySeconds: 2 } });
  observation.scheduled({ at: 3000, by: "cadence" });

  assertForecast(observation.forecast(1100), { path: "cadence", earliestMs: 2000 });
});

test("a fresh answer without its time at the proxy leaves the one measured before", async () => {
  const { observation } = await afterFreshRun();
  const unmarked = progressAnswer({ requestedAt: 500, receivedAt: 600, proxyMs: 100, readiness: { delaySeconds: 3 } });
  Object.assign(unmarked.readinessTiming, { proxyMs: null, statedAgeRangeMs: null });
  observation.asking(500);
  observation.sent(500);
  observation.answered({ at: 600, progress: unmarked, evaluatedAt: 600 });
  read(observation, { requestedAt: 1000, receivedAt: 1070, proxyMs: 20, evaluatedAt: 1080,
    readiness: { delaySeconds: 2, stored: { ageMs: 1000 } } });
  observation.scheduled({ at: 3100, by: "stated-delay" });

  assertForecast(observation.forecast(1100), { path: "stated-delay", earliestMs: 2360 });
});

test("an answer said to have been at the proxy for longer than its round trip measures no transit", async () => {
  const { observation } = await afterFreshRun();
  read(observation, { requestedAt: 1000, receivedAt: 1070, proxyMs: 20, evaluatedAt: 1070,
    readiness: { delaySeconds: 3.98, stored: { ageMs: 1000 } } });
  read(observation, { requestedAt: 2000, receivedAt: 2010, proxyMs: 15, evaluatedAt: 2010,
    readiness: { delaySeconds: null, reason: "forecast-running" } });
  observation.scheduled({ at: 6000, by: "cadence" });

  // 300 at the proxy and the 50 in transit measured before.
  assertForecast(observation.forecast(2010), { path: "cadence", earliestMs: 4340 });
});

for (const [name, readiness] of [
  ["kept", { delaySeconds: 2, stored: { ageMs: 1000 } }],
  ["without a forecast", { delaySeconds: null, reason: "forecast-running" }]
]) {
  test(`a run whose only answers are ${name} has no time of an answer`, async () => {
    const { observation } = await begin("seek");
    read(observation, { requestedAt: 0, receivedAt: 60, proxyMs: 60, evaluatedAt: 60, readiness });
    observation.scheduled({ at: 1560, by: "cadence" });

    assertUnknown(observation.forecast(60), "forecast-run-unmeasured");
  });
}

// --- a named unknown ---------------------------------------------------------------------------------------------

test("an unmeasured cue service is named although the delay is known", async () => {
  const { observation } = await measured("seek", { readyAt: 2000,
    readiness: { subtitles: naming(1, { ready: false, unknown: "subtitle-cue-service-unmeasured" }) } });
  observation.subtitleReport(chosen(1));
  observation.scheduled({ at: 1560, by: "cadence" });

  assertUnknown(observation.forecast(100), "subtitle-cue-service-unmeasured");
});

for (const [name, subtitles] of [["none is required", null], ["it has been read", { ready: true }],
  ["it has been read by a cue service nobody measured", { ready: true, unknown: "subtitle-cue-service-unmeasured" }]]) {
  test(`the subtitle leaves the observation numeric when ${name}`, async () => {
    const { observation } = await measured("seek", { readyAt: 1500, readiness: { subtitles } });
    observation.scheduled({ at: 1560, by: "cadence" });

    assertForecast(observation.forecast(100), { path: "cadence", earliestMs: 1560 });
  });
}

// Every missing fact at once, then one fewer each time: the first that holds is named.
const EVERYTHING_MISSING = { report: chosen(1), ahead: true, age: null,
  readiness: { stored: { ageMs: 10 }, delaySeconds: null, reason: "link-rate-unavailable",
    subtitles: naming(1, { ready: false, unknown: "subtitle-cue-service-unmeasured" }) } };
const without = (facts, readiness = {}) => ({ ...EVERYTHING_MISSING, ...facts,
  readiness: { ...EVERYTHING_MISSING.readiness, ...readiness } });
const sent = { ahead: false };
const noTrack = { ...sent, report: { state: "none" } };
for (const [expected, facts, options] of [
  ["subtitle-choice-not-weighed", without({ report: chosen(2) })],
  ["progress-read-ahead", without({}), {}],
  ["subtitle-cue-service-unmeasured", without(sent), {}],
  ["link-rate-unavailable", without(noTrack, { subtitles: null }), {}],
  ["answer-age-unknown", without(noTrack, { subtitles: null, delaySeconds: 2 }), {}],
  ["forecast-run-unmeasured", without({ ...noTrack, age: undefined }, { subtitles: null, delaySeconds: 2 }), {}]
]) {
  test(`the first missing fact is named: ${expected}`, options, async () => {
    const { observation } = await begin("seek");
    const progress = progressAnswer({ requestedAt: 0, receivedAt: 60, proxyMs: 60, readiness: facts.readiness });
    if (facts.age === null) progress.readinessTiming.statedAgeRangeMs = null;
    observation.asking(0);
    observation.sent(0);
    observation.answered({ at: 60, progress, evaluatedAt: 60 });
    observation.scheduled({ at: 1560, by: "cadence" });
    observation.subtitleReport(facts.report);
    if (facts.ahead) observation.asking(1560);

    assertUnknown(observation.forecast(1600), expected);
  });
}

test("a null answer clears the ready moment", async () => {
  const { observation } = await measured("seek", { readyAt: 2000 });
  observation.asking(1000);
  observation.sent(1000);
  observation.answered({ at: 1060, progress: null, evaluatedAt: 1060 });
  observation.scheduled({ at: 2560, by: "cadence" });

  assertUnknown(observation.forecast(1100), "readiness-not-stated");
  observation.subtitleReport(chosen(1));
  assertUnknown(observation.forecast(1110), "readiness-not-stated");
});

test("a null delay without a reason is named as readinessVerdict names it", async () => {
  const { observation } = await measured("seek", { readyAt: 2000, readiness: { delaySeconds: null, reason: undefined } });
  observation.scheduled({ at: 1560, by: "cadence" });

  assertUnknown(observation.forecast(100), "forecast-unavailable");
});

// --- a recovery enters only after its condition --------------------------------------------------------------------

test("a gate whose reads were all answered never states a retry", async () => {
  const { observation } = await measured("seek", { readyAt: 3000 });
  observation.scheduled({ at: 1560, by: "cadence" });
  const paths = [observation.forecast(100).path];
  observation.asking(1560);
  observation.sent(1560);
  paths.push(observation.forecast(1580).path);
  observation.answered({ at: 1620, evaluatedAt: 1660, progress: progressAnswer({ requestedAt: 1560, receivedAt: 1620,
    proxyMs: 60, readiness: { delaySeconds: 1.44 } }) });
  observation.scheduled({ at: 3060, by: "stated-delay" });
  const last = observation.forecast(1660);

  assert.equal(paths.includes("read-retry"), false);
  assertForecast(last, { path: "stated-delay", earliestMs: 1500 });
});

test("after a failed read the next ask is the retry the loop set", async () => {
  const { observation } = await measured("seek", { readyAt: 300 });
  observation.asking(800);
  observation.sent(800);
  observation.scheduled({ at: 2360, by: "read-retry" });

  assertForecast(observation.forecast(860), { path: "read-retry", earliestMs: 1600 });
});

// --- a native seek -----------------------------------------------------------------------------------------------

/** The time stated for the frame itself, whichever name it has: every number but the report's. */
function frameNumbers({ reportRemainingMs: _report, ...stated }) {
  return Object.values(stated).filter(value => typeof value === "number");
}

test("the frame of a native seek to a buffered position waits for nothing, with the report's time beside it", async () => {
    const { seekFramePrerequisites } = await loadObservation();
    const stated = seekFramePrerequisites({ targetHeld: true, holdTaken: false, reportDueAt: 1300, now: 1000 });

    assert.equal(stated.waitsFor, "nothing");
    assert.deepEqual(frameNumbers(stated), [0]);
    assert.equal(stated.reportRemainingMs, 300);
  });

for (const [name, now, remainingMs] of [["still due", 1120, 180], ["due now", 1300, 0], ["overdue", 1310, 0]]) {
  test(`the frame of a native seek to a position that is not buffered waits for the seek report, ${name}`,
    async () => {
      const { seekFramePrerequisites } = await loadObservation();
      const stated = seekFramePrerequisites({ targetHeld: false, holdTaken: false, reportDueAt: 1300, now });

      assert.equal(stated.waitsFor, "seek-report");
      assert.deepEqual(frameNumbers(stated), [remainingMs]);
    });
}

for (const targetHeld of [true, false]) {
  test(`with a hold taken the frame waits for the hold and no report time is stated, target ${targetHeld ? "" : "not "}buffered`, async () => {
      const { seekFramePrerequisites } = await loadObservation();
      const stated = seekFramePrerequisites({ targetHeld, holdTaken: true, reportDueAt: null, now: 1000 });

      assert.equal(stated.waitsFor, "seek-hold");
      assert.equal(stated.remainingMs, null, "its time is the gate's own forecast");
      assert.equal(Number.isFinite(stated.reportRemainingMs), false);
    });
}

// --- one gate run ------------------------------------------------------------------------------------------------

test("a new run takes nothing from the run before it, nor from an answer that comes late to that run",
  async () => {
    const first = await measured("seek", { readyAt: 1500 });
    first.observation.scheduled({ at: 1560, by: "cadence" });
    assertForecast(first.observation.forecast(100), { path: "cadence", earliestMs: 1560 });
    first.observation.asking(1560);
    first.observation.sent(1560);
    first.observation.ended("cancelled");
    const second = await begin("seek");
    assertUnknown(second.observation.forecast(1570), "forecast-run-unmeasured");
    first.observation.answered({ at: 1620, evaluatedAt: 1620,
      progress: progressAnswer({ requestedAt: 1560, receivedAt: 1620, proxyMs: 60 }) });

    assertUnknown(second.observation.forecast(1620), "forecast-run-unmeasured");
  });

for (const [name, end] of [["released", observation => observation.released(100)],
  ["cancelled", observation => observation.ended("cancelled")]]) {
  test(`a run that was ${name} says nothing more`, async () => {
    const { observation, lines, traced } = await measured("seek", { readyAt: 300 });
    observation.scheduled({ at: 800, by: "cadence" });
    observation.forecast(100);
    end(observation);
    const said = [lines.length, traced.length];
    observation.woken({ at: 200, by: "media-arrived" });
    observation.forecast(200);
    observation.released(300);
    observation.ended("cancelled");

    assert.deepEqual([lines.length, traced.length], said);
  });
}

// --- the subtitle choice -----------------------------------------------------------------------------------------

// Ready at 2000 by the answer asked for at 0 and received at 60, which states `subtitles`; the next request is sent at 2100.
async function inFlightBeside(choice, subtitles) {
  const { observation } = await measured("seek", { readyAt: 2000, pageMs: 0, readiness: { subtitles } });
  observation.asking(2100);
  observation.sent(2100);
  observation.subtitleReport(choice);
  return observation.forecast(2120);
}

for (const [name, subtitles] of [
  ["another track", naming(1)],
  ["the same track number of another file", { ...naming(2), fileIndex: 1 }],
  ["no subtitle", null]
]) {
  test(`a ready moment is not used for a chosen track when its answer names ${name}`, async () => {
    assertUnknown(await inFlightBeside(chosen(2), subtitles), "subtitle-choice-not-weighed");
  });
}

for (const [name, choice, subtitles] of [
  ["a chosen track its answer names as read or refused", chosen(1), naming(1)],
  ["a chosen track its answer names as still being read", chosen(1), naming(1, { ready: false, finishSeconds: 2 })],
  ["no chosen track", { state: "none" }, null]
]) {
  test(`a request in flight sees readiness beside ${name}`, async () => {
    assertForecast(await inFlightBeside(choice, subtitles), { path: "in-flight", earliestMs: 40 });
  });
}

test("an answer that names the newly chosen track makes the observation numeric again with the measured parts kept",
  async () => {
    const { observation } = await begin("seek");
    read(observation, { requestedAt: 1000, receivedAt: 1100, proxyMs: 100, evaluatedAt: 1100,
      readiness: { delaySeconds: 2, subtitles: naming(1) } });
    observation.scheduled({ at: 2600, by: "cadence" });
    observation.subtitleReport(chosen(1));
    assert.equal(observation.forecast(1190).unknown ?? null, null, "numeric for the first choice");
    observation.subtitleReport(chosen(2));
    assertUnknown(observation.forecast(1210), "subtitle-choice-not-weighed");
    read(observation, { requestedAt: 1400, receivedAt: 1470, proxyMs: 20, evaluatedAt: 1480,
      readiness: { delaySeconds: 2, subtitles: naming(2), stored: { ageMs: 1000 } } });
    observation.scheduled({ at: 3500, by: "stated-delay" });

    // 100 at the proxy from the first choice's fresh run, 50 in transit, 10 in the page.
    assertForecast(observation.forecast(1500), { path: "stated-delay", earliestMs: 2160 });
  });

test("an answer without a forecast does not make the held ready moment one of the new subtitle choice",
  async () => {
    const { observation } = await measured("seek", { readyAt: 2000 });
    observation.subtitleReport(chosen(1));
    read(observation, { requestedAt: 1000, receivedAt: 1060, proxyMs: 60, evaluatedAt: 1060,
      readiness: { delaySeconds: null, reason: "forecast-running" } });
    observation.scheduled({ at: 2560, by: "cadence" });

    assertUnknown(observation.forecast(1060), "subtitle-choice-not-weighed");
  });

/** A run whose answer, ready at 1500, weighed the chosen track with `subtitles`; the viewer then turns subtitles off. */
async function turnedOffAfter(subtitles) {
  const { observation } = await begin("seek");
  observation.subtitleReport(chosen(1));
  read(observation, { requestedAt: 0, receivedAt: 60, proxyMs: 60, evaluatedAt: 60, readiness: { delaySeconds: 1.5, subtitles } });
  observation.scheduled({ at: 1560, by: "cadence" });
  observation.subtitleReport({ state: "none" });
  return observation;
}

for (const [name, subtitles] of [
  ["with a known finish", naming(1, { ready: false, finishSeconds: 1.5 })],
  ["of an unmeasured cue service", naming(1, { ready: false, unknown: "subtitle-cue-service-unmeasured" })]
]) {
  test(`subtitles turned off after an answer with a pending subtitle ${name} wait for the next answer`,
    async () => {
      const observation = await turnedOffAfter(subtitles);
      assertUnknown(observation.forecast(100), "subtitle-choice-not-weighed");
      read(observation, { requestedAt: 200, receivedAt: 260, proxyMs: 60, evaluatedAt: 260, readiness: { delaySeconds: 1 } });
      observation.scheduled({ at: 1260, by: "stated-delay" });

      assertForecast(observation.forecast(260), { path: "stated-delay", earliestMs: 1060 });
    });
}

for (const [name, subtitles] of [["no subtitle", null], ["a subtitle that has been read", naming(1)]]) {
  test(`subtitles turned off after an answer with ${name} leave the observation its number`, async () => {
    const observation = await turnedOffAfter(subtitles);

    assertForecast(observation.forecast(100), { path: "cadence", earliestMs: 1520 });
  });
}

// --- the log -----------------------------------------------------------------------------------------------------

test("the observation is logged when its path or its unknown fact changes and not again while they stay",
  async () => {
    const { observation, lines } = await begin("seek");
    observation.forecast(0);
    observation.forecast(10);
    read(observation, { requestedAt: 0, receivedAt: 60, proxyMs: 60, evaluatedAt: 60, readiness: { delaySeconds: 1.5 } });
    observation.scheduled({ at: 1560, by: "stated-delay" });
    observation.forecast(60);
    observation.forecast(90);
    observation.asking(1560);
    observation.sent(1560);
    observation.forecast(1570);

    const said = lines.map(observationLine).filter(Boolean);
    assert.deepEqual(said.map(line => line.unknown), ["forecast-run-unmeasured", "none", "none"]);
    assert.deepEqual(said.slice(1).map(({ gate, path, earliestMs, latestMs }) => ({ gate, path, earliestMs, latestMs })), [
      { gate: "seek", path: "stated-delay", earliestMs: 1560, latestMs: 1560 },
      { gate: "seek", path: "in-flight", earliestMs: 50, latestMs: 50 }
    ]);
  });

test("a release is logged once with the last forecast before its request, the actual time and the parts of its answer", async () => {
    const { observation, lines } = await measured("start", { readyAt: 1300 });
    observation.scheduled({ at: 1600, by: "cadence" });
    observation.forecast(100);
    observation.asking(1600);
    observation.sent(1600);
    observation.forecast(1610);
    observation.answered({ at: 1700, evaluatedAt: 1750, progress: progressAnswer({ requestedAt: 1600, receivedAt: 1700,
      proxyMs: 70, readiness: { ready: true, delaySeconds: 0, reason: "trajectory-safe-now" } }) });
    observation.released(1750);

    assert.deepEqual(lines.map(observedLine).filter(Boolean), [{ gate: "start", path: "cadence", earliestMs: 1600,
      latestMs: 1600, actualMs: 1650, proxyMs: 70, transitMs: 30, pageMs: 50 }]);
  });

test("the release line names what its answer did not state and holds no empty value", async () => {
  const { observation, lines } = await begin("seek");
  observation.forecast(0);
  observation.asking(0);
  observation.sent(0);
  const unmarked = progressAnswer({ requestedAt: 0, receivedAt: 60, proxyMs: 60, readiness: { ready: true, delaySeconds: 0 } });
  Object.assign(unmarked.readinessTiming, { proxyMs: null, statedAgeRangeMs: null });
  observation.answered({ at: 60, progress: unmarked, evaluatedAt: 70 });
  observation.released(70);

  assert.match(lines.at(-1), /readiness observed seek: .*forecast unknown=forecast-run-unmeasured actual 70ms \(proxy unknown, transit unknown, page 10\)/);
  assert.deepEqual(lines.filter(line => /null|undefined|NaN/.test(line)), []);
});

test("the release line has the parts of its own answer, not those measured before it", async () => {
  const { observation, lines } = await measured("seek", { readyAt: 300, pageMs: 0 });
  observation.scheduled({ at: 360, by: "stated-delay" });
  observation.forecast(60);
  observation.asking(360);
  observation.sent(360);
  const unmarked = progressAnswer({ requestedAt: 360, receivedAt: 420, proxyMs: 60, readiness: { ready: true, delaySeconds: 0 } });
  Object.assign(unmarked.readinessTiming, { proxyMs: null, statedAgeRangeMs: null });
  observation.answered({ at: 420, progress: unmarked, evaluatedAt: 420 });
  observation.released(420);

  assert.match(lines.at(-1), /\(proxy unknown, transit unknown, page 0\)/);
});
