import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";
import { coversFrame, sameFrameScope } from "../public/domain/first-advancing-frame.js";
import { PictureHolds } from "../public/domain/picture-holds.js";
import * as playbackIntent from "../public/domain/playback-intent.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { seekFramePrerequisites } from "./fixtures/readiness-observation.js";

// One click on the time bar sends one `/seek` (torrent-tv/meta#239, AC-52). The production `createHlsPlayer` runs over a
// fake hls.js and a fake video element; the page's `#moveToPosition` and `#reportSeekIntent` are cut out of
// `public/components/loading/loading.js` over a fake session and the production `SeekPosition`, as
// test/loading-wait-wiring.test.js cuts the seek method. Nothing starts a browser, a transport or a torrent.
class HTMLVideoElement {}
const previousGlobals = { HTMLVideoElement: globalThis.HTMLVideoElement, Hls: globalThis.Hls, document: globalThis.document,
  window: globalThis.window };
globalThis.HTMLVideoElement = HTMLVideoElement;
// The seek asks whether a seek of a picture the viewer stopped is done (torrent-tv/meta#247, item 9): the export, read
// at run time, or a stand-in that answers false while the module has none.
const pausedSeekDone = playbackIntent.pausedSeekDone ?? (() => false);
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

const TARGET = 3104.4592893;
const TARGET_AS_ELEMENT_HOLDS_IT = 3104.459289;
// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = 10_000;

/** An element that keeps media time in whole microseconds and fires one `seeking` for every assignment of `currentTime`. */
class FakeVideo extends HTMLVideoElement {
  #time;
  #listeners = [];
  assignments = [];
  readyState = 4;
  paused = true;
  seeking = false;
  ended = false;
  error = null;
  buffered = { length: 0 };
  duration = 7000;

  constructor(time) {
    super();
    this.#time = time;
  }

