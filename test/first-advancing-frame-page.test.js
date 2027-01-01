import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { APP_EVENTS, LOADING_EVENTS, PLAYER_EVENTS, PROXY_EVENTS, WAITING_EVENTS } from "../public/shared/events.js";
import { WaitingModel } from "../public/domain/waiting-model.js";
import { forecastFirstAdvancingFrame } from "../public/domain/first-advancing-frame.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { problemResponse } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";
import { onFact, setFacts } from "./fixtures/page-facts.js";

const endpointEvent = PLAYER_EVENTS.FRAME_ENDPOINT ?? "PLAYER:FRAME_ENDPOINT";
const sampleEvent = PLAYER_EVENTS.FRAME_SAMPLE ?? "PLAYER:FRAME_SAMPLE";
const permissionEvent = PLAYER_EVENTS.PLAY_PERMISSION ?? "PLAYER:PLAY_PERMISSION";
const action = { id: "seek-1", revision: 1, kind: "seek", startedAt: 100, targetSeconds: 20 };
const scope = { id: action.id, revision: action.revision };
const pending = (forAction = action) => ({ action: forAction, forecastRevision: 0, at: 100, state: "pending", observed: null,
  forecast: { state: "unknown", reason: "decode-presentation-service-unavailable", earliestAt: null, latestAt: null,
    pointMs: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });
const observed = { action, frameAt: 140, confirmedAt: 180, elapsedMs: 40, mediaTime: 20.04,
  presentedFrames: 1, audioRequired: true, audioReady: true };

class Node extends EventTarget {
  hidden = false;
  dataset = {};
  children = [];
  attributes = new Map();
  classes = new Set();
  classList = { add: (...names) => { for (const name of names) this.classes.add(name); },
    remove: (...names) => { for (const name of names) this.classes.delete(name); }, contains: name => this.classes.has(name),
    toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name) };
  style = {};
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name); }
  toggleAttribute(name, enabled) { if (enabled) this.setAttribute(name, ""); else this.removeAttribute(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  querySelectorAll() { return [...this.children]; }
  appendChild(child) { this.children.push(child); return child; }
  insertBefore(child, before) { const i = this.children.indexOf(before); this.children.splice(i < 0 ? this.children.length : i, 0, child); return child; }
  matches() { return false; }
  replaceChildren(text) { this.textContent = text; }
  getBoundingClientRect() { return { width: 640, height: 360 }; }
}

class Video extends Node {
  paused = false;
  seeking = false;
  ended = false;
  muted = false;
  playbackRate = 1;
  readyState = 4;
  currentTime = 20;
  duration = 100;
  webkitAudioDecodedByteCount = 100;
  buffered = { length: 1, start: () => 0, end: () => 100 };
  callbacks = new Map();
  nextCallback = 1;
  requestVideoFrameCallback(fn) { const id = this.nextCallback++; this.callbacks.set(id, fn); return id; }
  cancelVideoFrameCallback(id) { this.callbacks.delete(id); }
  play() { return this.playResult ?? Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  frame(at, mediaTime, presentedFrames) {
    this.currentTime = mediaTime;
    this.webkitAudioDecodedByteCount += 10;
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const fn of callbacks) fn(at, { mediaTime, presentedFrames });
  }
}

/** Real player and overlay component constructors over fake element/document; explicit events are the boundary. */
async function page(t, enabled = false, waitingFirst = false) {
  const traces = [];
  const savedTrace = { ...waitTrace };
  const globals = ["document", "window", "HTMLVideoElement", "ResizeObserver", "customElements", "location", "performance", "fetch"];
  const saved = Object.fromEntries(globals.map(key => [key, globalThis[key]]));
  const video = new Video();
  const clock = { now: 100 };
  const timers = new Map();
  let nextTimer = 1;
  const nodes = new Map([["#player__video", video]]);
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, new Node());
    return nodes.get(selector);
  };
  const document = Object.assign(new EventTarget(), { readyState: "loading", querySelector: node, createElement: () => new Node() });
  Object.assign(globalThis, { document, window: Object.assign(new EventTarget(), { devicePixelRatio: 1,
    setInterval: () => 1, clearInterval() {},
    setTimeout: (callback, ms) => { const id = nextTimer++; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id) }), HTMLVideoElement: Video,
    ResizeObserver: class { observe() {} }, customElements: { whenDefined: () => new Promise(() => {}) },
    location: { search: "" }, performance: { now: () => clock.now, timeOrigin: 0 },
    fetch: () => assert.fail("no network in the browser fixture") });
  Object.assign(waitTrace, { enabled, now: () => clock.now, id: () => "trace-id", emit: event => traces.push(event),
    current: null, hlsObservers: new Map(), manifestParseEnds: new Map() });
  t.after(() => {
    Object.assign(waitTrace, savedTrace);
    for (const name of globals) {
      if (saved[name] === undefined) delete globalThis[name];
      else globalThis[name] = saved[name];
    }
  });
  const { Player } = await import("../public/components/player/player.js");
  const { WaitingOverlay } = await import("../public/components/waiting/waiting.js");
  if (waitingFirst) { new WaitingOverlay(); new Player(); }
  else { new Player(); new WaitingOverlay(); }
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));
  return { video, node, clock, send, document, traces };
}

for (const enabled of [false, true]) {
  test(`the real player samples the current action before playing with tracing ${enabled ? "on" : "off"}`,
    { timeout: 10000 }, async t => {
      const p = await page(t, enabled);
      const samples = [];
      const frames = [];
      p.document.addEventListener(sampleEvent, event => samples.push(event.detail));
      p.document.addEventListener(PLAYER_EVENTS.FIRST_FRAME, event => frames.push(event.detail));

      p.send(endpointEvent, pending());
      p.video.frame(140, 20.04, 1);
      assert.equal(samples.length, 1, "an already prepared native seek must sample before playing");
      assert.deepEqual(samples[0].scope, scope);
      assert.equal(samples[0].at, 140);
      assert.equal(samples[0].mediaTime, 20.04);
      assert.equal(samples[0].presentedFrames, 1);
      assert.equal(samples[0].audioDecodedBytes, 110);
      assert.deepEqual(frames, [], "element owner does not publish raw first-picture completion");

      const old = [...p.video.callbacks.values()][0];
      const next = { ...action, revision: 2, targetSeconds: 25 };
      p.send(endpointEvent, pending(next));
      old?.(145, { mediaTime: 20.08, presentedFrames: 2 });
      p.video.frame(180, 25.04, 3);
      assert.deepEqual(samples.map(each => each.scope), [scope, { id: action.id, revision: 2 }],
        "obsolete callback cannot acquire the current scope");
    });
}

test("file-choice notifications do not replace the action owner's scope on retry or new file",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const samples = [];
    p.document.addEventListener(sampleEvent, event => samples.push(event.detail));
    const first = { id: "original-open", revision: 1, kind: "open", startedAt: 100, targetSeconds: null };
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0, startedAt: first.startedAt, originalOpen: true });
    p.send(endpointEvent, pending(first));

    // The duplicate notification used to be a separate player-local clock.
    // The notification may change the poster, but only the owner can change
    // the frame scope, including the scope for a retry of the same file.
    p.clock.now = 200;
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0, startedAt: 200 });
    p.clock.now = 210;
    p.video.frame(210, 0.04, 1);
    assert.deepEqual(samples.map(each => each.scope), [{ id: first.id, revision: first.revision }]);

    const previous = [...p.video.callbacks.values()][0];
    const retry = { ...first, revision: 2 };
    p.clock.now = 220;
    p.send(endpointEvent, { ...pending(retry), at: 220 });
    p.clock.now = 230;
    previous?.(230, { mediaTime: 0.08, presentedFrames: 2 });
    p.clock.now = 240;
    p.video.frame(240, 0.12, 3);

    // A genuinely new file action replaces the retry even before completion.
    const stale = [...p.video.callbacks.values()][0];
    p.clock.now = 300;
    const second = { id: "new-open", revision: 1, kind: "open", startedAt: 300, targetSeconds: null };
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1, startedAt: second.startedAt });
    p.send(endpointEvent, { ...pending(second), at: 300 });
    p.clock.now = 310;
    stale?.(310, { mediaTime: 0.16, presentedFrames: 4 });
    p.clock.now = 320;
    p.video.frame(320, 0.04, 5);
    assert.deepEqual(samples.map(each => each.scope), [
      { id: first.id, revision: 1 }, { id: first.id, revision: 2 }, { id: second.id, revision: 1 }
    ]);
  });

test("actual autoplay rejection reports external permission for the active action", { timeout: 10000 }, async t => {
  const p = await page(t);
  const permissions = [];
  p.document.addEventListener(permissionEvent, event => permissions.push(event.detail));
  const error = Object.assign(new Error("a gesture is needed"), { name: "NotAllowedError" });
  p.video.playResult = Promise.reject(error);
  // Avoid an unhandled rejection if a broken player never asks to play.
  p.video.playResult.catch(() => {});
  p.send(endpointEvent, pending());
  setFacts({ state: "ADVANCING" });
  await p.video.playResult.catch(() => {});
  await Promise.resolve();
  const external = permissions.find(each => each.state === "external");
  assert.deepEqual(external?.scope, scope);
  assert.equal(external?.reason, "autoplay-user-gesture");
});

test("waiting consumes the supported current point without replacing the readiness/cushion facts", t => {
  t.mock.method(performance, "now", () => 100);
  const model = new WaitingModel();
  const ready = { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 7.5,
    bufferedSeconds: 2, reserveSeconds: 10 };
  const initial = model.update({ playbackReadiness: ready });
  assert.equal(initial.etaSeconds, null);
  const endpoint = { ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2200, latestAt: 2200,
    pointMs: 2100, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } };
  const estimate = model.update({ frameEndpoint: endpoint });
  assert.equal(estimate.etaSeconds, 2.1, "supported full-frame point, not proxy readiness");
  assert.equal(estimate.cushionPercent, initial.cushionPercent);
  assert.equal(estimate.reason, initial.reason);
  assert.equal(model.update({ frameEndpoint: { ...pending(), forecastRevision: 2 } }).etaSeconds, null, "unsupported presentation clears the point");
});

test("the production overlay renders the supported endpoint but not the safe-continuity delay", { timeout: 10000 }, async t => {
  const p = await page(t);
  const line = p.node("#player__buffering-peers");
  p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay",
    delaySeconds: 7.5, bufferedSeconds: 2, reserveSeconds: 10 }, transcodeProgress: { state: "running" } });
  p.send(endpointEvent, pending());
  const partial = line.textContent;
  p.send(endpointEvent, { ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
    pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });
  assert.notEqual(line.textContent, partial, "the running overlay consumes the frame endpoint event");
  p.send(endpointEvent, { action, forecastRevision: 2, at: 500, state: "observed", observed, forecast: null });
  p.send(PLAYER_EVENTS.FIRST_FRAME, observed);
  const complete = line.textContent;
  p.send(endpointEvent, { ...pending(), forecastRevision: 3, at: 600, forecast: { state: "forecast", pointMs: 9000,
    earliestAt: 9600, latestAt: 9600, reason: null, releaseEarliestAt: 600, releaseLatestAt: 600 } });
  assert.equal(line.textContent, complete, "a later same-action forecast cannot retract the observed frame");
});

