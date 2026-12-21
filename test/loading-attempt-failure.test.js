import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { waitForMediaReady } from "../public/domain/media-ready.js";
import { describeFailure, VIEWER_FAILURE_MESSAGES, viewerError } from "../public/domain/viewer-failure.js";

// Execute the production lifecycle methods without constructing a browser,
// transport or media player. The source's private fields remain private. The
// methods the listed ones call are found by name and added, so a private method
// the source adds later does not have to be added here.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8");
function method(name) {
  const header = new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);
  if (!header) return null;
  return source.slice(header.index, source.indexOf("\n  }", header.index) + 4);
}

const HARNESS_FIELDS = `
    #playbackEpoch = 0;
    #playbackTasks = new PlaybackTasks();
    #cancelRequested = false;
    #openingFileIndex; #browserBufferLimitSeconds; #hasPlayedOnce;
    #qualityPreparation; #audioPreparation;
    #audioMetadataRefreshSeq = 0;
    #activeFileIndex; #activeSourceKey; #resumeState; #selectedAudioTrackIndex; #rememberedAudio;
    #playingHeight; #sourceVideoWidth; #sourceVideoHeight; #audioTracks; #audioRequired;
    #waitingModel = { reset() {} };
    #refusedProxiesForThisOpen = new Set();
    #session = { abortPendingRequests() {}, fetchActiveTranscodeProgress: async () =>
      ({ state: "failed", error: "source-input-exceeds-memory-capacity" }) };
    #hlsPlayer = { clear() {} };
    #subtitlePlayback = { clear() {}, reset() {} };
    #logEvt(line) { logged.push(line); }
    #progressPollFailing = false;
    #anotherProxyMayServe = true;
    #lastProgressEstimateTraceKey = null;
    #renderTranscodeProgress(progress) { this.#assertTranscodeProgress(progress); }
    start(run) { return this.#runPlaybackTask(async () => { this.#resetSourceState(); await run(); }); }
    waitForFailedOutput() { return this.start(async () => {
      const controller = new AbortController();
      const stop = this.#startTranscodeProgressPoll(error => controller.abort(error));
      const media = Object.assign(new EventTarget(), { readyState: 0, error: null });
      try { await waitForMediaReady(media, { signal: controller.signal }); }
      finally { stop(); }
    }); }
`;
const SOURCE_METHODS = ["#runPlaybackTask", "#beginPlaybackAttempt", "#resetSourceState", "#failWith", "#failPlayback",
  "#isAbortError", "#assertTranscodeProgress", "#startTranscodeProgressPoll"];

function classSource() {
  const declared = new Set(HARNESS_FIELDS.match(/(?<![\w.])#\w+/g));
  const included = new Map();
  const fields = [];
  const queue = [...SOURCE_METHODS];
  while (queue.length > 0) {
    const name = queue.shift();
    if (included.has(name) || declared.has(name)) continue;
    const text = method(name);
    if (text === null) { fields.push(name); declared.add(name); continue; }
    included.set(name, text);
    for (const [, ref] of text.matchAll(/this\.(#\w+)/g)) queue.push(ref);
  }
  return `return class {
    ${HARNESS_FIELDS}
    ${fields.map(name => `${name};`).join("\n")}
    ${[...included.values()].join("\n")}
  }`;
}

function loading(events, logged = []) {
  const create = new Function("PlaybackTasks", "document", "CustomEvent", "LOADING_EVENTS", "PLAYER_EVENTS", "waitForMediaReady", "describeFailure", "lastProxyRefusal", "logged", "waitTrace", classSource());
  return new (create(PlaybackTasks, { dispatchEvent: event => { events.push(event); } },
    CustomEvent, { PLAYBACK_FAILED: "failed" }, {}, waitForMediaReady, describeFailure, () => "", logged, waitTrace))();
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