  get currentTime() { return this.#time; }

  set currentTime(seconds) {
    this.assignments.push(seconds);
    this.#time = Math.round(seconds * 1e6) / 1e6;
    this.dispatch("seeking");
  }

  /** Puts the element somewhere without the event a person's seek gives: a new media source starts at zero. */
  setSilently(seconds) { this.#time = seconds; }

  addEventListener(type, listener, options = {}) {
    const entry = { type, listener, once: options.once === true };
    this.#listeners.push(entry);
    options.signal?.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
  }

  removeEventListener(type, listener) {
    this.#listeners = this.#listeners.filter(entry => entry.type !== type || entry.listener !== listener);
  }

  dispatch(type) {
    for (const entry of this.#listeners.filter(each => each.type === type)) {
      if (entry.once) this.removeEventListener(type, entry.listener);
      entry.listener({ type });
    }
  }

  getBoundingClientRect() { return { width: 640, height: 360 }; }
  pause() {}
  load() {}
  removeAttribute() {}
}

class LevelController {
  get level() { return -1; }
  set level(_value) {}
  get manualLevel() { return -1; }
  set manualLevel(_value) {}
  get nextLoadLevel() { return -1; }
  set nextLoadLevel(_value) {}
  removeLevel() {}
}

/** hls.js at the boundary: events are kept so the test fires them, every other method is a recorded no-op. */
function fakeHls() {
  const calls = [];
  const handlers = new Map();
  const noop = () => {};
  const fields = {
    levelController: new LevelController(), maxBufferLength: 30, inFlightFragments: { main: null, audio: null },
    levels: [], currentLevel: -1, url: "/playlist.m3u8", config: { maxBufferHole: 0.1, maxFragLookUpTolerance: 0.25 },
    on(event, handler) { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
    off(event, handler) { handlers.set(event, (handlers.get(event) ?? []).filter(each => each !== handler)); },
    stopLoad() { calls.push(["stopLoad"]); },
    startLoad(position) { calls.push(["startLoad", position]); },
    recoverMediaError() { calls.push(["recoverMediaError"]); fields.onRecover?.(); }
  };
  class FakeHls {
    static Events = new Proxy({}, { get: (_target, name) => String(name) });
    static ErrorTypes = new Proxy({}, { get: (_target, name) => String(name) });
    static ErrorDetails = new Proxy({}, { get: (_target, name) => String(name) });
    static DefaultConfig = { errorController: class {} };
    static isSupported() { return true; }
    constructor() {
      return new Proxy(fields, { get: (target, name) => (name in target ? target[name] : noop) });
    }
  }
  return { FakeHls, calls, fields, fire: (event, ...args) => { for (const handler of handlers.get(event) ?? []) handler(...args); } };
}

/** The production player, playing on the fake element, with its manifest parsed. */
async function startedPlayer(t, video) {
  globalThis.document = new Proxy({}, { get: () => () => false });
  globalThis.window = { getComputedStyle: () => ({ display: "block", visibility: "visible" }) };
  const hls = fakeHls();
  globalThis.Hls = hls.FakeHls;
  const player = createHlsPlayer(() => {});
  t.after(() => player.clear());
  const playing = player.play(video, "/playlist.m3u8", {});
  await new Promise(resolve => setImmediate(resolve));
  hls.fire("MANIFEST_PARSED");
  await playing;
  hls.calls.length = 0;
  return { player, hls };
}

/** The `[torrent-tv][hls]` lines the player wrote to the console. */
function consoleLines(t) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, text => { lines.push(String(text)); });
  return lines;
}

test("a seek restart that assigns the position says so, naming both values as they are", { timeout: BOUND }, async t => {
  const lines = consoleLines(t);
  const video = new FakeVideo(12.25);
  const { player } = await startedPlayer(t, video);
  lines.length = 0;

  assert.equal(player.seekTo(TARGET, video), true);

  assert.deepEqual(video.assignments, [TARGET]);
  assert.deepEqual(lines.filter(line => line.startsWith("[torrent-tv][hls] ")),
    [`[torrent-tv][hls] seek restart: position set to ${TARGET}s, the element was at 12.25s`]);
  assert.equal(lines.some(line => line.includes("after recovery")), false);
});

test("a seek restart records the assignment before the element fires its `seeking`, and the record excuses that `seeking`", { timeout: BOUND }, async t => {
  const video = new FakeVideo(12.25);
  const { player } = await startedPlayer(t, video);
  const answers = [];
  video.addEventListener("seeking", () => answers.push(player.wasOwnMove(video.currentTime)));

  player.seekTo(TARGET, video);

  assert.deepEqual(answers, ["restarted loading at the seek target 3104.5s"]);
});

test("an element already at the target gets no record and no line", { timeout: BOUND }, async t => {
  const lines = consoleLines(t);
  const video = new FakeVideo(3104.5);
  const { player, hls } = await startedPlayer(t, video);
  lines.length = 0;

  player.seekTo(3104.5, video);

  assert.deepEqual(video.assignments, []);
  assert.deepEqual(hls.calls, [["stopLoad"], ["startLoad", 3104.5]]);
  assert.equal(player.wasOwnMove(3104.5), null);
  assert.equal(lines.some(line => line.includes("seek restart")), false);
});

test("a restart that waits for `loadedmetadata` records when it assigns, not before", { timeout: BOUND }, async t => {
  const video = new FakeVideo(0);
  video.readyState = 0;
  const { player } = await startedPlayer(t, video);
  const answers = [];
  video.addEventListener("seeking", () => answers.push(player.wasOwnMove(video.currentTime)));

  player.seekTo(TARGET, video);

  assert.deepEqual(video.assignments, [], "nothing is assigned while the element has no duration");
  assert.equal(player.wasOwnMove(0), null);
  assert.equal(player.wasOwnMove(TARGET), null, "no record before the assignment");
  video.readyState = 1;
  video.dispatch("loadedmetadata");

  assert.deepEqual(video.assignments, [TARGET]);
  assert.deepEqual(answers, ["restarted loading at the seek target 3104.5s"]);
});

test("the record excuses one `seeking`: a second one at the same position is not the player's", { timeout: BOUND }, async t => {
  const video = new FakeVideo(12.25);
  const { player } = await startedPlayer(t, video);
  player.seekTo(TARGET, video);

  assert.equal(player.wasOwnMove(video.currentTime), "restarted loading at the seek target 3104.5s");
  assert.equal(player.wasOwnMove(video.currentTime), null);
});

test("a `seeking` more than 0.01 s from the target is not excused, and the record is kept for the one that lands on it", { timeout: BOUND }, async t => {
  const video = new FakeVideo(12.25);
  const { player } = await startedPlayer(t, video);
  player.seekTo(TARGET, video);

  assert.equal(player.wasOwnMove(TARGET + 0.0101), null);
  assert.equal(player.wasOwnMove(TARGET - 0.0101), null);
  assert.equal(player.wasOwnMove(TARGET), "restarted loading at the seek target 3104.5s");
});

test("a seek's record ends with `playing`, as a rebuild's does", { timeout: BOUND }, async t => {
  const video = new FakeVideo(12.25);
  const { player } = await startedPlayer(t, video);
  player.seekTo(TARGET, video);
  assert.equal(player.wasOwnMove(TARGET + 0.0101), null, "a `seeking` elsewhere keeps the record");
  video.dispatch("playing");

  assert.equal(player.wasOwnMove(TARGET), null, "the picture moved on: nothing is owed to the restart");
  player.seekTo(TARGET, video);
  assert.equal(player.wasOwnMove(TARGET), "restarted loading at the seek target 3104.5s", "a later restart records again");
});

test("the rebuild path keeps its line and its own record", { timeout: BOUND }, async t => {
  const lines = consoleLines(t);
  const video = new FakeVideo(1189.2);
  const { player, hls } = await startedPlayer(t, video);
  hls.fields.onRecover = () => video.setSilently(0);
  video.error = { code: 3, message: "PIPELINE_ERROR_DECODE" };
  video.dispatch("error");

  assert.deepEqual(hls.calls, [["recoverMediaError"], ["startLoad", 1189.2]]);
  assert.deepEqual(video.assignments, [1189.2]);
  assert.deepEqual(lines.filter(line => line.includes("position restored") || line.includes("seek restart")),
    ["[torrent-tv][hls] position restored to 1189.2s after recovery"]);
  const reason = "put back at 1189.2s after it failed (element: decode)";
  assert.equal(player.wasOwnMove(1189.2), reason);
  assert.equal(player.wasOwnMove(1189.2), reason, "the rebuild's record is not consumed by its first `seeking`");
  assert.equal(player.wasOwnMove(1189.2 + 0.25), reason, "the range goes up to the start tolerance");
});

// The page's seek methods over the production player, a fake session and a fake clock.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

function cut(declaration) {
  const start = source.indexOf(declaration);
  assert.ok(start >= 0, `public/components/loading/loading.js has no ${declaration.trim()}`);
  return source.slice(start, source.indexOf("\n  }\n", start) + 4);
}

const debounce = /^const SEEK_REPORT_DEBOUNCE_MS = (\d+);$/m.exec(source);
assert.ok(debounce, "public/components/loading/loading.js has SEEK_REPORT_DEBOUNCE_MS");
const SEEK_REPORT_DEBOUNCE_MS = Number(debounce[1]);

const Page = new Function("pausedSeekDone", "SeekPosition", "waitTrace", "readUrlState", "location", "window", "clearTimeout", "SEEK_REPORT_DEBOUNCE_MS",
  "bufferedAheadSeconds", "seekFramePrerequisites", "PictureHolds", "env", "coversFrame", "sameFrameScope", `return class {
    #seekPosition = new SeekPosition();
    #seekReportTimer = null; #seekIntentTraceEnd = null; #pendingCurrentTime = null; #seekEventPosition = null;
    #isProcessing = false; #playbackLive = false; #playbackEpoch = 0; #playAwaitsForecast = null; #activeFileIndex = -1;
    #videoElement = env.video; #holds = new PictureHolds({ held() {}, released() {} });
    #waitingModel = { reset() {} };
    #frameAction = null; #frameObserver = null; #frameGate = null; #frameReportDueAt = null; #frameComplete = false;
    #frameReportState = "not-scheduled"; #frameReportRequired = false; #frameReportSubmission = null; #frameAudioSwitchPending = false; #frameAttemptSuspended = false;
    #audioInventoryKnown = true; #audioInventoryPending = false; #audioRequired = false; #audioTracks = [];
    #hlsPlayer = env.player;
    #session = env.session;
    #writeHistory() {}
    #holdSeekUntilReady() {}
    #beginSeekWaitTrace() {}
    // This fixture isolates reporting and HLS restart, not a frame-action subscription.
    #refreshFrameEndpoint() {}
    ${cut("  #frameRanges(")}
    ${cut("  #frameAudioRequirement(")}
    ${cut("  #beginFrameReport(")}
    ${cut("  #settleFrameReport(")}
    #logEvt(line) { env.logged.push(line); }
    #failWith(_epoch, error) { env.failures.push(error.message); }
    #armRetryableStall() {}
    ${cut("  async #moveToPosition(")}
    ${cut("  #reportSeekIntent(")}
    onControlRequest(position) { return this.#moveToPosition(position); }
    onSeeking(video) { this.#reportSeekIntent("seeking", video); }
  }`);

/** A clock the test advances: the timers of the page's debounce fire only when it says. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (callback, ms) => { const id = next++; pending.set(id, { at: now + ms, callback }); return id; },
    clearTimeout: id => { pending.delete(id); },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = until;
    }
  };
}

async function pageOverPlayer(t, startAt) {
  const lines = consoleLines(t);
  const video = new FakeVideo(startAt);
  const { player } = await startedPlayer(t, video);
  const clock = fakeClock();
  const answers = [];
  const env = { video, player, logged: [], failures: [], session: {
    reportSeeks: [],
    reportSeek(target) { this.reportSeeks.push(target); return new Promise(resolve => { answers.push(resolve); }); }
  } };
  const page = new (Page(pausedSeekDone, SeekPosition, { enabled: false, open: () => () => {}, run: (_name, action) => action(), finish() {} },
    () => ({}), { search: "" }, { setTimeout: clock.setTimeout }, clock.clearTimeout, SEEK_REPORT_DEBOUNCE_MS,
    () => 0, seekFramePrerequisites, PictureHolds, env, coversFrame, sameFrameScope))();
  video.addEventListener("seeking", () => page.onSeeking(video));
  return { page, video, player, env, clock, answers, lines };
}

test("one control request at an unrounded position sends one `/seek`: the restart's own `seeking` is not reported as a viewer's seek",
  { timeout: BOUND }, async t => {
    const { page, video, env, clock, answers, lines } = await pageOverPlayer(t, 12.25);

    const request = page.onControlRequest(TARGET);
    video.currentTime = TARGET; // the time bar's own assignment: its `seeking` is the control's
    answers[0](1);
    await request;
    clock.advance(SEEK_REPORT_DEBOUNCE_MS + 100);

    assert.deepEqual(video.assignments, [TARGET, TARGET], "the control's assignment and the restart's");
    assert.deepEqual(env.session.reportSeeks, [TARGET], "one `/seek` for one click");
    assert.equal(env.logged.filter(line => line.includes("seek intent")).length, 1);
    assert.ok(env.logged.find(line => line.includes("seek intent")).includes("3104.5s"));
    assert.deepEqual(env.logged.filter(line => line.includes("not reported as a seek")),
      ["restarted loading at the seek target 3104.5s (3104.5s) — not reported as a seek"]);
    assert.deepEqual(lines.filter(line => line.includes("seek restart") || line.includes("after recovery")),
      [`[torrent-tv][hls] seek restart: position set to ${TARGET}s, the element was at ${TARGET_AS_ELEMENT_HOLDS_IT}s`]);
  });

test("a viewer's second seek to the same place after the restart is still reported once its debounce has passed",
  { timeout: BOUND }, async t => {
    const { page, video, env, clock, answers } = await pageOverPlayer(t, 12.25);
    const request = page.onControlRequest(TARGET);
    video.currentTime = TARGET;
    answers[0](1);
    await request;
    clock.advance(SEEK_REPORT_DEBOUNCE_MS + 100);
    assert.deepEqual(env.session.reportSeeks, [TARGET]);

    video.currentTime = TARGET; // a person drags the time bar back to the same hundredth of a second
    clock.advance(SEEK_REPORT_DEBOUNCE_MS - 1);
    assert.equal(env.session.reportSeeks.length, 1, "not before the debounce");
    clock.advance(1);

    assert.equal(env.session.reportSeeks.length, 2, "the record excused one `seeking` only");
  });
