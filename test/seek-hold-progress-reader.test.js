import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import * as playbackIntent from "../public/domain/playback-intent.js";
import { nextSeekHoldAsk, PictureHolds } from "../public/domain/picture-holds.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { sourceFileIndexesForOperations } from "../public/domain/waiting-text.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

const frameScope = { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame, PictureHolds };

// While the picture is held after a seek, the seek hold loop (`#holdSeekUntilReady`) is the one reader of the
// proxy's progress: the buffering poll (`#showBuffering`) reads nothing until the last loop has ended, the loop
// reads the supply line after each progress read that keeps the wait, and the progress reads of the page's two
// loops are made in turn, never overlapping (torrent-tv/meta#239, AC-51). The production methods run here without
// a browser, transport or player, cut out of the page as test/prebuffer-supply-line.test.js does: the session,
// the transport, the clock, the timers and the sleeps are fakes the test drives.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

const hasMethod = name => new RegExp(`^  (?:async )?${name}\\(`, "m").test(source);

function cut(name) {
  const at = new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);
  assert.ok(at, `public/components/loading/loading.js has no method ${name}`);
  return source.slice(at.index, source.indexOf("\n  }\n", at.index) + 4);
}

// What the harness gives its own behaviour; every other page method the cut ones call is linked as it is in the page.
const FAKED = new Set(["#dispatchBuffering", "#noteEffectiveQuality", "#untilMediaArrivesOr", "#logEvt", "#failWith",
  "#moveToAnotherProxy", "#rebuildAtPosition"]);

function productionMethods() {
  const names = ["#holdSeekUntilReady", "#showBuffering", "#fetchBufferingStats", "#publishTranscodeMeasurements"];
  if (hasMethod("#readProgressInTurn")) names.push("#readProgressInTurn");
  const texts = new Map();
  while (names.length > 0) {
    const name = names.pop();
    if (texts.has(name)) continue;
    const text = cut(name);
    texts.set(name, text);
    for (const [, called] of text.matchAll(/this\.(#\w+)\(/g)) {
      if (!FAKED.has(called) && !texts.has(called) && hasMethod(called)) names.push(called);
    }
  }
  return [...texts.values()].join("\n");
}
const methods = productionMethods();

class HTMLVideoElement {}
// The seek hold and the seek ask whether a seek of a picture the viewer stopped is done (torrent-tv/meta#247, item 9):
// the export, read at run time, or a stand-in that answers false while the module has none. It reads
// `HTMLVideoElement` from the global scope, which Node lacks: the harness's own class stands in there.
globalThis.HTMLVideoElement ??= HTMLVideoElement;
const pausedSeekDone = playbackIntent.pausedSeekDone ?? (() => false);
class FakeEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }

// A backstop for a regression that never ends a read or a loop; no test waits for it.
const BOUND = 10_000;
const STATS_PATH = "/api/sources/torrent%3Aabc/stats?fileIndex=";
const PLAYING_FILE = 3;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

/** Lets every promise chain that can run without a timer run to its end. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
}

/** Follows a promise without waiting for it, so a loop that does not end fails an assertion instead of hanging. */
function track(promise) {
  const state = { ended: false, error: null };
  promise.then(() => { state.ended = true; }, error => { state.ended = true; state.error = error; });
  return state;
}

const waiting = (extra = {}, readiness = {}) => ({ state: "running", ...extra,
  playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 30, ...readiness } });
const releasing = () => ({ state: "running",
  playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0, reserveSeconds: 6 } });
const withGap = () => ({ state: "running",
  playbackReadiness: { version: 1, ready: false, reason: "media-continuity-unavailable" } });
const aborted = () => ({ error: Object.assign(new Error("aborted"), { name: "AbortError" }) });

/**
 * The fakes of one test. `progress` is the script of the proxy's answers to the progress request, one step per
 * request: an answer, or `{ error }`, `{ answer, hold }` (answered when the promise `hold` is) and
 * `{ answer, clockAfter }`. Every request is recorded, with the number of progress requests then in flight.
 */
