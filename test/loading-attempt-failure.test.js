import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { waitForMediaReady } from "../public/domain/media-ready.js";
import { describeFailure, VIEWER_FAILURE_MESSAGES, viewerError } from "../public/domain/viewer-failure.js";

// Execute the production lifecycle methods without constructing a browser,
// transport or media player. The source's private fields remain private.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8");
function method(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  const start = match.index;
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

const METHODS = ["#runPlaybackTask", "#beginPlaybackAttempt", "#resetSourceState", "#failWith", "#failPlayback", "#isAbortError",
  "#assertTranscodeProgress", "#outputFailedError", "#startTranscodeProgressPoll", "#showWaitProgress",
  "#suspendFrameAttempt", "#cancelFrameAction", "#publishFrameEndpoint", "#retireOpeningWaits", "#finishOpeningFilesRetry",
  "#retireOpeningPrerequisites", "#clearOpeningPrerequisite"].map(method).join("\n");

/** What the methods use of the page and `body` does not give. No part under test depends on it: it answers everything with nothing. */
function otherParts(body) {
  const given = new Set([...body.matchAll(/(?<![.\w])#\w+/g)].map(([name]) => name));
  const used = new Set([...METHODS.matchAll(/this\.(#\w+)/g)].map(([, name]) => name));
  return [...used].filter((name) => !given.has(name)).map((name) => `${name} = nothing;`).join(" ");
}
const nothing = new Proxy(() => {}, { get: () => undefined, apply: () => undefined });

function loading(events, logged = []) {
  const body = `
    #playbackEpoch = 0;
    #playbackTasks = new PlaybackTasks();
    #cancelRequested = false;
    #frameAction = null; #frameObserver = null; #frameComplete = false; #frameAttemptSuspended = false;
    #retryFrame = null; #pendingChoiceStartedAt = null; #frameFile = null; #actualQualityPending = null;
    #frameTailSamples = []; #frameTailCandidate = null; #frameForecastRevision = 0;
    #frameAudioSwitchPending = false; #audioInventoryKnown = false; #audioInventoryPending = false;
    #frameReportRequired = false; #frameReportState = "not-scheduled"; #seekPosition;
    #openingSource; #openingContents; #openingHolder; #openingHolderPending; #openingCapacity;
    #openingFilesRetry; #openingPrerequisites; #openingPlanWait; #openingPlaylistChoice; #openingHolderMove; #openingPoolMove;
    #openingFileIndex; #browserBufferLimitSeconds; #hasPlayedOnce;
    #qualityPreparation; #audioPreparation;
    #audioMetadataRefreshSeq = 0;
    #activeFileIndex; #activeSourceKey; #resumeState; #selectedAudioTrackIndex; #rememberedAudio;
    #playingHeight; #sourceVideoWidth; #sourceVideoHeight; #audioTracks; #audioRequired;
    #waitingModel = { reset() {} };
    #refusedProxiesForThisOpen = new Set(); #restrictProxiesTo = null;
    #session = { abortPendingRequests() {}, fetchActiveTranscodeProgress: async () =>
      ({ state: "failed", error: "source-input-exceeds-memory-capacity" }) };
    #hlsPlayer = { clear() {} };
    #subtitlePlayback = { clear() {}, reset() {}, startSelection: () => ({ state: "none" }) };
    #logEvt(line) { logged.push(line); }
    #progressPollFailing = false;
    #anotherProxyMayServe = true;
    #lastProgressEstimateTraceKey = null;
    #renderTranscodeProgress(progress) { this.#assertTranscodeProgress(progress); }
    async #fetchBufferingStats() { return null; }
    #lastDownloadStats = null;
    ${METHODS}
    start(run) { return this.#runPlaybackTask(async () => { this.#resetSourceState(); await run(); }); }
    testPriorService() {
      this.#frameTailSamples = [{ durationMs: 40 }];
      this.#frameTailCandidate = { durationsMs: [40] };
      this.#beginPlaybackAttempt();
      return { samples: this.#frameTailSamples, candidate: this.#frameTailCandidate };
    }
    waitForFailedOutput() { return this.start(async () => {
      const controller = new AbortController();
      const stop = this.#startTranscodeProgressPoll(error => controller.abort(error));
      const media = Object.assign(new EventTarget(), { readyState: 0, error: null });
      try { await waitForMediaReady(media, { signal: controller.signal }); }
      finally { stop(); }
    }); }
`;
  const create = new Function("PlaybackTasks", "document", "CustomEvent", "LOADING_EVENTS", "PLAYER_EVENTS", "waitForMediaReady", "describeFailure", "lastProxyRefusal", "logged", "waitTrace", "nothing", "SeekRefusedError", `return class {
    ${otherParts(body)}
    ${body}
  }`);
  return new (create(PlaybackTasks, { dispatchEvent: event => { events.push(event); } },
    CustomEvent, { PLAYBACK_FAILED: "failed" }, {}, waitForMediaReady, describeFailure, () => "", logged, waitTrace, nothing, class extends Error {}))();
}

test("source initialization cannot discard the current opening failure as stale", async () => {
  const events = [];
  const component = loading(events);
  await component.start(() => { throw viewerError("No video file found in this torrent."); });
  assert.deepEqual(events.filter(event => event.type === "failed").map(event => event.detail), [
    { description: "No video file found in this torrent.", canRetry: false }
  ]);
});

test("preparation reset does not finish the new action's diagnostic wait", async () => {
  const saved = { ...waitTrace };
  const records = [];
  try {
    Object.assign(waitTrace, { enabled: true, id: () => "new-action", emit: record => records.push(record) });
    waitTrace.begin("file");
    await loading([]).start(() => {});
    assert.equal(waitTrace.current.wait, "new-action");
    assert.ok(records.some(record => record.event === "preparation-reset"));
    assert.ok(!records.some(record => record.event === "outcome"));
  } finally { Object.assign(waitTrace, saved); }
});

test("a superseded opening failure stays cancelled while its replacement reports its own failure", async () => {
  const events = [];
  const component = loading(events);
  let reject;
  const first = component.start(() => new Promise((_, fail) => { reject = fail; }));
  await Promise.resolve();
  await Promise.resolve();
  const second = component.start(() => { throw viewerError("Current source unavailable"); });
  reject(viewerError("Previous source unavailable"));
  await Promise.all([first, second]);
  assert.deepEqual(events.filter(event => event.type === "failed").map(event => event.detail.description), [
    "Current source unavailable"
  ]);
});

test("a failed output ends opening before the media element has metadata", async () => {
  const events = [];
  const logged = [];
  await loading(events, logged).waitForFailedOutput();
  // The proxy's reason is stated in its own terms: the viewer is told what
  // happened to playback, and the log keeps the reason (torrent-tv/meta#73).
  assert.deepEqual(events.filter(event => event.type === "failed").map(event => event.detail.description), [
    VIEWER_FAILURE_MESSAGES.final
  ]);
  assert.ok(logged.some(line => line.includes("source-input-exceeds-memory-capacity")), logged.join(" | "));
});

test("replacement playback clears previously measured presentation service", () => {
  assert.deepEqual(loading([]).testPriorService(), { samples: [], candidate: null });
});
