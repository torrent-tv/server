import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// A rebuild on a new connection registers the source again (torrent-tv/meta#247, AC-9). The proxy keeps its registered
// sources in process memory only: a restarted proxy, or another proxy of the pool, answers 404 "Source key was not
// found." to a plan request for a key it was never given. The production `#onTransportLost`, `#autoReconnect`,
// `#resumePlayback` and `#onRetryPlayback` run here over the production `TorrentSession` and `ProxyTransport`, with a
// fake proxy process at the connection, a fake pool, a fake clock and a fake file-switch flow (`#switchToVideoFile`
// asks the session for the source registration and the plan, as the page's does, and ends with the file active). Like
// test/loading-transport-lost-resume.test.js, no browser, network or torrent is involved.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function methodText(name) {
  const method = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  if (method) return source.slice(method.index, source.indexOf("\n  }\n", method.index) + 4);
  const field = new RegExp(`^  ${name} = \\(\\) => \\{`, "m").exec(source);
  return field ? source.slice(field.index, source.indexOf("\n  };\n", field.index) + 5) : null;
}

class HTMLVideoElement { constructor(currentTime) { this.paused = true; this.error = null; this.currentTime = currentTime; } }

// Cut out of the page, whole.
const ROOTS = ["#onTransportLost", "#autoReconnect", "#resumePlayback", "#onRetryPlayback", "#waitForPrebuffer",
  "#runPlaybackTask", "#beginPlaybackAttempt", "#throwIfCancelled", "#isAbortError"];
const HARNESS = `
    #playbackEpoch = 0;
    #cancelRequested = false;
    #playbackTasks = new PlaybackTasks();
    #isProcessing = false;
    #proxy = null;
    #transport = null;
    #lastProxyDescriptor = { id: "the page's proxy" };
    #proxySelector = { reconnectTo: async () => env.reconnectTo() };
    #reconnectCycles = 0;
    #rotation = null;
    #stableTimer = null;
    #resumeState = null;
    #session = env.session;
    #activeFileIndex = -1;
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
      isActive: () => true,
      stopLoad() {}, startLoad() {}, resumeLoadAt() {}, clear() {}
    };
    // Whatever else the page asks of its subtitles after a reconnect is answered with nothing.
    #subtitlePlayback = new Proxy({ startSelection: () => ({ state: "none" }), clear() {}, onTransportReconnected() {} },
      { get: (fake, name) => fake[name] ?? (async () => {}) });
    #logEvt() {}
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
    // The page's own acquisition keeps a transport whose connection is open and connects otherwise.
    async #acquireTransport() {
      if (this.#transport && (!this.#proxy || this.#proxy.isOpen)) return this.#transport;
      return this.#adoptProxy(env.acquire());
    }
    // The file-switch flow that the rebuild replays: it gets the transport, registers the source and asks for the
    // plan, in that order, and ends as the page's does when a file starts.
    async #switchToVideoFile(fileIndex) {
      env.switches.push({ fileIndex, pendingCurrentTime: this.#pendingCurrentTime });
      const transport = await this.#acquireTransport();
      await this.#session.registerSourceOnProxy(transport);
      await this.#session.prepareProxyPlaybackPlan(fileIndex, transport, { positionSeconds: this.#pendingCurrentTime ?? 0 });
      this.#activeFileIndex = fileIndex;
      this.#openingFileIndex = null;
    }
    connectTo(proxy) { this.#adoptProxy(proxy); }
    play(fileIndex, seconds) {
      this.#videoElement.currentTime = seconds;
      return this.#switchToVideoFile(fileIndex);
    }
    // A loading flow as the page runs one: the file is registered and planned, then the pre-buffer wait begins.
    open(fileIndex, startSeconds) {
      return this.#runPlaybackTask(async () => {
        this.#isProcessing = true;
        try {
          this.#openingFileIndex = fileIndex;
          this.#seekPosition.reset(startSeconds);
          await this.#session.prepareProxyPlaybackPlan(fileIndex, this.#transport, {});
          await this.#waitForPrebuffer(this.#videoElement, this.#playbackEpoch, fileIndex);
        } finally { this.#isProcessing = false; }
      });
    }
    get activeFileIndex() { return this.#activeFileIndex; }
    get openingFileIndex() { return this.#openingFileIndex; }
    lose() {
      const lost = this.#proxy;
      lost.isOpen = false;
      this.#onTransportLost(lost);
    }
    retry() { this.#onRetryPlayback(); }`;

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
const create = new Function("env", "PlaybackTasks", "SeekPosition", "ProxyTransport", "HTMLVideoElement", "reportNow",
  "bufferedAheadSeconds", "bufferedEndSeconds", "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "observeReadiness", "PROXY_EVENTS",
  "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "waitTrace", "setTimeout", "Loading", "LOADING_EVENTS",
  "RECONNECT_SAME_PROXY_ATTEMPTS", "RECONNECT_TOTAL_ATTEMPTS", "RECONNECT_CONNECT_TIMEOUT_MS", "RECONNECT_MAX_CYCLES",
  "RECONNECT_BACKOFF_MS", "console", "sameFrameScope", "forecastFirstAdvancingFrame", "observeFirstAdvancingFrame", "coversFrame", CLASS);

