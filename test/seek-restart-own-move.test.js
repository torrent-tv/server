import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

// One click on the time bar writes one seek (torrent-tv/meta#239, AC-52). The production `createHlsPlayer` runs over a
// fake hls.js and a fake video element, and at the end within the whole page. Nothing starts a browser, a transport or a
// torrent.
class HTMLVideoElement {}
const previousGlobals = { HTMLVideoElement: globalThis.HTMLVideoElement, Hls: globalThis.Hls, document: globalThis.document,
  window: globalThis.window };
globalThis.HTMLVideoElement = HTMLVideoElement;
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

const TARGET = 3104.4592893;
const TARGET_AS_ELEMENT_HOLDS_IT = 3104.459289;
/** How long the page waits after a native `seeking` before it takes it for a seek (public/components/loading/loading.js). */
const SEEK_REPORT_DEBOUNCE_MS = 300;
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
  const names = () => new Proxy({}, { get: (_target, name) => String(name) });
  function FakeHls() {
    return new Proxy(fields, { get: (target, name) => (name in target ? target[name] : noop) });
  }
  Object.assign(FakeHls, { Events: names(), ErrorTypes: names(), ErrorDetails: names(), DefaultConfig: { errorController: class {} },
    isSupported: () => true });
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

test("a restart on an element without media excuses both its assignment and the step to a later first fragment", { timeout: BOUND }, async t => {
  const video = new FakeVideo(0);
  video.readyState = 0;
  const { player } = await startedPlayer(t, video);
  player.seekTo(TARGET, video);
  video.readyState = 1;
  video.dispatch("loadedmetadata");
  const reason = "restarted loading at the seek target 3104.5s";
  assert.equal(player.wasOwnMove(TARGET), reason);
  assert.equal(player.wasOwnMove(TARGET + 0.25), reason);
  assert.equal(player.wasOwnMove(TARGET + 0.27), null, "farther than the start tolerance is somebody's decision");
  video.dispatch("playing");
  assert.equal(player.wasOwnMove(TARGET), null);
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

// The page over the same player: the whole of it, over the fakes of test/fixtures/viewing-page.js.

/** One click on the time bar at `TARGET`, answered by the proxy, with the restart it causes and the debounce after it. */
async function clickOnTheTimeBar(t) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 100 });
  proxy.viewing.answers = false;
  page.lines.length = 0;
  proxy.viewing.seeks.length = 0;
  const request = new CustomEvent("mediaseekrequest", { detail: TARGET });
  request.composedPath = () => [document.getElementById("player__controller")];
  document.dispatchEvent(request);
  // The time bar's own assignment, as an element that keeps whole microseconds holds it: its `seeking` is the control's.
  page.video.currentTime = TARGET_AS_ELEMENT_HOLDS_IT;
  await page.pass(0);
  proxy.viewing.answer();
  await page.pass(SEEK_REPORT_DEBOUNCE_MS + 100);
  return { page, targets: () => proxy.viewing.seeks.map(({ positionSeconds }) => positionSeconds) };
}

test("one control request at an unrounded position writes one seek: the restart's own `seeking` is not reported as a viewer's seek",
  { timeout: BOUND }, async (t) => {
    const { page, targets } = await clickOnTheTimeBar(t);
    assert.deepEqual(targets(), [TARGET], "one seek for one click");
    assert.equal(page.linesOf(/seek intent/).length, 1);
    assert.match(page.linesOf(/seek intent/)[0], /3104\.5s/);
    const own = page.linesOf(/not reported as a seek/);
    assert.equal(own.length, 1);
    assert.ok(own[0].endsWith("restarted loading at the seek target 3104.5s (3104.5s) \u2014 not reported as a seek"), own[0]);
    assert.deepEqual(page.linesOf(/seek restart|after recovery/),
      [`[torrent-tv][hls] seek restart: position set to ${TARGET}s, the element was at ${TARGET_AS_ELEMENT_HOLDS_IT}s`]);
  });

test("a viewer's second seek to the same place after the restart is still written once its debounce has passed",
  { timeout: BOUND }, async (t) => {
    const { page, targets } = await clickOnTheTimeBar(t);
    assert.deepEqual(targets(), [TARGET]);
    page.video.pause();
    page.video.currentTime = TARGET; // a person drags the time bar back to the same hundredth of a second
    await page.pass(SEEK_REPORT_DEBOUNCE_MS - 1);
    assert.equal(targets().length, 1, "not before the debounce");
    await page.pass(1);
    assert.deepEqual(targets(), [TARGET, TARGET], "the record excused one `seeking` only");
  });
