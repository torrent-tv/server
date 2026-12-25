import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { SubtitlePlayback } from "../public/components/loading/SubtitlePlayback.js";
import { nextSeekHoldAsk, PictureHolds } from "../public/domain/picture-holds.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observationLine, observedLine, observeReadiness, progressAnswer } from "./fixtures/readiness-observation.js";

const frameScope = { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame, PictureHolds };
import { announceFilm, answer, FakeVideo, fakeTransport, installSubtitlePage, offering, vtt } from "./fixtures/subtitle-playback.js";

// What the start gate (`#waitForPrebuffer`) and the seek gate (`#holdSeekUntilReady`) tell the readiness observation, seen
// in its log lines, and the seek gate's hold for the current subtitle choice (torrent-tv/meta#261). The production
// methods run here without a browser, transport or player, cut out of the page as
// test/seek-hold-progress-reader.test.js does. Every timer, the progress request's round trip and the statistics read
// run on one fake clock.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

const methodStart = name => new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);

function cut(name) {
  const at = methodStart(name);
  assert.ok(at, `public/components/loading/loading.js has no method ${name}`);
  return source.slice(at.index, source.indexOf("\n  }\n", at.index) + 4);
}

const FAKED = new Set(["#fetchBufferingStats", "#noteEffectiveQuality", "#logColdStart", "#failWith",
  "#moveToAnotherProxy", "#rebuildAtPosition", "#throwIfCancelled", "#assertTranscodeProgress"]);

/** The two gates and every page method they call, except those the harness gives its own behaviour. */
function productionMethods() {
  const texts = new Map();
  const names = ["#waitForPrebuffer", "#holdSeekUntilReady"];
  while (names.length > 0) {
    const name = names.pop();
    if (texts.has(name)) continue;
    texts.set(name, cut(name));
    for (const [, called] of texts.get(name).matchAll(/this\.(#\w+)\(/g)) {
      if (!FAKED.has(called) && methodStart(called)) names.push(called);
    }
  }
  return [...texts.values()].join("\n");
}
const methods = productionMethods();
/** The statement that builds the page's `SubtitlePlayback`, with what the page gives it. */
const BUILD_SUBTITLES = /^ {4}this\.#subtitlePlayback = new SubtitlePlayback\(\{\n.*?^ {4}\}\);$/ms.exec(source)?.[0];
assert.ok(BUILD_SUBTITLES, "the page builds its SubtitlePlayback in one statement");

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = 10_000;
// A gate that goes round without waiting never lets a timer end the test, so the page's model refuses it: chosen well above
// the updates of the longest test here.
const ENDLESS = 100;

class HTMLVideoElement extends FakeVideo {
  paused = true; error = null; currentTime = 100; listeners = 0;
  addEventListener(...args) { this.listeners += 1; super.addEventListener(...args); }
  removeEventListener(...args) { this.listeners -= 1; super.removeEventListener(...args); }
}
class FakeEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }

/** Lets every promise chain that can run without a timer run to its end. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
}

/** A clock from 0 that moves only when the test says, firing each timer at its own moment. */
function fakeClock() {
  const pending = new Map();
  let next = 1;
  const clock = {
    now: 0,
    setTimeout(callback, ms) { pending.set(next, { at: clock.now + ms, callback }); return next++; },
    clearTimeout(id) { pending.delete(id); },
    timers: () => pending.size,
    after: ms => new Promise(resolve => clock.setTimeout(resolve, ms)),
    async until(moment) {
      await settle();
      for (;;) {
        const [due] = [...pending].filter(([, timer]) => timer.at <= moment).sort(([, a], [, b]) => a.at - b.at);
        if (due === undefined) break;
        pending.delete(due[0]);
        clock.now = due[1].at;
        due[1].callback();
        await settle();
      }
      clock.now = moment;
    }
  };
  return clock;
}

/**
 * The page over one script of progress answers. A step takes `roundTripMs`, of which `proxyMs` at the proxy, and is
 * answered with `readiness`, with nothing (`answered: null`) or rejects with `error`; the script's last step answers every
 * later request. A statistics read takes `statsMs`. `env.cancelled` and `env.failed` are errors the page's own checks throw from then on.
 */
function pageOn(t, { script, statsMs = 40 }) {
  const clock = fakeClock();
  const env = {
    clock, asks: [], lines: [], traced: [], ran: [], endless: ENDLESS, given: [], published: [], ahead: 0, selection: { state: "none" },
    frameShown: false, cancelled: null, failed: null, video: new HTMLVideoElement(),
    holds: new PictureHolds({ held() {}, released() {} }), transport: fakeTransport(),
    async readProgress() {
      const requestedAt = clock.now;
      const { roundTripMs = 60, proxyMs = roundTripMs, readiness, error, answered } = script[Math.min(env.asks.length, script.length - 1)];
      env.asks.push(requestedAt);
      await clock.after(roundTripMs);
      if (error) throw error;
      if (answered === null) return null;
      return progressAnswer({ requestedAt, receivedAt: clock.now, proxyMs, readiness });
    },
    readStats: () => clock.after(statsMs).then(() => null)
  };
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "debug", (...said) => {
    const [, line] = /^\[evt\] [\d:.]+ (.*)$/s.exec(said.join(" ")) ?? [];
    if (line !== undefined) env.lines.push({ at: clock.now, line });
  });
  class PageDate extends Date {
    constructor() { super(PageDate.now()); }
    static now() { return 1_000_000 + clock.now; }
  }
  const Page = new Function(...Object.keys(frameScope), "HTMLVideoElement", "reportNow", "bufferedAheadSeconds", "bufferedEndSeconds",
    "pauseWithoutIntent", "pausedSeekDone", "subtitleStartHold", "readinessVerdict", "nextSeekHoldAsk", "observeReadiness",
    "PROXY_EVENTS", "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "waitTrace", "setTimeout", "clearTimeout",
    "Date", "performance", "SubtitlePlayback", "env", withPageMembers(source, `return class {
      #playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = null; #lastDownloadStats = null;
      #browserBufferLimitSeconds = null; #progressPollFailing = false; #anotherProxyMayServe = true;
      #playAwaitsForecast = null; #seekHoldLoops = 0; #waitProgressRead = Promise.resolve(); #activeFileIndex = 0;
      #videoElement = env.video; #holds = env.holds;
      #waitingModel = { update: ({ playbackReadiness }) => {
        if (env.given.push(playbackReadiness) > env.endless) throw new Error("a gate goes round without waiting");
        return { cushionPercent: 0 };
      } };
      #hlsPlayer = { resumeLoadAt: () => false };
      #subtitlePlayback = { startSelection: () => ({ ...env.selection }) };
      #transport = env.transport;
      #session = { fetchActiveTranscodeProgress: () => env.readProgress(), registerSourceOnProxy: async () => "torrent:abc",
        abortController: new AbortController(), consumerId: "viewer-1", current: { files: [{ name: "film.mkv" }] } };
      #fetchBufferingStats() { return env.readStats(); }
      #noteEffectiveQuality() {} #logColdStart() {} #failWith() {}
      async #moveToAnotherProxy() { return "moved"; } #rebuildAtPosition() {} 
      #throwIfCancelled() { if (env.cancelled) throw env.cancelled; }
      #assertTranscodeProgress() { if (env.failed) throw env.failed; }
      ${methods}
      start() { return this.#waitForPrebuffer(env.video, 0, 0); }
      seek(reportedAt = env.clock.now) {
        const seq = env.holds.beginSeek();
        void this.#holdSeekUntilReady(seq, 0, reportedAt);
        return seq;
      }
      buildSubtitles() {
    ${BUILD_SUBTITLES}
        return this.#subtitlePlayback;
      }
    };`))(...Object.values(frameScope), HTMLVideoElement, () => {}, () => env.ahead, () => env.ahead, () => {}, () => env.frameShown, subtitleStartHold,
    readinessVerdict, nextSeekHoldAsk, observeReadiness, { MEASURED: "measured" }, 60_000,
    { dispatchEvent(event) { env.published.push(event.detail); } }, FakeEvent,
    { event: (name, fields) => { env.traced.push({ name, fields }); }, open: name => fields => { env.traced.push({ name, fields }); },
      run: (name, action, fields) => { env.ran.push({ name, process: fields?.process }); return action(); } },
    clock.setTimeout, clock.clearTimeout, PageDate, { now: () => clock.now }, SubtitlePlayback, env);
  const page = new Page();
  env.observations = () => env.lines.flatMap(({ at, line }) => {
    const said = observationLine(line);
    // The finish on the test's clock, which does not depend on when within its wait the loop logs.
    return said ? [{ at, ...said, earliestAt: at + said.earliestMs, latestAt: at + said.latestMs }] : [];
  });
  env.numeric = () => env.observations().filter(said => said.unknown === "none")
    .map(({ path, earliestAt, latestAt }) => ({ path, earliestAt, latestAt }));
  env.unknowns = () => env.observations().map(said => said.unknown);
  env.outcomes = name => env.traced.filter(event => event.name === name).map(event => event.fields?.outcome).filter(Boolean);
  env.observed = () => env.lines.map(({ line }) => observedLine(line)).filter(Boolean);
  return { env, page, clock };
}

