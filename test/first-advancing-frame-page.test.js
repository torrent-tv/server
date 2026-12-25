import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { APP_EVENTS, LOADING_EVENTS, PLAYER_EVENTS, PROXY_EVENTS } from "../public/shared/events.js";
import { WaitingModel } from "../public/domain/waiting-model.js";
import { waitTrace } from "../public/domain/wait-trace.js";

const endpointEvent = PLAYER_EVENTS.FRAME_ENDPOINT ?? "PLAYER:FRAME_ENDPOINT";
const sampleEvent = PLAYER_EVENTS.FRAME_SAMPLE ?? "PLAYER:FRAME_SAMPLE";
const permissionEvent = PLAYER_EVENTS.PLAY_PERMISSION ?? "PLAYER:PLAY_PERMISSION";
const action = { id: "seek-1", revision: 1, kind: "seek", startedAt: 100, targetSeconds: 20 };
const scope = { id: action.id, revision: action.revision };
const pending = (forAction = action) => ({ action: forAction, at: 100, state: "pending", observed: null,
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
  classList = { add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)), contains: name => this.classes.has(name),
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
async function page(t, enabled = false) {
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
  new Player();
  new WaitingOverlay();
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));
  return { video, node, clock, send, document, traces,
    fireTimer(ms) {
      const current = [...timers.entries()].find(([, timer]) => timer.ms === ms);
      assert.ok(current, `a ${ms} ms timer was scheduled`);
      timers.delete(current[0]);
      current[1].callback();
    } };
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
  p.send(APP_EVENTS.STATE_CHANGED, { state: "ADVANCING" });
  await p.video.playResult.catch(() => {});
  await Promise.resolve();
  const external = permissions.find(each => each.state === "external");
  assert.deepEqual(external?.scope, scope);
  assert.equal(external?.reason, "autoplay-user-gesture");
});

test("waiting consumes the supported current point without replacing the readiness/cushion facts", () => {
  const model = new WaitingModel();
  const ready = { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 7.5,
    bufferedSeconds: 2, reserveSeconds: 10 };
  const initial = model.update({ playbackReadiness: ready });
  assert.equal(initial.etaSeconds, null);
  const endpoint = { ...pending(), forecast: { state: "forecast", earliestAt: 2200, latestAt: 2200,
    pointMs: 2100, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } };
  const estimate = model.update({ frameEndpoint: endpoint });
  assert.equal(estimate.etaSeconds, 2.1, "supported full-frame point, not proxy readiness");
  assert.equal(estimate.cushionPercent, initial.cushionPercent);
  assert.equal(estimate.reason, initial.reason);
  assert.equal(model.update({ frameEndpoint: pending() }).etaSeconds, null, "unsupported presentation clears the point");
});

