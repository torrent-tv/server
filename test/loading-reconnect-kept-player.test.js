import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { bufferedAheadSeconds, bufferedEndSeconds } from "../public/domain/buffer-metrics.js";
import { stopNetReporter } from "../public/domain/net-report.js";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import {
  buildUrlSearch, decideHistoryWrite, isAdvanceToNext, playbackStateToRecord, positionToRecord, readUrlState,
  resumePositionFor
} from "../public/domain/url-state.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// A reconnect that keeps the player (torrent-tv/meta#247, item 11, step 1). The add-on restart of AC-36 run 1: the
// transport was lost at 9 s, the kept player played on from its buffer to 43 s while two attempts to reach the same
// proxy failed, and the rebuild at attempt 3 started the film again from 9 s, because it read the position from copies
// taken at the loss (the resume snapshot and the address bar, which stopped following the playhead during the
// reconnect) instead of the element that owns it. The production `#onTransportLost`, `#autoReconnect`,
// `#resumePlayback`, `#playWithProxyTranscode` and `#reflectStateInUrl` run here over the production `TorrentSession`
// and `ProxyTransport`, with a fake proxy process at the connection, a fake element, player, clock, `location` and
// `history`. The file-switch flow the rebuild replays (`#switchToVideoFile`) is the fake edge: it clears the player and
// releases the sessions as the page's does, then runs the production `#playWithProxyTranscode`. No browser, network or
// torrent is involved.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function methodText(name) {
  const method = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  if (method) return source.slice(method.index, source.indexOf("\n  }\n", method.index) + 4);
  const field = new RegExp(`^  ${name} = \\(\\) => \\{`, "m").exec(source);
  return field ? source.slice(field.index, source.indexOf("\n  };\n", field.index) + 5) : null;
}

/** A media element: where it stands, whether it holds media, and what it has buffered (`[start, end]` pairs). */
class HTMLVideoElement {
  constructor({ currentTime, readyState = 4, ranges = [] }) {
    this.paused = false;
    this.error = null;
    this.currentTime = currentTime;
    this.readyState = readyState;
    this.ranges = ranges;
  }
  get buffered() {
    const ranges = this.ranges;
    return { length: ranges.length, start: index => ranges[index][0], end: index => ranges[index][1] };
  }
}

// Cut out of the page, whole.
const ROOTS = ["#onTransportLost", "#autoReconnect", "#resumePlayback", "#playWithProxyTranscode", "#reflectStateInUrl",
  "#waitForPrebuffer", "#runPlaybackTask", "#beginPlaybackAttempt", "#throwIfCancelled", "#isAbortError"];