const waiting = (delaySeconds, extra = {}) => ({ readiness: { delaySeconds, ...extra } });
const ready = { readiness: { ready: true, delaySeconds: 0, reason: "trajectory-safe-now",
  subtitles: { fileIndex: 0, trackIndex: 1, ready: true } } };

// --- the start gate ----------------------------------------------------------------------------------------------

test("the start gate forecasts its first pass at or after its asking period and observes readiness then",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(1.3), ready] });
    void page.start();
    await clock.until(2000);

    // Asked at 0 and evaluated at 100, it passes every 250 ms; an answer takes 60 ms and its statistics read 40.
    assert.deepEqual(env.asks, [0, 1600]);
    assert.deepEqual(env.numeric(), [{ path: "cadence", earliestAt: 1700, latestAt: 1700 },
      { path: "in-flight", earliestAt: 1700, latestAt: 1700 }]);
  });

test("a start gate's pass exactly at the end of its asking period asks", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [{ roundTripMs: 200, ...waiting(1.3) }, ready], statsMs: 50 });
  void page.start();
  await clock.until(2000);

  // Evaluated at 250, so its passes are at every full 250 ms.
  assert.deepEqual(env.asks, [0, 1500]);
});

test("a start gate whose answer took longer than its asking period forecasts its next pass", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [{ roundTripMs: 1600, ...waiting(0.1) }, ready] });
  void page.start();
  await clock.until(1900);

  // Evaluated at 1640: the pass at 1890 asks, and its answer takes as long again.
  assert.deepEqual(env.asks, [0, 1890]);
  assert.deepEqual(env.numeric()[0], { path: "cadence", earliestAt: 3530, latestAt: 3530 });
});

test("a start gate whose read failed forecasts the pass that asks again", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [waiting(1.3), { roundTripMs: 20, error: new Error("unreadable") }, ready] });
  void page.start();
  await clock.until(1610);
  assert.equal(env.numeric().some(said => said.path === "read-retry"), false, "no retry before a read failed");
  await clock.until(3500);

  // The read sent at 1600 fails at 1620; the passes from there reach the period at 3120.
  assert.deepEqual(env.asks, [0, 1600, 3120]);
  assert.deepEqual(env.numeric().find(said => said.path === "read-retry"),
    { path: "read-retry", earliestAt: 3220, latestAt: 3220 });
});

test("a buffer grown at the pass that asks anyway has brought no ask forward", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [waiting(1.3), ready] });
  void page.start();
  await clock.until(1500);
  env.ahead = 6;
  await clock.until(2000);

  assert.deepEqual(env.asks, [0, 1600]);
  assert.equal(env.numeric().some(said => said.path === "event"), false);
});