// The browser's gate loops and action composer must be linked to the endpoint;
// an unused standalone helper cannot satisfy this contract.
test("the production loading owner publishes endpoint facts and consumes player samples and permission", () => {
  const loading = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8");
  assert.ok(/\bforecastFirstAdvancingFrame\s*\(/.test(loading), "the loading owner calls the join");
  assert.ok(/\bobserveFirstAdvancingFrame\s*\(/.test(loading), "the loading owner calls the canonical observer");
  assert.ok(/addEventListener\s*\(\s*PLAYER_EVENTS\.FRAME_SAMPLE\b/.test(loading), "samples arrive from the element owner");
  assert.ok(/addEventListener\s*\(\s*PLAYER_EVENTS\.PLAY_PERMISSION\b/.test(loading), "permission arrives from the element owner");
  assert.ok(/dispatchEvent\s*\(\s*new CustomEvent\s*\(\s*PLAYER_EVENTS\.FRAME_ENDPOINT\b/.test(loading),
    "current endpoint is published");
});

/** The viewer's store as the page finds it when no seek waits: whoever asks for the answer has it. */
const STORE_WITHOUT_A_WAIT = { present: null, place: () => null, set: () => true, openFile() {}, closeFile() {}, giveUp() {}, adopted() {},
  whenAnswered: async () => {}, untilAnswered: async () => {} };

/** The viewer's store whose present seek is the one `present` returns. */
const storeWithSeek = present => ({ ...STORE_WITHOUT_A_WAIT, get present() { return present(); } });

/** Start the production loading owner after a fake already-open playback.
 * As in seek-restart-own-move.test.js, the transport/media process edge is
 * replaced, not the seek method. The ordinary constructor starts network
 * acquisition; it is deliberately not run. Every private initializer,
 * event subscription, action/seek/completion method remains production code.
 */
async function loadingOver(p, edge = {}) {
  edge.inert = new Proxy(() => {}, { get: (_target, name) => STORE_WITHOUT_A_WAIT[name], apply: () => undefined });
  const url = new URL("../public/components/loading/loading.js", import.meta.url);
  const source = readFileSync(url, "utf8");
  const from = source.indexOf("  constructor() {");
  const to = source.indexOf("\n  }\n", from) + 4;
  assert.ok(from >= 0 && to > from, "loading constructor boundary");
  const sessionInit = source.indexOf("    this.#session = new TorrentSession(", from);
  const afterSession = source.indexOf(";", sessionInit) + 1;
  const timings = source.indexOf("    // The page's own long frames", afterSession);
  assert.ok(sessionInit > from && timings > afterSession && timings < to, "session owner constructor boundary");
  const ownerWiring = source.slice(afterSession, timings);
  // What the page's own constructor gives a value and this one does not know answers every question with nothing.
  const assigned = (text) => [...text.matchAll(/this\.(#\w+) = /g)].map(([, name]) => name);
  const fixtureConstructor = `  constructor(video, ranges, edge) {
    super(() => false);
    ${[...new Set(assigned(source.slice(from, to)))].map((name) => `this.${name} = edge.inert;`).join(" ")}
    this.#videoElement = video;
    if (edge.viewing) this.#viewing = edge.viewing;
    this.#activeSourceKey = edge.sourceKey ?? "fixture";
    this.#writeFacts({ activeFile: 0, chosenFile: 0, files: { all: [{ index: 0, isVideo: true }], video: [], audio: [], subtitles: [] } });
    this.#playbackLive = true;
    this.#playbackEpoch = 1;
    this.#audioRequired = true;
    this.#audioTracks = [{ index: 0 }, { index: 1 }];
    this.#audioInventoryKnown = true;
    this.#transport = { isHttp: false, replaceWebRtcProxy() {} };
    this.#lastProxyDescriptor = { proxyId: "fixture" };
    this.#proxy = { isOpen: true, close() {}, retire() {}, reopenControl() {} };
    this.#proxySelector = { reconnectTo: async () => ({ isOpen: true, close() {}, retire() {}, proxyId: "fixture" }) };
    this.#tunnelWatch = { start() {} };
    this.#hlsPlayer = {
      getBufferedRanges: () => ranges,
      wasOwnMove: () => edge.ownMove ?? null,
      isActive: () => true,
      hasManifest: () => true,
      audioTracks: () => [{ index: 0 }, { index: 1 }],
      switchAudioTrack: index => { edge.requestedAudio = index; return true; },
      currentAudioTrack: () => edge.appliedAudio ?? 0,
      stopLoad() {}, startLoad() { edge.resumed = true; }, clear() {},
      seekTo() {},
      play: async (_video, _url, options) => { edge.hlsOptions = options; }
    };
    // Whatever else the page asks of its session and its subtitles is answered with nothing.
    const probed = new TorrentSession(() => {});
    probed.activeProgressPoll = { progressUrl: "https://proxy.invalid/progress", fetchFn: async () => Response.json({ state: "running" }) };
    const over = (own) => new Proxy(own, { get: (fake, name) => (name in fake ? fake[name] : async () => ({})) });
    this.#session = over({ consumerId: "fixture", current: { files: [{ index: 0, isVideo: true }] },
      prepareAudioTrack: () => edge.prepareAudio,
      abortController: new AbortController(), abortPendingRequests() { this.abortController.abort(); this.abortController = new AbortController(); },
      // The question of a reconnect goes through the production session, which also says how the read ended.
      fetchActiveTranscodeProgress: async (options) => options?.isProbe ? probed.fetchActiveTranscodeProgress(options)
        : edge.seekProgress ?? ({ state: "running" }),
      activeTranscodeSessions: new Map(),
      streamFileToVideoWithAudioTranscode: async (_index, video, options) =>
        options.playHls(video, "/fixture.m3u8")
    });
    ${edge.preserveSessionBinding ? ownerWiring : ""}
    this.#subtitlePlayback = over({ startSelection: () => ({ state: "none" }) });
    this.#setupEventHandlers();
    this.#attachPlaybackDiagnostics(video);
  }
  fixtureBeginAttempt() { return this.#beginPlaybackAttempt(); }
  fixtureFail(error) { this.#armRetryableStall(this.#activeFileIndex); return this.#failWith(this.#playbackEpoch, error, { canRetry: true }); }
  fixtureReconnect() { return this.#autoReconnect({ fileIndex: 0, positionSeconds: this.#videoElement.currentTime,
    sessionCurrent: this.#session.current, opening: false }); }
  fixtureRebuild() { return this.#resumePlayback({ fileIndex: 0, positionSeconds: this.#videoElement.currentTime,
    sessionCurrent: this.#session.current, opening: false }); }
  fixtureStartHls() { return this.#playWithProxyTranscode(0); }
  fixtureBeginOpen(startedAt) { this.#beginFrameAction("open", startedAt, null, 0); }
  fixtureFileList(transport) { return this.#askWhatIsInTheTorrent(transport, "fixture"); }
  fixtureStats(transport) { return this.#startTorrentStatsPoll(transport, "fixture", 0); }
  fixtureSelectAudio(index) { return this.#onSelectAudioTrack(new CustomEvent(PLAYER_EVENTS.SELECT_AUDIO_TRACK, {
    detail: { trackIndex: index } })); }
  `;
  let body = source.slice(0, from) + fixtureConstructor + source.slice(to);
  if (edge.recoveryFixture) {
    // Real recovery and rebuilt-player lifecycle are preserved; the fake
    // process edge provides the newly opened stream and no network wait.
    const play = body.indexOf("  async #playVideoFile(");
    const boundary = body.indexOf("    const address = readUrlState(location.search);", play);
    const playEnd = body.indexOf("\n  }\n", play);
    assert.ok(play >= 0 && boundary > play && playEnd > boundary, "file-open action boundary");
    body = body.slice(0, boundary) + "    this.#audioInventoryKnown = true; this.#audioInventoryPending = false;\n" +
      "    await this.#playWithProxyTranscode(fileIndex);\n    this.#openingFileIndex = null;\n" + body.slice(playEnd);
    for (const [head, replacement] of [
      ["  async #waitForStart(", "  async #waitForStart() {}"],
      ["  #armStabilityTimer(", "  #armStabilityTimer() {}"],
      ["  async #holdSeekUntilReady(", "  async #holdSeekUntilReady(seq) { this.#holds.releaseSeek(seq); }"]
    ]) {
      const start = body.indexOf(head);
      const end = body.indexOf("\n  }\n", start) + 4;
      assert.ok(start >= 0 && end > start);
      body = body.slice(0, start) + replacement + body.slice(end);
    }
  }
  if (edge.manualRetry) {
    // Manual Retry intentionally drops the old transport; substitute only
    // connection acquisition, as the existing fixture does for the old one.
    const fromTransport = body.indexOf("  async #acquireTransport(");
    const endTransport = body.indexOf("\n  }\n", fromTransport) + 4;
    assert.ok(fromTransport >= 0 && endTransport > fromTransport);
    body = body.slice(0, fromTransport) +
      "  async #acquireTransport() { return this.#transport = { isHttp: false, replaceWebRtcProxy() {} }; }" +
      body.slice(endTransport);
  }
  // A module loaded from a data: URL has no folder: its own files and its packages are named by their whole address.
  const wired = body.replace(/from "([^"]+)"/g, (_match, name) => `from "${name.startsWith(".") ? new URL(name, url).href : import.meta.resolve(name)}"`);
  const { Loading } = await import(`data:text/javascript;base64,${Buffer.from(wired).toString("base64")}`);
  const ranges = { media: [{ start: 0, end: 100 }], video: [{ start: 0, end: 100 }], audio: [{ start: 0, end: 100 }] };
  p.loading = new Loading(p.video, ranges, edge);
  return ranges;
}

for (const enabled of [false, true]) {
  test(`native prepared seek through the real owners produces one canonical mark with tracing ${enabled ? "on" : "off"}`,
    { timeout: 10000 }, async t => {
      const p = await page(t, enabled);
      const ranges = await loadingOver(p);
      const endpoint = [];
      const frames = [];
      p.document.addEventListener(endpointEvent, event => endpoint.push(event.detail));
      p.document.addEventListener(PLAYER_EVENTS.FIRST_FRAME, event => frames.push(event.detail));
      p.video.seeking = true;
      p.video.dispatchEvent(new Event("seeking"));
      const initial = endpoint[0];
      assert.equal(initial?.action.kind, "seek", "native seek begins a live action without the report timer firing");
      assert.equal(initial.action.startedAt, 100);
      assert.equal(initial.state, "pending");
      assert.equal(initial.forecast.pointMs, null);
      p.video.seeking = false;
      // Required audio becomes uncovered before the first presented frame.
      ranges.audio = [];
      p.clock.now = 140;
      p.video.frame(140, 20.04, 1);
      p.clock.now = 180;
      p.video.frame(180, 20.08, 2);
      assert.deepEqual(frames, [], "video-only frames do not complete this action");
      ranges.audio = [{ start: 20, end: 25 }];
      p.clock.now = 200;
      p.video.frame(200, 20.1, 3);
      p.clock.now = 240;
      p.video.frame(240, 20.14, 4);
      assert.equal(frames.length, 1);
      assert.deepEqual(frames[0], { action: initial.action, frameAt: 200, confirmedAt: 240, elapsedMs: 100,
        mediaTime: 20.1, presentedFrames: 3, audioRequired: true, audioReady: true });
      const final = endpoint.find(each => each.state === "observed");
      assert.deepEqual(final?.observed, frames[0]);
      assert.equal(final?.forecast, null);
      p.clock.now = 280;
      p.video.frame(280, 20.18, 5);
      assert.equal(frames.length, 1);
      if (enabled) {
        const outcome = p.traces.find(each => each.event === "outcome" && each.outcome === "advancing-with-decoded-audio");
        assert.equal(outcome?.firstAdvancingFrameAt, 200);
        assert.equal(outcome?.firstAdvancingFrameElapsedMs, 100);
        assert.equal(outcome?.confirmedAt, 240);
        const envelope = p.traces.find(each => each.name === "C6.presentation" && each.phase === "end");
        assert.equal(envelope?.endedAt, 200);
        assert.equal(envelope?.duration, 100);
        assert.ok(!p.traces.some(each => each.name === "C6.frame-presentation-tail" && each.phase === "end"),
          "playing has not happened, so C6a does not apply");
      } else {
        assert.deepEqual(p.traces, []);
      }
    });
}

function capture(p, type) {
  const values = [];
  p.document.addEventListener(type, event => values.push(event.detail));
  return values;
}

function frameAt(p, at, mediaTime, counter) {
  p.clock.now = at;
  p.video.frame(at, mediaTime, counter);
}

function startSeek(p) {
  p.video.seeking = true;
  p.video.dispatchEvent(new Event("seeking"));
  p.video.seeking = false;
}

test("starting a replacement playback attempt immediately invalidates obsolete callbacks and preserves the open origin",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoint = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    p.loading.fixtureBeginOpen(100);
    const original = endpoint[0].action;
    frameAt(p, 140, 20.04, 1);
    const previous = [...p.video.callbacks.values()][0];
    p.clock.now = 150;
    p.loading.fixtureBeginAttempt();
    p.clock.now = 160;
    previous?.(160, { mediaTime: 20.08, presentedFrames: 2 });
    assert.deepEqual(frames, [], "the replacement attempt may not complete from previous callbacks");
    p.clock.now = 170;
    p.loading.fixtureBeginOpen(100);
    const current = endpoint.filter(value => value.state === "pending").at(-1).action;
    assert.equal(current.id, original.id);
    assert.equal(current.startedAt, original.startedAt);
    assert.ok(current.revision > original.revision);
    frameAt(p, 200, 20.04, 3);
    frameAt(p, 240, 20.08, 4);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].action.startedAt, 100);
    assert.equal(frames[0].frameAt, 200);
  });

test("an internal HLS jump invalidates the first-frame candidate without a new viewer action",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const edge = {};
    await loadingOver(p, edge);
    const endpoint = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoint[0].action;
    frameAt(p, 140, 20.04, 1);
    edge.ownMove = "restarted loading at the seek target 22.0s";
    p.clock.now = 150;
    p.video.currentTime = 22;
    startSeek(p);
    frameAt(p, 180, 22.04, 2);
    assert.deepEqual(frames, [], "a candidate before the HLS discontinuity cannot complete");
    frameAt(p, 220, 22.08, 3);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].action.id, original.id);
    assert.equal(frames[0].action.startedAt, original.startedAt);
    assert.equal(frames[0].frameAt, 180);
  });

test("source emptied revokes an earlier picture and cumulative decoder proof",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoint = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    p.loading.fixtureBeginOpen(100);
    const original = endpoint[0].action;
    frameAt(p, 140, 20.04, 1);
    const previous = [...p.video.callbacks.values()][0];
    p.clock.now = 150;
    p.video.readyState = 0;
    p.video.dispatchEvent(new Event("emptied"));
    p.clock.now = 160;
    previous?.(160, { mediaTime: 20.08, presentedFrames: 2 });
    assert.deepEqual(frames, [], "a callback from the previous source cannot complete");
    p.clock.now = 170;
    p.video.readyState = 4;
    p.video.dispatchEvent(new Event("loadedmetadata"));
    const count = p.video.webkitAudioDecodedByteCount;
    p.video.webkitAudioDecodedByteCount = count - 10;
    frameAt(p, 180, 0.04, 1);
    p.video.webkitAudioDecodedByteCount = count - 10;
    frameAt(p, 220, 0.08, 2);
    assert.deepEqual(frames, [], "no decoder increase in the replacement source");
    frameAt(p, 260, 0.12, 3);
    frameAt(p, 300, 0.16, 4);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].action.id, original.id);
    assert.equal(frames[0].frameAt, 260);
  });

test("a requested asynchronous soundtrack switch leaves the old aggregate audio buffer ineligible",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    let resolve;
    const edge = { prepareAudio: new Promise(done => { resolve = done; }), appliedAudio: 0 };
    await loadingOver(p, edge);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    frameAt(p, 140, 20.04, 1);
    const choosing = p.loading.fixtureSelectAudio(1);
    await Promise.resolve();
    resolve(true);
    await choosing;
    assert.equal(edge.requestedAudio, 1, "the owner requested the other HLS rendition");
    assert.equal(edge.appliedAudio, 0, "the HLS player has not selected it yet");
    frameAt(p, 180, 20.08, 2);
    frameAt(p, 220, 20.12, 3);
    assert.deepEqual(frames, [], "old selected audio/aggregate buffer is not proof of the new soundtrack");
  });

test("a required seek report remains separately pending even when media and the gate are unknown",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const ranges = await loadingOver(p);
    ranges.audio = [];
    const endpoint = capture(p, endpointEvent);
    startSeek(p);
    const latest = endpoint.at(-1);
    assert.equal(latest.forecast.state, "unknown");
    assert.deepEqual(latest.report, { state: "pending", required: true, remainingMs: 300 });
    frameAt(p, 220, 20.04, 1);
    assert.deepEqual(endpoint.at(-1).report, { state: "pending", required: true, remainingMs: 180 });
    assert.equal(endpoint.at(-1).forecast.pointMs, null);
    ranges.audio = [{ start: 20, end: 25 }];
    frameAt(p, 240, 20.08, 2);
    assert.deepEqual(endpoint.at(-1).report, { state: "pending", required: true, remainingMs: 160 },
      "new coverage does not itself settle the necessary report");
  });

test("a truly prepared seek reports its background debounce separately without charging it to the frame",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoint = capture(p, endpointEvent);
    startSeek(p);
    assert.deepEqual(endpoint.at(-1).report, { state: "pending", required: false, remainingMs: 300 });
    assert.equal(endpoint.at(-1).forecast.releaseEarliestAt, 100);
    frameAt(p, 220, 20.04, 1);
    assert.deepEqual(endpoint.at(-1).report, { state: "pending", required: false, remainingMs: 180 });
  });

test("the waiting overlay retains the owner endpoint across FILE_CHOSEN and ADVANCING before the actual frame",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const line = p.node("#player__buffering-peers");
    const open = { id: "original-open", revision: 1, kind: "open", startedAt: 100, targetSeconds: null };
    const exact = { ...pending(open), forecastRevision: 1, forecast: { state: "forecast", pointMs: 2000, earliestAt: 2100,
      latestAt: 2100, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } };
    p.send(endpointEvent, exact);
    assert.match(line.textContent, /until playback/);
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0, startedAt: 100, originalOpen: true });
    p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now" },
      transcodeProgress: { state: "running" } });
    assert.match(line.textContent, /until playback/, "FILE_CHOSEN must not erase the action's already accepted endpoint");
    setFacts({ state: "ADVANCING" });
    p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now" },
      transcodeProgress: { state: "running" } });
    assert.match(line.textContent, /until playback/, "ADVANCING is permission to play, not observed frame completion");
    p.send(endpointEvent, { action: { ...open, revision: 0 }, forecastRevision: 2, at: 400, state: "observed", forecast: null,
      observed: { ...observed, action: { ...open, revision: 0 } } });
    assert.match(line.textContent, /until playback/, "stale observed cannot consume the current action");
    p.send(endpointEvent, { action: open, forecastRevision: 2, at: 500, state: "observed", forecast: null,
      observed: { ...observed, action: open } });
    assert.doesNotMatch(line.textContent, /until playback/);
    p.send(endpointEvent, { ...exact, forecastRevision: 3, at: 600 });
    assert.doesNotMatch(line.textContent, /until playback/, "later same-action forecast cannot restore obsolete numeric ETA");
  });

test("trace enclosing outcome ends at the original frame, with later confirmation separate",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    startSeek(p);
    frameAt(p, 140, 20.04, 1);
    frameAt(p, 180, 20.08, 2);
    const outcome = p.traces.find(each => each.event === "outcome" && each.outcome === "advancing-with-decoded-audio");
    assert.equal(outcome?.at, 140);
    assert.equal(outcome?.elapsed, 40);
    assert.equal(outcome?.firstAdvancingFrameAt, 140);
    assert.equal(outcome?.confirmedAt, 180);
  });