const HARNESS = `
    #playbackEpoch = 0;
    #cancelRequested = false;
    #playbackTasks = new PlaybackTasks();
    #isProcessing = false;
    #proxy = env.connection;
    #transport = env.transport;
    #lastProxyDescriptor = { id: "the page's proxy" };
    #proxySelector = { reconnectTo: async () => env.reconnectTo(), chooseBestProxy: async () => env.acquire() };
    #transportAcquisition = null;
    #restrictProxiesTo = null;
    #reconnectCycles = 0;
    #rotation = null;
    #stableTimer = null;
    #resumeState = null;
    #session = env.session;
    #activeFileIndex = 2;
    #openingFileIndex = null;
    #videoElement = env.video;
    #seekPosition = new SeekPosition();
    #pendingCurrentTime = null;
    #selectedAudioTrackIndex = 1;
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
      stopLoad() {},
      startLoad() { env.startLoads += 1; },
      resumeLoadAt() {},
      clear() { env.clears += 1; env.playerActive = false; },
      play: async (_video, url) => { env.plays.push(url); env.playerActive = true; },
      getBufferedRanges: (video) => {
        const ranges = video.ranges.map(([start, end]) => ({ start, end }));
        return { media: ranges, video: ranges, audio: ranges, timestampOffsets: {} };
      },
      requestStreams: () => null
    };
    // Whatever else the page asks of its subtitles after a reconnect is answered with nothing.
    #subtitlePlayback = new Proxy({ startSelection: () => ({ state: "none" }), clear() {},
      onTransportReconnected() { env.subtitleReconnects += 1; } }, { get: (fake, name) => fake[name] ?? (async () => {}) });
    setStatus() {}
    #abandonTransportAcquisition() {}
    #connectEarly() {}
    #failWith(_epoch, error) { env.failures.push(error); }
    #logColdStart() {}
    #assertTranscodeProgress() {}
    async #fetchBufferingStats() { return null; }
    // The ladder's edges: the clock, the network and the overlay's error screen.
    #sleep() { return Promise.resolve(); }
    async #waitForOnline() {}
    #armStabilityTimer() {}
    #dispatchConnectionLost() { env.connectionLost += 1; }
    // The connection swap: the same transport object takes a new connection in place when it has one, a new
    // transport is made otherwise, as the page's own adoption does.
    #adoptProxy(proxy) {
      this.#proxy = proxy;
      if (this.#transport && !this.#transport.isHttp) this.#transport.replaceWebRtcProxy(proxy);
      else this.#transport = ProxyTransport.fromWebRtc(proxy);
      return this.#transport;
    }
    // The page's own acquisition (\`#acquireTransport\`, \`#connectTransport\`) runs; the pool picks the proxy the test
    // makes reachable, and the local-network permission walk is the browser's.
    #currentInfoHash() { return "abc"; }
    async #ensureLocalNetworkPermission() {}
    // The address bar's view of the source and the playlist.
    #currentMagnetUri() { return this.#session.current?.sourceValue ?? ""; }
    #videoFileIndexes() { return [1, 2, 3]; }
    // The start's own waits and the player's callbacks, past what a rebuild's start position decides.
    async #waitForStart() {}
    #onProxyOutcome() {}
    #visiblePictureNow() { return null; }
    #showWaitProgress() {}
    #onHlsLevelSwitched() {}
    #onMediaRebuild() {}
    #onPlayerUnrecoverable() {}
    #reportFragmentFar() {}
    async #moveToAnotherProxy() { throw new Error("no other proxy in this test"); }
    #armRetryableStall() { return new Error("no stall in this test"); }
    async #playVideoFile() { throw new Error("no second opening in this test"); }
    // The file-switch flow that the rebuild replays: it records what it was started with, clears the player and
    // releases the sessions as the page's does, starts the file through the production start and ends as the page's
    // does when a file starts.
    async #switchToVideoFile(fileIndex) {
      env.switches.push({ fileIndex, pendingCurrentTime: this.#pendingCurrentTime });
      env.addressAtSwitch = readUrlState(location.search).currentTime;
      env.requestsAtSwitch = env.reachable.requests.length;
      env.transportsAtSwitch.push(this.#transport);
      this.#isProcessing = true;
      try {
        this.#hlsPlayer.clear();
        this.#session.releaseActiveTranscodeSessions({ reason: "switch-file" });
        env.duringSwitch?.();
        if (env.switchFailures > 0) {
          env.switchFailures -= 1;
          throw new Error("the rebuild could not start the file");
        }
        await this.#playWithProxyTranscode(fileIndex, { transcodeAudio: true });
        this.#activeFileIndex = fileIndex;
        this.#openingFileIndex = null;
      } finally { this.#isProcessing = false; }
    }
    // A loading flow as the page runs one: a playback task that holds \`#isProcessing\` and, for a chosen file, waits
    // for the pre-buffer.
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
    // What the element's \`timeupdate\` listener runs once its one-second throttle lets it through.
    timeupdate() { this.#reflectStateInUrl(); }
    // The viewer's Cancel: the attempt is superseded and its requests aborted.
    cancel() {
      this.#cancelRequested = true;
      this.#playbackEpoch += 1;
      this.#session.abortPendingRequests();
    }
    get transport() { return this.#transport; }
    get activeFileIndex() { return this.#activeFileIndex; }
    lose() {
      const lost = this.#proxy;
      lost.isOpen = false;
      this.#onTransportLost(lost);
    }`;