test("the production overlay renders the supported endpoint but not the safe-continuity delay", { timeout: 10000 }, async t => {
  const p = await page(t);
  const line = p.node("#player__buffering-peers");
  p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay",
    delaySeconds: 7.5, bufferedSeconds: 2, reserveSeconds: 10 }, transcodeProgress: { state: "running" } });
  p.send(endpointEvent, pending());
  const partial = line.textContent;
  p.send(endpointEvent, { ...pending(), forecast: { state: "forecast", earliestAt: 2100, latestAt: 2100,
    pointMs: 2000, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } });
  assert.notEqual(line.textContent, partial, "the running overlay consumes the frame endpoint event");
  p.send(endpointEvent, { action, at: 500, state: "observed", observed, forecast: null });
  p.send(PLAYER_EVENTS.FIRST_FRAME, observed);
  const complete = line.textContent;
  p.send(endpointEvent, { ...pending(), at: 600, forecast: { state: "forecast", pointMs: 9000,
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

/** Start the production loading owner after a fake already-open playback.
 * As in seek-restart-own-move.test.js, the transport/media process edge is
 * replaced, not the seek method. The ordinary constructor starts network
 * acquisition; it is deliberately not run. Every private initializer,
 * event subscription, action/seek/completion method remains production code.
 */
async function loadingOver(p, edge = {}) {
  const url = new URL("../public/components/loading/loading.js", import.meta.url);
  const source = readFileSync(url, "utf8");
  const from = source.indexOf("  constructor() {");
  const to = source.indexOf("\n  }\n", from) + 4;
  assert.ok(from >= 0 && to > from, "loading constructor boundary");
  const constructor = `  constructor(video, ranges, edge) {
    super(() => false);
    this.#videoElement = video;
    this.#activeSourceKey = "fixture";
    this.#activeFileIndex = 0;
    this.#playbackLive = true;
    this.#playbackEpoch = 1;
    this.#audioRequired = true;
    this.#audioTracks = [{ index: 0 }, { index: 1 }];
    this.#audioInventoryKnown = true;
    this.#transport = { isHttp: false, replaceWebRtcProxy() {} };
    this.#lastProxyDescriptor = { proxyId: "fixture" };
    this.#proxy = { close() {}, retire() {} };
    this.#proxySelector = { reconnectTo: async () => ({ close() {}, retire() {}, proxyId: "fixture" }) };
    this.#tunnelWatch = { start() {} };
    this.#hlsPlayer = {
      getBufferedRanges: () => ranges,
      wasOwnMove: () => edge.ownMove ?? null,
      isActive: () => true,
      audioTracks: () => [{ index: 0 }, { index: 1 }],
      switchAudioTrack: index => { edge.requestedAudio = index; return true; },
      currentAudioTrack: () => edge.appliedAudio ?? 0,
      stopLoad() {}, startLoad() { edge.resumed = true; }, clear() {},
      seekTo() {},
      play: async (_video, _url, options) => { edge.hlsOptions = options; }
    };
    this.#session = { viewGeneration: 1, consumerId: "fixture", current: { files: [{ index: 0, isVideo: true }] },
      prepareAudioTrack: () => edge.prepareAudio, noteSoundtrackStated() {},
      abortController: new AbortController(), releaseActiveTranscodeSessions() {},
      fetchActiveTranscodeProgress: async () => ({ state: "running" }),
      restateSoundtrack: async () => "restated",
      restateFile: async (_file, position) => {
        edge.restatedPosition = position();
        return await (edge.restateFile ?? "restated");
      },
      reportSeek: async position => {
        this.#session.viewGeneration += 1;
        (edge.seekRequests ??= []).push(position);
        return await (edge.seekRequests.length === 1 ? edge.firstSeekAnswer : edge.recoverySeekAnswer);
      },
      streamFileToVideoWithAudioTranscode: async (_index, video, options) =>
        options.playHls(video, "/fixture.m3u8")
    };
    this.#subtitlePlayback = { startSelection: () => ({ state: "none" }), clear() {},
      onTransportReconnected() {}, restateChoice: async file => ({ file: await file, choice: "none" }) };
    this.#setupEventHandlers();
    this.#attachPlaybackDiagnostics(video);
  }
  fixtureBeginAttempt() { return this.#beginPlaybackAttempt(); }
  fixtureReconnect() { return this.#autoReconnect({ fileIndex: 0, positionSeconds: this.#videoElement.currentTime,
    sessionCurrent: this.#session.current, opening: false }); }
  fixtureRebuild() { return this.#resumePlayback({ fileIndex: 0, positionSeconds: this.#videoElement.currentTime,
    sessionCurrent: this.#session.current, opening: false }); }
  fixtureStartHls() { return this.#playWithProxyTranscode(0); }
  fixtureMove(position) { return this.#moveToPosition(position, "native-seeking-event"); }
  fixtureBeginOpen(startedAt) { this.#beginFrameAction("open", startedAt, null, 0); }
  fixtureSetColdStages(stages) { this.#coldStartStages = stages; }
  fixtureSelectAudio(index) { return this.#onSelectAudioTrack(new CustomEvent(PLAYER_EVENTS.SELECT_AUDIO_TRACK, {
    detail: { trackIndex: index } })); }
  `;
  let body = source.slice(0, from) + constructor + source.slice(to);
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
  const wired = body.replace(/from "(\.\.?\/[^"]+)"/g, (_match, path) => `from "${new URL(path, url).href}"`);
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

test("canonical open observation still produces the proxy-consumed first-frame record with cold stage tail",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    await loadingOver(p);
    const lines = [];
    t.mock.method(console, "debug", line => lines.push(String(line)));
    p.loading.fixtureBeginOpen(100);
    p.loading.fixtureSetColdStages({ totalMs: 50, transportMs: 10, planMs: 10, prepareMs: 10, prebufferMs: 20 });
    frameAt(p, 200, 20.04, 1);
    frameAt(p, 240, 20.08, 2);
    // Exact parser used in proxy routes/api/client-logs/post.js, not the
    // human-readable diagnostic prefixed with [evt].
    const legacy = /^\[first-frame-observation\] consumer=([^ ]+) generation=(\d+) waitId=([^ ]+) wait=(\d+) audioReady=(true|false) elapsedMs=([\d.]+)(?: coldStartTotalMs=([\d.]+) transportMs=([\d.]+) planMs=([\d.]+) prepareMs=([\d.]+) prebufferMs=([\d.]+) presentationMs=([\d.]+))?$/;
    const matches = lines.map(line => legacy.exec(line)).filter(Boolean);
    assert.equal(matches.length, 1, "one canonical proxy-facing first-frame observation must remain parseable");
    assert.equal(matches[0][1], "fixture");
    assert.equal(Number(matches[0][2]), 1);
    assert.equal(matches[0][3], "fixture:0:1");
    assert.equal(matches[0][5], "true");
    assert.equal(Number(matches[0][6]), 100, "canonical elapsed, not later confirmation");
    assert.deepEqual(matches[0].slice(7).map(Number), [50, 10, 10, 10, 20, 50]);
  });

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
    const exact = { ...pending(open), forecast: { state: "forecast", pointMs: 2000, earliestAt: 2100,
      latestAt: 2100, reason: null, releaseEarliestAt: 100, releaseLatestAt: 100 } };
    p.send(endpointEvent, exact);
    assert.match(line.textContent, /until playback/);
    p.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0, startedAt: 100, originalOpen: true });
    p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now" },
      transcodeProgress: { state: "running" } });
    assert.match(line.textContent, /until playback/, "FILE_CHOSEN must not erase the action's already accepted endpoint");
    p.send(APP_EVENTS.STATE_CHANGED, { state: "ADVANCING" });
    p.send(PROXY_EVENTS.MEASURED, { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now" },
      transcodeProgress: { state: "running" } });
    assert.match(line.textContent, /until playback/, "ADVANCING is permission to play, not observed frame completion");
    p.send(endpointEvent, { action: { ...open, revision: 0 }, at: 400, state: "observed", forecast: null,
      observed: { ...observed, action: { ...open, revision: 0 } } });
    assert.match(line.textContent, /until playback/, "stale observed cannot consume the current action");
    p.send(endpointEvent, { action: open, at: 500, state: "observed", forecast: null,
      observed: { ...observed, action: open } });
    assert.doesNotMatch(line.textContent, /until playback/);
    p.send(endpointEvent, { ...exact, at: 600 });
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
    // The element moved before the required seek report was accepted. The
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