test("rebuilding the player after connection loss renews the pending viewer seek, not an open action",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const edge = { recoveryFixture: true };
    await loadingOver(p, edge);
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoints[0].action;
    frameAt(p, 140, 20.04, 1);
    p.clock.now = 160;
    p.loading.fixtureBeginAttempt();
    await p.loading.fixtureRebuild();
    const renewed = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.equal(renewed.id, original.id);
    assert.equal(renewed.kind, "seek");
    assert.equal(renewed.startedAt, original.startedAt);
    assert.equal(renewed.targetSeconds, original.targetSeconds);
    assert.ok(renewed.revision > original.revision);
    frameAt(p, 200, 20.08, 2);
    frameAt(p, 240, 20.12, 3);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].action.id, original.id);
    assert.equal(frames[0].frameAt, 200);
  });

test("rebuilding the player after connection loss restores an unreported required target instead of the drifted playhead",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const edge = { recoveryFixture: true };
    const ranges = await loadingOver(p, edge);
    ranges.audio = [];
    const endpoints = capture(p, endpointEvent);
    startSeek(p);
    const original = endpoints[0].action;
    assert.equal(endpoints.at(-1).report.required, true);
    p.clock.now = 140;
    // The element moved before the required seek was answered. The
    // pending viewer-selected target, not this drift, owns recovery.
    p.video.currentTime = 20.25;
    p.loading.fixtureBeginAttempt();
    await p.loading.fixtureRebuild();
    const renewed = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.equal(renewed.id, original.id);
    assert.equal(renewed.targetSeconds, original.targetSeconds);
    assert.equal(edge.hlsOptions?.startPosition, 20, "recovery starts from the original required target");
  });

test("seamless reconnect rearms a retained player without waiting for loadedmetadata",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const edge = { recoveryFixture: true };
    await loadingOver(p, edge);
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoints[0].action;
    frameAt(p, 140, 20.04, 1);
    p.clock.now = 160;
    p.loading.fixtureBeginAttempt();
    await p.loading.fixtureReconnect();
    assert.equal(edge.resumed, true, "the real reconnect ladder restarted fetching on the retained player");
    const renewed = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.equal(renewed.id, original.id);
    assert.ok(renewed.revision > original.revision);
    assert.equal(renewed.startedAt, original.startedAt);
    frameAt(p, 200, 20.08, 2);
    frameAt(p, 240, 20.12, 3);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].frameAt, 200);
  });

test("a retained HLS player's actual newly applied track can complete the renewed action",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const edge = { recoveryFixture: true, appliedAudio: 0, prepareAudio: Promise.resolve(true) };
    const ranges = await loadingOver(p, edge);
    await p.loading.fixtureStartHls();
    assert.equal(typeof edge.hlsOptions?.onAudioSwitched, "function", "capture the actual HLS callback from production start");
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoints[0].action;
    frameAt(p, 140, 20.04, 1);
    p.clock.now = 160;
    p.loading.fixtureBeginAttempt();
    await p.loading.fixtureReconnect();
    assert.equal(edge.resumed, true);
    p.clock.now = 180;
    await p.loading.fixtureSelectAudio(1);
    assert.equal(edge.requestedAudio, 1);
    frameAt(p, 200, 20.08, 2);
    frameAt(p, 220, 20.12, 3);
    assert.deepEqual(frames, [], "old applied track cannot complete");
    p.clock.now = 230;
    edge.appliedAudio = 1;
    ranges.audio = [{ start: 20, end: 30 }];
    edge.hlsOptions.onAudioSwitched(1);
    frameAt(p, 240, 20.16, 4);
    frameAt(p, 280, 20.2, 5);
    assert.equal(frames.length, 1, "fresh selected audio plus decoder progression lets retained playback complete");
    assert.equal(frames[0].action.id, original.id);
    assert.equal(frames[0].frameAt, 240);
  });

// The seek an action belongs to is the viewer's fact and its answer the proxy's, so what follows runs over the whole page. The
// element's frames are its samples here: a fake element presents none of its own.

const bounded = { timeout: 10_000 };

/** What the page says of the frame it waits for, and the frames a test shows it. */
class Frames {
  endpoints = [];
  completed = [];
  #page;
  #presented = 0;
  constructor(page) {
    this.#page = page;
    document.addEventListener(endpointEvent, ({ detail }) => { this.endpoints.push(detail); });
    document.addEventListener(PLAYER_EVENTS.FIRST_FRAME, ({ detail }) => { this.completed.push(detail); });
  }
  /** The newest endpoint that is still waited for. */
  get pending() {
    const endpoint = this.endpoints.findLast(({ state }) => state === "pending" || state === "external");
    assert.ok(endpoint, "the page waits for a frame");
    return endpoint;
  }
  /** Shows the frame at `mediaTime`, with sound decoded up to it and both tracks buffered around it. */
  show(mediaTime) {
    this.#presented += 1;
    const buffered = { length: 1, start: () => mediaTime - 1, end: () => mediaTime + 10 };
    this.#page.players.at(-1).bufferController = { sourceBuffers: [["video", { buffered }], ["audio", { buffered }]] };
    const { id, revision } = this.pending.action;
    document.dispatchEvent(new CustomEvent(sampleEvent, { detail: { scope: { id, revision }, at: performance.now(), mediaTime,
      presentedFrames: this.#presented, audioDecodedBytes: this.#presented * 10, paused: false, seeking: false } }));
  }
}

/** The page with a film open at 100 s; from then on the proxy answers no seek by itself. */
async function openFilm(t) {
  const proxy = new ProxyProcess();
  const whole = await ViewingPage.load(t, proxy);
  whole.video.webkitAudioDecodedByteCount = 0;
  const frames = new Frames(whole);
  await whole.play({ currentTime: 100 });
  proxy.viewing.answers = false;
  return { whole, proxy, frames };
}

/** The viewer moves the playhead by the element's own controls. */
async function nativeSeek(whole, seconds) {
  whole.video.currentTime = seconds;
  await whole.pass(0);
}

const settledReport = { state: "settled", required: false, remainingMs: 0 };

test("the first frame of an opening is one line that names the viewer, the seek and the proxy's wait, with the stages of the start",
  bounded, async t => {
    const { whole, proxy, frames } = await openFilm(t);
    const { action: opening } = frames.pending;
    assert.equal(opening.kind, "open");
    frames.show(100.5);
    const frameAt = performance.now();
    await whole.pass(250);
    frames.show(100.75);
    assert.equal(frames.completed.length, 1);
    const line = /^\[first-frame-observation\] consumer=([^ ]+) seek=([^ ]+) waitId=([^ ]+) wait=(\d+) audioReady=true elapsedMs=([\d.]+) coldStartTotalMs=([\d.]+) transportMs=([\d.]+) planMs=([\d.]+) prepareMs=([\d.]+) prebufferMs=([\d.]+) presentationMs=([\d.]+)$/;
    const said = whole.linesOf(/^\[first-frame-observation\]/);
    assert.equal(said.length, 1);
    assert.match(said[0], line);
    const [, consumer, seek, waitId, , elapsedMs, totalMs, , , , , presentationMs] = line.exec(said[0]);
    assert.match(consumer, /^[\da-f-]{36}$/);
    assert.equal(seek, proxy.viewing.seek.id);
    assert.equal(waitId, `torrent:abc:2:${seek}`);
    assert.equal(Number(elapsedMs), frameAt - opening.startedAt, "up to the frame, not to its confirmation");
    assert.equal(Number(presentationMs), Number(elapsedMs) - Number(totalMs));
  });

test("a seek inside the buffer is reported in the background from where the picture is by then, and completes without a new action",
  bounded, async t => {
    const { whole, proxy, frames } = await openFilm(t);
    await whole.pass(1_000);
    frames.show(103);
    await nativeSeek(whole, 110);
    const { action: seeking, report } = frames.pending;
    assert.equal(seeking.kind, "seek");
    assert.deepEqual(report, { state: "pending", required: false, remainingMs: 300 });
    await whole.pass(300);
    const written = proxy.viewing.seek.positionSeconds;
    assert.ok(written > 110 && written < 111, `the seek is written where the picture is after 300 ms, not at ${written}`);
    assert.equal(frames.pending.report.state, "pending");
    assert.equal(frames.pending.report.required, false, "a background report does not become a prerequisite");
    proxy.viewing.answer();
    await whole.until(() => whole.state === "ADVANCING", "the picture is released");
    assert.deepEqual(frames.pending.report, settledReport);
    frames.show(111);
    await whole.pass(250);
    frames.show(111.25);
    assert.deepEqual(frames.completed.map(({ action: { id } }) => id), [seeking.id]);
  });

test("a required report is settled by the answer to its own seek and not by the answer to the seek before it", bounded, async t => {
  const { whole, proxy, frames } = await openFilm(t);
  await nativeSeek(whole, 900);
  const first = frames.pending.action;
  assert.equal(frames.pending.report.required, true);
  await whole.pass(300);
  const earlier = proxy.viewing.seek.id;
  await whole.seek(1_500);
  const second = frames.pending.action;
  assert.equal(second.id, first.id);
  assert.ok(second.revision > first.revision);
  assert.equal(second.targetSeconds, 1_500);
  assert.notEqual(proxy.viewing.seek.id, earlier);
  proxy.viewing.answer({ id: earlier });
  await whole.pass(250);
  assert.equal(frames.pending.report.required, true, "the earlier seek's answer settles nothing");
  proxy.viewing.answer();
  await whole.pass(250);
  assert.deepEqual(frames.pending.report, settledReport);
});

test("an opening's file and source reads carry one viewer action and ascending request revisions",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const action = endpoints.at(-1).action;
    const paths = [];
    const transport = { fetch: async path => {
      paths.push(new URL(path, "https://proxy.invalid"));
      if (path.includes("/files?")) return { ok: true, json: async () => ({ files: [{ index: 0, isVideo: true }], items: [{ fileIndex: 0 }] }) };
      return { ok: false };
    } };
    await p.loading.fixtureFileList(transport);
    const stop = p.loading.fixtureStats(transport);
    stop();
    assert.equal(paths.length, 2);
    for (const path of paths) {
      assert.equal(path.searchParams.get("frameAction"), action.id);
      assert.equal(path.searchParams.get("frameRevision"), String(action.revision));
      assert.match(path.searchParams.get("frameRequest") ?? "", /^\d+$/);
    }
    assert.ok(Number(paths[1].searchParams.get("frameRequest")) > Number(paths[0].searchParams.get("frameRequest")));
  });

function grantAndPlay(p, endpoints, at) {
  p.clock.now = at;
  const scope = endpoints.at(-1).action;
  p.send(permissionEvent, { scope, state: "granted", at });
  p.video.dispatchEvent(new Event("playing"));
}

async function measurePreparedTail(p, endpoints) {
  startSeek(p);
  grantAndPlay(p, endpoints, 120);
  frameAt(p, 160, 20.04, 1);
  frameAt(p, 240, 20.08, 2);
  assert.equal(endpoints.find(value => value.state === "observed")?.observed.frameAt, 160);
  assert.equal(endpoints.find(value => value.state === "observed")?.observed.confirmedAt, 240);
}

test("a matching measured final service reaches the production frame join and waiting overlay",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    await measurePreparedTail(p, endpoints);
    p.clock.now = 300;
    p.video.currentTime = 25;
    startSeek(p);
    grantAndPlay(p, endpoints, 320);
    const estimate = endpoints.at(-1);
    assert.equal(estimate.forecast.pointMs, 40, "the independent sample is 160 - 120, not confirmation at 240");
    assert.match(p.node("#player__buffering-peers").textContent, /0\.040 seconds until playback/);
    assert.ok(Number.isSafeInteger(estimate.forecastRevision), "published point carries a revision");
  });

test("a newer unavailable forecast clears the overlay and an older reply cannot restart it",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const line = p.node("#player__buffering-peers");
    const valid = { ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
      pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } };
    p.send(endpointEvent, valid);
    assert.match(line.textContent, /2\.00 seconds until playback/);
    p.clock.now = 200;
    p.send(endpointEvent, { ...pending(), at: 200, forecastRevision: 2 });
    assert.doesNotMatch(line.textContent, /until playback/);
    p.clock.now = 300;
    p.send(endpointEvent, { ...valid, at: 300 });
    assert.doesNotMatch(line.textContent, /until playback/);
  });

test("source statistics parsed after the playback attempt changes cannot apply the old forecast",
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    const measurements = capture(p, PROXY_EVENTS.MEASURED);
    p.loading.fixtureBeginOpen(100);
    const original = endpoints.at(-1).action;
    let started;
    const parsing = new Promise(resolve => { started = resolve; });
    let finish;
    const body = new Promise(resolve => { finish = resolve; });
    const stop = p.loading.fixtureStats({ fetch: async path => ({ ok: true, json: () => {
      started(new URL(path, "https://proxy.invalid"));
      return body;
    } }) });
    const url = await parsing;
    p.clock.now = 200;
    p.loading.fixtureBeginAttempt();
    p.loading.fixtureBeginOpen(100);
    const current = endpoints.at(-1).action;
    assert.ok(current.revision > original.revision);
    const forecast = { endpoint: "first-advancing-audio-ready-frame", action: { id: original.id, revision: original.revision },
      requestRevision: Number(url.searchParams.get("frameRequest")), sourceKey: "fixture", fileIndex: 0, seekId: null,
      phase: "source", state: "available", reason: null, pointMs: null };
    finish({ frameForecast: forecast });
    await body;
    await Promise.resolve();
    stop();
    assert.ok(!measurements.some(event => event.downloadStats?.frameForecast?.action.revision === original.revision),
      "an old forecast is not applied by the source measurement path");
  });

test("the final service sample's rate and required audio evidence constrain the next prepared seek",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    const ranges = await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    await measurePreparedTail(p, endpoints);
    p.clock.now = 300;
    p.video.currentTime = 25;
    startSeek(p);
    grantAndPlay(p, endpoints, 320);
    assert.equal(endpoints.at(-1).forecast.pointMs, 40, "the matching case establishes the sample is usable");
    p.video.playbackRate = 2;
    p.clock.now = 330;
    p.video.dispatchEvent(new Event("progress"));
    assert.equal(endpoints.at(-1).forecast.pointMs, null, "rate changed, so the prior service cannot price this tail");
    p.video.playbackRate = 1;
    ranges.audio = [];
    p.video.dispatchEvent(new Event("progress"));
    assert.equal(endpoints.at(-1).forecast.pointMs, null, "video coverage is insufficient without required audio");
    assert.equal(endpoints.at(-1).forecast.reason, "audio-range-unavailable");
  });

test("the overlay timer counts down and expires without receiving another forecast",
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t);
    const line = p.node("#player__buffering-peers");
    setFacts({ state: "OPENING" });
    p.send(endpointEvent, { ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
      pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });
    assert.match(line.textContent, /2\.00 seconds until playback/);
    p.clock.now = 600;
    t.mock.timers.tick(100);
    assert.match(line.textContent, /1\.50 seconds until playback/);
    p.clock.now = 2100;
    t.mock.timers.tick(1000);
    assert.doesNotMatch(line.textContent, /until playback/);
  });