const declared = new Set([...HARNESS.matchAll(/^\s*(?:async\s+)?(#\w+)\s*(?:=|;|\()/gm)].map(match => match[1]));
// The page's own helpers that the cut-out methods call are cut out too; a name the page does not define as a method
// is declared as an empty field.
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

// The page's module scope as the cut-out methods see it: its imports and constants, with fakes for the browser.
function moduleScope(env) {
  return {
    env, PlaybackTasks, SeekPosition, ProxyTransport, HTMLVideoElement, bufferedAheadSeconds, bufferedEndSeconds,
    sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame,
    subtitleStartHold, readinessVerdict, observeReadiness, readUrlState, playbackStateToRecord, decideHistoryWrite, isAdvanceToNext,
    buildUrlSearch, resumePositionFor, positionToRecord,
    reportNow: () => {},
    pauseWithoutIntent: () => {},
    PROXY_EVENTS: { MEASURED: "measured" },
    PREBUFFER_NUDGE_AFTER_MS: 60_000,
    document: { dispatchEvent(event) { env.events.push(event.type); return true; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    waitTrace: { current: null, event() {}, finish() {}, open() { return () => {}; }, run(_name, action) { return action(); },
      contextForOperation: () => null },
    window: {},
    measureLink: async () => null,
    // The clock is the test's: the pre-buffer wait's 250 ms gate is a timer the test fires.
    setTimeout: (resolve) => { env.timers.push(resolve); return env.timers.length; },
    clearTimeout: () => {},
    Loading: { MESSAGES: new Proxy({}, { get: (_, key) => String(key) }) },
    LOADING_EVENTS: { SHOW: "loading:show", PLAYBACK_READY: "loading:ready", PLAYBACK_FAILED: "loading:failed" },
    RECONNECT_SAME_PROXY_ATTEMPTS: 2,
    RECONNECT_TOTAL_ATTEMPTS: 3,
    RECONNECT_CONNECT_TIMEOUT_MS: 10_000,
    RECONNECT_MAX_CYCLES: 3,
    RECONNECT_BACKOFF_MS: 2_000,
    URL_POSITION_INTERVAL_MS: 1_000,
    console,
    location: env.location,
    history: env.history,
    timed: (_label, action) => action(),
    createWebRtcHlsLoader: () => ({}),
    onProxyOutcome: () => () => {},
    viewerError: (message) => new Error(message)
  };
}

// The session and the net reporter it starts read these browser globals.
const previousGlobals = { document: globalThis.document, HTMLMediaElement: globalThis.HTMLMediaElement };
globalThis.document = { querySelector: () => null, dispatchEvent: () => true };
globalThis.HTMLMediaElement = class {};
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

const MAGNET = "magnet:?xt=urn:btih:abc";
const SOURCE_KEY = "torrent:abc";
const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: MAGNET,
  files: [{ index: 1, isVideo: true }, { index: 2, isVideo: true }, { index: 3, isVideo: true }] };
// The id of the output on screen. A proxy derives it from the output's key, so a restarted proxy that makes the same
// output gives the same id (AC-36 run 1: `e79bbd3a` before and after the restart).
const PLAYER_SESSION = "e79bbd3ac3a5bcba";
// The id of another output: another proxy, version or encoder choice.
const OTHER_SESSION = "0f7e6d5c4b3a2918";
const PLAYLIST = "#EXTM3U\n#EXTINF:4,\nsegment.m4s";
const NOT_READY = { playbackReadiness: { version: 1, ready: false, reason: "forecast-missing", delaySeconds: null } };
// A backstop for a regression that never ends the ladder; no test waits for it.
const BOUND = { timeout: 10_000 };

function answered(status, body) {
  return {
    ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: async () => { if (body === undefined) throw new SyntaxError("no JSON body"); return body; },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body ?? ""))
  };
}

const abortError = () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" });

/**
 * A proxy process. It answers a session start with `sessionId`, refuses the first `refuseStarts` starts, and holds a
 * start until it is aborted when `holdStarts` is set. `answerLater` ("start" or "warm") holds that request whatever its
 * signal says until `answer()` is called: an answer already on its way when the viewer cancels. `failWarms` answers the
 * soundtrack restatement 500. It records every request, each start's body and each release.
 */
function proxyProcess(name, { sessionId = PLAYER_SESSION, refuseStarts = 0, holdStarts = false, answerLater = null,
  failWarms = false } = {}) {
  const running = { name, sessionId, refuseStarts, holdStarts, answerLater, failWarms, requests: [], starts: [], releases: [],
    warms: [], held: 0, waiting: [] };
  running.later = () => new Promise(resolve => { running.waiting.push(resolve); });
  running.answer = () => { for (const resolve of running.waiting.splice(0)) resolve(); };
  return running;
}

function connectionTo(running, label) {
  const connection = {
    signalSessionId: label, proxyId: running.name, isOpen: true,
    close() { connection.isOpen = false; },
    retire() { connection.isOpen = false; },
    identifyViewer() {},
    async fetch(path, options = {}) {
      const method = options.method ?? "GET";
      running.requests.push(`${method} ${path}`);
      if (method === "POST" && path === "/api/sources") return answered(200, { sourceKey: SOURCE_KEY, playbackMapVersion: 1 });
      if (method === "POST" && path === "/api/transcode-sessions") {
        running.starts.push({ ...JSON.parse(options.body), releasesBefore: running.releases.length });
        if (running.refuseStarts > 0) {
          running.refuseStarts -= 1;
          return answered(500, { error: "the encoder could not start", retryable: false });
        }
        if (running.holdStarts) {
          running.held += 1;
          return new Promise((_, reject) => {
            const signal = options.signal;
            if (signal?.aborted) reject(abortError());
            signal?.addEventListener("abort", () => reject(abortError()), { once: true });
          });
        }
        if (running.answerLater === "start") await running.later();
        const id = running.sessionId;
        return answered(200, { sessionId: id, playlistPath: `/transcode/${id}/index.m3u8` });
      }
      const release = /^\/api\/transcode-sessions\/([^/]+)\/release$/.exec(path);
      if (release) {
        running.releases.push({ sessionId: release[1], reason: JSON.parse(options.body).reason });
        return answered(200, {});
      }
      const warm = /^\/transcode\/([^/]+)\/a\/(\d+)\/warm\?position=([\d.]+)/.exec(path);
      if (warm) {
        running.warms.push({ sessionId: warm[1], trackIndex: Number(warm[2]), position: Number(warm[3]) });
        if (running.answerLater === "warm") await running.later();
        return answered(running.failWarms ? 500 : 204, running.failWarms ? { error: "the soundtrack is not known" } : undefined);
      }
      if (path.includes(".m3u8")) return answered(200, PLAYLIST);
      return answered(200, {});
    }
  };
  return connection;
}

const flush = () => new Promise(resolve => setImmediate(resolve));
async function settle() {
  for (let round = 0; round < 50; round += 1) await flush();
}

/**
 * The viewer plays file 2 at `seconds` over a first connection to the proxy, the player holding `ranges`; the session
 * on screen is `PLAYER_SESSION`, made through the production start, and the viewer has sought twice (generation 2).
 * `env.reachable` is the process that connections made from then on reach. `env.attempts` lists, per same-proxy
 * attempt, what happens while it runs: a function that may move the element and then decides the attempt (a
 * connection or a rejection).
 */
async function playing(t, { seconds = 9, ranges = [[0, 132]], reachable = proxyProcess("restarted"),
  playerSession = PLAYER_SESSION } = {}) {
  for (const level of ["log", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  const logged = [];
  t.mock.method(console, "debug", (...parts) => { logged.push(parts.map(String).join(" ")); });
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);

  const location = { origin: "https://page.invalid", pathname: "/", search: buildUrlSearch({ magnet: MAGNET, fileIndex: 2, currentTime: seconds }) };
  const write = (url) => { location.search = new URL(url).search; };
  const before = proxyProcess("before", { sessionId: playerSession });
  const connection = connectionTo(before, "s0");
  const transport = ProxyTransport.fromWebRtc(connection);
  const session = new TorrentSession(() => {});
  session.current = TORRENT;
  await session.tryCreateTranscodeSession(transport, SOURCE_KEY, 2, null, false, { transcodeAudio: true, audioTrackIndex: 1 });
  await session.reportSeek(seconds);
  await session.reportSeek(seconds);
  const env = {
    logged, events: [], failures: [], timers: [], switches: [], plays: [],
    startLoads: 0, subtitleReconnects: 0, clears: 0, transportsAtSwitch: [], switchFailures: 0, probeFailures: 0, connectionLost: 0, playerActive: true,
    progress: null, addressAtSwitch: null, requestsAtSwitch: null, duringSwitch: null,
    video: new HTMLVideoElement({ currentTime: seconds, ranges }),
    location, history: { pushState: (_state, _title, url) => write(url), replaceState: (_state, _title, url) => write(url) },
    session, connection, transport, before, reachable, connections: 0, attempts: [],
    acquire: () => connectionTo(env.reachable, `s${++env.connections}`),
    reconnectTo: () => {
      const attempt = env.attempts.shift();
      return attempt ? attempt() : env.acquire();
    }
  };
  // The proxy's answer to the progress poll of the session on screen: null when it no longer holds it.
  // `probeFailures` probes fail first, as a request over a connection that is open but does not answer.
  session.fetchActiveTranscodeProgress = async () => {
    if (env.probeFailures > 0) {
      env.probeFailures -= 1;
      throw new Error("the progress request failed");
    }
    return env.progress;
  };
  const Component = new Function(...Object.keys(moduleScope(env)), CLASS)(...Object.values(moduleScope(env)));
  const component = new Component();
  return { env, component };
}

const lines = (env, pattern) => env.logged.filter(line => pattern.test(line));
const address = (env) => readUrlState(env.location.search).currentTime;
const starts = (env) => env.reachable.starts.map(({ startPositionSeconds, generation }) => ({ startPositionSeconds, generation }));
const overlays = (env) => env.events.filter(type => type === "loading:show").length;
const timedOut = () => Promise.reject(new Error("WebRTC connection timed out."));

/**
 * AC-36 run 1: the transport is lost at 9 s; the kept player plays on to 31 s during attempt 1 and to 43 s during
 * attempt 2, both of which time out, the element's `timeupdate` firing each time; attempt 3 rebuilds on the proxy,
 * which gives another output, so the rebuild runs after any step that keeps the player.
 */
async function restartedProxyRebuild(t, { tornDown = false } = {}) {
  const scene = await playing(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
  const { env, component } = scene;
  const advance = (seconds) => () => {
    if (tornDown) Object.assign(env.video, { currentTime: 0, readyState: 0, ranges: [] });
    else env.video.currentTime = seconds;
    component.timeupdate();
    return timedOut();
  };
  env.attempts.push(advance(31), advance(43));
  component.lose();
  await settle();
  assert.equal(env.switches.length, 1, "the ladder rebuilt the player once");
  return scene;
}

// --- AC-39: the rebuild starts from the live playhead -------------------------------------------------------------

test("a rebuild after a transport lost at 9 s, the kept player at 43 s, starts the session at 43 s",
  BOUND, async t => {
    const { env } = await restartedProxyRebuild(t);
    assert.equal(env.reachable.starts.at(-1).startPositionSeconds, 43);
  });

test("a rebuild after a transport lost at 9 s, the kept player at 43 s, logs its start from 43 s by field and address",
  BOUND, async t => {
    const { env } = await restartedProxyRebuild(t);
    assert.deepEqual(lines(env, /starting from /).map(line => line.slice(line.indexOf("starting from"))),
      ["starting from 43s (field=43 url=43)"]);
  });

test("a rebuild after a transport lost at 9 s, the kept player at 43 s, logs the live playhead beside the position captured at the loss",
  BOUND, async t => {
    const { env } = await restartedProxyRebuild(t);
    assert.equal(lines(env, /rebuild resumes at 43\.0s \(captured 9\.0s at the loss, element live\)/).length, 1,
      lines(env, /rebuild resumes|starting from/).join("\n"));
  });

test("a rebuild after a transport lost at 9 s, the element since torn down, starts the session at the 9 s captured at the loss",
  BOUND, async t => {
    const { env } = await restartedProxyRebuild(t, { tornDown: true });
    assert.equal(env.reachable.starts.at(-1).startPositionSeconds, 9);
  });

test("a rebuild after a transport lost at 9 s, the element since torn down, says the element holds nothing",
  BOUND, async t => {
    const { env } = await restartedProxyRebuild(t, { tornDown: true });
    assert.equal(lines(env, /rebuild resumes at 9\.0s \(captured 9\.0s at the loss, element holds nothing\)/).length, 1,
      lines(env, /rebuild resumes|starting from/).join("\n"));
  });

test("a transport lost while file 3 opens from 754 s, the element still at 120 s of file 2, rebuilds file 3 from 754 s",
  BOUND, async t => {
    const { env, component } = await playing(t, { seconds: 120 });
    env.progress = NOT_READY;
    void component.open(3, 754);
    await flush();
    assert.equal(env.timers.length, 1, "the pre-buffer wait is parked at its gate");
    component.lose();
    for (const resolve of env.timers.splice(0)) resolve();
    await settle();
    assert.deepEqual(env.reachable.starts.map(start => [start.fileIndex, start.startPositionSeconds]), [[3, 754]]);
  });

// --- AC-40: the address bar follows the kept player --------------------------------------------------------------

test("during a reconnect that keeps the player, a timeupdate at 43 s writes 43 into the address",
  BOUND, async t => {
  const { env, component } = await playing(t);
  let fail;
  env.attempts.push(() => new Promise((_, reject) => { fail = reject; }));
  component.lose();
  await flush();
  env.video.currentTime = 43;
  component.timeupdate();
  const written = address(env);
  fail(new Error("WebRTC connection timed out."));
  await settle();
  assert.equal(written, 43);
});

test("while a file opens, a timeupdate of the element keeps the address", BOUND, async t => {
  const { env, component } = await playing(t, { seconds: 120 });
  env.progress = NOT_READY;
  void component.open(3, 754);
  await flush();
  env.video.currentTime = 130;
  component.timeupdate();
  assert.deepEqual(readUrlState(env.location.search), readUrlState(buildUrlSearch({ magnet: MAGNET, fileIndex: 2, currentTime: 120 })));
});

test("during the reconnect of a file opening, a timeupdate of the element keeps the address", BOUND, async t => {
  const { env, component } = await playing(t, { seconds: 120 });
  env.progress = NOT_READY;
  void component.open(3, 754);
  await flush();
  let fail;
  env.acquire = () => new Promise((_, reject) => { fail = reject; });
  component.lose();
  for (const resolve of env.timers.splice(0)) resolve();
  await settle();
  assert.equal(typeof fail, "function", "the reconnect of the opening is connecting");
  env.video.currentTime = 130;
  component.timeupdate();
  const kept = readUrlState(env.location.search);
  fail(new Error("the proxy is not reachable"));
  await settle();
  assert.deepEqual(kept, readUrlState(buildUrlSearch({ magnet: MAGNET, fileIndex: 2, currentTime: 120 })));
});

test("during a rebuild, once the file-switch flow started, a timeupdate of the element keeps the address", BOUND, async t => {
  const scene = await playing(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
  const { env, component } = scene;
  env.attempts.push(timedOut, timedOut);
  let duringSwitch = null;
  env.duringSwitch = () => {
    env.video.currentTime = 2;
    component.timeupdate();
    duringSwitch = address(env);
  };
  component.lose();
  await settle();
  assert.equal(env.switches.length, 1, "the ladder rebuilt the player once");
  assert.equal(duringSwitch, env.addressAtSwitch);
});

// --- AC-41..AC-43: a session the proxy lost is recreated under the kept player ----------------------------------

/**
 * Item 11, step 2. The transport is lost at 9 s and the proxy comes back without the session (a restart). The kept
 * player holds 0-132 s and plays on to 43 s while the page reconnects. `reachable` is the proxy the page reaches
 * again; `level2` makes both same-proxy attempts time out, so the page reaches it at attempt 3 by a new connect.
 */
async function sessionGone(t, { reachable = proxyProcess("restarted"), level2 = false, playerSession } = {}) {
  const scene = await playing(t, { reachable, playerSession });
  const { env, component } = scene;
  const advance = (then) => () => {
    env.video.currentTime = 43;
    component.timeupdate();
    return then();
  };
  if (level2) env.attempts.push(advance(timedOut), advance(timedOut));
  else env.attempts.push(advance(() => Promise.resolve(env.acquire())));
  component.lose();
  await settle();
  return scene;
}

test("a session the restarted proxy recreates with the player's id leaves the player uncleared",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.equal(env.clears, 0);
  });

test("a session the restarted proxy recreates with the player's id is not released as a file switch",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.deepEqual(env.reachable.releases.filter(release => release.reason === "switch-file"), []);
  });

test("a session the restarted proxy recreates with the player's id shows no overlay", BOUND, async t => {
  const { env } = await sessionGone(t);
  assert.equal(overlays(env), 0);
});

test("a session the restarted proxy recreates with the player's id resumes the kept player's loading once",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.equal(env.startLoads, 1);
  });

test("a session the restarted proxy recreates is started at the live playhead in the current generation",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.deepEqual(starts(env), [{ startPositionSeconds: 43, generation: 2 }]);
  });

test("a session the restarted proxy recreates with the player's id has its soundtrack restated",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.deepEqual(env.reachable.warms.map(({ sessionId, trackIndex }) => ({ sessionId, trackIndex })),
      [{ sessionId: PLAYER_SESSION, trackIndex: 1 }]);
  });

test("a session the restarted proxy recreates with the player's id is logged as recreated under the kept player",
  BOUND, async t => {
    const { env } = await sessionGone(t);
    assert.equal(lines(env, /recreated under the kept player/).length, 1);
  });

test("a rebuild step reached with the player kept swaps the new connection into the loader's transport object",
  BOUND, async t => {
    const { env, component } = await sessionGone(t, { level2: true });
    assert.equal(component.transport, env.transport, "the transport object the loader holds was replaced");
    assert.equal(env.transport.connection.proxyId, "restarted");
  });

test("a rebuild step reached with the player kept recreates the session under the player instead of rebuilding it",
  BOUND, async t => {
    const { env } = await sessionGone(t, { level2: true });
    assert.deepEqual({ switches: env.switches.length, startLoads: env.startLoads }, { switches: 0, startLoads: 1 });
  });

test("a rebuild step with no kept player rebuilds the player with the overlay", BOUND, async t => {
  const { env, component } = await playing(t);
  env.playerActive = false;
  component.lose();
  await settle();
  assert.deepEqual({ switches: env.switches.map(({ fileIndex }) => fileIndex), overlays: overlays(env) },
    { switches: [2], overlays: 1 });
});

test("a recreated session with another id than the player's is released before the player is rebuilt",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
    assert.ok(env.requestsAtSwitch !== null, "the player was not rebuilt");
    assert.ok(env.reachable.requests.slice(0, env.requestsAtSwitch)
      .includes(`POST /api/transcode-sessions/${OTHER_SESSION}/release`), env.reachable.requests.join("\n"));
  });