test("a pending seek report across reconnect settles only on current recovery position evidence",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    let resolveOld, resolveCurrent, resolveRecoveryReport;
    const edge = { recoveryFixture: true, firstSeekAnswer: new Promise(done => { resolveOld = done; }),
      restateFile: new Promise(done => { resolveCurrent = done; }),
      recoverySeekAnswer: new Promise(done => { resolveRecoveryReport = done; }) };
    const ranges = await loadingOver(p, edge);
    ranges.audio = [];
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoints[0].action;
    const moving = p.loading.fixtureMove(20);
    await Promise.resolve();
    assert.deepEqual(edge.seekRequests, [20], "the original report is in flight");
    p.clock.now = 150;
    p.loading.fixtureBeginAttempt();
    const reconnect = p.loading.fixtureReconnect();
    // Allow the fake connection and warm-session probe to resolve; no timers or network.
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    resolveOld({ told: 1, addressed: 1 });
    await moving;
    assert.equal(endpoints.filter(value => value.state === "pending").at(-1).report.required, true,
      "the answer of a superseded request cannot settle the renewed action");
    assert.deepEqual(frames, []);
    assert.equal(edge.restatedPosition ?? edge.seekRequests.at(-1), 20);
    resolveCurrent("restated");
    resolveRecoveryReport({ told: 1, addressed: 1 });
    await reconnect;
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    const settled = endpoints.filter(value => value.action.id === original.id && value.state === "pending").at(-1);
    assert.ok(settled.action.revision > original.revision);
    assert.deepEqual(settled.report, { state: "settled", required: false, remainingMs: 0 });
  });