function environment({ progress, statsMs = 0, activeFileIndex = PLAYING_FILE }) {
  const env = {
    clock: { now: 1000 }, calls: [], script: progress.map(step => ("answer" in step || "error" in step ? step : { answer: step })), inFlight: 0, maxInFlight: 0, published: [], quality: [],
    logged: [], failures: [], sleeps: [], timeouts: [], tick: null, modelThrows: false, onStats: null, activeFileIndex,
    initialStats: { numPeers: 1, downloadSpeed: 50 },
    statsAnswer: { numPeers: 4, downloadSpeed: 1_700_000, resumeNeededBytes: 9_000, resumeDownloadedBytes: 1_000 },
    holds: new PictureHolds({ held() {}, released() {} })
  };
  env.whats = () => env.calls.map(call => call.what);
  env.count = what => env.calls.filter(call => call.what === what).length;
  env.forget = () => { env.calls.length = 0; env.published.length = 0; env.quality.length = 0; };
  env.readProgress = async () => {
    const step = env.script.shift();
    env.calls.push({ what: "progress" });
    env.inFlight += 1;
    env.maxInFlight = Math.max(env.maxInFlight, env.inFlight);
    try {
      if (step === undefined) throw new Error("a progress request nobody scripted");
      if (step.hold) await step.hold;
      if (step.clockAfter !== undefined) env.clock.now = step.clockAfter;
      if (step.error) throw step.error;
      return step.answer;
    } finally {
      env.inFlight -= 1;
    }
  };
  env.fetchStats = async path => {
    env.calls.push({ what: "stats", path });
    env.onStats?.();
    env.clock.now += statsMs;
    return { ok: true, json: async () => env.statsAnswer };
  };
  env.sleep = ms => new Promise(wake => env.sleeps.push({ ms, wake }));
  return env;
}

/**
 * The fields the page fills when it is built, or with the viewer's store, except the `own` ones of this harness. No part under
 * test depends on what they hold, so here each answers everything with nothing.
 */
function heldFields(own) {
  const from = source.indexOf("\n  constructor(");
  const built = source.slice(from, source.indexOf("\n  }\n", from));
  const names = [...built.matchAll(/this\.(#\w+) = /g), ...source.matchAll(/^ {2}(#\w+) = createViewingStore\(/gm)].map(([, name]) => name);
  return [...new Set(names)].filter((name) => !own.includes(name));
}
const nothing = new Proxy(() => {}, { get: () => undefined, apply: () => undefined });

function page(env) {
  const Page = new Function(...Object.keys(frameScope), "pausedSeekDone", "HTMLVideoElement", "bufferedAheadSeconds", "readinessVerdict", "nextSeekHoldAsk",
    "subtitleStartHold", "observeReadiness", "sourceFileIndexesForOperations", "PROXY_EVENTS", "document", "CustomEvent", "waitTrace", "setTimeout", "performance",
    "window", "env", "nothing", withPageMembers(source, `
    return class {
      ${heldFields(["#session", "#subtitlePlayback"]).map((name) => `${name} = nothing;`).join(" ")}
      #playbackEpoch = 0; #playAwaitsForecast = null; #holds = env.holds; #anotherProxyMayServe = true; #progressPollFailing = false;
      #videoElement = null; #activeFileIndex = env.activeFileIndex; #lastDownloadStats = env.initialStats;
      #bufferingEpoch = 0; #bufferingPoll = null; #bufferingPollTimer = null; #bufferingShown = false;
      #stallStartedAt = null; #bufferingResumeAnchorByteStart = null; #statsUnreadable = false;
      #seekHoldLoops = 0; #waitProgressRead = Promise.resolve();
      #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
      #waitingModel = { update: () => { if (env.modelThrows) throw new Error("model failed"); return {}; } };
      #transport = { fetch: path => env.fetchStats(path) };
      #session = { fetchActiveTranscodeProgress: () => env.readProgress(), registerSourceOnProxy: async () => "torrent:abc" };
      #dispatchBuffering() {}
      #noteEffectiveQuality(progress) { env.quality.push(progress); }
      #untilMediaArrivesOr(ms) { return env.sleep(ms); }
      #logEvt(line) { env.logged.push(line); }
      #failWith(_epoch, error) { env.failures.push(error); }
      #moveToAnotherProxy() {}
      #rebuildAtPosition() {}
      ${methods}
      hold(seq, reportedAt = 0) { return this.#holdSeekUntilReady(seq, 0, reportedAt); }
      show() { return this.#showBuffering(); }
      held() { return this.#lastDownloadStats; }
      newPlayback() { this.#playbackEpoch += 1; }
    };
  `))(...Object.values(frameScope), pausedSeekDone, HTMLVideoElement, () => 0, readinessVerdict, nextSeekHoldAsk, subtitleStartHold, observeReadiness,
    sourceFileIndexesForOperations, { MEASURED: "measured" }, { dispatchEvent: event => env.published.push(event.detail) }, FakeEvent,
    { event() {}, open() { return () => {}; }, run: (_name, action) => action() },
    (callback, ms) => { env.timeouts.push({ ms, fire: callback }); return 0; }, { now: () => env.clock.now },
    { setInterval: callback => { env.tick = callback; return 1; }, clearInterval() {} }, env, nothing);
  return new Page();
}

/** Wakes each sleep of the loop in turn until it ends. */
async function drive(env, loop) {
  let woken = 0;
  for (let turn = 0; turn < 20 && !loop.ended; turn += 1) {
    await settle();
    if (!loop.ended && env.sleeps.length > woken) env.sleeps[woken++].wake();
  }
  await settle();
}

test("a tick of the buffering poll sends no progress and no stats request while a seek hold loop runs", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), waiting(), waiting(), waiting(), releasing()] });
  const screen = page(env);
  await screen.show();
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const before = env.whats();
  env.tick();
  await settle();
  env.tick();
  await settle();

  assert.equal(loop.ended, false);
  assert.deepEqual(env.whats(), before);
});