test("a recreated session with another id than the player's is logged as differing, with the rebuild from the live playhead",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
    assert.equal(lines(env, /differs.*rebuilding from 43(\.0)?s/).length, 1, lines(env, /reconnect/).join("\n"));
  });

test("a recreated session with another id than the player's is followed by a rebuild from the live playhead with the overlay",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
    assert.deepEqual({ starts: env.reachable.starts.length, switches: env.switches, overlays: overlays(env) },
      { starts: 2, switches: [{ fileIndex: 2, pendingCurrentTime: 43 }], overlays: 1 });
  });

test("a recreate the proxy refuses is followed by a rebuild from the live playhead with the overlay",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { refuseStarts: 1 }) });
    assert.deepEqual(
      { starts: env.reachable.starts.length, switches: env.switches, overlays: overlays(env), failures: env.failures },
      { starts: 2, switches: [{ fileIndex: 2, pendingCurrentTime: 43 }], overlays: 1, failures: [] });
  });

test("a recreate aborted by the viewer's cancel ends the reconnect with no rebuild and no error screen",
  BOUND, async t => {
    const { env, component } = await sessionGone(t, { reachable: proxyProcess("restarted", { holdStarts: true }) });
    assert.equal(env.reachable.held, 1, "a session start is waiting for the proxy");
    component.cancel();
    await settle();
    assert.deepEqual(
      { switches: env.switches.length, abandoned: lines(env, /reconnect abandoned/).length, connectionLost: env.connectionLost,
        failures: env.failures },
      { switches: 0, abandoned: 1, connectionLost: 0, failures: [] });
  });