test("a start gate says between two asks that the report of the viewer's new subtitle choice is in flight, then not weighed",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(3)] });
    void page.start();
    await clock.until(400);
    env.selection = { state: "reporting", fileIndex: 0, trackIndex: 1 };
    await clock.until(700);
    assert.equal(env.unknowns().at(-1), "subtitle-report-in-flight");
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 700 };
    await clock.until(1000);

    assert.equal(env.unknowns().at(-1), "subtitle-choice-not-weighed");
    assert.deepEqual(env.asks, [0]);
  });

test("a start gate says between two asks that a second track, already reported, is not weighed", { timeout: BOUND },
  async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(3)] });
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
    void page.start();
    await clock.until(400);
    assert.equal(env.unknowns().at(-1), "none");
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 2, reportedAt: 400 };
    await clock.until(700);

    assert.equal(env.unknowns().at(-1), "subtitle-choice-not-weighed");
    assert.deepEqual(env.asks, [0]);
  });

test("a start gate's pass that finds the buffer grown forecasts one answer time from that pass", { timeout: BOUND },
  async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(0.2), ready] });
    void page.start();
    await clock.until(300);
    env.ahead = 6;
    await clock.until(2000);

    assert.deepEqual(env.asks, [0, 350]);
    assert.deepEqual(env.numeric().find(said => said.path === "event"), { path: "event", earliestAt: 450, latestAt: 450 });
    assert.ok(env.traced.some(({ name, fields }) => name === "C1.observation" && fields.wokenBy === "buffer-grown"));
  });

test("a start gate's release says the forecast, the actual time and its answer's parts, the statistics read in the page's",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(1.3), ready] });
    void page.start();
    await clock.until(2000);

    assert.equal(env.observed().length, 1);
    const { gate, earliestMs, latestMs, actualMs, proxyMs, transitMs, pageMs } = env.observed()[0];
    assert.deepEqual({ gate, proxyMs, transitMs, pageMs }, { gate: "start", proxyMs: 60, transitMs: 0, pageMs: 40 });
    // Forecast at 100, when the ask at 1600 was scheduled, and released at 1700: every part repeated.
    assert.deepEqual([earliestMs, latestMs, actualMs], [1600, 1600, 1600]);
  });

test("a start gate held by the proxy for a subtitle with a known delay gives the waiting model and its wait line that delay",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(2, { reason: "subtitles-pending",
      subtitles: { fileIndex: 0, trackIndex: 1, ready: false, finishSeconds: 2 } })] });
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
    void page.start();
    await clock.until(150);

    assert.deepEqual(env.given.map(({ reason, delaySeconds }) => ({ reason, delaySeconds })),
      [{ reason: "subtitles-pending", delaySeconds: 2 }]);
    assert.match(env.lines.find(({ line }) => line.startsWith("prebuffer waiting"))?.line, /delay=2\.00s reason=subtitles-pending/);
  });

test("a start gate answered with nothing asks again at its own period", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [{ answered: null }, ready] });
  void page.start();
  await clock.until(2000);

  assert.deepEqual(env.asks, [0, 1600]);
  assert.deepEqual(env.outcomes("C1.observation"), ["released"]);
});

test("a start gate that cannot read a ready forecast's version keeps its own period after a recorded track", { timeout: BOUND },
  async t => {
    const { env, page, clock } = pageOn(t, { script: [{ readiness: { version: 2, ready: true, delaySeconds: 0 } }] });
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
    void page.start();
    await clock.until(1700);

    assert.deepEqual(env.asks, [0, 1600]);
  });

// --- the seek gate -----------------------------------------------------------------------------------------------

// The answer takes 40 ms at the proxy and 20 in transit: with a delay of 0.7 s media is ready between 700 and 720, and
// the gate asks 0.7 s after the answer at 60.
const SOON = { roundTripMs: 60, proxyMs: 40, ...waiting(0.7) };
const READY = { roundTripMs: 60, proxyMs: 40, ...ready };

test("a seek gate forecasts the ask the stated delay sets, less the statistics read since the answer",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
    page.seek();
    await clock.until(2000);

    assert.deepEqual(env.asks, [0, 760]);
    assert.deepEqual(env.numeric(), [{ path: "stated-delay", earliestAt: 820, latestAt: 820 },
      { path: "in-flight", earliestAt: 820, latestAt: 820 }]);
  });

test("a seek gate's wait between two asks goes to the wait trace as its own process", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
  page.seek();
  await clock.until(2000);

  assert.deepEqual(env.ran.filter(({ name }) => name.startsWith("S2.6.")),
    [{ name: "S2.6.wait-for-media-or-readiness-poll", process: "S2.6" }]);
});

test("a seek gate whose stated delay is longer than its cadence forecasts the ask its cadence sets", { timeout: BOUND },
  async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(1.55), ready] });
    page.seek();
    await clock.until(2000);

    assert.deepEqual(env.asks, [0, 1560]);
    assert.deepEqual(env.numeric()[0], { path: "cadence", earliestAt: 1620, latestAt: 1620 });
  });

test("an answer asked for before the seek was reported states no ready moment", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [SOON, { ...READY, roundTripMs: 400 }] });
  page.seek(30);
  await clock.until(300);

  assert.deepEqual(env.asks, [0, 60]);
  assert.deepEqual(env.numeric(), []);
});

test("a seek gate's release says the forecast, the actual time and its answer's parts, with no statistics read in them",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
    page.seek();
    await clock.until(2000);

    assert.equal(env.observed().length, 1);
    const { gate, earliestMs, latestMs, actualMs, proxyMs, transitMs, pageMs } = env.observed()[0];
    assert.deepEqual({ gate, proxyMs, transitMs, pageMs }, { gate: "seek", proxyMs: 40, transitMs: 20, pageMs: 0 });
    // Forecast at 100, when the ask at 760 was scheduled, and released at 820: every part repeated.
    assert.deepEqual([earliestMs, latestMs, actualMs], [720, 720, 720]);
  });