test("a prepared seek report at the advanced playhead stays background and permits later canonical completion",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    let resolveReport;
    const edge = { recoveryFixture: true, firstSeekAnswer: new Promise(done => { resolveReport = done; }) };
    await loadingOver(p, edge);
    const endpoints = capture(p, endpointEvent);
    const frames = capture(p, PLAYER_EVENTS.FIRST_FRAME);
    startSeek(p);
    const original = endpoints[0].action;
    assert.deepEqual(endpoints.at(-1).report, { state: "pending", required: false, remainingMs: 300 });

    // The element is playing toward the target but has not proved current
    // audio decoding yet. Its PTS advances without a canonical frame.
    p.video.webkitAudioDecodedByteCount = 90;
    frameAt(p, 200, 20.04, 1);
    p.video.webkitAudioDecodedByteCount = 90;
    frameAt(p, 300, 20.08, 2);
    assert.deepEqual(frames, []);
    p.clock.now = 400;
    p.fireTimer(300);
    await Promise.resolve();
    assert.deepEqual(edge.seekRequests, [20.08], "the report uses the actual playhead when issued");
    assert.equal(endpoints.at(-1).report.required, false, "background report must not become a required predecessor");
    resolveReport({ told: 1, addressed: 1 });
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    assert.deepEqual(endpoints.at(-1).report, { state: "settled", required: false, remainingMs: 0 });
    frameAt(p, 440, 20.12, 3);
    frameAt(p, 480, 20.16, 4);
    assert.equal(frames.length, 1);
    assert.deepEqual(frames[0].action, original);
    assert.equal(frames[0].frameAt, 440);
    assert.equal(frames[0].confirmedAt, 480);
  });

test("required report settlement follows the issued place and scope, not an earlier seek's accepted answer",
  { timeout: 10000 }, async t => {
    const p = await page(t);
    let resolveOld, resolveCurrent;
    const edge = { recoveryFixture: true, firstSeekAnswer: new Promise(done => { resolveOld = done; }),
      recoverySeekAnswer: new Promise(done => { resolveCurrent = done; }) };
    const ranges = await loadingOver(p, edge);
    ranges.audio = [];
    const endpoints = capture(p, endpointEvent);
    startSeek(p);
    const original = endpoints[0].action;
    p.clock.now = 400;
    p.fireTimer(300);
    await Promise.resolve();
    assert.deepEqual(edge.seekRequests, [20]);

    p.clock.now = 450;
    // The second native seek is a new target even while the first report is in
    // flight. The fixture's HLS assignment does not synthesize the browser event.
    // Deliver the native event that corresponds to that prior assignment first.
    p.video.dispatchEvent(new Event("seeking"));
    p.video.currentTime = 25;
    startSeek(p);
    const current = endpoints.filter(value => value.state === "pending").at(-1).action;
    assert.equal(current.id, original.id);
    assert.ok(current.revision > original.revision);
    assert.equal(current.targetSeconds, 25);
    p.video.currentTime = 25.04;
    p.clock.now = 750;
    p.fireTimer(300);
    await Promise.resolve();
    // SeekPosition intentionally serializes its restatements; the later
    // request can be issued only when the older one returns.
    resolveOld({ told: 1, addressed: 1 });
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    assert.deepEqual(edge.seekRequests, [20, 25.04]);
    assert.equal(endpoints.at(-1).report.required, true, "old successful response is not a current settlement");
    resolveCurrent({ told: 1, addressed: 1 });
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    assert.deepEqual(endpoints.at(-1).report, { state: "settled", required: false, remainingMs: 0 },
      "actual accepted request at the issued position settles this revision");
  });