test("a session recreated with the player's id lets the subtitles subscribe again once", BOUND, async t => {
  const { env } = await sessionGone(t);
  assert.equal(env.subtitleReconnects, 1);
});

test("a session recreated with the player's id whose soundtrack cannot be restated is followed by a rebuild from the live playhead with the overlay",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { failWarms: true }) });
    assert.deepEqual(
      { startLoads: env.startLoads, switches: env.switches, overlays: overlays(env), failures: env.failures },
      { startLoads: 0, switches: [{ fileIndex: 2, pendingCurrentTime: 43 }], overlays: 1, failures: [] });
  });

// The viewer cancels while a request of the recreate is out, and the proxy's answer arrives after the cancel.
for (const [what, request] of [["its session start", "start"], ["its soundtrack restatement", "warm"]]) {
  test(`a recreate cancelled by the viewer while ${what} is out ends the reconnect without resuming the player`,
    BOUND, async t => {
      const { env, component } = await sessionGone(t, { reachable: proxyProcess("restarted", { answerLater: request }) });
      assert.equal(env.reachable.waiting.length, 1, `the ${request} request is waiting for the proxy`);
      component.cancel();
      env.reachable.answer();
      await settle();
      assert.deepEqual(
        { startLoads: env.startLoads, subtitleReconnects: env.subtitleReconnects, switches: env.switches.length,
          abandoned: lines(env, /reconnect abandoned/).length, connectionLost: env.connectionLost, failures: env.failures },
        { startLoads: 0, subtitleReconnects: 0, switches: 0, abandoned: 1, connectionLost: 0, failures: [] });
    });
}