const SOURCE_KEY = "torrent:abc";
const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
  files: [{ index: 1, isVideo: true }, { index: 2, isVideo: true }, { index: 3, isVideo: true }] };
// The proxy answers the opening's progress until it is restarted.
const NOT_READY = { playbackReadiness: { version: 1, ready: false, reason: "forecast-missing", delaySeconds: null } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const answered = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/** A proxy process: the sources it was given live in its memory only, and it records every request it got. */
function proxyProcess(name) {
  return { name, registered: new Set(), requests: [], notFound: 0 };
}

/** One connection to a proxy process, with the proxy's answers to the two requests of a start. */
function connectionTo(running, signalSessionId) {
  const connection = {
    signalSessionId, proxyId: running.name, isOpen: true,
    close() { connection.isOpen = false; },
    retire() { connection.isOpen = false; },
    identifyViewer() {},
    async fetch(path, options = {}) {
      const method = options.method ?? "GET";
      running.requests.push(`${method} ${path}`);
      if (method === "POST" && path === "/api/sources") {
        running.registered.add(SOURCE_KEY);
        return answered(200, { sourceKey: SOURCE_KEY, playbackMapVersion: 1 });
      }
      if (method === "POST" && path === "/api/playback-plan") {
        if (!running.registered.has(JSON.parse(options.body).sourceKey)) {
          running.notFound += 1;
          return answered(404, { error: "Source key was not found." });
        }
        return answered(200, { mode: "hls" });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    }
  };
  return connection;
}

/**
 * The page with a viewer on the first proxy process. `bringUp` starts the process that connections made from then on
 * reach: the same proxy restarted, or another proxy of the pool. `down` makes every connection attempt fail.
 */
function page(t) {
  t.mock.method(console, "debug", () => {});
  const env = {
    failures: [], timers: [], switches: [], connectionLost: 0, progress: null, down: false, sameProxyDown: false,
    video: new HTMLVideoElement(0),
    session: new TorrentSession(() => {}),
    reachable: proxyProcess("first"), connections: 0
  };
  env.session.current = TORRENT;
  // The proxy's answer to the progress poll of the session the page holds.
  env.session.fetchActiveTranscodeProgress = async () => env.progress;
  const connect = () => connectionTo(env.reachable, `s${++env.connections}`);
  const unreachable = () => Promise.reject(new Error("the proxy is not reachable"));
  env.reconnectTo = () => (env.down || env.sameProxyDown ? unreachable() : Promise.resolve(connect()));
  env.acquire = () => { if (env.down) throw new Error("the proxy is not reachable"); return connect(); };
  const setTimer = (resolve) => { env.timers.push(resolve); return env.timers.length; };
  const Component = create(env, PlaybackTasks, SeekPosition, ProxyTransport, HTMLVideoElement, () => {}, () => 0, () => 0,
    () => {}, subtitleStartHold, readinessVerdict, observeReadiness, { MEASURED: "measured" }, 60_000, { dispatchEvent() {} },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { current: null, event() {}, finish() {}, open() { return () => {}; }, run(_name, action) { return action(); } },
    setTimer, { MESSAGES: new Proxy({}, { get: (_, key) => String(key) }) }, { SHOW: "show" }, 2, 3, 10_000, 3, 1,
    { debug() {}, warn() {}, error() {} }, sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame);
  const component = new Component();
  const first = env.reachable;
  component.connectTo(connect());
  return {
    env, component, first,
    bringUp(name) { env.reachable = proxyProcess(name); env.progress = null; return env.reachable; },
    fireGate() { for (const resolve of env.timers.splice(0)) resolve(); }
  };
}

/** The viewer is playing file 2 at 321.5 s over the first connection. */
async function playing(t) {
  const scene = page(t);
  await scene.component.play(2, 321.5);
  assert.deepEqual(scene.first.requests, ["POST /api/sources", "POST /api/playback-plan"], "the first connection was registered on and planned");
  scene.env.switches.length = 0;
  return scene;
}

/** File 3 is being opened from 754 s, parked at the pre-buffer wait's gate. */
async function opening(t) {
  const scene = page(t);
  scene.env.progress = NOT_READY;
  const task = scene.component.open(3, 754);
  await flush();
  assert.equal(scene.env.timers.length, 1, "the pre-buffer wait is parked at its gate");
  assert.deepEqual(scene.first.requests, ["POST /api/sources", "POST /api/playback-plan"], "the first connection was registered on and planned");
  return { ...scene, task };
}

// Each scene brings the page to the loss of its connection and runs the ladder until it ends. `after` is the process
// that the rebuild reaches; `file` and `seconds` are what the rebuild must replay.
const SCENES = [
  ["a transport lost while a file opens, the proxy restarted", { file: 3, seconds: 754 }, async (t) => {
    const scene = await opening(t);
    const after = scene.bringUp("restarted");
    scene.component.lose();
    scene.fireGate();
    await flush();
    return { scene, after };
  }],
  ["a transport lost during playback, the same proxy back after a restart with no transcode session", { file: 2, seconds: 321.5 }, async (t) => {
    const scene = await playing(t);
    const after = scene.bringUp("restarted");
    scene.component.lose();
    await flush();
    return { scene, after };
  }],
  ["a transport lost during playback, the rebuild reselecting another proxy of the pool", { file: 2, seconds: 321.5 }, async (t) => {
    const scene = await playing(t);
    scene.env.sameProxyDown = true;
    const after = scene.bringUp("another");
    scene.component.lose();
    await flush();
    return { scene, after };
  }],
  ["a manual Retry after the error screen, the proxy restarted meanwhile", { file: 2, seconds: 321.5 }, async (t) => {
    const scene = await playing(t);
    scene.env.down = true;
    scene.component.lose();
    await flush();
    assert.equal(scene.env.connectionLost, 1, "every attempt failed and the error screen is up");
    scene.env.down = false;
    scene.env.connectionLost = 0;
    const after = scene.bringUp("restarted");
    scene.component.retry();
    await flush();
    return { scene, after };
  }]
];

for (const [name, expected, run] of SCENES) {
  test(`${name}: the rebuild sends POST /api/sources before the plan request and gets no 404`, async t => {
    const { after } = await run(t);
    assert.equal(after.notFound, 0, "the proxy answered 404 Source key was not found. to a plan request");
    const registered = after.requests.indexOf("POST /api/sources");
    const planned = after.requests.indexOf("POST /api/playback-plan");
    assert.ok(registered >= 0, "no POST /api/sources reached the proxy that was brought up");
    assert.ok(planned > registered, "the plan request did not follow the registration");
  });

  test(`${name}: the rebuild replays the file from its position and ends with it active, with no failure and no connection-lost screen`,
    async t => {
      const { scene, after } = await run(t);
      const lastSwitch = scene.env.switches.at(-1);
      assert.deepEqual(lastSwitch, { fileIndex: expected.file, pendingCurrentTime: expected.seconds });
      assert.equal(scene.component.activeFileIndex, expected.file, `${after.notFound} plan requests were answered 404`);
      assert.equal(scene.component.openingFileIndex, null);
      assert.deepEqual(scene.env.failures.map(error => error.message), [], "the playback task failed");
      assert.equal(scene.env.connectionLost, 0, `the connection-lost screen was raised (${after.notFound} plan requests were answered 404)`);
    });
}