test("each progress read of the loop that keeps the wait is followed by one stats read for the playing file", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), waiting(), waiting(), releasing()] });
  const loop = track(page(env).hold(env.holds.beginSeek()));
  await drive(env, loop);

  assert.equal(loop.ended, true);
  assert.deepEqual(env.whats(), ["progress", "stats", "progress", "stats", "progress", "stats", "progress"]);
  assert.deepEqual(env.calls.filter(call => call.what === "stats").map(call => call.path),
    Array(3).fill(`${STATS_PATH}${PLAYING_FILE}`));
});

test("the progress read that releases the seek has no stats read after it", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), releasing()] });
  const seq = env.holds.beginSeek();
  const loop = track(page(env).hold(seq));
  await drive(env, loop);

  assert.equal(env.holds.holdsSeek(seq), false, "the seek owner is released");
  assert.equal(env.whats().at(-1), "progress");
});

test("a poll read in flight when the loop starts is answered before the loop's first progress request is sent", { timeout: BOUND }, async () => {
  const pollRead = deferred();
  const env = environment({ progress: [{ answer: waiting(), hold: pollRead.promise }, releasing()] });
  const screen = page(env);
  const poll = track(screen.show());
  await settle();
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const sentBeforeAnswer = env.count("progress");
  pollRead.resolve();
  await settle();

  assert.equal(sentBeforeAnswer, 1, "the loop sent no progress request while the poll's was in flight");
  assert.equal(env.count("progress"), 2, "the loop's request follows the answer");
  assert.equal(env.maxInFlight, 1, "never two progress requests in flight");
  assert.equal(loop.ended && poll.ended, true);
});

function twoSeeks() {
  const earlierRead = deferred();
  const earlierAnswer = waiting();
  const env = environment({ progress: [{ answer: earlierAnswer, hold: earlierRead.promise }, waiting(), releasing()] });
  const screen = page(env);
  return { env, screen, earlierRead, earlierAnswer };
}

test("a later seek's loop sends its first progress request after the earlier loop's read in flight is answered", { timeout: BOUND }, async () => {
  const { env, screen, earlierRead } = twoSeeks();
  const earlier = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const later = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const sentBeforeAnswer = env.count("progress");
  earlierRead.resolve();
  await drive(env, later);

  assert.equal(sentBeforeAnswer, 1, "the later loop waits for the read in flight");
  assert.equal(env.count("progress"), 3);
  assert.equal(env.maxInFlight, 1, "at most one progress request in flight at any time");
  assert.equal(earlier.ended && later.ended, true);
});

test("the earlier seek's loop ends without a stats read or a publication when its read is answered after a later seek", { timeout: BOUND }, async () => {
  const { env, screen, earlierRead, earlierAnswer } = twoSeeks();
  const earlier = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const later = track(screen.hold(env.holds.beginSeek()));
  earlierRead.resolve();
  await drive(env, later);

  assert.equal(earlier.ended, true);
  assert.equal(env.count("stats"), 1, "only the later loop's wait pass reads the supply line");
  assert.equal(env.published.some(detail => detail.transcodeProgress === earlierAnswer), false);
  assert.equal(env.published.length, 2, "the later loop's two answers");
});

