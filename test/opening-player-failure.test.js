import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope } from "../public/domain/first-advancing-frame.js";
import { describeMediaFailure } from "../public/domain/media-failure.js";
import { waitForMediaReady } from "../public/domain/media-ready.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { describeFailure, VIEWER_FAILURE_MESSAGES, viewerError } from "../public/domain/viewer-failure.js";
import { SeekRefusedError } from "../public/domain/viewing-store.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// A player that cannot continue while a film is being opened ends the opening with the message the viewer gets for it
// during playback (torrent-tv/meta#588). The production opening, from the start of the player to the end of its two
// waits, runs here cut out of the page, with a fake session, player, element and clock.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function method(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  return source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4);
}
const messagesAt = source.indexOf("  static MESSAGES = {");
const MESSAGES = new Function(`return ${source.slice(source.indexOf("{", messagesAt), source.indexOf("\n  };", messagesAt) + 4)}`)();

const PLAYER_ENDED = {
  description: "The video player stopped and can't continue. Press Retry to start it again from where you were.",
  canRetry: true
};
const FIRST_FILE = 1;
const OPENING = 3;
const START_SECONDS = 754;

class HTMLVideoElement extends EventTarget {
  paused = true;
  error = null;
  currentTime = 0;
  /** 0 holds the opening in its first wait, for the metadata; 1 lets it through to the pre-buffer wait. */
  constructor(readyState) { super(); this.readyState = readyState; }
}

const readiness = ready => ({ playbackReadiness: { version: 1, ready, reason: ready ? "trajectory-safe-now" : "minimum-safe-delay",
  delaySeconds: ready ? 0 : 433, reserveSeconds: 1 } });

const PAGE = `return class {
  #playbackEpoch = 0; #playbackTasks = new PlaybackTasks(); #cancelRequested = false; #isProcessing = false;
  #activeFileIndex = -1; #resumeState = null; #videoElement = env.video; #seekPosition = new SeekPosition();
  #transport = { isHttp: true }; #anotherProxyMayServe = true; #refusedProxiesForThisOpen = new Set();
  #waitingModel = { update() {}, reset() {} };
  #viewing = { present: null }; #reportedPlace = { loadingStarted() {} };
  #subtitlePlayback = { startSelection: () => ({ state: "none" }), clear() {} };
  #session = { consumerId: "viewer", current: { sourceType: "torrent" }, activeTranscodeSessions: new Map(), abortController: new AbortController(),
    abortPendingRequests() { this.abortController.abort(); this.abortController = new AbortController(); },
    fetchActiveTranscodeProgress: () => env.progress(),
    streamFileToVideoWithAudioTranscode: async (_file, video, options) => {
      await options.playHls(video, "http://webrtc-proxy/index.m3u8");
      env.playerStarted?.();
    } };
  #hlsPlayer = { isActive: () => env.players.length > 0, clear() {}, resumeLoadAt() {}, play: async (_video, _url, options) => { env.players.push(options); await env.play?.(options); } };
  setStatus() {} #logEvt() {} #logColdStart() {} #clearBuffering() {} #onProxyOutcome() {} async #showWaitProgress() {}
  async #fetchBufferingStats() { return null; } #assertTranscodeProgress() {}
  // The next proxy has a place, and the file is opened on it within the same attempt.
  async #moveToAnotherProxy() { return "moved"; }
  #playVideoFile(fileIndex) { return this.#playWithProxyTranscode(fileIndex, { transcodeAudio: true }); }
  // Never reached by these openings: another transport, and what the player reports of its picture.
  #acquireTransport() {} #onHlsLevelSwitched() {} #visiblePictureNow() {} #onMediaRebuild() {}
  #reportFragmentFar() {} #beginFrameReport() {}
  #renewFrameAttempt() {} #suspendFrameAttempt() {} #cancelFrameAction() {} #setFrameGate() {} #settleFrameReport() {}
  #resumePositionFor() { return { fromField: env.startSeconds, fromUrl: 0, position: env.startSeconds }; }
  ${["#runPlaybackTask", "#beginPlaybackAttempt", "#throwIfCancelled", "#isAbortError", "#playWithProxyTranscode", "#waitForStart",
    "#ensureVideoReady", "#startTranscodeProgressPoll", "#waitForPrebuffer", "#onPlayerUnrecoverable", "#onMediaElementFailed", "#armRetryableStall", "#failWith",
    "#failPlayback"].map(method).join("\n")}
  // As the page opens a chosen file: a playback task that holds #isProcessing, the file on screen named only at its end.
  open(fileIndex) {
    return this.#runPlaybackTask(async () => {
      this.#isProcessing = true;
      try {
        await this.#playWithProxyTranscode(fileIndex, { transcodeAudio: true });
        this.#activeFileIndex = fileIndex;
        env.opened.push(fileIndex);
      } finally { this.#isProcessing = false; }
    });
  }
  elementFailed() { this.#onMediaElementFailed(env.video); }
  get resume() { return this.#resumeState; }
}`;