for (const event of ["canplay", "seeked"]) {
  test(`${event} during a seek gate's wait forecasts one answer time from that event`, { timeout: BOUND },
    async t => {
      const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
      page.seek();
      await clock.until(730);
      env.video.dispatchEvent(new Event(event));
      await clock.until(2000);

      assert.deepEqual(env.asks, [0, 730]);
      assert.deepEqual(env.numeric().find(said => said.path === "event"), { path: "event", earliestAt: 790, latestAt: 790 });
      assert.ok(env.traced.some(({ name, fields }) => name === "S2.observation" && fields.wokenBy === "media-arrived"));
      assert.deepEqual([env.video.listeners, clock.timers()], [0, 0], "nothing of the wait stays behind");
    });
}

for (const [gate, name] of [["start", "C1.observation"], ["seek", "S2.observation"]]) {
  test(`the ${gate} gate's observation goes to the wait trace as ${name}`, { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
    void page[gate]();
    await clock.until(700);
    const paths = env.traced.filter(event => event.name === name).map(event => event.fields?.path);

    assert.ok(paths.includes(gate === "start" ? "cadence" : "stated-delay"), `${name} with the path, got ${JSON.stringify(paths)}`);
  });

  test(`the ${gate} gate names an unmeasured cue service and gives no number`, { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [waiting(2, { subtitles: { ready: false,
      unknown: "subtitle-cue-service-unmeasured" } })] });
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
    void page[gate]();
    await clock.until(150);

    assert.equal(env.observations().at(-1)?.unknown, "subtitle-cue-service-unmeasured");
    assert.deepEqual(env.numeric(), []);
  });
}

test("a seek gate whose read failed forecasts the retry the loop set", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [SOON, { roundTripMs: 20, error: new Error("unreadable") }, READY] });
  page.seek();
  await clock.until(750);
  assert.equal(env.numeric().some(said => said.path === "read-retry"), false, "no retry before a read failed");
  await clock.until(3000);

  // The read sent at 760 fails at 780 and is asked again 1500 ms later.
  assert.deepEqual(env.asks, [0, 760, 2280]);
  assert.deepEqual(env.numeric().find(said => said.path === "read-retry"),
    { path: "read-retry", earliestAt: 2340, latestAt: 2340 });
});

for (const gate of ["start", "seek"]) {
  test(`a ${gate} gate released by its first answer names the fact its forecast lacked`, { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [ready] });
    void page[gate]();
    await clock.until(200);
    const observed = env.lines.filter(({ line }) => line.includes(`readiness observed ${gate}:`)).map(({ line }) => line);

    assert.equal(observed.length, 1);
    assert.match(observed[0], /forecast unknown=forecast-run-unmeasured actual /);
    assert.deepEqual(env.outcomes(gate === "start" ? "C1.observation" : "S2.observation"), ["released"]);
  });
}

// --- the end of a gate run ---------------------------------------------------------------------------------------

const cancellation = () => new DOMException("another file", "AbortError");
const refusal = () => Object.assign(new Error("no place"), { outcome: "no-capacity" });
const gap = { readiness: { reason: "media-continuity-unavailable", delaySeconds: null } };
for (const [name, step, outcome, happens] of [
  ["cancelled between two passes", waiting(3), "cancelled", { at: 200, change: env => { env.cancelled = cancellation(); } }],
  ["cancelled while its read is in flight", waiting(3), "cancelled", { at: 30, change: env => { env.cancelled = cancellation(); } }],
  ["whose player failed", waiting(3), "video-error", { at: 200, change: env => { env.video.error = {}; } }],
  ["whose transcode failed", waiting(3), "error", { at: 30, change: env => { env.failed = new Error("failed"); } }],
  ["that the proxy has no place for", { error: refusal() }, "error"],
  ["whose media has a gap", gap, "error"]
]) {
  test(`a start gate ${name} ends its observation once, as ${outcome}, with no release line`, { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [step] });
    let end = "still waiting";
    page.start().then(() => { end = "returned"; }, error => { end = error; });
    if (happens) {
      await clock.until(happens.at);
      happens.change(env);
    }
    await clock.until(500);

    if (outcome === "video-error") assert.equal(end, "returned", "the player's own error is reported elsewhere");
    else assert.ok(end instanceof Error, `the wait ends with its error, got ${end}`);
    assert.deepEqual(env.outcomes("C1.observation"), [outcome]);
    assert.equal(env.lines.some(({ line }) => line.includes("readiness observed")), false);
  });
}

test("a start gate cancelled while it is held for the subtitle ends that hold in the trace too", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [ready] });
  env.selection = { state: "reporting", fileIndex: 0, trackIndex: 1 };
  page.start().catch(() => {});
  await clock.until(200);
  env.cancelled = cancellation();
  await clock.until(500);

  assert.deepEqual(env.outcomes("C3.subtitle-hold"), ["cancelled"]);
});

for (const [name, step, outcome] of [
  ["moved to another proxy", { error: refusal() }, "moved"],
  ["whose media has a gap", gap, "error"]
]) {
  test(`a seek gate ${name} ends its observation once, as ${outcome}, with no release line`, { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [step] });
    page.seek();
    await clock.until(500);

    assert.deepEqual(env.outcomes("S2.observation"), [outcome]);
    assert.equal(env.lines.some(({ line }) => line.includes("readiness observed")), false);
  });
}

test("a seek hold that ends on a paused viewer's frame observed no readiness", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [SOON] });
  page.seek();
  await clock.until(300);
  env.frameShown = true;
  env.video.dispatchEvent(new Event("seeked"));
  await clock.until(500);

  assert.deepEqual(env.outcomes("S2.observation"), ["frame-shown"]);
  assert.equal(env.lines.some(({ line }) => line.includes("readiness observed")), false);
});