test("source capture keeps asymmetric ages and rejects missing clock evidence",
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    const measurements = capture(p, PROXY_EVENTS.MEASURED);
    p.loading.fixtureBeginOpen(100);
    const current = endpoints.at(-1).action;
    const readSource = async (now, clockEpoch) => {
      p.clock.now = now;
      let delivered;
      const saw = new Promise(resolve => { delivered = resolve; });
      const listener = event => {
        if (event.detail?.downloadStats?.frameForecast?.phase !== "source" && !event.detail?.downloadStats?.sourceSnapshotTransport) return;
        delivered(event.detail.downloadStats);
      };
      p.document.addEventListener(PROXY_EVENTS.MEASURED, listener);
      const stop = p.loading.fixtureStats({ fetch: async path => ({ ok: true, json: async () => {
        const url = new URL(path, "https://proxy.invalid");
        p.clock.now = now + 100;
        return { sourceSnapshotTransport: { clockEpoch, snapshotClockEpoch: 17, requestReceivedAtProxyMs: 4000,
          snapshotStartedAtProxyMs: 4015, snapshotCompletedAtProxyMs: 4025, responsePreparedAtProxyMs: 4035 },
        frameForecast: { endpoint: "first-advancing-audio-ready-frame", action: { id: current.id, revision: current.revision },
          requestRevision: Number(url.searchParams.get("frameRequest")), sourceKey: "fixture", fileIndex: 0, seekId: null,
          phase: "source", state: "available", reason: null, pointMs: null } };
      } }) });
      try { return await saw; }
      finally { stop(); p.document.removeEventListener(PROXY_EVENTS.MEASURED, listener); }
    };
    const valid = await readSource(100, 17);
    assert.deepEqual(valid.sourceSnapshotAgeRangeMs, { minimumAgeMs: 10, maximumAgeMs: 85, measuredAtBrowser: 200 });
    assert.equal(valid.frameForecast.state, "available");
    const invalid = await readSource(300, undefined);
    assert.equal(invalid.sourceSnapshotAgeRangeMs ?? null, null);
    assert.equal(measurements.length, 2);
  });

function empirical(durationsMs, { now = 120, startedAt = 100, changedScope = scope, video = null } = {}) {
  const done = { state: "done", scope, at: now };
  return forecastFirstAdvancingFrame({ action, now, required: { video: video ?? done,
    audio: done, metadata: done, report: done, gate: done, holds: done }, permission: done,
    presentation: { state: "empirical", scope: changedScope, startedAt, durationsMs } });
}

test("empirical presentation reports sorted support and a relative-loss median from the original playing mark", () => {
  const result = empirical([200, 40, 100]);
  assert.equal(result.state, "forecast");
  assert.equal(result.earliestAt, 140);
  assert.equal(result.latestAt, 300);
  assert.deepEqual(result.support, { startedAt: 100, samples: 3, immediateProbability: 0, minimumMs: 40, maximumMs: 200 });
  assert.equal(result.pointMs, 20, "duration 40 carries more absolute-relative-loss weight than 100 and 200 combined");
  assert.equal(empirical([200, 40, 100], { now: 130 }).pointMs, 10);
});

test("an immediate empirical outcome has no positive point and expired support remains unavailable", () => {
  const mixed = empirical([0, 40], { now: 100 });
  assert.equal(mixed.pointMs, null);
  assert.equal(mixed.state, "forecast");
  assert.equal(mixed.support.immediateProbability, 0.5);
  const expired = empirical([0, 40], { now: 140 });
  assert.equal(expired.state, "unknown");
  assert.equal(expired.pointMs, null);
  assert.equal(empirical([40, 200], { now: 140 }).pointMs, null, "the median itself can expire before maximum support");
});

test("empirical service cannot price an unfinished prerequisite, stale action or invalid observed interval", () => {
  const future = { state: "forecast", scope, earliestAt: 160, latestAt: 160, evidence: { kind: "exact", source: "video" } };
  assert.equal(empirical([40], { video: future }).pointMs, null);
  assert.equal(empirical([40], { changedScope: { ...scope, revision: 2 } }).pointMs, null);
  for (const invalid of [{ startedAt: 99 }, { startedAt: 121 }]) {
    assert.equal(empirical([40], invalid).pointMs, null);
  }
  const invalid = empirical([40, -1]);
  assert.equal(invalid.state, "unknown");
  assert.equal(invalid.reason, "decode-presentation-service-unavailable");
});

test("the final service sample expires before a later seek", { timeout: 10000 }, async t => {
  const p = await page(t);
  await loadingOver(p);
  const endpoints = capture(p, endpointEvent);
  await measurePreparedTail(p, endpoints);
  p.clock.now = 70000;
  p.video.currentTime = 25;
  startSeek(p);
  grantAndPlay(p, endpoints, 70020);
  assert.equal(endpoints.at(-1).forecast.pointMs, null);
});

test("a later seek at a different playback rate cannot reuse an earlier service sample", { timeout: 10000 }, async t => {
  const p = await page(t);
  await loadingOver(p);
  const endpoints = capture(p, endpointEvent);
  await measurePreparedTail(p, endpoints);
  p.clock.now = 300;
  p.video.currentTime = 25;
  p.video.playbackRate = 2;
  startSeek(p);
  grantAndPlay(p, endpoints, 320);
  assert.equal(endpoints.at(-1).forecast.pointMs, null);
});

for (const interruption of ["waiting", "decoder-reset"]) {
  test(`a ${interruption} before the advancing frame invalidates its service sample`, { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    startSeek(p);
    grantAndPlay(p, endpoints, 120);
    p.clock.now = 140;
    if (interruption === "decoder-reset") {
      p.video.webkitAudioDecodedByteCount = 0;
      p.video.dispatchEvent(new Event("progress"));
    } else p.video.dispatchEvent(new Event(interruption));
    frameAt(p, 160, 20.04, 1);
    frameAt(p, 240, 20.08, 2);
    p.clock.now = 300;
    p.video.currentTime = 25;
    startSeek(p);
    grantAndPlay(p, endpoints, 320);
    assert.equal(endpoints.at(-1).forecast.pointMs, null);
  });
}


test("resetting the decoder counter during a prepared seek clears the previously supported point", { timeout: 10000 }, async t => {
  const p = await page(t);
  await loadingOver(p);
  const endpoints = capture(p, endpointEvent);
  await measurePreparedTail(p, endpoints);
  p.clock.now = 300;
  p.video.currentTime = 25;
  startSeek(p);
  grantAndPlay(p, endpoints, 320);
  assert.equal(endpoints.at(-1).forecast.pointMs, 40);
  p.clock.now = 330;
  p.video.webkitAudioDecodedByteCount = 0;
  p.video.dispatchEvent(new Event("progress"));
  assert.equal(endpoints.at(-1).forecast.pointMs, null);
});

test("unscoped source statistics parsed after replacing the attempt are not delivered", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await page(t);
  await loadingOver(p);
  const measurements = capture(p, PROXY_EVENTS.MEASURED);
  let started;
  const parsing = new Promise(resolve => { started = resolve; });
  let finish;
  const body = new Promise(resolve => { finish = resolve; });
  const stop = p.loading.fixtureStats({ fetch: async path => ({ ok: true, json: () => {
    started(new URL(path, "https://proxy.invalid"));
    return body;
  } }) });
  const url = await parsing;
  assert.equal(url.searchParams.has("frameAction"), false);
  p.loading.fixtureBeginAttempt();
  finish({ downloaded: 100 });
  await body;
  await Promise.resolve();
  stop();
  assert.deepEqual(measurements, []);
});

/** Exercise the real Player and WaitingOverlay through the app-state boundary
 * before the canonical first frame. The fake element's play request resolves
 * independently of frame presentation, as it does in the browser. */
async function supportedVisibleTail(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await page(t);
  await loadingOver(p);
  const endpoints = capture(p, endpointEvent);
  await measurePreparedTail(p, endpoints);
  let plays = 0;
  p.video.play = () => { plays += 1; return Promise.resolve(); };
  const root = p.node("#player");
  const overlay = p.node("#player__buffering");
  const line = p.node("#player__buffering-peers");
  const renders = [];
  t.mock.method(console, "debug", message => {
    if (typeof message === "string" && message.startsWith("[wait-estimate]")) {
      renders.push({ message, hidden: root.hidden || overlay.hidden || line.style.visibility === "hidden" });
    }
  });
  p.clock.now = 300;
  p.video.currentTime = 25;
  startSeek(p);
  setFacts({ state: "SWITCHING" });
  assert.equal(plays, 0, "the switching hold has not released playback");
  assert.equal(overlay.hidden, false, "the ordinary waiting view is still visible during the hold");
  p.clock.now = 320;
  setFacts({ state: "ADVANCING" });
  assert.equal(plays, 1, "play starts immediately upon the real gate release, not after the ETA");
  await Promise.resolve();
  p.video.paused = false;
  p.video.dispatchEvent(new Event("playing"));
  const supported = endpoints.at(-1);
  assert.equal(supported.forecast.pointMs, 40, "an observed previous service supports the current tail");
  assert.equal(root.hidden, false);
  assert.match(line.textContent, /0\.040 seconds until playback/);
  return { p, endpoints, overlay, line, renders, supported, plays: () => plays };
}

test("a supported presentation tail is visible to the viewer after real play permission without delaying play", { timeout: 10000 }, async t => {
  const { overlay, renders, plays } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false, "the user can actually see the estimate");
  assert.equal(overlay.hasAttribute("data-frame-countdown"), true, "the advancing estimate does not carry the full loading spinner");
  assert.ok(renders.length > 0);
  assert.ok(renders.every(render => !render.hidden), "numeric display logs correspond to visible text");
  assert.equal(plays(), 1);
});

test("the visible tail is removed on the canonical observed advancing frame, not the play command", { timeout: 10000 }, async t => {
  const { p, endpoints, overlay, line, supported, plays } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false, "the supported tail must have been visible before observing it");
  frameAt(p, 340, 25.04, 3);
  frameAt(p, 350, 25.08, 4);
  assert.equal(endpoints.at(-1).state, "observed");
  assert.equal(overlay.hidden, true);
  assert.doesNotMatch(line.textContent, /until playback/);
  p.send(endpointEvent, { ...supported, forecastRevision: supported.forecastRevision + 100 });
  assert.equal(overlay.hidden, true, "terminal action cannot re-show obsolete countdown");
  assert.equal(plays(), 1);
});

test("invalidating a supported tail clears its visible countdown and rejects older revisions", { timeout: 10000 }, async t => {
  const { p, endpoints, overlay, line, supported, plays } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false, "the supported point must have reached the viewer before invalidation");
  p.clock.now = 330;
  p.video.playbackRate = 2;
  p.video.dispatchEvent(new Event("ratechange"));
  assert.equal(endpoints.at(-1).forecast.pointMs, null);
  assert.equal(overlay.hidden, true);
  assert.doesNotMatch(line.textContent, /until playback/);
  p.send(endpointEvent, supported);
  assert.equal(overlay.hidden, true, "stale supported point cannot reopen the overlay");
  assert.equal(plays(), 1);
});

test("cancelling an advancing tail removes the estimate and cannot restart the element", { timeout: 10000 }, async t => {
  const { p, endpoints, overlay, line, supported, plays } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false, "the tail must be visible while it is pending");
  p.loading.fixtureBeginAttempt();
  assert.equal(endpoints.at(-1).state, "cancelled");
  assert.equal(overlay.hidden, true);
  assert.doesNotMatch(line.textContent, /until playback/);
  p.send(endpointEvent, { ...supported, forecastRevision: supported.forecastRevision + 100 });
  assert.equal(overlay.hidden, true);
  assert.equal(plays(), 1);
});

test("an unobserved countdown expiry hides the advancing tail without starting playback again", { timeout: 10000 }, async t => {
  const { p, overlay, line, plays } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false, "the original point was visible");
  p.clock.now = 361;
  t.mock.timers.tick(100);
  assert.equal(overlay.hidden, true);
  assert.doesNotMatch(line.textContent, /until playback/);
  assert.equal(plays(), 1);
});

test("numeric forecast text in a hidden picker screen is not counted as a rendered estimate", { timeout: 10000 }, async t => {
  const p = await page(t);
  const root = p.node("#player");
  const overlay = p.node("#player__buffering");
  const renders = [];
  t.mock.method(console, "debug", message => {
    if (typeof message === "string" && message.startsWith("[wait-estimate]")) renders.push(message);
  });
  setFacts({ state: "IDLE" });
  assert.equal(root.hidden, true);
  p.send(endpointEvent, { ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
    pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });
  assert.equal(overlay.hidden, true);
  assert.deepEqual(renders, [], "a forecast unseen by the viewer cannot be recorded as its delivered ETA");
});


const supportedEndpoint = () => ({ ...pending(), forecastRevision: 1, forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
  pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });

test("the overlay remains visible and the player still starts when waiting receives the advancing state first", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await page(t, false, true);
  const overlay = p.node("#player__buffering");
  let plays = 0;
  p.video.play = () => { plays += 1; return Promise.resolve(); };
  setFacts({ state: "SWITCHING" });
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.hasAttribute("data-frame-countdown"), false);
  p.send(endpointEvent, supportedEndpoint());
  assert.equal(plays, 0);
  setFacts({ state: "ADVANCING" });
  assert.equal(overlay.hidden, false, "the later Player state listener cannot hide the pending tail");
  assert.equal(overlay.hasAttribute("data-frame-countdown"), true);
  assert.equal(plays, 1, "visible forecast is independent of play permission");
});

test("a visible estimate is logged once per identical presentation, and again if it was hidden then shown", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await page(t);
  const overlay = p.node("#player__buffering");
  const renders = [];
  t.mock.method(console, "debug", message => {
    if (typeof message === "string" && message.startsWith("[wait-estimate]")) renders.push(message);
  });
  setFacts({ state: "SWITCHING" });
  const endpoint = supportedEndpoint();
  p.send(endpointEvent, endpoint);
  p.send(endpointEvent, endpoint);
  assert.equal(renders.length, 1);
  setFacts({ state: "ADVANCING" });
  assert.equal(overlay.hidden, false);
  const prior = renders.length;
  setFacts({ state: "PAUSED" });
  assert.equal(overlay.hidden, true);
  setFacts({ state: "ADVANCING" });
  assert.equal(overlay.hidden, false);
  assert.equal(renders.length, prior + 1, "returning to view is a new presentation, even with an unchanged point");
});

for (const state of ["observed", "cancelled"]) {
  test(`the ${state} first-frame result stops the advancing overlay timer`, { timeout: 10000 }, async t => {
    const timers = new Set();
    t.mock.method(globalThis, "setTimeout", (callback, delay) => {
      const token = { callback, delay };
      timers.add(token);
      return token;
    });
    t.mock.method(globalThis, "clearTimeout", token => timers.delete(token));
    const p = await page(t);
    setFacts({ state: "SWITCHING" });
    const refresh = [...timers].find(token => token.delay === 100);
    assert.ok(refresh, "the visible waiting screen scheduled its next refresh");
    p.send(endpointEvent, supportedEndpoint());
    setFacts({ state: "ADVANCING" });
    p.send(endpointEvent, { action, forecastRevision: 2, at: 100, state, forecast: null,
      ...(state === "observed" ? { observed } : {}) });
    assert.equal(timers.has(refresh), false, "terminal result releases the advancing timer");
  });
}

test("an overlay refresh from a pipeline event cannot display an elapsed deadline", { timeout: 10000 }, async t => {
  const { p, overlay, line } = await supportedVisibleTail(t);
  assert.equal(overlay.hidden, false);
  p.clock.now = 361;
  p.send(WAITING_EVENTS.STEP, { value: "metadata" });
  assert.equal(overlay.hidden, true);
  assert.doesNotMatch(line.textContent, /until playback/);
});

test("a pending tail's spinner-free presentation survives a player reset until its action is replaced", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await page(t);
  const overlay = p.node("#player__buffering");
  const supported = supportedEndpoint();
  setFacts({ state: "SWITCHING" });
  p.send(endpointEvent, supported);
  setFacts({ state: "ADVANCING" });
  assert.equal(overlay.hasAttribute("data-frame-countdown"), true);
  p.send(APP_EVENTS.RESET_TO_PICKER, {});
  assert.equal(overlay.hidden, false, "a reset notification is not yet a replacement app state");
  p.send(endpointEvent, { ...supported, forecastRevision: supported.forecastRevision + 1, state: "cancelled", forecast: null });
  assert.equal(overlay.hidden, true);
});


