/**
 * @file A change of soundtrack goes on where the viewer is (torrent-tv/meta#574, stage 3). The player, its loader and hls.js are
 * the production ones; the element, the media source and the proxy are fakes. No segment is ever delivered: the player has nothing
 * buffered, and that is when hls.js would go back to where it was opened.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";

const SEGMENT_SECONDS = 4;
const FILM_SECONDS = 1_200;
const ORIGIN = "http://webrtc-proxy/transcode/e79bbd3ac3a5bcba";
const PLAYED_SECONDS = 900;
/** hls.js looks for work every 100 ms. */
const TICK_MS = 100;
const WAIT_STEPS = 100;

const MASTER = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",AUTOSELECT=YES,DEFAULT=YES,URI="a/0/index.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Russian",LANGUAGE="ru",AUTOSELECT=YES,DEFAULT=NO,URI="a/1/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,AVERAGE-BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aud"
v/720/index.m3u8
`;
const MEDIA = ["#EXTM3U", "#EXT-X-VERSION:7", `#EXT-X-TARGETDURATION:${SEGMENT_SECONDS}`, "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-MEDIA-SEQUENCE:0",
  '#EXT-X-MAP:URI="init.mp4"',
  ...Array.from({ length: FILM_SECONDS / SEGMENT_SECONDS }, (_, sn) => `#EXTINF:${SEGMENT_SECONDS},\nsegment-${sn}.m4s`), "#EXT-X-ENDLIST", ""].join("\n");

class FakeSourceBuffer extends EventTarget {
  updating = false;
  buffered = { length: 0 };
  timestampOffset = 0;
  appendBuffer() {}
  remove() {}
  abort() {}
}
class FakeMediaSource extends EventTarget {
  static isTypeSupported() { return true; }
  readyState = "closed";
  duration = Number.NaN;
  sourceBuffers = [];
  addSourceBuffer() { return new FakeSourceBuffer(); }
  removeSourceBuffer() {}
  endOfStream() {}
}
class FakeVideo extends EventTarget {
  currentTime = 0;
  duration = FILM_SECONDS;
  readyState = 1;
  networkState = 1;
  paused = false;
  seeking = false;
  ended = false;
  playbackRate = 1;
  error = null;
  buffered = { length: 0 };
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  dataset = {};
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 1280, height: 720 }; }
  canPlayType() { return "probably"; }
  load() {}
  async play() {}
  pause() {}
  removeAttribute() {}
  appendChild() {}
}

function install(t, values) {
  const saved = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
}

test("a change of soundtrack asks for the new track from where the viewer is, and never for its beginning", async (t) => {
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const video = new FakeVideo();
  const player = createHlsPlayer(() => {});
  // Before the globals go, which hls.js needs to stop.
  t.after(() => { player.clear(); });
  const document = Object.assign(new EventTarget(), { contains: () => true, visibilityState: "visible", hidden: false });
  install(t, { self: globalThis, location: new URL("https://player.invalid/"), HTMLVideoElement: FakeVideo, HTMLMediaElement: FakeVideo, MediaSource: FakeMediaSource, document,
    window: globalThis, getComputedStyle: () => ({ display: "block", visibility: "visible" }) });
  // Imported once `self` is there: the module reads it then, and without it calls itself unsupported.
  const { default: Hls } = await import("hls.js");
  install(t, { Hls });
  t.mock.method(URL, "createObjectURL", (source) => {
    setImmediate(() => {
      source.readyState = "open";
      source.dispatchEvent(new Event("sourceopen"));
    });
    return "blob:fake";
  });
  t.mock.method(URL, "revokeObjectURL", () => {});

  const asked = [];
  const transport = {
    fetch(path) {
      asked.push(path);
      if (path.includes("master.m3u8")) return Promise.resolve(new Response(MASTER));
      if (path.includes(".m3u8")) return Promise.resolve(new Response(MEDIA));
      return new Promise(() => {});
    }
  };
  /** The numbers of the segments asked for of one rendition, in order. */
  const segmentsOf = (rendition) => asked.map((path) => new RegExp(`/${rendition}/segment-(\\d+)\\.`).exec(path)?.[1]).filter(Boolean).map(Number);
  /** The first of them, once the player has asked for it. */
  const firstSegmentOf = async (rendition) => {
    for (let waited = 0; waited < WAIT_STEPS && segmentsOf(rendition).length === 0; waited += 1) {
      t.mock.timers.tick(TICK_MS);
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    assert.ok(segmentsOf(rendition).length > 0, `no segment of ${rendition} was asked for; asked: ${asked.join(" ")}`);
    return segmentsOf(rendition)[0];
  };

  void player.play(video, `${ORIGIN}/master.m3u8`, { loader: createWebRtcHlsLoader(transport), startPosition: 0, preferredHeight: 720 }).catch(() => {});
  assert.equal(await firstSegmentOf("a/0"), 0, "the film opens at its beginning");

  // The film has played on. What hls.js remembers is the place it was opened at.
  video.currentTime = PLAYED_SECONDS;
  assert.equal(player.switchAudioTrack(1), true);
  assert.equal(await firstSegmentOf("a/1"), PLAYED_SECONDS / SEGMENT_SECONDS);
  for (let step = 0; step < 10; step += 1) {
    t.mock.timers.tick(TICK_MS);
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.ok(!segmentsOf("a/1").includes(0), "the beginning of the new track is asked for");
});
