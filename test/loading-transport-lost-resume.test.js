import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// Which way the reconnect ladder resumes after a transport is lost while a file
// opens (torrent-tv/meta#247, review of server#71). The proxy can still hold the
// session after the loss and answer transcode progress for it; the opening flow
// that would finish the start (the wait for the first segment, the ready
// signal, the active file) was cancelled by the loss, so only the rebuild can
// finish it. Unlike test/loading-transport-lost.test.js, which fakes the ladder
// at its entry, the production `#autoReconnect` and `#resumePlayback` run here,
// over a fake session, proxy selector, player and clock; the file-switch flow
// they start (`#switchToVideoFile`) is the fake edge.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function methodText(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  return match ? source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4) : null;
}

class HTMLVideoElement { constructor(currentTime) { this.paused = true; this.error = null; this.currentTime = currentTime; } }

// Cut out of the page, whole.
const ROOTS = ["#onTransportLost", "#autoReconnect", "#resumePlayback", "#waitForPrebuffer", "#runPlaybackTask",
  "#beginPlaybackAttempt", "#throwIfCancelled", "#isAbortError"];
const HARNESS = `
    #playbackEpoch = 0;
    #cancelRequested = false;
    #playbackTasks = new PlaybackTasks();
    #isProcessing = false;
    #proxy = env.proxy;
    #transport = { isHttp: false };
    #lastProxyDescriptor = { id: "the page's proxy" };
    #proxySelector = { reconnectTo: async () => env.reconnectedProxy };
    #reconnectCycles = 0;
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
    #hlsPlayer = {
      isActive: () => env.playerActive,
      stopLoad() { env.stopLoads += 1; },
      startLoad() { env.startLoads += 1; },
      resumeLoadAt() {}, clear() {}
    };
    // Whatever else the page asks of its subtitles or its session after a reconnect is answered with nothing.
    #subtitlePlayback = new Proxy({ startSelection: () => ({ state: "none" }), clear() {}, onTransportReconnected() {} },
      { get: (fake, name) => fake[name] ?? (async () => {}) });
    #logEvt(line) { env.logged.push(line); }
    #abandonTransportAcquisition() {}
    #connectEarly() {}
    #failWith(_epoch, error) { env.failures.push(error); }
    #logColdStart() {}
    #assertTranscodeProgress() {}
    async #fetchBufferingStats() { return null; }
    // The ladder's edges: the clock, the network, the connection swap and the
    // overlay's error screen.
    #sleep() { return Promise.resolve(); }
    async #waitForOnline() {}
    #armStabilityTimer() {}
    #adoptProxy(proxy) { this.#proxy = proxy; }
    async #acquireTransport() { this.#transport = { isHttp: false }; return this.#transport; }
    #dispatchConnectionLost() { env.connectionLost += 1; }
    // The file-switch flow that the rebuild replays. It records what it was
    // started with and ends as the page's does when a file starts: the file is
    // the active one and no file is being opened any more.
    async #switchToVideoFile(fileIndex) {
      env.switches.push({
        fileIndex,
        pendingCurrentTime: this.#pendingCurrentTime,
        sessionCurrent: this.#session.current
      });
      this.#activeFileIndex = fileIndex;
      this.#openingFileIndex = null;
    }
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
    get activeFileIndex() { return this.#activeFileIndex; }
    get openingFileIndex() { return this.#openingFileIndex; }
    get isProcessing() { return this.#isProcessing; }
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
  "document", "CustomEvent", "waitTrace", "setTimeout", "Loading", "LOADING_EVENTS", "RECONNECT_SAME_PROXY_ATTEMPTS",
  "RECONNECT_TOTAL_ATTEMPTS", "RECONNECT_CONNECT_TIMEOUT_MS", "RECONNECT_MAX_CYCLES", "console",
  "sameFrameScope", "forecastFirstAdvancingFrame", "observeFirstAdvancingFrame", "coversFrame", CLASS);

const FILES = { files: [{ index: 1, isVideo: true }, { index: 2, isVideo: true }, { index: 3, isVideo: true }] };
// The proxy still holds the session after the loss and answers its progress.
const NOT_READY = { playbackReadiness: { version: 1, ready: false, reason: "forecast-missing", delaySeconds: null } };
const flush = () => new Promise(resolve => setImmediate(resolve));

// `activeFileIndex` is the file playing before the opening (-1 on a cold start);
// `videoSeconds` is the element's position. The player is already active.
function page({ activeFileIndex = -1, videoSeconds = 0 } = {}) {
  const env = {
    logged: [], failures: [], timers: [], switches: [], restated: [],
    startLoads: 0, stopLoads: 0, connectionLost: 0, playerActive: true,
    proxy: { name: "the page's proxy", close() {} },
    reconnectedProxy: { name: "the same proxy, reconnected", close() {} },
    activeFileIndex,
    video: new HTMLVideoElement(videoSeconds),
    session: new Proxy({
      current: FILES,
      abortController: new AbortController(),
      abortPendingRequests() {},
      fetchActiveTranscodeProgress: async () => NOT_READY,
      restateSoundtrack: async (positionSeconds) => { env.restated.push(positionSeconds); return "kept"; }
    }, { get: (fake, name) => fake[name] ?? (async () => {}) })
  };
  // The clock is the test's: the wait's 250 ms gate is a timer the test fires.
  const setTimer = (resolve) => { env.timers.push(resolve); return env.timers.length; };
  const Component = create(env, PlaybackTasks, SeekPosition, HTMLVideoElement, () => {}, () => 0, () => 0, () => {},
    subtitleStartHold, readinessVerdict, observeReadiness, { MEASURED: "measured" }, 60_000, { dispatchEvent() {} },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { current: null, event() {}, finish() {}, open() { return () => {}; }, run(_name, action) { return action(); } },
    setTimer, { MESSAGES: new Proxy({}, { get: (_, key) => String(key) }) }, { SHOW: "show" }, 2, 3, 10_000, 3,
    { debug() {}, warn() {}, error(...args) { env.logged.push(args.map(String).join(" ")); } },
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
  const opening = scene.component.open(3, 754);
  await flush();
  assert.equal(scene.env.timers.length, 1, "the pre-buffer wait is parked at its gate");
  return { ...scene, opening };
}

// A cold start has no playing file; a switch has one, different from the file being opened.
const OPENINGS = [
  ["a cold start", { activeFileIndex: -1 }],
  ["a switch from another file", { activeFileIndex: 1 }]
];

for (const [name, options] of OPENINGS) {
  test(`a transport lost while ${name} opens, the proxy still answering progress, replays the opening's file from its start position`,
    async () => {
      const scene = await openingParkedAtGate(options);
      scene.component.lose();
      scene.fireGate();
      await flush();
      assert.deepEqual(scene.env.switches, [{ fileIndex: 3, pendingCurrentTime: 754, sessionCurrent: FILES }]);
    });

  test(`a transport lost while ${name} opens, the proxy still answering progress, does not resume the player from its buffer`,
    async () => {
      const scene = await openingParkedAtGate(options);
      scene.component.lose();
      scene.fireGate();
      await flush();
      assert.equal(scene.env.startLoads, 0, "the player was left to fetch with nothing to finish the opening");
    });

  test(`a transport lost while ${name} opens, the proxy still answering progress, ends the opening with that file active`,
    async () => {
      const scene = await openingParkedAtGate(options);
      scene.component.lose();
      scene.fireGate();
      await flush();
      assert.equal(scene.component.activeFileIndex, 3);
      assert.equal(scene.component.openingFileIndex, null);
      assert.equal(scene.component.isProcessing, false);
    });
}

test("a transport lost during playback with the session still held resumes the player from its buffer", async () => {
  const scene = page({ activeFileIndex: 2, videoSeconds: 321.5 });
  scene.component.lose();
  await flush();
  assert.equal(scene.env.startLoads, 1);
  assert.deepEqual(scene.env.restated, [321.5]);
  assert.deepEqual(scene.env.switches, []);
  assert.equal(scene.env.connectionLost, 0);
});