test("the advancing countdown marker suppresses the loading spinner without suppressing the ordinary spinner", () => {
  const css = readFileSync(new URL("../public/components/player/player.css", import.meta.url), "utf8");
  assert.match(css, /#player__buffering::before\s*\{[^}]*animation:/s);
  assert.match(css, /#player__buffering\[data-frame-countdown\]::before\s*\{[^}]*display:\s*none;/s);
});

function advancingClock(t) {
  const active = new Set();
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    const token = { callback, delay };
    active.add(token);
    return token;
  });
  t.mock.method(globalThis, "clearTimeout", token => active.delete(token));
  return { active, tick() {
    assert.equal(active.size, 1, "exactly one live presentation timer");
    const token = [...active][0];
    active.delete(token);
    token.callback();
  } };
}

test("a prepared native seek in advancing expires without additional media or app-state events",
  { timeout: 10000 }, async t => {
    const timer = advancingClock(t);
    const p = await page(t);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    const states = [];
    onFact("state", (state) => { states.push(state); });
    let plays = 0;
    p.video.play = () => { plays += 1; return Promise.resolve(); };
    setFacts({ state: "ADVANCING" });
    await Promise.resolve();
    await measurePreparedTail(p, endpoints);
    assert.equal(timer.active.size, 0, "the earlier observed action has no remaining presentation timer");
    const overlay = p.node("#player__buffering");
    const line = p.node("#player__buffering-peers");
    const originalPlays = plays;
    p.clock.now = 300;
    p.video.currentTime = 25;
    startSeek(p);
    grantAndPlay(p, endpoints, 320);
    const supported = endpoints.at(-1);
    assert.equal(supported.forecast.pointMs, 40);
    assert.equal(overlay.hidden, false);
    assert.match(line.textContent, /0\.040 seconds until playback/);
    assert.deepEqual(states, ["ADVANCING"], "the prepared seek never entered a waiting state");
    assert.equal(plays, originalPlays, "the forecast must not replay the element");
    p.clock.now = 340;
    timer.tick();
    assert.match(line.textContent, /0\.020 seconds until playback/);
    p.clock.now = 361;
    timer.tick();
    assert.equal(overlay.hidden, true);
    assert.equal(overlay.hasAttribute("data-frame-countdown"), false);
    assert.doesNotMatch(line.textContent, /until playback/);
    assert.equal(timer.active.size, 0, "expired advancing presentation must stop refreshing");
    assert.equal(plays, originalPlays);
  });

test("consecutive advancing actions retain one refresh, use the new deadline, and stop on terminal result",
  { timeout: 10000 }, async t => {
    const timer = advancingClock(t);
    const p = await page(t);
    let plays = 0;
    p.video.play = () => { plays += 1; return Promise.resolve(); };
    setFacts({ state: "ADVANCING" });
    const overlay = p.node("#player__buffering");
    const line = p.node("#player__buffering-peers");
    const first = supportedEndpoint();
    p.send(endpointEvent, first);
    assert.equal(overlay.hidden, false);
    assert.equal(timer.active.size, 1);
    const refresh = [...timer.active][0];
    p.send(endpointEvent, first);
    assert.deepEqual([...timer.active], [refresh], "a duplicated result cannot reset or multiply the refresh");
    p.clock.now = 500;
    const replacement = { ...first, action: { ...first.action, id: "seek-2", startedAt: 500, revision: 2 }, at: 500,
      forecast: { ...first.forecast, earliestAt: 3500, latestAt: 3500, pointMs: 3000 } };
    p.send(endpointEvent, replacement);
    assert.equal(timer.active.size, 1, "replacing an action retains exactly one refresh");
    assert.match(line.textContent, /3\.00 seconds until playback/);
    p.send(endpointEvent, { ...first, forecastRevision: 100 });
    assert.match(line.textContent, /3\.00 seconds until playback/, "stale old action cannot replace the deadline");
    p.clock.now = 2200;
    timer.tick();
    assert.equal(overlay.hidden, false, "the first action's expired deadline cannot hide the replacement");
    assert.match(line.textContent, /1\.30 seconds until playback/);
    p.send(endpointEvent, { ...replacement, forecastRevision: 2, at: 2200, state: "cancelled", forecast: null });
    assert.equal(overlay.hidden, true);
    assert.equal(timer.active.size, 0, "terminal replacement releases the timer");
    assert.equal(plays, 1, "advancing action forecasts never trigger further play commands");
  });

test("advancing refresh cadence is bounded, stops when hidden, and restarts after a new pending action", { timeout: 10000 }, async t => {
  const timer = advancingClock(t);
  const p = await page(t);
  const line = p.node("#player__buffering-peers");
  const overlay = p.node("#player__buffering");
  setFacts({ state: "ADVANCING" });
  assert.equal(timer.active.size, 0, "unknown endpoint has no advancing timer");
  const first = supportedEndpoint();
  p.send(endpointEvent, { ...first, forecast: { ...first.forecast, earliestAt: 5100, latestAt: 5100, pointMs: 5000 } });
  assert.equal([...timer.active][0]?.delay, 100, "long estimates refresh within 100ms");
  setFacts({ state: "PAUSED" });
  assert.equal(timer.active.size, 0, "hidden estimate releases its timer");
  setFacts({ state: "ADVANCING" });
  assert.equal(timer.active.size, 1, "visible estimate restarts after becoming hidden");
  p.send(endpointEvent, { ...first, forecastRevision: 2 });
  p.clock.now = 2090;
  timer.tick();
  assert.match(line.textContent, /0\.010 seconds until playback/);
  assert.equal([...timer.active][0]?.delay, 1, "short estimates cannot schedule submillisecond refreshes");
  p.clock.now = 2101;
  timer.tick();
  assert.equal(timer.active.size, 0);
  assert.equal(overlay.hidden, true);
  const replacement = { ...first, action: { ...first.action, id: "seek-2", startedAt: 2101, revision: 2 }, at: 2101,
    forecast: { ...first.forecast, earliestAt: 2151, latestAt: 2151, pointMs: 50 } };
  p.send(endpointEvent, replacement);
  assert.equal([...timer.active][0]?.delay, 2, "new short action starts a fresh proportional refresh");
  p.send(endpointEvent, { ...replacement, forecastRevision: 2, forecast: null });
  assert.equal(timer.active.size, 0, "invalidated point releases the timer before its deadline");
  assert.equal(overlay.hidden, true);
});

function actualActions(p, phase) {
  return p.traces.filter(record => record.version === 2 && record.event === "action" && record.phase === phase);
}

test("actual evidence uses the canonical open origin through retry and records only the advancing frame",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    p.clock.now = 130;
    p.loading.fixtureBeginOpen(100);
    const first = endpoints.at(-1).action;
    frameAt(p, 140, 20.04, 1);
    const obsolete = [...p.video.callbacks.values()][0];
    p.clock.now = 150;
    p.loading.fixtureBeginAttempt();
    obsolete?.(155, { mediaTime: 20.08, presentedFrames: 2 });
    p.clock.now = 170;
    p.loading.fixtureBeginOpen(100);
    const retry = endpoints.at(-1).action;
    frameAt(p, 200, 20.04, 3);
    frameAt(p, 240, 20.08, 4);
    assert.equal(frames.length, 1);
    const begun = actualActions(p, "begin").find(row => row.action === first.id);
    assert.equal(begun?.originAt, 100, "the trace records original intent, not the owner attachment time");
    assert.equal(begun.revision, first.revision);
    assert.ok(typeof begun.page === "string" && begun.page.length > 0);
    assert.equal(actualActions(p, "revise").find(row => row.action === first.id && row.revision === retry.revision)?.originAt, 100);
    const terminal = actualActions(p, "end").filter(row => row.action === first.id && row.outcome === "success");
    assert.equal(terminal.length, 1);
    assert.equal(terminal[0].revision, retry.revision);
    assert.equal(terminal[0].originAt, frames[0].action.startedAt);
    assert.equal(terminal[0].at, frames[0].frameAt);
  });

test("actual evidence separates same-target new seek intent from an older completed seek",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    startSeek(p);
    const first = endpoints[0].action;
    frameAt(p, 140, 20.04, 1);
    frameAt(p, 180, 20.08, 2);
    p.clock.now = 300;
    p.video.currentTime = 20;
    startSeek(p);
    const second = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.notEqual(second.id, first.id, "the completed gesture cannot own another user seek");
    frameAt(p, 340, 20.04, 3);
    frameAt(p, 380, 20.08, 4);
    const starts = actualActions(p, "begin");
    assert.deepEqual(starts.map(row => [row.action, row.originAt]), [[first.id, 100], [second.id, 300]],
      "actual event stream identifies each new gesture and its original clock mark");
  });

test("actual evidence on and off leaves the canonical playback result and visible overlay unchanged",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    frameAt(p, 140, 20.04, 1);
    frameAt(p, 180, 20.08, 2);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].elapsedMs, 40);
    const baseline = p.node("#player__buffering").hidden;
    const before = p.traces.length;
    waitTrace.enabled = false;
    p.clock.now = 300;
    p.video.currentTime = 20;
    startSeek(p);
    frameAt(p, 340, 20.04, 3);
    frameAt(p, 380, 20.08, 4);
    assert.equal(frames.length, 2);
    assert.equal(frames[1].elapsedMs, frames[0].elapsedMs);
    assert.equal(p.node("#player__buffering").hidden, baseline);
    assert.equal(p.traces.length, before);
    assert.ok(actualActions(p, "begin").length, "opt-in stream records the action without changing the existing result");
  });

test("actual evidence binds a real transport request to its current viewer action and seek",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p, { preserveSessionBinding: true });
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    const endpoints = capture(p, endpointEvent);
    const headers = [];
    const transport = ProxyTransport.fromWebRtc({
      isOpen: true, fetch: async (path, options) => {
        headers.push(new Headers(options.headers));
        if (path.includes("/files?")) return { ok: true, status: 200, json: async () => ({ files: [{ index: 0, isVideo: true }], items: [{ fileIndex: 0 }] }) };
        return problemResponse(503);
      }
    });
    waitTrace.begin("torrent-file", 80);
    waitTrace.attempt(0, 80, true);
    p.loading.fixtureBeginOpen(80);
    const first = endpoints.at(-1).action;
    await p.loading.fixtureFileList(transport);
    const stop = p.loading.fixtureStats(transport);
    stop();
    assert.equal(headers.length, 2);
    const contexts = headers.map(value => JSON.parse(value.get("x-ttv-actual-context") ?? "null"));
    assert.ok(contexts.every(Boolean), "each outgoing request carries its actual-action context");
    assert.ok(contexts.every(value => value.action === first.id && value.revision === first.revision));
    assert.ok(contexts.every(value => Object.hasOwn(value, "seekId") && value.seekId === null), "no seek is written yet");
    assert.equal(contexts[0].page, contexts[1].page);
    assert.ok(typeof contexts[0].page === "string" && contexts[0].page);
    assert.notEqual(contexts[0].request, contexts[1].request);
    assert.ok(headers.every(value => value.get("x-ttv-wait-operation")), "existing measurement headers remain alongside the context");
    const identities = p.traces.filter(record => record.version === 2 && record.event === "identity");
    assert.ok(contexts.every(value => identities.some(row => row.action === value.action && row.request === value.request)),
      "the actual context has explicit browser-side identity edges");
  });

test("actual evidence keeps a retry's cancelled callback from ending the replacement open",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const first = endpoints.at(-1).action;
    frameAt(p, 140, 20.04, 1);
    const obsolete = [...p.video.callbacks.values()][0];
    p.clock.now = 200;
    p.loading.fixtureBeginAttempt();
    startSeek(p);
    const replacement = endpoints.at(-1).action;
    assert.notEqual(replacement.id, first.id);
    obsolete?.(210, { mediaTime: 20.08, presentedFrames: 2 });
    const old = actualActions(p, "end").find(row => row.action === first.id);
    assert.ok(old && ["cancelled", "superseded"].includes(old.outcome), "retired action has an explicit non-success outcome");
    assert.equal(actualActions(p, "end").some(row => row.action === replacement.id && row.outcome === "success"), false);
    frameAt(p, 240, 20.04, 3);
    frameAt(p, 280, 20.08, 4);
    assert.equal(actualActions(p, "end").filter(row => row.action === replacement.id && row.outcome === "success").length, 1);
  });

test("actual evidence starts the selected playlist file at choice, not the earlier torrent input",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    waitTrace.begin("torrent-file", 100);
    p.clock.now = 600;
    waitTrace.attempt(0, 600, false);
    p.loading.fixtureBeginOpen(600);
    const scope = endpoints.at(-1).action;
    frameAt(p, 640, 20.04, 1);
    frameAt(p, 680, 20.08, 2);
    const start = actualActions(p, "begin").find(row => row.action === scope.id);
    assert.equal(start?.originAt, 600, "playlist thinking time belongs outside the file wait");
    assert.equal(actualActions(p, "end").find(row => row.action === scope.id && row.outcome === "success")?.at, 640);
  });

test("actual evidence retains one action through media reconnect and records the renewed scope",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p, { recoveryFixture: true });
    const endpoints = capture(p, endpointEvent);
    startSeek(p);
    const original = endpoints.at(-1).action;
    frameAt(p, 140, 20.04, 1);
    p.clock.now = 160;
    p.loading.fixtureBeginAttempt();
    await p.loading.fixtureRebuild();
    const renewed = endpoints.filter(value => value.state === "pending").at(-1).action;
    frameAt(p, 200, 20.08, 2);
    frameAt(p, 240, 20.12, 3);
    assert.equal(actualActions(p, "begin").filter(row => row.action === original.id).length, 1,
      "the reconnect must not begin a new viewer action");
    assert.equal(actualActions(p, "revise").find(row => row.action === original.id && row.revision === renewed.revision)?.originAt, 100);
    assert.equal(actualActions(p, "end").filter(row => row.action === original.id && row.outcome === "success").length, 1);
  });

function controllerSeekIntent(p, seconds) {
  const controller = p.node("#player__controller");
  p.document.getElementById = id => p.node(`#${id}`);
  const intent = new CustomEvent("mediaseekrequest", { detail: seconds, bubbles: true, composed: true });
  // The existing DOM fixture has independent EventTargets; the browser's
  // composed path supplies the real controller origin at the document edge.
  intent.composedPath = () => [controller, p.document];
  p.document.dispatchEvent(intent);
}

test("actual evidence gives a new explicit same-target overlapping seek its own gesture origin",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    // The viewer's store as far as a seek goes: a new one ends the one before as superseded, and its
    // answer comes when the test gives it.
    const written = [];
    const viewing = Object.assign(storeWithSeek(() => written.at(-1) ?? null), { seek(positionSeconds) {
      written.at(-1)?.end("superseded");
      const seek = { id: `seek-${written.length + 1}`, positionSeconds, state: "waiting" };
      const ended = new Promise(resolve => { seek.end = resolve; });
      written.push(seek);
      return { id: seek.id, ended };
    } });
    const edge = {
      viewing,
      seekProgress: { state: "running", playbackReadiness: {
        version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0, reserveSeconds: 6
      } }
    };
    await loadingOver(p, edge);
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    const released = new Promise(resolve => {
      p.document.addEventListener(APP_EVENTS.SIGNAL, event => {
        if (event.detail?.event === "SWITCH_FINISHED") resolve();
      });
    });
    controllerSeekIntent(p, 20);
    const original = endpoints.at(-1)?.action;
    assert.equal(original?.startedAt, 100);
    frameAt(p, 140, 20.04, 1);
    const stale = [...p.video.callbacks.values()][0];
    p.clock.now = 150;
    // A second explicit controller gesture asks for the exact same target
    // while the earlier viewer gesture and its required report remain pending.
    controllerSeekIntent(p, 20);
    stale?.(160, { mediaTime: 20.08, presentedFrames: 2 });
    assert.deepEqual(written.map(seek => seek.positionSeconds), [20, 20], "each gesture writes its own seek");
    const starts = actualActions(p, "begin");
    p.clock.now = 170;
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    assert.equal(endpoints.at(-1).report.required, true, "the end of the superseded seek must not satisfy the new request");
    assert.deepEqual(frames, [], "no callback may complete while the new report and continuity gate are pending");
    const earlySuccess = actualActions(p, "end").filter(row => row.action === starts[1]?.action && row.outcome === "success");
    p.clock.now = 180;
    written[1].state = "answered";
    written[1].end("adopted");
    await released;
    assert.equal(endpoints.at(-1).report.required, false, "the current report and real readiness gate have released");
    frameAt(p, 200, 20.04, 3);
    frameAt(p, 240, 20.08, 4);
    assert.equal(frames.length, 1, "the real frame owner completes after the fake boundaries supply report and readiness");
    assert.deepEqual(starts.map(row => row.originAt), [100, 150],
      "an explicit second gesture is not a revision or a duplicated native seeking observation");
    assert.notEqual(starts[1].action, starts[0].action);
    assert.ok(actualActions(p, "end").some(row => row.action === starts[0].action && row.outcome === "superseded"));
    assert.deepEqual(earlySuccess, []);
    assert.equal(frames.filter(row => row.action.id === starts[1].action).length, 1);
    assert.equal(actualActions(p, "end").find(row => row.action === starts[1].action && row.outcome === "success")?.at, 200);
  });

