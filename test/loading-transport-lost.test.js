import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// The proxy connection dies while a file is opening (torrent-tv/meta#247, Home
// Assistant 2026-12-22: the page waited more than 5 minutes after the proxy was
// back, with no reconnect and no error). The production methods run here without
// a browser, transport or player, cut out of the page as
// test/prebuffer-supply-line.test.js and test/loading-attempt-failure.test.js do.
// The page's own helpers that these methods call are cut out with them; the
// boundaries (the log, the reconnect ladder, the session, the clock) are fakes.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function methodText(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  return match ? source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4) : null;
}

class HTMLVideoElement { constructor(currentTime) { this.paused = true; this.error = null; this.currentTime = currentTime; } }

// Cut out of the page, whole.
const ROOTS = ["#onTransportLost", "#waitForPrebuffer", "#runPlaybackTask", "#beginPlaybackAttempt", "#throwIfCancelled", "#isAbortError"];
const HARNESS = `
    #playbackEpoch = 0;
    #cancelRequested = false;
    #playbackTasks = new PlaybackTasks();
    #isProcessing = false;
    #proxy = env.proxy;
    #rotation = null;
    #stableTimer = null;
    #resumeState = null;
    #session = env.session;
    #activeFileIndex = env.activeFileIndex;
    #openingFileIndex = null;
    #videoElement = env.video;
    #seekPosition = new SeekPosition();
    #pendingCurrentTime = null;
    #coldStart = null;
    #lastBufferedAhead = 0;
    #lastDownloadStats = null;
    #browserBufferLimitSeconds = null;
    #progressPollFailing = false;
    #anotherProxyMayServe = true;
    #hasPlayedOnce = false;
    #qualityPreparation = null;
    #audioPreparation = null;
    #refusedProxiesForThisOpen = new Set();
    #waitingModel = { update: () => ({ cushionPercent: 0 }), reset() {} };
    #hlsPlayer = { resumeLoadAt() {}, clear() {}, stopLoad() {}, startLoad() {} };
    #subtitlePlayback = { startSelection: () => ({ state: "none" }), clear() {} };
    #logEvt(line) { env.logged.push(line); }
    #autoReconnect(resume) { env.reconnects.push(resume); return Promise.resolve(); }
    #abandonTransportAcquisition() {}
    #connectEarly() {}
    #failWith(_epoch, error) { env.failures.push(error); }
    #logColdStart() {}
    #assertTranscodeProgress() {}
    async #fetchBufferingStats() { return null; }
    // A loading flow as the page runs one: a playback task that holds
    // \`#isProcessing\` and, for a chosen file, waits for the pre-buffer.
    open(fileIndex, startSeconds) {
      return this.#runPlaybackTask(async () => {
        this.#isProcessing = true;
        try {
          this.#openingFileIndex = fileIndex;
          this.#seekPosition.reset(startSeconds);
          await this.#waitForPrebuffer(this.#videoElement, this.#playbackEpoch, fileIndex);
        } finally { this.#isProcessing = false; }
      });
    }
    // A loading flow in which no file has been chosen yet.
    openWithoutFile() { this.#isProcessing = true; }
    // An opening that failed: its file stays recorded while no flow runs.
    failedOpening(fileIndex) { this.#openingFileIndex = fileIndex; }
    lose(proxy = this.#proxy) { this.#onTransportLost(proxy); }`;