// --- one gate run ------------------------------------------------------------------------------------------------

test("a second seek begins unmeasured and the seek it replaced is never said to have observed readiness",
  { timeout: BOUND }, async t => {
    const { env, page, clock } = pageOn(t, { script: [SOON, SOON, READY] });
    page.seek();
    await clock.until(500);
    assert.equal(env.numeric().length > 0, true, "the first seek had a numeric observation");
    page.seek();
    await clock.until(550);
    const begun = env.observations().filter(said => said.at >= 500);
    await clock.until(3000);

    assert.equal(begun.some(said => said.unknown === "none"), false, "no number before its own first answer");
    assert.ok(begun.some(said => said.unknown === "forecast-run-unmeasured"));
    assert.equal(env.observed().length, 1, "one release, the second seek's");
    assert.deepEqual(env.outcomes("S2.observation"), ["cancelled", "released"]);
  });

test("media that arrives after the seek was replaced gives the replaced seek no forecast", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [SOON, SOON, READY] });
  page.seek();
  // Its media is ready at 720 at the latest and it asks at 760.
  await clock.until(725);
  page.seek();
  await clock.until(735);
  env.video.dispatchEvent(new Event("canplay"));
  await clock.until(750);

  assert.deepEqual(env.observations().filter(said => said.at >= 725 && said.unknown === "none"), []);
});

test("a late answer of the replaced seek gives the second seek no number", { timeout: BOUND }, async t => {
  const { env, page, clock } = pageOn(t, { script: [{ ...SOON, roundTripMs: 400 }, SOON, READY] });
  page.seek();
  await clock.until(100);
  page.seek();
  await clock.until(450);
  const said = env.observations().filter(each => each.at >= 100);

  // The second seek waits for the read in flight until 400 and is answered at 460.
  assert.deepEqual(env.asks, [0, 400]);
  assert.deepEqual([...new Set(said.map(each => each.unknown))].filter(name => name === "none"), []);
  assert.ok(said.some(each => each.at < 400 && each.unknown === "progress-read-ahead"));
  assert.equal(said.at(-1).unknown, "forecast-run-unmeasured");
});

// --- the seek gate and the subtitle choice -----------------------------------------------------------------------

/** A seek whose viewer chooses another embedded track at 30, while its first request is in flight until 60. */
async function chosenDuringSeek(t) {
  const run = pageOn(t, { script: [ready] });
  const seq = run.page.seek();
  await run.clock.until(30);
  run.env.selection = { state: "reporting", fileIndex: 0, trackIndex: 1 };
  return { ...run, held: () => run.env.holds.holdsSeek(seq) };
}

test("a ready answer does not release a seek while the report of the chosen track is unanswered", { timeout: BOUND },
  async t => {
    const { env, clock, held } = await chosenDuringSeek(t);
    await clock.until(100);

    assert.equal(held(), true);
    assert.ok(env.lines.some(({ line }) => line.includes("seek hold: waiting") && line.includes("delay=unknown reason=subtitles-pending")));
  });

/** The proxy's readiness as the page reads it from one step of the script. */
const statedBy = ({ readiness }) => progressAnswer({ requestedAt: 0, receivedAt: 60, proxyMs: 60, readiness }).playbackReadiness;

test("while a seek is held for the chosen track the waiting model is given an answer that is not ready",
  { timeout: BOUND }, async t => {
    const { env, clock, held } = await chosenDuringSeek(t);
    await clock.until(100);

    assert.equal(held(), true);
    assert.deepEqual(env.given, [{ ...statedBy(ready), ready: false, delaySeconds: null, reason: "subtitles-pending" }]);
  });

test("while a seek is held for the chosen track the measurements for the overlay carry an answer that is not ready",
  { timeout: BOUND }, async t => {
    const { env, clock, held } = await chosenDuringSeek(t);
    await clock.until(100);

    assert.equal(held(), true);
    assert.deepEqual(env.published.map(({ playbackReadiness: { ready, reason } }) => ({ ready, reason })),
      [{ ready: false, reason: "subtitles-pending" }]);
  });

test("a seek held by the proxy for a subtitle with a known delay gives the waiting model that delay", { timeout: BOUND },
  async t => {
    const pending = waiting(2, { reason: "subtitles-pending", subtitles: { fileIndex: 0, trackIndex: 1, ready: false, finishSeconds: 2 } });
    const { env, page, clock } = pageOn(t, { script: [pending] });
    env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
    page.seek();
    await clock.until(150);

    assert.deepEqual(env.given, [statedBy(pending)]);
  });

test("a seek that waits for media and is then released gives the waiting model the proxy's own answers", { timeout: BOUND },
  async t => {
    const { env, page, clock } = pageOn(t, { script: [SOON, READY] });
    page.seek();
    await clock.until(2000);

    assert.deepEqual(env.given, [statedBy(SOON), statedBy(READY)]);
  });

test("a ready answer asked before the report settled does not release a seek", { timeout: BOUND }, async t => {
  const { env, clock, held } = await chosenDuringSeek(t);
  await clock.until(50);
  env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 50 };
  await clock.until(100);

  assert.equal(held(), true);
});

for (const [name, selection] of [
  ["the report settled", { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 100 }],
  ["the proxy refused the report", { state: "refused", fileIndex: 0, trackIndex: 1 }]
]) {
  test(`a seek held for the chosen track is released by the next ready answer after ${name}`, { timeout: BOUND },
    async t => {
      const { env, clock, held } = await chosenDuringSeek(t);
      await clock.until(100);
      assert.equal(held(), true, "held by the unanswered report");
      env.selection = selection;
      await clock.until(3000);

      assert.equal(held(), false);
      assert.equal(env.asks.length, 2);
    });
}

// --- the settled report wakes the gate ---------------------------------------------------------------------------