test("the stats answer reaches the held supply line and the published measurements", { timeout: BOUND }, async () => {
  const answer = waiting({ servingVerdict: { verdict: "carrying" }, minimumBufferSeconds: 4, requestedHeight: 720 });
  const env = environment({ progress: [answer, releasing()] });
  const screen = page(env);
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();

  assert.equal(loop.ended, false);
  assert.equal(screen.held().numPeers, 4);
  assert.equal(screen.held().downloadSpeed, 1_700_000);
  assert.equal(env.published.length, 1);
  assert.equal(env.published[0].downloadStats.numPeers, 4);
  assert.equal(env.published[0].transcodeProgress, answer);
  assert.equal(env.published[0].playbackReadiness, answer.playbackReadiness);
});

test("the effective quality is noted once for each answer read", { timeout: BOUND }, async () => {
  const answers = [waiting(), waiting(), waiting(), releasing()];
  const env = environment({ progress: answers });
  const loop = track(page(env).hold(env.holds.beginSeek()));
  await drive(env, loop);

  assert.equal(env.quality.length, 4);
  answers.forEach((answer, index) => { assert.equal(env.quality[index], answer, `answer ${index + 1}`); });
});

test("an answer asked for before the seek was reported is not noted and gets no stats read", { timeout: BOUND }, async () => {
  const early = waiting();
  const later = waiting();
  const final = releasing();
  const env = environment({ progress: [{ answer: early, clockAfter: 2000 }, later, final] });
  const loop = track(page(env).hold(env.holds.beginSeek(), 2000));
  await drive(env, loop);

  assert.equal(loop.ended, true);
  assert.deepEqual(env.quality, [later, final], "the stale answer is not read at all");
  assert.equal(env.count("stats"), 1, "one stats read, for the answer that kept the wait");
});

test("a timestamp gap fails the seek with no stats read", { timeout: BOUND }, async () => {
  const env = environment({ progress: [withGap()] });
  const loop = track(page(env).hold(env.holds.beginSeek()));
  await drive(env, loop);

  assert.equal(env.failures.length, 1);
  assert.equal(env.count("stats"), 0);
});

// The stats read takes 300 ms on the fake clock. The forecast's ask time counts from the answer.
for (const [name, readiness, statsMs, expected] of [
  ["a forecast sooner than the cadence", { delaySeconds: 1 }, 300, 700],
  ["a forecast with no delay", { delaySeconds: null }, 300, 1200],
  ["a stats read longer than the ask time", { delaySeconds: 1 }, 2000, 0]
]) {
  test(`the sleep before the next ask is the ask time less the time since the answer, for ${name}`, { timeout: BOUND }, async () => {
    const env = environment({ progress: [waiting({}, readiness), releasing()], statsMs });
    const loop = track(page(env).hold(env.holds.beginSeek()));
    await settle();

    assert.equal(loop.ended, false);
    assert.equal(env.sleeps.length, 1);
    assert.equal(env.sleeps[0].ms, expected);
  });
}

// Each way a loop ends leaves the poll free to read again, progress then stats, with the turn free.
const endings = [
  ["released", [releasing()], {}],
  ["failed on a gap", [withGap()], {}],
  ["aborted in its read", [aborted()], {}],
  ["superseded by a later seek", [waiting()], { after: env => { env.holds.beginSeek(); env.sleeps[0].wake(); } }],
  ["stopped by an error", [waiting()], { before: env => { env.modelThrows = true; } }]
];
for (const [name, progress, { before, after }] of endings) {
  test(`the poll reads again, progress then stats, after a loop ${name}`, { timeout: BOUND }, async () => {
    const env = environment({ progress: [waiting(), ...progress, waiting()] });
    const screen = page(env);
    await screen.show();
    before?.(env);
    const loop = track(screen.hold(env.holds.beginSeek()));
    await settle();
    after?.(env);
    await settle();
    assert.equal(loop.ended, true);
    env.forget();
    env.tick();
    await settle();

    assert.deepEqual(env.whats(), ["progress", "stats"]);
    assert.equal(env.inFlight, 0, "the read ended: the turn is free");
  });
}