test("a recreate cancelled by the viewer while its session start is out restates no soundtrack after the start answers",
  BOUND, async t => {
    const { env, component } = await sessionGone(t, { reachable: proxyProcess("restarted", { answerLater: "start" }) });
    assert.equal(env.reachable.waiting.length, 1, "the session start is waiting for the proxy");
    component.cancel();
    env.reachable.answer();
    await settle();
    assert.deepEqual(env.reachable.warms, []);
  });

// --- AC-48: the rebuild step after a failed same-proxy attempt --------------------------------------------------

test("a same-proxy attempt that adopted an open connection and failed its probe is followed by a new connection at the rebuild step",
  BOUND, async t => {
    const { env, component } = await playing(t);
    env.probeFailures = 1;
    const adopted = connectionTo(env.reachable, "attempt-1");
    env.attempts.push(() => Promise.resolve(adopted), timedOut);
    component.lose();
    await settle();
    assert.notEqual(component.transport.connection, adopted, "the rebuild step reused the connection of the failed attempt");
  });

test("a rebuild that cleared the player and failed is followed by a rebuild over a new transport",
  BOUND, async t => {
    // Attempt 1 reaches the restarted proxy, which makes another output, so the player is rebuilt; that rebuild clears
    // the player and fails.
    const { env, component } = await playing(t, { reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
    env.switchFailures = 1;
    env.attempts.push(() => Promise.resolve(env.acquire()));
    component.lose();
    await settle();
    assert.equal(env.switches.length, 2, "the failed rebuild was followed by another");
    assert.notEqual(env.transportsAtSwitch[1], env.transport, "the second rebuild ran over the cleared player's transport object");
  });

// --- AC-49: a proxy-supplied session id is escaped for a log line -----------------------------------------------

const FORGED = "e79b\n[evt] forged";

test("a session recreated under the kept player with an id holding a line break is logged on one line",
  BOUND, async t => {
    const { env } = await sessionGone(t, { playerSession: FORGED, reachable: proxyProcess("restarted", { sessionId: FORGED }) });
    const recreated = lines(env, /recreated under the kept player/);
    assert.equal(recreated.length, 1, "the session was recreated under the kept player");
    assert.doesNotMatch(recreated[0], /[\r\n]/);
  });

test("a recreated session whose other id holds a line break is logged as differing on one line",
  BOUND, async t => {
    const { env } = await sessionGone(t, { reachable: proxyProcess("restarted", { sessionId: FORGED }) });
    const differs = lines(env, /differs from the player/);
    assert.equal(differs.length, 1, "the other id was logged as differing");
    assert.doesNotMatch(differs[0], /[\r\n]/);
  });

test("a recreated session with another id, the player's id holding a line break, is logged as differing on one line",
  BOUND, async t => {
    const { env } = await sessionGone(t, { playerSession: FORGED, reachable: proxyProcess("restarted", { sessionId: OTHER_SESSION }) });
    const differs = lines(env, /differs from the player/);
    assert.equal(differs.length, 1, "the other id was logged as differing");
    assert.doesNotMatch(differs[0], /[\r\n]/);
  });

test("a session recreated with an id holding a line break, whose soundtrack cannot be restated, is logged on one line",
  BOUND, async t => {
    const { env } = await sessionGone(t,
      { playerSession: FORGED, reachable: proxyProcess("restarted", { sessionId: FORGED, failWarms: true }) });
    const failed = lines(env, /soundtrack could not be restated/);
    assert.equal(failed.length, 1, "the failed restatement was logged");
    assert.doesNotMatch(failed[0], /[\r\n]/);
  });