/**
 * The page with its own `SubtitlePlayback` over a film with two embedded tracks and a subtitle file beside it, open at 0.
 * `post(n)` is the n-th report of a choice sent to the proxy: the opening track's, then those of the choices made after it.
 * A report is sent once the one before it has been answered, and not at all when another choice has replaced it by then.
 */
async function pageWithSubtitles(t, { openingAnswered = true, ...options }) {
  const run = pageOn(t, options);
  const { env, page, clock } = run;
  t.mock.method(performance, "now", () => clock.now);
  const restore = installSubtitlePage({
    window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: () => 0, clearInterval() {} },
    fetch: offering("opensubtitles")
  });
  const playback = page.buildSubtitles();
  t.after(() => { playback.clear(); restore(); });
  let keys = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, event => { keys = event.detail.items.map(item => item.key); });
  playback.setPlan({ subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true },
    { index: 1, textBased: true, language: "ger" }], sidecarSubtitles: [{ fileIndex: 5, naming: { code: "fra" } }] });
  playback.setTorrentSubtitleFiles([{ index: 5 }]);
  const loaded = playback.loadForVideo(0);
  await settle();
  answer(env.transport.requests.find(request => /&fileIndex=5$/.test(request.url)), { body: vtt("from a file") });
  await loaded;
  env.video.loadTracks();
  await settle();
  const post = at => env.transport.requests.filter(request => request.options.method === "POST")[at];
  if (openingAnswered) answer(post(0));
  await settle();
  const select = suffix => playback.select(keys.find(key => key.endsWith(suffix)));
  return { ...run, post, choose: trackIndex => select(`:embedded:${trackIndex}`), chooseFile: () => select(":sidecar:5"),
    turnOff: () => playback.select(""), async chooseDownloaded() {
      announceFilm();
      await settle();
      select(":provider:opensubtitles:1");
      await settle();
      env.video.loadTracks();
      await settle();
    } };
}

/** The choices that leave no track of the torrent to wait for. */
const NO_TRACK = [["turned subtitles off", "turnOff"], ["chose a subtitle file", "chooseFile"],
  ["chose a downloaded file", "chooseDownloaded"]];

const wokenBy = env => env.traced.map(({ fields }) => fields?.wokenBy).filter(Boolean);
const READY_AT_ONCE = { script: [ready], statsMs: 0 };

/** A seek at 0 whose viewer chooses another embedded track at 30; its first request is answered `ready: true` at 60. */
async function choosingDuringSeek(t, options = READY_AT_ONCE) {
  const run = await pageWithSubtitles(t, options);
  const seq = run.page.seek();
  await run.clock.until(30);
  run.choose(1);
  return { ...run, held: () => run.env.holds.holdsSeek(seq) };
}

for (const [name, status] of [["accepted", 200], ["refused", 500]]) {
  test(`a seek held for the report of the chosen track asks when that report is ${name}, and the ready answer releases it`,
    { timeout: BOUND }, async t => {
      const { env, clock, post, held } = await choosingDuringSeek(t);
      await clock.until(100);
      assert.equal(held(), true);
      answer(post(1), { status });
      await clock.until(400);

      assert.deepEqual(env.asks, [0, 100]);
      assert.deepEqual(wokenBy(env), ["subtitle-report-settled"]);
      assert.equal(held(), false);
    });

  test(`a start held for the report of its opening track asks at its next pass after that report is ${name}`,
    { timeout: BOUND }, async t => {
      const { env, page, clock, post } = await pageWithSubtitles(t, { script: [ready], openingAnswered: false });
      void page.start();
      await clock.until(400);
      answer(post(0), { status });
      await clock.until(1000);

      // Evaluated at 100, so it passes at 350 and 600.
      assert.deepEqual(env.asks, [0, 600]);
      assert.deepEqual(wokenBy(env), ["subtitle-report-settled"]);
      assert.deepEqual(env.outcomes("C1.observation"), ["released"]);
    });
}

for (const [name, choice] of NO_TRACK) {
  test(`a start held for its opening track's report whose viewer ${name} starts at its next pass`, { timeout: BOUND },
    async t => {
      const { env, page, clock, ...run } = await pageWithSubtitles(t, { script: [ready], openingAnswered: false });
      void page.start();
      await clock.until(400);
      await run[choice]();
      await clock.until(599);
      assert.deepEqual(env.outcomes("C1.observation"), []);
      await clock.until(600);

      assert.deepEqual(env.asks, [0]);
      assert.deepEqual(env.outcomes("C1.observation"), ["released"]);
    });
}

test("a start whose ask for a settled report failed asks again at its own period", { timeout: BOUND }, async t => {
  const { env, page, clock, post } = await pageWithSubtitles(t, { openingAnswered: false,
    script: [ready, { roundTripMs: 20, error: new Error("unreadable") }, ready] });
  void page.start();
  await clock.until(400);
  answer(post(0));
  await clock.until(3000);

  // The read sent at 600 fails at 620; the passes from there reach the period at 2120.
  assert.deepEqual(env.asks, [0, 600, 2120]);
});

test("a start's pass that finds the buffer grown and the report settled is woken by the buffer", { timeout: BOUND }, async t => {
  const { env, page, clock, post } = await pageWithSubtitles(t, { script: [ready], openingAnswered: false });
  void page.start();
  await clock.until(400);
  env.ahead = 6;
  answer(post(0));
  await clock.until(1000);

  assert.deepEqual(env.asks, [0, 600]);
  assert.deepEqual(wokenBy(env), ["buffer-grown"]);
});

test("the proxy's answer to the report of a choice is written to the page's log", { timeout: BOUND }, async t => {
  const { env, clock, post } = await choosingDuringSeek(t);
  answer(post(1));
  await clock.until(50);

  assert.ok(env.lines.some(({ line }) => line === "subtitles: the proxy recorded the choice of embedded track 1"));
});