test("actual evidence begins at the actual audio picture hold, and ends only on the newly applied track's frame",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    let resolveAudio;
    const edge = { recoveryFixture: true, appliedAudio: 0,
      prepareAudio: new Promise(resolve => { resolveAudio = resolve; }) };
    const ranges = await loadingOver(p, edge);
    await p.loading.fixtureStartHls();
    const signals = capture(p, APP_EVENTS.SIGNAL);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    p.loading.fixtureBeginOpen(100);
    frameAt(p, 140, 20.04, 1);
    frameAt(p, 180, 20.08, 2);
    assert.equal(frames.length, 1);
    p.clock.now = 300;
    await p.loading.fixtureSelectAudio(0);
    assert.ok(!signals.some(row => row.event === "SWITCH_REQUESTED"), "selecting the playing track does not stop the picture");
    const before = actualActions(p, "begin").length;
    p.clock.now = 400;
    const choose = p.loading.fixtureSelectAudio(1);
    assert.ok(signals.some(row => row.event === "SWITCH_REQUESTED"), "real producer holds the picture before preparation");
    const held = actualActions(p, "begin").slice(before);
    p.clock.now = 450;
    resolveAudio(true);
    await choose;
    assert.equal(edge.requestedAudio, 1);
    assert.equal(held.length, 1, "picture-stopping change starts a new actual viewer wait even after the open completed");
    assert.equal(held[0].originAt, 400);
    assert.equal(actualActions(p, "end").filter(row => row.action === held[0].action && row.outcome === "success").length, 0);
    edge.appliedAudio = 1;
    p.clock.now = 500;
    ranges.audio = [{ start: 20, end: 30 }];
    edge.hlsOptions.onAudioSwitched(1);
    frameAt(p, 520, 20.12, 3);
    frameAt(p, 560, 20.16, 4);
    const terminal = actualActions(p, "end").filter(row => row.action === held[0].action && row.outcome === "success");
    assert.equal(terminal.length, 1);
    assert.equal(terminal[0].at, 520);
  });

test("actual evidence explicitly joins pre-file input identity to the later real frame owner",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    waitTrace.begin("torrent-file", 100);
    const beforeFile = p.traces.slice();
    p.clock.now = 400;
    waitTrace.attempt(0, 100, true);
    p.loading.fixtureBeginOpen(100);
    const owner = endpoints.at(-1).action;
    const input = beforeFile.find(row => row.version === 2 && typeof row.input === "string" && row.at === 100);
    assert.ok(input, "pre-file input mark has an opaque identity");
    assert.ok(p.traces.some(row => row.version === 2 && row.event === "identity" &&
      row.input === input.input && row.action === owner.id),
      "the frame owner attaches by explicit evidence, not by nearest timestamp");
    assert.equal(actualActions(p, "begin").find(row => row.action === owner.id)?.originAt, 100);
  });

test("actual evidence distinguishes two native pointer gestures while coalescing updates within one",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    p.document.getElementById = id => p.node(`#${id}`);
    function pointer(type) {
      const event = new Event(type);
      event.composedPath = () => [p.video, p.document];
      p.document.dispatchEvent(event);
    }
    pointer("pointerdown");
    startSeek(p);
    p.clock.now = 120;
    p.video.currentTime = 21;
    startSeek(p);
    pointer("pointerup");
    await Promise.resolve();
    p.clock.now = 150;
    pointer("pointerdown");
    p.video.currentTime = 22;
    startSeek(p);
    pointer("pointerup");
    await Promise.resolve();
    const starts = actualActions(p, "begin");
    assert.deepEqual(starts.map(row => row.originAt), [100, 150], "two native gestures are distinct despite pending playback");
    assert.ok(actualActions(p, "revise").some(row => row.action === starts[0].action && row.originAt === 100),
      "target updates within the first pointer gesture preserve its original clock mark");
    assert.ok(actualActions(p, "end").some(row => row.action === starts[0].action && row.outcome === "superseded"));
    const inputs = p.traces.filter(row => row.version === 2 && row.event === "input" && row.phase === "begin" && row.kind === "seek");
    assert.deepEqual(inputs.map(row => row.originAt), [100, 150]);
    assert.ok(starts.every(start => p.traces.some(row => row.version === 2 && row.event === "identity" && row.action === start.action && inputs.some(input => input.input === row.input))));
  });

for (const presentId of [null, "seek-a"]) {
test(`actual evidence binds the real loading owner and overlay sequence to the viewer scope ${presentId ? "under a seek" : "before a seek"}`,
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t, true);
    const rawSourceKey = "torrent:fixture-sensitive-source";
    await loadingOver(p, { preserveSessionBinding: true, sourceKey: rawSourceKey,
      viewing: storeWithSeek(() => presentId === null ? null : { id: presentId, positionSeconds: 20, state: "answered" }) });
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const owner = endpoints.at(-1).action;
    setFacts({ state: "OPENING" });
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0, startedAt: 100, originalOpen: true });
    const links = p.traces.filter(row => row.version === 2 && row.event === "identity" && row.action === owner.id);
    const sourceAlias = links.find(row => row.source !== undefined)?.source;
    assert.match(sourceAlias ?? "", /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/, "the source owner gives an explicit bounded opaque association");
    assert.notEqual(sourceAlias, rawSourceKey, "the browser never writes a raw torrent source key into an actual record");
    assert.ok(links.some(row => row.file === 0), "file identity is not inferred from request timing");
    assert.deepEqual(links.filter(row => Number.isSafeInteger(row.overlaySequence)).map(row => row.overlaySequence), [1, 2],
      "both the waiting state and the file-choice boundary attach their real overlay sequences");
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    let header;
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
      header = new Headers(options.headers).get("x-ttv-actual-context"); return { ok: true, status: 200 };
    } });
    await transport.fetch("/api/status");
    const context = JSON.parse(header ?? "null");
    assert.equal(context?.consumer, "fixture", "plain transport requests use the Loading session owner");
    assert.ok(Object.hasOwn(context, "seekId"), "the seek is a written key also when there is none");
    assert.equal(context.seekId, presentId);
    p.clock.now = 200;
    p.loading.fixtureBeginAttempt();
    p.loading.fixtureBeginOpen(100);
    const revised = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.equal(revised.id, owner.id);
    assert.ok(revised.revision > owner.revision, "retry advances the revision on the original viewer action");
    assert.ok(p.traces.some(row => row.version === 2 && row.event === "identity" && row.action === revised.id &&
      row.revision === revised.revision && row.source === sourceAlias), "the same source has one opaque alias across action revisions");
    assert.ok(!p.traces.filter(row => row.version === 2).some(row => JSON.stringify(row).includes(rawSourceKey)),
      "no actual record discloses the raw source identity");
  });
}

for (const presentId of [null, "seek-a"]) {
test(`actual evidence records the real file-list producer's response bracket instead of a guessed sample ${presentId ? "under a seek" : "before a seek"}`,
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p, { preserveSessionBinding: true,
      viewing: storeWithSeek(() => presentId === null ? null : { id: presentId, positionSeconds: 20, state: "answered" }) });
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const action = endpoints.at(-1).action;
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (path, options) => {
      const params = new URL(path, "https://proxy.invalid").searchParams;
      p.clock.now = 200;
      return { ok: true, status: 200, json: async () => ({ files: [{ index: 0, isVideo: true,
        frameForecast: { endpoint: "first-advancing-audio-ready-frame", action: { id: action.id, revision: action.revision },
          requestRevision: Number(params.get("frameRequest")), sourceKey: "fixture", fileIndex: 0, seekId: presentId,
          phase: "file", state: "available", reason: null, pointMs: null } }], items: [{ fileIndex: 0 }],
        sourceSnapshotTransport: { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 1000,
          snapshotStartedAtProxyMs: 1010, snapshotCompletedAtProxyMs: 1020, responsePreparedAtProxyMs: 1030,
          traceClock: { ...JSON.parse(new Headers(options.headers).get("x-ttv-actual-context") ?? "null"),
            owner: "11111111-2222-4333-8444-555555555555", epoch: "7" } }
      }) };
    } });
    await p.loading.fixtureFileList(transport);
    const clock = p.traces.find(row => row.version === 2 && row.event === "clock" && row.action === action.id);
    assert.ok(clock, "the real file reader records the received sample in its own action");
    assert.deepEqual([clock.sentAt, clock.receiptAt, clock.ageMinMs, clock.ageMaxMs], [100, 200, 10, 90]);
    assert.deepEqual([clock.revision, clock.seekId], [action.revision, presentId], "file-list producer records its exact viewer scope");
  });
}

test("actual evidence records the file list's answer to a request that was left with its reason and no age",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    let present = { id: "seek-a", positionSeconds: 20, state: "answered" };
    await loadingOver(p, { preserveSessionBinding: true, viewing: storeWithSeek(() => present) });
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const action = endpoints.at(-1).action;
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (path, options) => {
      const params = new URL(path, "https://proxy.invalid").searchParams;
      p.clock.now = 200;
      present = { id: "seek-b", positionSeconds: 40, state: "waiting" };
      return { ok: true, status: 200, json: async () => ({ files: [{ index: 0, isVideo: true,
        frameForecast: { endpoint: "first-advancing-audio-ready-frame", action: { id: action.id, revision: action.revision },
          requestRevision: Number(params.get("frameRequest")), sourceKey: "fixture", fileIndex: 0, seekId: "seek-a",
          phase: "file", state: "available", reason: null, pointMs: null } }], items: [{ fileIndex: 0 }],
        sourceSnapshotTransport: { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 1000,
          snapshotStartedAtProxyMs: 1010, snapshotCompletedAtProxyMs: 1020, responsePreparedAtProxyMs: 1030,
          traceClock: { ...JSON.parse(new Headers(options.headers).get("x-ttv-actual-context") ?? "null"),
            owner: "11111111-2222-4333-8444-555555555555", epoch: "7" } }
      }) };
    } });
    await p.loading.fixtureFileList(transport);
    const clock = p.traces.find(row => row.version === 2 && row.event === "clock" && row.action === action.id);
    assert.ok(clock, "the answer to a request that was left is recorded too");
    assert.deepEqual([clock.seekId, clock.reason], ["seek-a", "stale-revision"]);
    assert.ok(!("ageMinMs" in clock) && !("ageMaxMs" in clock), "it states no age");
  });

for (const left of [false, true]) {
test(`actual evidence records the source statistics' answer ${left ? "to a request that was left with its reason and no age" : "with the response bracket of its seek"}`,
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t, true);
    let present = { id: "seek-a", positionSeconds: 20, state: "answered" };
    await loadingOver(p, { preserveSessionBinding: true, viewing: storeWithSeek(() => present) });
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const action = endpoints.at(-1).action;
    let parsed;
    const read = new Promise(resolve => { parsed = resolve; });
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (path, options) => {
      const params = new URL(path, "https://proxy.invalid").searchParams;
      p.clock.now = 200;
      if (left) present = { id: "seek-b", positionSeconds: 40, state: "waiting" };
      return { ok: true, status: 200, json: async () => { setImmediate(parsed); return {
        frameForecast: { endpoint: "first-advancing-audio-ready-frame", action: { id: action.id, revision: action.revision },
          requestRevision: Number(params.get("frameRequest")), sourceKey: "fixture", fileIndex: 0, seekId: "seek-a",
          phase: "source", state: "available", reason: null, pointMs: null },
        sourceSnapshotTransport: { clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 1000,
          snapshotStartedAtProxyMs: 1010, snapshotCompletedAtProxyMs: 1020, responsePreparedAtProxyMs: 1030,
          traceClock: { ...JSON.parse(new Headers(options.headers).get("x-ttv-actual-context") ?? "null"),
            owner: "11111111-2222-4333-8444-555555555555", epoch: "7" } }
      }; } };
    } });
    const stop = p.loading.fixtureStats(transport);
    await read;
    stop();
    const clock = p.traces.find(row => row.version === 2 && row.event === "clock" && row.action === action.id);
    assert.ok(clock, "the source statistics reader records the answer in its own action");
    assert.deepEqual([clock.seekId, clock.reason, clock.ageMinMs, clock.ageMaxMs],
      left ? ["seek-a", "stale-revision", undefined, undefined] : ["seek-a", undefined, 10, 90]);
  });
}

test("actual evidence states the present seek of the page in each request, also while it is not answered",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    let present = null;
    await loadingOver(p, { preserveSessionBinding: true, viewing: storeWithSeek(() => present) });
    const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
    const contexts = [];
    const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async (_path, options) => {
      contexts.push(JSON.parse(new Headers(options.headers).get("x-ttv-actual-context") ?? "null"));
      return { ok: true, status: 200 };
    } });
    waitTrace.begin("torrent-file", 100);
    await transport.fetch("/api/status");
    p.loading.fixtureBeginOpen(100);
    for (const [id, state] of [["seek-a", "answered"], ["seek-b", "waiting"], ["seek-c", "refused"]]) {
      present = { id, positionSeconds: 20, state };
      await transport.fetch("/api/status?seekId=named-by-the-address&generation=9");
    }
    assert.ok(contexts.every(Boolean), "each request carries its context");
    assert.ok(contexts.every(value => Object.hasOwn(value, "seekId")), "the seek is a written key also when there is none");
    assert.deepEqual(contexts.map(value => value.seekId), [null, "seek-a", "seek-b", "seek-c"]);
    const identities = p.traces.filter(row => row.version === 2 && row.event === "identity");
    assert.deepEqual(contexts.map(value => identities.find(row => row.request === value.request)?.seekId),
      [null, "seek-a", "seek-b", "seek-c"]);
  });

test("actual evidence records a real ended element before any advancing frame as no-frame",
  { timeout: 10000 }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const action = endpoints.at(-1).action;
    p.clock.now = 150;
    p.video.ended = true;
    p.video.dispatchEvent(new Event("ended"));
    const terminal = actualActions(p, "end").filter(row => row.action === action.id);
    assert.deepEqual(terminal.map(row => row.outcome), ["no-frame"], "a media end is not a successful first frame");
  });

