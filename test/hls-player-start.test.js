/**
 * @file The end of a start of the hls.js wrapper (torrent-tv/meta#574, AC 6), over a fake hls.js that loads nothing: what a start
 * that ends without a manifest leaves behind, and what it leaves alone.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";

const NAMES = new Proxy({}, { get: (_target, name) => String(name) });
class FakeVideo extends EventTarget {}
const BOUND = { timeout: 5_000 };

class LevelController {
  get level() { return -1; }
  set level(_value) {}
  get manualLevel() { return -1; }
  set manualLevel(_value) {}
  get nextLoadLevel() { return -1; }
  set nextLoadLevel(_value) {}
  removeLevel() {}
}

/** A page with one element; `made` lists each hls.js, `lines` the console, and `watching` how many observers of long tasks are at work. */
function setup(t) {
  const made = [];
  const page = { made, watching: 0, lines: [] };
  class FakeHls {
    static Events = NAMES;
    static ErrorTypes = NAMES;
    static ErrorDetails = NAMES;
    static DefaultConfig = { errorController: class {} };
    static isSupported() { return true; }
    levels = [];
    levelController = new LevelController();
    config = {};
    destroyed = 0;
    loads = [];
    reads = 0;
    currentLevel = -1;
    #handlers = [];
    constructor() { made.push(this); }
    on(name, handler) { this.#handlers.push([name, handler]); }
    once(name, handler) { this.on(name, handler); }
    off(name, handler) { this.#handlers = this.#handlers.filter(([known, one]) => known !== name || one !== handler); }
    emit(name, data) { for (const [known, handler] of [...this.#handlers]) if (known === name) handler(name, data); }
    attachMedia() {}
    loadSource() {
      this.reads += 1;
      this.levels = [];
    }
    detachMedia() {}
    startLoad(position) { this.loads.push(position); }
    stopLoad() {}
    destroy() { this.destroyed += 1; }
  }
  class FakeObserver {
    static supportedEntryTypes = ["longtask"];
    observe() { page.watching += 1; }
    takeRecords() { return []; }
    disconnect() { page.watching -= 1; }
  }
  const globals = { Hls: FakeHls, HTMLVideoElement: FakeVideo, PerformanceObserver: FakeObserver, document: new Proxy({}, { get: () => () => false }),
    window: { PerformanceObserver: FakeObserver, getComputedStyle: () => ({ display: "block", visibility: "visible" }) } };
  const previous = Object.fromEntries(Object.keys(globals).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, globals);
  t.after(() => { Object.assign(globalThis, previous); });
  for (const level of ["debug", "warn", "error"]) t.mock.method(console, level, (...values) => { page.lines.push(values.join(" ")); });
  const video = Object.assign(new FakeVideo(), { readyState: 0, error: null, pause() {}, load() {}, removeAttribute() {},
    getBoundingClientRect: () => ({ width: 1280, height: 720 }) });
  const player = createHlsPlayer(() => {});
  t.after(() => { player.clear(); });
  const start = (options = {}) => player.play(video, "/master.m3u8", options).then(() => "started", (error) => error);
  return Object.assign(page, { player, video, start });
}

/** The error of hls.js for a playlist or a segment that the proxy refused for now. */
const refusedForNow = (details = "manifestLoadError") => ({ type: "NETWORK_ERROR", fatal: true, details, networkDetails: { canRetry: true } });

const ENDS = [
  ["a fatal error", ({ made }) => { made[0].emit("ERROR", { fatal: true, details: "manifestLoadError" }); },
    { message: "Fatal HLS error: manifestLoadError" }],
  ["a fatal error that may be asked again", ({ made }) => { made[0].emit("ERROR", refusedForNow()); }, { message: "Fatal HLS error: manifestLoadError" }],
  ["a lost connection", ({ made }) => { made[0].emit("ERROR", { fatal: false, networkDetails: { waitingTransport: true } }); },
    { code: "TRANSPORT_LOST" }],
  ["a cleared player", ({ player }) => { player.clear(); }, { name: "AbortError" }]
];

for (const [what, end, expected] of ENDS) {
  test(`a start ended by ${what} fails with its error, and leaves no player and no watch of long tasks`, BOUND, async (t) => {
    const page = setup(t);
    const ended = page.start();
    assert.equal(page.watching, 1);
    assert.equal(page.player.isActive(), true);
    end(page);
    const error = await ended;
    for (const [name, value] of Object.entries(expected)) assert.equal(error[name], value);
    assert.equal(page.player.isActive(), false);
    assert.equal(page.made[0].destroyed, 1);
    assert.equal(page.watching, 0);
    assert.deepEqual(page.lines.filter((line) => line.includes("asking for the manifest again")), []);
  });
}

test("a start that another one replaces ends as cancelled and leaves the new player alone", BOUND, async (t) => {
  const page = setup(t);
  const first = page.start();
  const second = page.start();
  assert.equal((await first).name, "AbortError");
  assert.deepEqual(page.made.map(({ destroyed }) => destroyed), [1, 0]);
  assert.equal(page.player.isActive(), true);
  page.player.clear();
  assert.equal((await second).name, "AbortError");
});

test("a start ends with its manifest, once: the same film read again loads from the place it is given alone", BOUND, async (t) => {
  const page = setup(t);
  const ended = page.start();
  const [hls] = page.made;
  hls.url = "/master.m3u8";
  hls.emit("MANIFEST_PARSED", {});
  assert.equal(await ended, "started");
  assert.deepEqual(hls.loads, [-1]);
  assert.equal(page.watching, 0);
  assert.equal(page.lines.filter((line) => line.endsWith("start-up: manifest parsed")).length, 1);
  assert.equal(page.player.reloadAt(50), true);
  hls.emit("MANIFEST_PARSED", {});
  assert.deepEqual(hls.loads, [-1, 50]);
});

/** A player whose start has ended with its manifest, on a clock the test moves. */
async function started(t, options) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = setup(t);
  const ended = page.start(options);
  const [hls] = page.made;
  Object.assign(hls, { url: "/master.m3u8", levels: [{ height: 720 }] });
  hls.emit("MANIFEST_PARSED", {});
  assert.equal(await ended, "started");
  return { page, hls };
}

test("of two refusals of one playlist only the first starts a wait, and it is asked for once", BOUND, async (t) => {
  const { page, hls } = await started(t);
  page.player.reloadAt(50);
  hls.reads = 0;
  hls.emit("ERROR", refusedForNow());
  hls.emit("ERROR", refusedForNow());
  t.mock.timers.tick(10_000);
  assert.equal(hls.reads, 1);
});

test("a film read again anew during a wait ends that wait, and a refusal after it has a wait of its own", BOUND, async (t) => {
  const { page, hls } = await started(t);
  page.player.reloadAt(50);
  hls.emit("ERROR", refusedForNow());
  page.player.reloadAt(60);
  hls.reads = 0;
  t.mock.timers.tick(10_000);
  assert.equal(hls.reads, 0, "the wait before is over");
  hls.emit("ERROR", refusedForNow());
  t.mock.timers.tick(10_000);
  assert.equal(hls.reads, 1);
});

for (const [what, readyState, place] of [["holds media: the loading goes on where it stands", 4, 300], ["is empty: it starts at the place last chosen", 0, 100]]) {
  test(`a segment is refused for now while the element ${what}`, BOUND, async (t) => {
    const { page, hls } = await started(t, { getStartPositionSeconds: () => 100 });
    Object.assign(page.video, { readyState, currentTime: 300 });
    hls.emit("ERROR", refusedForNow("fragLoadError"));
    await Promise.resolve();
    assert.deepEqual(hls.loads, [100, place]);
    assert.equal(hls.reads, 0, "its playlist is not asked for");
  });
}