test("the ask after a refused report is forecast as brought forward by an event", { timeout: BOUND }, async t => {
  const { env, clock, post } = await choosingDuringSeek(t);
  await clock.until(100);
  answer(post(1), { status: 500 });
  await clock.until(400);

  assert.deepEqual(env.numeric().find(said => said.path === "event"), { path: "event", earliestAt: 160, latestAt: 160 });
});

test("a seek whose report settled while its request was in flight asks again at that request's answer",
  { timeout: BOUND }, async t => {
    const { env, clock, post, held } = await choosingDuringSeek(t);
    await clock.until(50);
    answer(post(1));
    await clock.until(400);

    assert.deepEqual(env.asks, [0, 60]);
    assert.deepEqual(wokenBy(env), ["subtitle-report-settled"]);
    assert.equal(held(), false);
  });

test("a seek whose report was refused after its answer and before the gate's wait began asks without a wait",
  { timeout: BOUND }, async t => {
    const { env, clock, post, held } = await choosingDuringSeek(t, { script: [ready], statsMs: 40 });
    // Answered at 60 and held; the wait begins at 100, when the statistics have been read.
    await clock.until(80);
    answer(post(1), { status: 500 });
    await clock.until(400);

    assert.deepEqual(env.asks, [0, 100]);
    assert.equal(held(), false);
  });

test("media that ends a held seek's wait leaves nothing of that wait to the report", { timeout: BOUND }, async t => {
  const { env, clock, post, held } = await choosingDuringSeek(t);
  await clock.until(100);
  env.video.dispatchEvent(new Event("canplay"));
  await clock.until(200);
  answer(post(1));
  await clock.until(400);

  assert.deepEqual(env.asks, [0, 100, 200]);
  assert.equal(held(), false);
  assert.deepEqual([env.video.listeners, clock.timers()], [0, 0], "nothing of either wait stays behind");
});

for (const [name, answeredAt] of [["still waits", 1000], ["has stopped waiting", 1700]]) {
  test(`the settled report wakes a seek whose replaced seek ${name}`, { timeout: BOUND }, async t => {
    const { env, page, clock, post } = await choosingDuringSeek(t);
    // The replaced seek's wait ends at 1560, the second seek's at 2060.
    await clock.until(500);
    page.seek();
    await clock.until(answeredAt);
    answer(post(1));
    await clock.until(2000);

    assert.deepEqual(env.asks, [0, 500, answeredAt]);
  });
}

test("a start whose report settled while its request was in flight asks again at its next pass",
  { timeout: BOUND }, async t => {
    const { env, page, clock, post } = await pageWithSubtitles(t, { script: [ready], openingAnswered: false });
    void page.start();
    await clock.until(50);
    answer(post(0));
    await clock.until(1000);

    assert.deepEqual(env.asks, [0, 350]);
  });

test("a report refused while the request is in flight holds no seek", { timeout: BOUND }, async t => {
  const { env, clock, post, held } = await choosingDuringSeek(t);
  await clock.until(50);
  answer(post(1), { status: 500 });
  await clock.until(100);

  assert.equal(held(), false);
  assert.deepEqual(env.asks, [0]);
});

test("the report of a choice the viewer has replaced wakes no seek, the report of the current one does",
  { timeout: BOUND }, async t => {
    const { env, clock, post, choose } = await choosingDuringSeek(t);
    await clock.until(70);
    choose(0);
    await clock.until(100);
    answer(post(1));
    await clock.until(500);
    assert.deepEqual(env.asks, [0], "the replaced choice's report settled at 100");
    answer(post(2));
    await clock.until(900);

    assert.deepEqual(env.asks, [0, 500]);
  });

for (const [name, choice] of NO_TRACK) {
  test(`a seek held for a track's report whose viewer ${name} is released then by the answer it has`,
    { timeout: BOUND }, async t => {
      const { env, clock, held, ...run } = await choosingDuringSeek(t);
      await clock.until(100);
      assert.equal(held(), true);
      await run[choice]();

      assert.equal(held(), false, "before the proxy has answered any report");
      assert.deepEqual(env.asks, [0]);
      assert.deepEqual(env.outcomes("S2.observation"), ["released"]);
      assert.deepEqual(wokenBy(env), [], "no ask was brought forward");
      assert.match(env.lines.find(({ line }) => line.startsWith("readiness observed seek")).line, /\(proxy 60, transit 0, page 0\)/,
        "the parts of that answer as it was received");
      assert.deepEqual([env.video.listeners, clock.timers()], [0, 0], "nothing of the wait stays behind");
    });

  test(`a seek whose viewer ${name} before the gate's wait began is released without that wait`,
    { timeout: BOUND }, async t => {
      const { env, clock, held, ...run } = await choosingDuringSeek(t, { script: [ready], statsMs: 40 });
      // Answered at 60 and held; the wait would begin at 100, when the statistics have been read.
      await clock.until(70);
      await run[choice]();
      await clock.until(100);

      assert.equal(held(), false);
      assert.deepEqual(env.asks, [0]);
    });
}

/** A seek held for a track's report whose viewer turns subtitles off at 100 and chooses the track again in the same moment. */
async function offAndBack(t) {
  const run = await choosingDuringSeek(t);
  await run.clock.until(100);
  run.turnOff();
  run.choose(1);
  await settle();
  return run;
}

test("a seek whose viewer turns subtitles off and the track on again at once stays held and asks by its own rule",
  { timeout: BOUND }, async t => {
    const { env, clock, held } = await offAndBack(t);
    await clock.until(1700);

    assert.equal(held(), true);
    assert.deepEqual(env.asks, [0, 1560], "1500 ms after its answer");
  });

test("a seek held for a track turned off and on again asks when the report of the last choice settles", { timeout: BOUND },
  async t => {
    const { env, clock, post, held } = await offAndBack(t);
    answer(post(1));
    await clock.until(200);
    assert.deepEqual(env.asks, [0], "the report of the replaced choice ends nothing");
    // Off was replaced before it was sent, so the next report is that of the last choice.
    answer(post(2), { status: 500 });
    await clock.until(400);

    assert.deepEqual(env.asks, [0, 200]);
    assert.deepEqual(env.numeric().find(said => said.path === "event"), { path: "event", earliestAt: 260, latestAt: 260 });
    assert.equal(held(), false);
  });