test("actual evidence retains original action through a retryable timeout and media rebuild",
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t, true);
    await loadingOver(p, { recoveryFixture: true, manualRetry: true });
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const original = endpoints.at(-1).action;
    frameAt(p, 140, 20.04, 1);
    const staleFrame = [...p.video.callbacks.values()][0];
    assert.ok(staleFrame, "the failed attempt has an outstanding presented-frame callback");
    p.clock.now = 150;
    p.loading.fixtureFail(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    const ended = actualActions(p, "end").find(row => row.action === original.id);
    p.clock.now = 200;
    const ready = new Promise(resolve => p.document.addEventListener(LOADING_EVENTS.PLAYBACK_READY, resolve, { once: true }));
    p.send(APP_EVENTS.RETRY_PLAYBACK);
    await ready;
    const resumed = endpoints.filter(value => value.state === "pending").at(-1).action;
    staleFrame(210, { mediaTime: 20.08, presentedFrames: 2 });
    const oldCompletion = actualActions(p, "end").find(row => row.action === original.id && row.outcome === "success");
    frameAt(p, 240, 20.08, 3);
    frameAt(p, 280, 20.12, 4);
    assert.equal(ended?.outcome, "timeout", "the failed attempt has an explicit terminal reason");
    assert.equal(resumed.id, original.id, "retry keeps the original viewer action rather than charging from recovery");
    assert.equal(actualActions(p, "begin").filter(row => row.action === original.id).length, 1, "retry must not begin the same action a second time");
    assert.equal(actualActions(p, "revise").find(row => row.action === original.id)?.originAt, 100);
    assert.equal(oldCompletion, undefined, "the failed attempt's late presentation cannot finish the retry");
    const retry = actualActions(p, "revise").find(row => row.action === original.id && row.revision > ended.revision);
    assert.ok(retry, "retry opens a strictly higher revision");
    // Close the actual page emitter through its existing normal close
    // boundary and replay the records that crossed the serialization edge.
    waitTrace.actual?.close();
    const rows = p.traces.filter(row => row.version === 2).map(row => JSON.parse(JSON.stringify(row)));
    assert.equal(rows.at(-1)?.event, "stream");
    assert.equal(rows.at(-1)?.phase, "end");
    const contract = await import("@torrent-tv/contract/envelope.js");
    const replay = contract.reconstructActualTrace(rows);
    assert.ok(!replay.reasons.includes("conflicting-terminal"), `a real retried action must replay as one lifecycle: ${JSON.stringify(replay.reasons)}`);
    assert.equal(retry.kind, "retry", "a post-terminal higher revision explicitly identifies a retry");
    const action = replay.actions.find(row => row.action === original.id);
    assert.ok(action);
    assert.ok(action.events.every(row => row.originAt === 100));
    assert.deepEqual(action.events.filter(row => row.phase === "end").map(row => row.outcome), ["timeout", "success"]);
    assert.equal(action.events.at(-1).revision, resumed.revision);
    assert.equal(replay.complete, true, JSON.stringify(replay.reasons));
    assert.equal(actualActions(p, "end").find(row => row.action === original.id && row.outcome === "success")?.at, 240);
  });

test("actual evidence marks the real media-file choice before asynchronous playback preparation",
  { timeout: 10000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const p = await page(t, true);
    await loadingOver(p, { recoveryFixture: true });
    p.loading.fixtureBeginOpen(100);
    p.clock.now = 300;
    const ready = new Promise(resolve => p.document.addEventListener(LOADING_EVENTS.PLAYBACK_READY, resolve, { once: true }));
    p.send(PLAYER_EVENTS.SELECT_MEDIA_FILE, { fileIndex: 0 });
    const beforePreparation = p.traces.slice();
    p.clock.now = 400;
    await ready;
    const selected = beforePreparation.find(row => row.version === 2 && row.event === "input" && row.phase === "begin" && row.kind === "playlist");
    assert.equal(selected?.originAt, 300, "the user's real selection mark precedes preparation and is not recreated later");
    const action = actualActions(p, "begin").find(row => row.originAt === 300);
    assert.ok(action, "the resulting action starts at the selection rather than preparation");
  });
test("a seek that waits across a reconnect is not made again, and its answer on the new connection settles its report", bounded, async t => {
  const { whole, proxy, frames } = await openFilm(t);
  await nativeSeek(whole, 900);
  const before = frames.pending.action;
  await whole.pass(300);
  const { id } = proxy.viewing.seek;
  const next = new ProxyProcess({ answers: false });
  next.sessions.add(proxy.sessionId);
  await whole.lose(next);
  await whole.until(() => next.viewing.seeks.length > 0, "the new connection has the seek");
  assert.equal(frames.pending.report.required, true, "the reconnect itself settles nothing");
  next.viewing.answer();
  await whole.pass(1_000);
  assert.deepEqual(next.viewing.seeks.map((seek) => seek.id), [id], "the same seek and no other");
  assert.equal(frames.pending.action.id, before.id);
  assert.equal(frames.pending.action.targetSeconds, 900);
  assert.deepEqual(frames.pending.report, settledReport);
});

function observationRows(p, event) {
  return p.traces.filter(row => row.version === 2 && row.event === event);
}

for (const [direction, from, target] of [["forward", 10, 20], ["reverse", 30, 20]]) {
  test(`a prepared ${direction} seek measures its first motion independently of the report`,
    { ...bounded }, async t => {
      const p = await page(t, true);
      await loadingOver(p);
      const endpoints = capture(p, endpointEvent);
      const complete = capture(p, PLAYER_EVENTS.FIRST_FRAME);
      p.video.currentTime = from;
      p.video.currentTime = target;
      startSeek(p);
      const { action: intent } = endpoints.at(-1);
      const firstAt = 140;
      const confirmationAt = 180;
      frameAt(p, firstAt, target + 0.04, 1);
      frameAt(p, 160, target + 0.04, 1);
      assert.deepEqual(complete, [], "a repeated callback confirms no motion");
      frameAt(p, confirmationAt, target + 0.08, 2);
      assert.deepEqual(complete.map(({ frameAt, confirmedAt }) => [frameAt, confirmedAt]), [[firstAt, confirmationAt]]);

      const rows = observationRows(p, "frame-observation");
      assert.deepEqual(rows.filter(row => row.phase === "media-event" && row.state === "seeking")
        .map(row => [row.action, row.revision, row.at, row.mediaTime]), [[intent.id, intent.revision, intent.startedAt, target]],
      "the native event belongs to the action it created");
      const own = rows.filter(row => row.action === intent.id);
      const started = own.find(row => row.phase === "intent");
      assert.deepEqual([started?.startedAt, started?.targetSeconds, started?.prepared], [intent.startedAt, target, true]);
      const skipped = own.find(row => row.phase === "report-skipped");
      assert.ok(skipped?.reason, "evidence explains why the report was not required");
      assert.ok(!own.some(row => row.phase === "report-acknowledged" && row.at <= firstAt));
      const confirmed = own.filter(row => row.phase === "confirmed");
      assert.deepEqual(confirmed.map(row => [row.frameAt, row.confirmedAt]), [[firstAt, confirmationAt]]);
      assert.ok(own.some(row => row.phase === "candidate" && row.frameAt === firstAt &&
        row.mediaTime === target + 0.04 && row.presentedFrames === 1));
    });
}

test("permission denial without a callback is evidence of external waiting and no frame",
  { ...bounded }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const complete = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    const error = Object.assign(new Error("a gesture is needed"), { name: "NotAllowedError" });
    p.video.playResult = Promise.reject(error);
    p.video.playResult.catch(() => {});
    startSeek(p);
    p.clock.now = 125;
    setFacts({ state: "ADVANCING" });
    await p.video.playResult.catch(() => {});
    await Promise.resolve();
    assert.deepEqual(complete, []);
    const rows = observationRows(p, "frame-observation");
    assert.deepEqual(rows.filter(row => row.phase === "play").map(row => [row.state, row.at]),
      [["called", 125], ["rejected", 125]], "the play call and its rejected promise are separate marks");
    assert.ok(rows.some(row => row.phase === "permission" && row.state === "external" && row.at === 125));
    assert.ok(!rows.some(row => row.phase === "confirmed"));
  });

const exactEndpoint = (action, at, deadline, forecastRevision) => ({
  ...pending(action), at, forecastRevision,
  forecast: { state: "forecast", pointMs: deadline - at, earliestAt: deadline, latestAt: deadline,
    reason: null, releaseEarliestAt: at, releaseLatestAt: at }
});

test("the overlay attributes one rounded render and its expiry to the estimate it showed",
  { ...bounded }, async t => {
    advancingClock(t);
    const p = await page(t, true);
    waitTrace.actual.frame(action, null);
    const overlay = p.node("#player__buffering");
    const text = p.node("#player__buffering-peers");
    setFacts({ state: "OPENING" });
    const first = exactEndpoint(action, 100, 2300, 1);
    p.send(endpointEvent, first);
    p.send(endpointEvent, { ...first });
    assert.equal(overlay.hidden, false);
    const label = text.textContent.split("\n").at(-1);
    assert.equal(label, "2.20 seconds until playback");
    p.clock.now = 2300;
    p.send(WAITING_EVENTS.STEP, { value: "metadata" });
    assert.doesNotMatch(text.textContent, /until playback/);

    const rows = observationRows(p, "display-observation");
    const cleared = rows.filter(row => row.phase === "cleared" && row.forecastRevision === 1);
    assert.deepEqual(cleared.map(row => [row.at, row.reason, row.visible]), [[2300, "expired", false]],
      "the displayed estimate expires at its deadline and is no longer visible");
    const rendered = rows.filter(row => row.phase === "rendered");
    assert.deepEqual(rendered.map(row => [row.at, row.forecastRevision, row.deadline, row.rawSeconds, row.label,
      row.visible, row.paintObserved]), [[100, 1, 2300, 2.2, label, true, false]]);
  });

test("the display records a hidden estimate and a no-number replacement without claiming a render",
  { ...bounded }, async t => {
    advancingClock(t);
    const p = await page(t, true);
    waitTrace.actual.frame(action, null);
    setFacts({ state: "OPENING" });
    p.node("#player").hidden = true;
    p.send(endpointEvent, exactEndpoint(action, 100, 800, 1));
    p.clock.now = 150;
    p.send(endpointEvent, { ...pending(action), at: 150, forecastRevision: 2 });
    const rows = observationRows(p, "display-observation");
    assert.ok(rows.some(row => row.phase === "unshown" && row.forecastRevision === 1 &&
      row.rawSeconds === 0.7 && row.visible === false));
    assert.ok(rows.some(row => row.forecastRevision === 2 && row.reason === "decode-presentation-service-unavailable"));
    assert.ok(!rows.some(row => row.phase === "rendered"));
  });

test("the overlay keeps a late subsecond render as a miss when confirmation supplies the earlier frame",
  { ...bounded }, async t => {
    advancingClock(t);
    const p = await page(t, true);
    waitTrace.actual.frame(action, null);
    setFacts({ state: "OPENING" });
    p.clock.now = 160;
    p.send(endpointEvent, exactEndpoint(action, 160, 800, 1));
    assert.match(p.node("#player__buffering-peers").textContent, /0\.640 seconds until playback/);
    p.clock.now = 180;
    p.send(endpointEvent, { action, forecastRevision: 2, at: 180, state: "observed", observed, forecast: null });
    const rows = observationRows(p, "display-observation");
    assert.ok(rows.some(row => row.phase === "rendered" && row.at === 160 && row.forecastRevision === 1));
    assert.ok(rows.some(row => row.phase === "miss" && row.forecastRevision === 1 && row.frameAt === 140));
  });

test("a replacement seek with no callback keeps the retired open's disposition separate",
  { ...bounded }, async t => {
    const p = await page(t, true);
    await loadingOver(p);
    const endpoints = capture(p, endpointEvent);
    p.loading.fixtureBeginOpen(100);
    const opening = endpoints.at(-1).action;
    const obsolete = [...p.video.callbacks.values()][0];
    p.clock.now = 155;
    p.loading.fixtureBeginAttempt();
    p.video.currentTime = 500;
    startSeek(p);
    const replacement = endpoints.at(-1).action;
    obsolete?.(165, { mediaTime: 20.04, presentedFrames: 1 });
    assert.equal(endpoints.at(-1).report.required, true);
    const rows = observationRows(p, "frame-observation");
    const retired = rows.find(row => row.phase === "disposition" && row.action === opening.id);
    assert.ok(["cancelled", "superseded"].includes(retired?.outcome));
    const intent = rows.find(row => row.phase === "intent" && row.action === replacement.id);
    assert.deepEqual([intent?.startedAt, intent?.targetSeconds, intent?.prepared], [155, 500, false]);
    assert.ok(!rows.some(row => row.phase === "confirmed"));
  });

function traceWholePage(t) {
  const saved = { ...waitTrace };
  const traces = [];
  Object.assign(waitTrace, { enabled: true, now: () => performance.now(), emit: value => traces.push(value),
    current: null, hlsObservers: new Map(), manifestParseEnds: new Map() });
  t.after(() => Object.assign(waitTrace, saved));
  return { traces };
}

test("a delayed play settlement keeps the viewer and seek of its original call after replacement",
  { ...bounded }, async t => {
    advancingClock(t);
    const p = await page(t, true);
    const opening = { id: "original-open", revision: 1, kind: "open", startedAt: 100, targetSeconds: null };
    const replacement = { id: "replacement-seek", revision: 1, kind: "seek", startedAt: 150, targetSeconds: 900 };
    const originalViewer = { consumer: "viewer-a", seekId: "seek-a" };
    const replacementViewer = { consumer: "viewer-b", seekId: "seek-b" };
    let viewer = originalViewer;
    waitTrace.actual.setViewer(() => viewer);
    const settlement = Promise.withResolvers();
    const complete = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    let nativeCalls = 0;
    t.mock.method(p.video, "play", () => { nativeCalls += 1; return settlement.promise; });

    waitTrace.actual.frame(opening);
    p.send(endpointEvent, pending(opening));
    setFacts({ state: "OPENING" });
    p.clock.now = 125;
    setFacts({ state: "ADVANCING" });
    assert.equal(nativeCalls, 1, "the real Player called the pending element promise");

    p.clock.now = 150;
    setFacts({ state: "SWITCHING" });
    viewer = replacementViewer;
    waitTrace.actual.frame(replacement);
    p.send(endpointEvent, pending(replacement));
    assert.deepEqual([waitTrace.actual.capture().action, waitTrace.actual.capture().consumer,
      waitTrace.actual.capture().seekId], [replacement.id, replacementViewer.consumer, replacementViewer.seekId]);

    p.clock.now = 180;
    settlement.resolve();
    await settlement.promise;
    await Promise.resolve();
    assert.equal(nativeCalls, 1);
    assert.deepEqual(complete, []);

    const calls = observationRows(p, "frame-observation").filter(row => row.phase === "play");
    const originalScope = [opening.id, opening.revision, originalViewer.consumer, originalViewer.seekId];
    const scopeOf = row => [row.action, row.revision, row.consumer, row.seekId];
    assert.deepEqual(calls.filter(row => row.at === 125 && row.state === "called").map(scopeOf), [originalScope]);
    assert.deepEqual(calls.filter(row => row.at === 180 && row.state === "fulfilled").map(scopeOf), [originalScope]);
  });

const progressPath = /^GET \/api\/transcode-sessions\/[^/]+\/progress$/;

test("invalid readiness JSON terminates its exact request without claiming an evaluation",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const proxy = new ProxyProcess();
    let malformed;
    const restore = proxy.answerWith(progressPath, request => {
      malformed = request;
      restore();
      return { status: 200, headers: { "content-type": "application/json" }, body: "{" };
    });
    const whole = await ViewingPage.load(t, proxy);
    await whole.play({ currentTime: 100 });
    assert.ok(malformed && proxy.progressReads[0] === malformed, "the fake sent malformed JSON on the first read");
    assert.ok(proxy.progressReads.length > 1, "a later valid readiness read actually let playback proceed");

    const rows = observationRows(tape, "readiness-observation");
    const request = rows.find(row => row.phase === "requested");
    assert.ok(request?.request, "the malformed response belongs to a recorded request");
    const observed = rows.filter(row => row.request === request.request && row.phase !== "requested");
    assert.equal(observed.length, 1, "the unusable body always gets one terminal observation");
    assert.deepEqual([observed[0].phase, observed[0].outcome], ["received", "malformed"]);
    assert.ok(observed[0].at >= request.at);
  });