test("the poll stays silent until the last of two overlapping loops has ended", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), waiting(), waiting(), releasing(), waiting()] });
  const screen = page(env);
  await screen.show();
  const earlier = track(screen.hold(env.holds.beginSeek()));
  await settle();
  const later = track(screen.hold(env.holds.beginSeek()));
  await settle();
  env.sleeps[0].wake();
  await settle();
  assert.equal(earlier.ended, true);
  assert.equal(later.ended, false);
  env.forget();
  env.tick();
  await settle();
  assert.deepEqual(env.whats(), [], "the later loop still runs");
  env.sleeps[1].wake();
  await settle();
  assert.equal(later.ended, true);
  env.forget();
  env.tick();
  await settle();

  assert.deepEqual(env.whats(), ["progress", "stats"]);
});

test("a failed read has no stats read, is asked again after 1500 ms and leaves the turn free", { timeout: BOUND }, async t => {
  t.mock.method(console, "warn", () => {});
  const env = environment({ progress: [{ error: new Error("unreadable") }, releasing()] });
  const seq = env.holds.beginSeek();
  const loop = track(page(env).hold(seq));
  await settle();

  assert.deepEqual(env.whats(), ["progress"]);
  assert.deepEqual(env.timeouts.map(timer => timer.ms), [1500]);
  env.timeouts[0].fire();
  await settle();

  assert.deepEqual(env.whats(), ["progress", "progress"], "the second read was not held by the first");
  assert.equal(loop.ended, true);
  assert.equal(env.holds.holdsSeek(seq), false);
});

test("a loop that is superseded during its stats read ends without publishing or keeping the stats", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), releasing()] });
  const screen = page(env);
  env.onStats = () => { env.holds.beginSeek(); };
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();

  assert.equal(loop.ended, true);
  assert.deepEqual(env.published, []);
  assert.deepEqual(screen.held(), env.initialStats);
});

test("a stats read for an index that cannot be read makes no request and the loop goes on", { timeout: BOUND }, async () => {
  const env = environment({ progress: [waiting(), releasing()], activeFileIndex: -1 });
  const screen = page(env);
  const loop = track(screen.hold(env.holds.beginSeek()));
  await drive(env, loop);

  assert.equal(loop.ended, true);
  assert.equal(env.count("stats"), 0);
  assert.equal(env.published.length, 2, "both answers were published");
  assert.deepEqual(screen.held(), env.initialStats);
});

/** The lines of the page's log that name the progress read, whichever way the page writes them. */
function progressLines(t, env) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, text => { lines.push(String(text)); });
  return () => [...lines, ...env.logged.map(String)].filter(line => line.includes("[progress]"));
}

test("a poll tick while a read is in flight sends nothing and queues nothing", { timeout: BOUND }, async () => {
  const slowRead = deferred();
  const env = environment({ progress: [waiting(), { answer: waiting(), hold: slowRead.promise }, waiting(), waiting(), waiting(), waiting()] });
  const screen = page(env);
  await screen.show();
  env.forget();
  env.tick();
  await settle();
  env.tick();
  env.tick();
  env.tick();
  await settle();
  slowRead.resolve();
  await settle();

  assert.equal(env.count("progress"), 1, "the three ticks queued no read behind the one in flight");
  env.tick();
  await settle();
  assert.equal(env.count("progress"), 2, "the first tick after the answer sends one");
});

test("a read that waits for the turn says so on its edges, and a read that finds the turn free says nothing", { timeout: BOUND }, async t => {
  const pollRead = deferred();
  const env = environment({ progress: [{ answer: waiting(), hold: pollRead.promise }, releasing()] });
  const logged = progressLines(t, env);
  const screen = page(env);
  const poll = track(screen.show());
  await settle();
  assert.deepEqual(logged(), [], "the poll found the turn free");
  env.clock.now = 1300;
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();
  env.clock.now = 1500;
  pollRead.resolve();
  await settle();

  assert.equal(poll.ended && loop.ended, true);
  assert.deepEqual(logged(), [
    "[progress] seek hold read waits for the read in flight, asked 300 ms ago by poll",
    "[progress] seek hold read got its turn after 200 ms"
  ]);
});

// A seek hold loop that a later seek replaced sends no progress request at its turn (torrent-tv/meta#239, AC-54): the
// read's right to be sent is checked when it gets the turn, not only when it is asked for.
const DROPPED = /^\[progress\] seek hold read dropped at its turn after (\d+) ms: its seek is no longer held$/;
const droppedIn = lines => lines.filter(line => line.includes("dropped"));