test("a start whose viewer turned subtitles off, with that reported before its next pass, starts without an ask", { timeout: BOUND },
  async t => {
    const { env, page, clock, post, turnOff } = await pageWithSubtitles(t, { script: [ready], openingAnswered: false });
    void page.start();
    await clock.until(400);
    turnOff();
    for (const report of [0, 1]) {
      answer(post(report));
      await settle();
    }
    await clock.until(1000);

    assert.deepEqual(env.asks, [0]);
    assert.deepEqual(env.outcomes("C1.observation"), ["released"]);
  });

for (const [name, answeredAt] of [["while its request was in flight", 50], ["during its wait", 200]]) {
  test(`a report settled ${name} leaves a seek that waits for media its own next ask`, { timeout: BOUND }, async t => {
    const { env, page, clock, post, choose } = await pageWithSubtitles(t, { script: [waiting(3)], statsMs: 0 });
    page.seek();
    await clock.until(30);
    choose(1);
    await clock.until(answeredAt);
    answer(post(1));
    await clock.until(1700);

    assert.deepEqual(env.asks, [0, 1560]);
    assert.deepEqual(wokenBy(env), []);
    assert.equal(console.warn.mock.callCount(), 0, "the report was taken without an error");
  });
}

// The proxy itself waits for a subtitle: its first answer, at 60, is not ready.
const PROXY_WAITS = waiting(null, { reason: "subtitles-pending", subtitles: { fileIndex: 0, trackIndex: 0, ready: false } });

// Answered at 60, the start passes every 250 ms from there.
for (const [gate, asksAt] of [["seek", 200], ["start", 310]]) {
  for (const [name, choice] of [...NO_TRACK, ["chose another track", "choose"]]) {
    for (const [answered, status] of [["accepted", 200], ["refused", 500]]) {
      test(`a ${gate} the proxy holds for a subtitle, whose viewer ${name}, asks when the report of that is ${answered}`,
        { timeout: BOUND }, async t => {
          const { env, page, clock, post, ...run } = await pageWithSubtitles(t, { script: [PROXY_WAITS, ready], statsMs: 0 });
          void page[gate]();
          await clock.until(100);
          await run[choice](1);
          await clock.until(199);
          assert.deepEqual(env.asks, [0], "nothing at the choice");
          await clock.until(200);
          answer(post(1), { status });
          await clock.until(500);

          assert.deepEqual(env.asks, [0, asksAt]);
          assert.deepEqual(wokenBy(env), ["subtitle-report-settled"]);
          assert.deepEqual(env.outcomes(gate === "start" ? "C1.observation" : "S2.observation"), ["released"]);
        });
    }
  }
}

for (const [gate, asksAt, ownAskAt] of [["seek", 60, 1620], ["start", 310, 1870]]) {
  test(`a ${gate} the proxy holds for a subtitle asks once more for a report settled while its request was in flight`,
    { timeout: BOUND }, async t => {
      const { env, page, clock, post, choose } = await pageWithSubtitles(t, { script: [PROXY_WAITS], statsMs: 0 });
      void page[gate]();
      await clock.until(30);
      choose(1);
      await clock.until(50);
      answer(post(1));
      await clock.until(2000);

      assert.deepEqual(env.asks, [0, asksAt, ownAskAt], "the answer asked after the report leaves the gate's own rule");
    });
}

test("a seek the proxy holds for a subtitle asks without a wait for a report settled before that wait began",
  { timeout: BOUND }, async t => {
    const { env, page, clock, post, choose } = await pageWithSubtitles(t, { script: [PROXY_WAITS, ready], statsMs: 40 });
    page.seek();
    await clock.until(30);
    choose(1);
    // Answered at 60; the wait begins at 100, when the statistics have been read.
    await clock.until(80);
    answer(post(1));
    await clock.until(400);

    assert.deepEqual(env.asks, [0, 100]);
  });

for (const gate of ["seek", "start"]) {
  for (const [name, choose] of [["no choice made", () => {}], ["the report of a choice unanswered", run => run.choose(1)]]) {
    test(`a ${gate} the proxy holds for a subtitle, with ${name}, asks by its own rule`, { timeout: BOUND }, async t => {
      const run = await pageWithSubtitles(t, { script: [PROXY_WAITS], statsMs: 0 });
      void run.page[gate]();
      await run.clock.until(100);
      choose(run);
      await run.clock.until(1700);

      // The seek 1500 ms after its answer, the start at its first pass 1500 ms after its ask.
      assert.deepEqual(run.env.asks, [0, 1560]);
      assert.deepEqual(wokenBy(run.env), []);
    });
  }
}

// --- a value of the proxy in the log -----------------------------------------------------------------------------

for (const gate of ["start", "seek"]) {
  for (const [field, stated] of [
    ["reason", { reason: "first\nsecond", delaySeconds: null }],
    ["subtitles.unknown", { delaySeconds: 2, subtitles: { ready: false, unknown: "first\nsecond" } }]
  ]) {
    test(`a line break in ${field} stays on the ${gate} gate's log lines, escaped`, { timeout: BOUND }, async t => {
      const { env, page, clock } = pageOn(t, { script: [{ readiness: stated }] });
      env.selection = { state: "reported", fileIndex: 0, trackIndex: 1, reportedAt: 0 };
      void page[gate]();
      await clock.until(200);
      const written = env.lines.map(({ line }) => line).filter(line => line.includes("first"));

      assert.equal(written.length, field === "reason" ? 2 : 1, "the observation, and for a reason the gate's own wait line");
      for (const line of written) assert.match(line, /^[^\n]*=first\\u000asecond[^\n]*$/);
    });
  }
}