const declared = new Set([...HARNESS.matchAll(/^\s*(?:async\s+)?(#\w+)\s*(?:=|;|\()/gm)].map(match => match[1]));
// The page's own helpers that the cut-out methods call are cut out too; a name
// the page does not define as a method is declared as an empty field.
const cut = new Map();
const pending = [...ROOTS];
const fields = new Set();
while (pending.length) {
  const name = pending.pop();
  if (cut.has(name) || (declared.has(name) && !ROOTS.includes(name))) continue;
  const text = methodText(name);
  assert.ok(text, name);
  cut.set(name, text);
  for (const [, reference] of text.matchAll(/this\.(#\w+)/g)) {
    if (cut.has(reference) || declared.has(reference)) continue;
    if (methodText(reference)) pending.push(reference); else fields.add(reference);
  }
}
const CLASS = `return class {${HARNESS}
    ${[...fields].filter(name => !declared.has(name)).map(name => `${name};`).join("\n    ")}
    ${[...cut.values()].join("\n")}
  }`;
const create = new Function("env", "PlaybackTasks", "SeekPosition", "HTMLVideoElement", "reportNow", "bufferedAheadSeconds",
  "bufferedEndSeconds", "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "observeReadiness", "PROXY_EVENTS", "PREBUFFER_NUDGE_AFTER_MS",
  "document", "CustomEvent", "waitTrace", "setTimeout", "Loading", "sameFrameScope", "forecastFirstAdvancingFrame", "observeFirstAdvancingFrame", "coversFrame", CLASS);

const FILES = { files: [{ index: 1, isVideo: true }, { index: 2, isVideo: true }, { index: 3, isVideo: true }] };
const NOT_READY = { playbackReadiness: { version: 1, ready: false, reason: "forecast-missing", delaySeconds: null } };
const flush = () => new Promise(resolve => setImmediate(resolve));

// `activeFileIndex` is the file playing before the opening (-1 on a cold start);
// `videoSeconds` is the element's position.
function page({ activeFileIndex = -1, videoSeconds = 0 } = {}) {
  const env = {
    logged: [], reconnects: [], failures: [], timers: [],
    proxy: { name: "the page's proxy" },
    activeFileIndex,
    video: new HTMLVideoElement(videoSeconds),
    session: { current: FILES, abortPendingRequests() {}, fetchActiveTranscodeProgress: async () => NOT_READY }
  };
  // The clock is the test's: the wait's 250 ms gate is a timer the test fires.
  const setTimer = (resolve) => { env.timers.push(resolve); return env.timers.length; };
  const Component = create(env, PlaybackTasks, SeekPosition, HTMLVideoElement, () => {}, () => 0, () => 0, () => {},
    subtitleStartHold, readinessVerdict, observeReadiness, { MEASURED: "measured" }, 60_000, { dispatchEvent() {} },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { current: null, event() {}, finish() {}, open() { return () => {}; }, run(_name, action) { return action(); } },
    setTimer, { MESSAGES: new Proxy({}, { get: (_, key) => String(key) }) },
    sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame);
  const component = new Component();
  return {
    env, component,
    fireGate() { for (const resolve of env.timers.splice(0)) resolve(); }
  };
}

// An opening of file 3 from 754 s, parked at the pre-buffer wait's gate.
async function openingParkedAtGate(options) {
  const scene = page(options);
  let ended = false;
  const opening = scene.component.open(3, 754).then(() => { ended = true; });
  await flush();
  assert.equal(scene.env.timers.length, 1, "the pre-buffer wait is parked at its gate");
  return { ...scene, opening, wasEnded: () => ended };
}

// A cold start has no playing file; a switch has one, different from the file being opened.
const OPENINGS = [
  ["a cold start", { activeFileIndex: -1 }],
  ["a switch from another file", { activeFileIndex: 1 }]
];

test("a transport lost while the pre-buffer wait runs ends that wait", async () => {
  const scene = await openingParkedAtGate({ activeFileIndex: -1 });
  scene.component.lose();
  scene.fireGate();
  await flush();
  assert.equal(scene.wasEnded(), true, "the wait went on after the transport was lost");
});

for (const [name, options] of OPENINGS) {
  test(`a transport lost while ${name} opens starts one reconnect with the opening's file, start position and source`,
    async () => {
      const scene = await openingParkedAtGate(options);
      scene.component.lose();
      scene.fireGate();
      await flush();
      assert.equal(scene.env.reconnects.length, 1);
      const [resume] = scene.env.reconnects;
      assert.equal(resume.fileIndex, 3);
      assert.equal(resume.positionSeconds, 754);
      assert.equal(resume.sessionCurrent, scene.env.session.current);
    });
}

test("a transport lost while a file opens is logged with the file and the start position", async () => {
  const scene = await openingParkedAtGate({ activeFileIndex: -1 });
  scene.component.lose();
  scene.fireGate();
  await flush();
  assert.ok(scene.env.logged.includes("transport lost during loading — reconnecting (file 3, from 754s)"),
    scene.env.logged.join(" | "));
});

test("the loss of a connection the page no longer uses starts no reconnect while a file opens", async () => {
  const scene = await openingParkedAtGate({ activeFileIndex: -1 });
  scene.component.lose({ name: "an earlier proxy" });
  scene.fireGate();
  await flush();
  assert.deepEqual(scene.env.reconnects, []);
  assert.equal(scene.wasEnded(), false, "the opening went on");
});

test("a transport lost in a loading flow with no file chosen starts no reconnect", async () => {
  const scene = page({ activeFileIndex: -1 });
  scene.component.openWithoutFile();
  scene.component.lose();
  await flush();
  assert.deepEqual(scene.env.reconnects, []);
});

test("a transport lost during playback starts one reconnect from the playing file and position", async () => {
  const scene = page({ activeFileIndex: 2, videoSeconds: 321.5 });
  scene.component.lose();
  await flush();
  assert.equal(scene.env.reconnects.length, 1);
  const [resume] = scene.env.reconnects;
  assert.equal(resume.fileIndex, 2);
  assert.equal(resume.positionSeconds, 321.5);
  assert.equal(resume.sessionCurrent, scene.env.session.current);
  assert.ok(!scene.env.logged.some(line => line.includes("during loading")), scene.env.logged.join(" | "));
});

test("a transport lost after an opening failed is not resumed as that opening", async () => {
  const cold = page({ activeFileIndex: -1 });
  cold.component.failedOpening(3);
  cold.component.lose();
  await flush();
  assert.deepEqual(cold.env.reconnects, []);
  const playing = page({ activeFileIndex: 2, videoSeconds: 321.5 });
  playing.component.failedOpening(3);
  playing.component.lose();
  await flush();
  assert.equal(playing.env.reconnects.length, 1);
  assert.equal(playing.env.reconnects[0].fileIndex, 2);
  assert.equal(playing.env.reconnects[0].positionSeconds, 321.5);
  assert.ok(!playing.env.logged.some(line => line.includes("during loading")), playing.env.logged.join(" | "));
});