test("a queued read of a replaced loop sends nothing at its turn, and the later loop's read follows at once",
  { timeout: BOUND }, async t => {
    const pollRead = deferred();
    const env = environment({ progress: [{ answer: waiting(), hold: pollRead.promise }, releasing(), releasing()] });
    const logged = progressLines(t, env);
    const screen = page(env);
    const poll = track(screen.show());
    await settle();
    const earlier = track(screen.hold(env.holds.beginSeek()));
    await settle();
    const later = track(screen.hold(env.holds.beginSeek()));
    await settle();
    assert.equal(env.count("progress"), 1, "only the poll's read is in flight");
    env.clock.now = 1599;
    pollRead.resolve();
    await settle();

    assert.equal(env.count("progress"), 2, "the poll's, then the later loop's; the replaced loop sent none");
    assert.equal(env.maxInFlight, 1, "at most one progress request in flight at any time");
    assert.equal(earlier.ended && later.ended && poll.ended, true);
    assert.equal(env.count("stats"), 1, "only the poll's pass reads the supply line");
    const dropped = droppedIn(logged());
    assert.equal(dropped.length, 1);
    assert.match(dropped[0], DROPPED);
    assert.equal(DROPPED.exec(dropped[0])[1], "599", "the wait of the field case, on the fake clock");
  });

test("a read already sent when a later seek takes the hold ends with its answer and logs no `dropped` line",
  { timeout: BOUND }, async t => {
    const earlierRead = deferred();
    const env = environment({ progress: [{ answer: waiting(), hold: earlierRead.promise }, releasing()] });
    const logged = progressLines(t, env);
    const screen = page(env);
    const earlier = track(screen.hold(env.holds.beginSeek()));
    await settle();
    const later = track(screen.hold(env.holds.beginSeek()));
    await settle();
    assert.equal(env.count("progress"), 1);
    earlierRead.resolve();
    await settle();

    assert.equal(env.count("progress"), 2, "the later loop's first request follows the answer");
    assert.equal(env.count("stats"), 0, "the earlier loop reads no supply line and the later one is released");
    assert.equal(earlier.ended && later.ended, true);
    assert.deepEqual(droppedIn(logged()), []);
  });

test("a read whose loop still holds the seek is sent at its turn, with no `dropped` line", { timeout: BOUND }, async t => {
  const pollRead = deferred();
  const env = environment({ progress: [{ answer: waiting(), hold: pollRead.promise }, releasing()] });
  const logged = progressLines(t, env);
  const screen = page(env);
  const poll = track(screen.show());
  await settle();
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();
  env.clock.now = 1200;
  pollRead.resolve();
  await settle();

  assert.equal(env.count("progress"), 2);
  assert.equal(loop.ended && poll.ended, true);
  assert.deepEqual(droppedIn(logged()), []);
  assert.equal(logged().includes("[progress] seek hold read got its turn after 200 ms"), true);
});

test("a read whose playback epoch changed while it waited is dropped at its turn", { timeout: BOUND }, async t => {
  const pollRead = deferred();
  const env = environment({ progress: [{ answer: waiting(), hold: pollRead.promise }, releasing()] });
  const logged = progressLines(t, env);
  const screen = page(env);
  track(screen.show());
  await settle();
  const loop = track(screen.hold(env.holds.beginSeek()));
  await settle();
  screen.newPlayback();
  env.clock.now = 1300;
  pollRead.resolve();
  await settle();

  assert.equal(env.count("progress"), 1, "the poll's read only");
  assert.equal(loop.ended, true);
  const dropped = droppedIn(logged());
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], DROPPED);
});

test("the poll's read is sent at its turn even when a seek has taken the picture's hold, and no `dropped` line names it",
  { timeout: BOUND }, async t => {
    const env = environment({ progress: [waiting(), waiting()] });
    const logged = progressLines(t, env);
    const screen = page(env);
    await screen.show();
    env.forget();
    env.tick();
    env.holds.beginSeek();
    await settle();

    assert.equal(env.count("progress"), 1);
    assert.deepEqual(droppedIn(logged()), []);
  });

test("a loop that asks with the turn free and loses the hold in the same step sends nothing and logs only the `dropped` line",
  { timeout: BOUND }, async t => {
    const env = environment({ progress: [waiting()] });
    const logged = progressLines(t, env);
    const screen = page(env);
    const loop = track(screen.hold(env.holds.beginSeek()));
    env.holds.beginSeek();
    await settle();

    assert.equal(env.count("progress"), 0);
    assert.equal(loop.ended, true);
    assert.deepEqual(logged(), ["[progress] seek hold read dropped at its turn after 0 ms: its seek is no longer held"]);
  });