function pageOver(env) {
  Object.assign(env, { players: [], opened: [], failures: [], timers: [], startSeconds: START_SECONDS });
  const scope = { env, HTMLVideoElement, PlaybackTasks, SeekPosition, waitForMediaReady, readinessVerdict, subtitleStartHold, observeReadiness,
    sameFrameScope, describeFailure, describeMediaFailure, noteElementFailed() {}, viewerError, SeekRefusedError, Loading: { MESSAGES }, LOADING_EVENTS: { PLAYBACK_FAILED: "failed" }, PROXY_EVENTS: { MEASURED: "measured" },
    PREBUFFER_NUDGE_AFTER_MS: 60_000, bufferedAheadSeconds: () => 0, bufferedEndSeconds: () => 0, pauseWithoutIntent() {}, reportNow() {},
    lastProxyRefusal: () => "", createWebRtcHlsLoader: () => {}, onProxyOutcome: () => () => {},
    location: { search: `?t=${START_SECONDS}` }, readUrlState: () => ({ currentTime: START_SECONDS, fileIndex: OPENING }),
    waitTrace: { current: null, event() {}, open: () => () => {}, run: (_name, action) => action(),
      actual: { finishInput() {}, finish() {} } },
    document: { dispatchEvent: event => { if (event.type === "failed") env.failures.push(event.detail); } },
    // The clock is the test's: a wait goes on when the test fires its timer.
    setTimeout: resolve => { env.timers.push(resolve); return env.timers.length; } };
  const Page = new Function(...Object.keys(scope), withPageMembers(source, PAGE))(...Object.values(scope));
  return new Page();
}

/** Everything that can run without the clock has run. */
const settled = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
/** The page's next checks: every timer it waits for fires once. */
async function nextCheck(env) {
  for (const fire of env.timers.splice(0)) fire();
  await settled();
}

const NO_METADATA = 0;
const METADATA = 1;

for (const [wait, readyState] of [["the first segment", NO_METADATA], ["the pre-buffer", METADATA]]) {
  test(`a player that cannot continue during the wait for ${wait} ends the opening with the player's message and Retry of that file`,
    { timeout: 10_000 }, async t => {
      t.mock.method(console, "error", () => {});
      const env = { video: new HTMLVideoElement(readyState), progress: async () => readiness(false) };
      const page = pageOver(env);
      void page.open(OPENING);
      await settled();
      assert.deepEqual(env.failures, [], "the opening waits");
      env.players[0].onUnrecoverable("fragLoadError");
      await settled();
      await nextCheck(env);
      assert.deepEqual(env.failures, [PLAYER_ENDED]);
      assert.deepEqual(env.opened, []);
      assert.equal(page.resume?.fileIndex, OPENING);
      assert.equal(page.resume?.positionSeconds, START_SECONDS);
    });
}

test("a player that cannot continue before the start's waits begin ends the opening the same way",
  { timeout: 10_000 }, async t => {
    t.mock.method(console, "error", () => {});
    const env = { video: new HTMLVideoElement(NO_METADATA), progress: async () => readiness(false),
      playerStarted: () => env.players[0].onUnrecoverable("levelLoadError") };
    void pageOver(env).open(OPENING);
    await settled();
    await nextCheck(env);
    assert.deepEqual(env.failures, [PLAYER_ENDED]);
  });

test("a player that cannot continue while the proxy's answer that lets the film start is on its way does not start it",
  { timeout: 10_000 }, async t => {
    t.mock.method(console, "error", () => {});
    let answer;
    const env = { video: new HTMLVideoElement(METADATA), progress: () => new Promise(resolve => { answer = resolve; }) };
    void pageOver(env).open(OPENING);
    await settled();
    env.players[0].onUnrecoverable("fragLoadError");
    answer(readiness(true));
    await settled();
    await nextCheck(env);
    assert.deepEqual(env.opened, []);
    assert.deepEqual(env.failures, [PLAYER_ENDED]);
  });