test("a fatal opening verdict records the accepted readiness evaluation before reporting failure",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const proxy = new ProxyProcess();
    proxy.progress = { playbackReadiness: { version: 1, ready: false, reason: "media-continuity-unavailable" } };
    const whole = await ViewingPage.load(t, proxy);
    document.addEventListener(LOADING_EVENTS.PLAYBACK_FAILED, () => tape.traces.push({ event: "fixture-opening-failed" }));
    await whole.open({ currentTime: 100 });
    await whole.until(() => whole.shown.some(row => row.kind === "failure"), "the opening reports the continuity failure");
    const rows = observationRows(tape, "readiness-observation");
    const fatal = rows.find(row => row.phase === "evaluated" && row.verdict === "fail");
    assert.ok(fatal?.request, "the failure names the readiness answer evaluated by the opening");
    const received = rows.find(row => row.phase === "received" && row.request === fatal.request);
    assert.equal(received?.reason, "media-continuity-unavailable");
    const positions = [received, fatal, tape.traces.find(row => row.event === "fixture-opening-failed")]
      .map(row => tape.traces.indexOf(row));
    assert.ok(positions[0] >= 0 && positions[0] < positions[1] && positions[1] < positions[2]);
  });

test("a late browser subtitle veto names the stale readiness request and the selection actually evaluated",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const proxy = new ProxyProcess();
    proxy.film.subtitleTracks = [
      { index: 0, textBased: true, language: "eng", isDefault: true },
      { index: 1, textBased: true, language: "deu" }
    ];
    const ready = proxy.progress.playbackReadiness;
    const withTrack = trackIndex => ({ ...ready, subtitles: { fileIndex: 2, trackIndex, ready: true } });
    proxy.progress = { playbackReadiness: withTrack(0) };
    const whole = await ViewingPage.load(t, proxy);
    const frames = new Frames(whole);
    await whole.play({ currentTime: 100 });
    assert.deepEqual(proxy.viewing.facts.subtitles, { fileIndex: 2, trackIndex: 0 });

    proxy.hold(progressPath);
    const before = proxy.progressReads.length;
    await whole.seek(900);
    const { action: seek } = frames.pending;
    const seekId = proxy.viewing.seek.id;
    await whole.until(() => proxy.progressReads.slice(before).some(request => request.seekId === seekId),
      "the seek asks for readiness while track zero is selected");
    const key = whole.menu.find(item => item.key.endsWith(":embedded:1"))?.key;
    assert.ok(key, "the native subtitle menu offers the second track");
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SELECT_SUBTITLE_TRACK, { detail: { key } }));
    await whole.until(() => proxy.viewing.facts.subtitles?.trackIndex === 1,
      "the subtitle change reaches the viewer store before the old response arrives");
    proxy.release();
    await whole.until(() => whole.linesOf(/seek hold: waiting.*reason=subtitles-pending/).length > 0,
      "the ready answer for track zero cannot release the seek on track one");
    assert.deepEqual(frames.completed, []);

    const subtitles = observationRows(tape, "subtitle-observation");
    const selected = subtitles.findLast(row => row.phase === "selection" && row.track === 1);
    const veto = subtitles.find(row => row.phase === "veto" && row.action === seek.id && row.revision === seek.revision);
    assert.ok(selected?.selection && veto?.request, "the veto names both the local selection and its readiness request");
    assert.equal(veto.selection, selected.selection);
    assert.equal(veto.track, 1);
    const readiness = observationRows(tape, "readiness-observation").filter(row => row.request === veto.request);
    const asked = readiness.find(row => row.phase === "requested");
    const received = readiness.find(row => row.phase === "received");
    const evaluated = readiness.find(row => row.phase === "evaluated");
    assert.deepEqual([asked?.action, asked?.revision, asked?.seekId], [seek.id, seek.revision, seekId]);
    assert.deepEqual([received?.ready, evaluated?.verdict], [true, "wait"]);
    assert.ok(asked.at <= selected.at && selected.at <= received.at && received.at <= veto.at);
  });

test("a real opening gate joins request, response and evaluation without treating readiness as presentation",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const { frames } = await openFilm(t);
    assert.deepEqual(frames.completed, [], "the release has happened without a presentation callback");
    const rows = observationRows(tape, "readiness-observation");
    const evaluated = rows.findLast(row => row.phase === "evaluated");
    assert.ok(evaluated, "the release has a page evaluation record");
    const asked = rows.find(row => row.phase === "requested" && row.request === evaluated.request);
    const received = rows.find(row => row.phase === "received" && row.request === evaluated.request);
    assert.ok(asked && received);
    assert.ok(asked.at <= received.at && received.at <= evaluated.at);
    assert.deepEqual([asked.action, asked.revision, asked.seekId], [received.action, received.revision, received.seekId]);
    assert.ok(!observationRows(tape, "frame-observation").some(row => row.phase === "confirmed"));
  });

test("the browser records the retired report separately when a replacement seek is already in flight",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const { whole, proxy, frames } = await openFilm(t);
    await nativeSeek(whole, 900);
    const earlier = frames.pending.action;
    await whole.pass(300);
    const earlierSeekId = proxy.viewing.seek.id;
    await whole.seek(1500);
    const latest = frames.pending.action;
    const latestSeekId = proxy.viewing.seek.id;
    assert.equal(latest.id, earlier.id);
    assert.ok(latest.revision > earlier.revision);
    proxy.viewing.answer({ id: earlierSeekId });
    await whole.pass(250);
    assert.equal(frames.pending.report.required, true);
    proxy.viewing.answer();
    await whole.pass(250);
    assert.equal(frames.pending.report.state, "settled");
    assert.deepEqual(frames.completed, []);

    const rows = observationRows(tape, "frame-observation").filter(row => row.action === latest.id);
    const holds = rows.filter(row => row.phase === "hold");
    const taken = holds.find(row => row.revision === earlier.revision && row.state === "taken" && /^seek-/.test(row.owner));
    assert.ok(taken, "the first seek acquired its own hold");
    const retired = holds.filter(row => row.owner === taken.owner && ["superseded", "released"].includes(row.state));
    assert.deepEqual(retired.map(row => [row.revision, row.state]), [[earlier.revision, "superseded"]],
      "a replacement retires the old hold under the action that acquired it");
    assert.ok(holds.some(row => row.revision === latest.revision && row.state === "taken" && row.owner !== taken.owner &&
      /^seek-/.test(row.owner)));
    const acknowledgements = rows.filter(row => row.phase === "report-acknowledged");
    assert.ok(acknowledgements.some(row => row.revision === latest.revision && row.seekId === latestSeekId));
    assert.ok(!acknowledgements.some(row => row.revision === latest.revision && row.seekId === earlierSeekId));
    assert.ok(rows.some(row => row.phase === "disposition" && row.revision === earlier.revision && row.outcome === "superseded"));
  });

test("resuming has a separate frame mark after the paused target",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const { whole, frames } = await openFilm(t);
    const { action: intent } = frames.pending;
    await whole.pauseByViewer();
    await whole.pass(250);
    assert.equal(whole.video.paused, true);
    const pausedAt = performance.now();
    document.dispatchEvent(new CustomEvent(sampleEvent, { detail: { scope: { id: intent.id, revision: intent.revision },
      at: pausedAt, mediaTime: whole.video.currentTime, presentedFrames: 1, audioDecodedBytes: 10, paused: true, seeking: false } }));
    assert.deepEqual(frames.completed, []);
    await whole.resumeByViewer();
    await whole.pass(250);
    frames.show(100.75);
    await whole.pass(250);
    frames.show(101);
    assert.equal(frames.completed.length, 1);
    const { frameAt, confirmedAt } = frames.completed[0];
    assert.ok(pausedAt < frameAt && frameAt <= confirmedAt);

    const rows = observationRows(tape, "frame-observation").filter(row => row.action === intent.id);
    assert.ok(rows.some(row => row.phase === "permission" && row.reason === "viewer-paused" && row.at <= pausedAt));
    assert.deepEqual(rows.filter(row => row.phase === "confirmed").map(row => [row.frameAt, row.confirmedAt]),
      [[frameAt, confirmedAt]]);
  });

test("the browser observes repeated pending replies before a retained ready answer releases the opening",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const proxy = new ProxyProcess();
    const ready = proxy.progress.playbackReadiness;
    proxy.progress = { ...proxy.progress, playbackReadiness: { ...ready, ready: false, delaySeconds: null,
      reason: "forecast-running" } };
    const whole = await ViewingPage.load(t, proxy);
    await whole.open({ currentTime: 100 });
    await whole.until(() => proxy.progressReads.length >= 2, "the browser has asked twice while the computation is pending");
    await whole.pass(0);
    assert.notEqual(whole.state, "ADVANCING");
    proxy.progress = { ...proxy.progress, playbackReadiness: { ...ready, stored: true } };
    await whole.until(() => whole.state === "ADVANCING", "the retained ready answer is accepted");

    const rows = observationRows(tape, "readiness-observation");
    const pending = rows.filter(row => row.phase === "received" && row.reason === "forecast-running");
    const retained = rows.findLast(row => row.phase === "received" && row.ready === true);
    assert.equal(retained?.stored, true, "the release answer reuses a stored result");
    assert.ok(pending.length >= 2);
    assert.ok(pending.every(row => row.delaySeconds == null && row.action === retained?.action));
    assert.equal(new Set(pending.map(row => row.request)).size, pending.length);
    assert.ok(retained && pending.every(row => row.at <= retained.at));
    assert.ok(rows.some(row => row.phase === "evaluated" && row.request === retained.request && row.at >= retained.at));
  });

test("the overlay sequence survives a file replacement even when the visible label is unchanged",
  bounded, async t => {
    advancingClock(t);
    const p = await page(t, true);
    waitTrace.actual.frame(action, null);
    setFacts({ state: "OPENING" });
    const first = exactEndpoint(action, 100, 2300, 1);
    p.send(endpointEvent, first);
    const label = p.node("#player__buffering-peers").textContent;
    assert.match(label, /2\.20 seconds until playback/);
    const prior = observationRows(p, "display-observation").find(row => row.phase === "rendered");
    assert.ok(prior?.overlaySequence);
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1, startedAt: 100, originalOpen: true });
    p.send(endpointEvent, first);
    assert.match(p.node("#player__buffering-peers").textContent, /2\.20 seconds until playback/);
    p.clock.now = 2300;
    p.send(WAITING_EVENTS.STEP, { value: "metadata" });
    const rows = observationRows(p, "display-observation");
    const renders = rows.filter(row => row.phase === "rendered" && row.forecastRevision === 1);
    const clears = rows.filter(row => row.phase === "cleared" && row.forecastRevision === 1);
    assert.deepEqual(renders.map(row => row.overlaySequence), [prior.overlaySequence, prior.overlaySequence + 1],
      "the next overlay is a separate visible estimate even when its label is equal");
    assert.deepEqual(clears.map(row => row.overlaySequence), renders.map(row => row.overlaySequence),
      "each terminal clear names the overlay that displayed that estimate");
  });

test("a delayed seek command keeps its original viewer and seek after two target replacements",
  bounded, async t => {
    const tape = traceWholePage(t);
    const { whole, proxy, frames } = await openFilm(t);
    await whole.seek(900);
    const previousSeek = proxy.viewing.seek.id;
    proxy.viewing.answer();
    await whole.pass(250);
    await whole.seek(1200);
    const original = frames.pending.action;
    const originalSeek = proxy.viewing.seek.id;
    assert.notEqual(originalSeek, previousSeek);
    const started = observationRows(tape, "frame-observation").find(row => row.phase === "seek-command" &&
      row.action === original.id && row.revision === original.revision);
    assert.ok(started?.consumer && started.seekId, "the asynchronous command starts with known viewer and seek");
    await whole.seek(1500);
    await whole.seek(1800);
    const replacement = frames.pending.action;
    assert.ok(replacement.id !== original.id || replacement.revision !== original.revision);
    proxy.viewing.answer({ id: originalSeek });
    await whole.pass(250);
    proxy.viewing.answer();
    await whole.pass(250);
    const marks = observationRows(tape, "frame-observation").filter(row => row.phase === "seek-command" &&
      row.action === original.id && row.revision === original.revision);
    assert.ok(marks.length >= 2, "the original command has a terminal observation after replacement");
    assert.deepEqual(marks.map(row => [row.consumer, row.seekId]), marks.map(() => [started.consumer, started.seekId]),
      "the terminal command cannot lose or borrow the viewer and seek that were known at its start");
  });

test("the overlay sequence survives replacement of an earlier visible estimate by a different label",
  bounded, async t => {
    advancingClock(t);
    const p = await page(t, true);
    waitTrace.actual.frame(action, null);
    setFacts({ state: "OPENING" });
    p.send(endpointEvent, exactEndpoint(action, 100, 2300, 1));
    const prior = observationRows(p, "display-observation").find(row => row.phase === "rendered");
    assert.ok(prior?.overlaySequence);
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1, startedAt: 100, originalOpen: true });
    p.send(endpointEvent, exactEndpoint(action, 100, 3300, 2));
    const rows = observationRows(p, "display-observation");
    const next = rows.find(row => row.phase === "rendered" && row.forecastRevision === 2);
    assert.equal(next?.overlaySequence, prior.overlaySequence + 1);
    const cleared = rows.filter(row => row.phase === "cleared" && row.forecastRevision === 1);
    assert.deepEqual(cleared.map(row => row.overlaySequence), [prior.overlaySequence],
      "the earlier estimate's terminal observation must not acquire the new overlay's sequence");
  });


test("inherited subtitle choice is observed at the actual seek gate without writing a new selection",
  { ...bounded }, async t => {
    const tape = traceWholePage(t);
    const proxy = new ProxyProcess();
    proxy.film.subtitleTracks = [
      { index: 0, textBased: true, language: "eng", isDefault: true },
      { index: 1, textBased: true, language: "deu" }
    ];
    const ready = proxy.progress.playbackReadiness;
    proxy.progress = { playbackReadiness: { ...ready, subtitles: { fileIndex: 2, trackIndex: 0, ready: true } } };
    const whole = await ViewingPage.load(t, proxy);
    const frames = new Frames(whole);
    await whole.play({ currentTime: 100 });
    assert.deepEqual(proxy.viewing.facts.subtitles, { fileIndex: 2, trackIndex: 0 });
    const selected = observationRows(tape, "subtitle-observation").findLast(row => row.phase === "selection" && row.track === 0 && row.reason !== "inherited");
    assert.ok(selected?.selection, "the choice already has a local identity before the seek");
    proxy.hold(progressPath);
    const before = proxy.progressReads.length;
    await whole.seek(900);
    const { action: seek } = frames.pending;
    const seekId = proxy.viewing.seek.id;
    await whole.until(() => proxy.progressReads.slice(before).some(request => request.seekId === seekId), "the actual seek gate requests readiness");
    const rows = observationRows(tape, "subtitle-observation").filter(row => row.action === seek.id && row.phase === "selection");
    assert.deepEqual(rows.map(row => [row.reason, row.selection, row.track, row.fileIndex, row.revision, row.seekId]),
      [["inherited", selected.selection, 0, 2, seek.revision, seekId]]);
    assert.deepEqual(proxy.viewing.facts.subtitles, { fileIndex: 2, trackIndex: 0 });
    proxy.release();
  });
