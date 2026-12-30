import assert from "node:assert/strict";
import test from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";

// The player hands the page's reason for stopping to each stopped stream of the
// report (torrent-tv/meta#239). hls.js is a fake at the boundary: any method
// is a no-op, its streams are the fixture.
function fakeHlsClass(instanceFields) {
  const noop = () => {};
  class FakeHls {
    static Events = new Proxy({}, { get: (_target, name) => String(name) });
    static ErrorTypes = new Proxy({}, { get: (_target, name) => String(name) });
    static ErrorDetails = new Proxy({}, { get: (_target, name) => String(name) });
    static DefaultConfig = { errorController: class {} };
    static isSupported() { return true; }
    constructor() {
      return new Proxy(instanceFields, { get: (target, name) => (name in target ? target[name] : noop) });
    }
  }
  return FakeHls;
}
// The level controller as hls.js has it: guarded accessors on its prototype.
class LevelController {
  get level() { return -1; }
  set level(_value) {}
  get manualLevel() { return -1; }
  set manualLevel(_value) {}
  get nextLoadLevel() { return -1; }
  set nextLoadLevel(_value) {}
  removeLevel() {}
}
const stopped = { state: "STOPPED", frag: { sn: 4, stats: { loading: { start: 900 } } } };

async function playerWithInstance(t) {
  const previous = { Hls: globalThis.Hls, document: globalThis.document, window: globalThis.window };
  t.after(() => { Object.assign(globalThis, previous); });
  globalThis.window = { getComputedStyle: () => ({ display: "block", visibility: "visible" }) };
  globalThis.document = new Proxy({}, { get: () => () => false });
  globalThis.Hls = fakeHlsClass({ levelController: new LevelController(), maxBufferLength: 30, inFlightFragments: { main: stopped, audio: stopped } });
  const video = { addEventListener() {}, removeEventListener() {}, pause() {}, load() {}, removeAttribute() {},
    getBoundingClientRect: () => ({ width: 1280, height: 720 }) };
  const player = createHlsPlayer(() => {});
  // The start waits for a manifest that never comes, and ends when the test clears the player.
  let failure = null;
  player.play(video, "/playlist.m3u8", {}).catch((error) => { failure = error; });
  await new Promise((resolve) => setImmediate(resolve));
  t.after(() => player.clear());
  assert.equal(failure, null, "the start is under way");
  return player;
}

test("requestStreams carries the stopped reason to each stopped stream", async (t) => {
  const player = await playerWithInstance(t);
  const { streams } = player.requestStreams(1_000, "seek-restatement");
  assert.equal(streams.video.stoppedFor, "seek-restatement");
  assert.equal(streams.audio.stoppedFor, "seek-restatement");
});

test("requestStreams without a reason leaves stopped streams unmarked", async (t) => {
  const player = await playerWithInstance(t);
  const { streams } = player.requestStreams(1_000);
  assert.equal("stoppedFor" in streams.video, false);
});