for (const [wait, readyState] of [["the first segment", NO_METADATA], ["the pre-buffer", METADATA]]) {
  test(`during the wait for ${wait}, the player of a replaced opening does not end the opening that replaced it; its own does`,
    { timeout: 10_000 }, async t => {
      t.mock.method(console, "error", () => {});
      const env = { video: new HTMLVideoElement(readyState), progress: async () => readiness(false) };
      const page = pageOver(env);
      void page.open(FIRST_FILE);
      await settled();
      void page.open(OPENING);
      await settled();
      await nextCheck(env);
      assert.equal(env.players.length, 2);
      env.players[0].onUnrecoverable("fragLoadError");
      await settled();
      await nextCheck(env);
      assert.deepEqual(env.failures, [], "the replaced player's failure is not this opening's");
      assert.equal(page.resume, null);
      env.players[1].onUnrecoverable("fragLoadError");
      await settled();
      await nextCheck(env);
      assert.deepEqual(env.failures, [PLAYER_ENDED]);
      assert.equal(page.resume?.fileIndex, OPENING);
    });
}

test("the player of a proxy that had no place does not end the opening on the next proxy; the next player does",
  { timeout: 10_000 }, async t => {
    t.mock.method(console, "error", () => {});
    const env = { video: new HTMLVideoElement(NO_METADATA), progress: async () => readiness(false),
      play: async () => { if (env.players.length === 1) throw Object.assign(new Error("No place"), { outcome: "no-capacity" }); } };
    void pageOver(env).open(OPENING);
    await settled();
    assert.equal(env.players.length, 2);
    env.players[0].onUnrecoverable("fragLoadError");
    await settled();
    assert.deepEqual(env.failures, []);
    env.players[1].onUnrecoverable("fragLoadError");
    await settled();
    assert.deepEqual(env.failures, [PLAYER_ENDED]);
  });

test("a player that cannot continue over an element that failed during the pre-buffer does not start the film", { timeout: 10_000 },
  async t => {
    t.mock.method(console, "error", () => {});
    const env = { video: new HTMLVideoElement(METADATA), progress: async () => readiness(false) };
    void pageOver(env).open(OPENING);
    await settled();
    env.video.error = { code: 3, message: "" };
    env.players[0].onUnrecoverable("bufferAppendError");
    await nextCheck(env);
    assert.deepEqual(env.opened, []);
    assert.deepEqual(env.failures, [PLAYER_ENDED]);
  });

test("an element no hls.js player feeds that fails during the opening ends it with the element's own failure", { timeout: 10_000 },
  async t => {
    t.mock.method(console, "error", () => {});
    // Safari plays the address itself: the page has no player for it.
    const env = { video: new HTMLVideoElement(NO_METADATA), progress: async () => readiness(false),
      playerStarted: () => { env.players.length = 0; } };
    const page = pageOver(env);
    void page.open(OPENING);
    await settled();
    env.video.error = { code: 2, message: "" };
    page.elementFailed();
    env.video.dispatchEvent(new Event("error"));
    await settled();
    assert.deepEqual(env.failures, [{ description: VIEWER_FAILURE_MESSAGES.retryable, canRetry: true }]);
  });

test("a master playlist hls.js cannot take ends the opening as a file that cannot be played", { timeout: 10_000 }, async t => {
  t.mock.method(console, "error", () => {});
  const env = { video: new HTMLVideoElement(NO_METADATA), progress: async () => readiness(false),
    // hls-player.js says so on both ways: the player cannot continue, and its start is rejected.
    play: async options => { options.onUnrecoverable("manifestLoadError"); throw new Error("Fatal HLS error: manifestLoadError"); } };
  await pageOver(env).open(OPENING);
  assert.deepEqual(env.failures, [{ description: VIEWER_FAILURE_MESSAGES.final, canRetry: false }]);
});

test("a player that cannot continue during playback is told with the same message and Retry", { timeout: 10_000 }, async () => {
  const env = { video: new HTMLVideoElement(METADATA), progress: async () => readiness(true) };
  const page = pageOver(env);
  await page.open(OPENING);
  assert.deepEqual(env.opened, [OPENING]);
  env.players[0].onUnrecoverable("fragLoadError");
  assert.deepEqual(env.failures, [PLAYER_ENDED]);
  assert.equal(page.resume?.fileIndex, OPENING);
});
