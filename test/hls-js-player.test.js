import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { answeringLoader, hlsModule } from "./fixtures/hls-module.js";
import { boundUnitReads } from "../utils/hls-js-file.js";

// What hls.js does on the page's main thread with a playlist, a hole in the buffer and the captions of the picture follows
// what is there, whatever lengths are stated (torrent-tv/meta#588). `unchanged` is the installed file, `served` the one
// the server makes of it. No media is attached; clocks are mocked, and the work is counted.
const installed = readFileSync(new URL("../node_modules/hls.js/dist/hls.min.js", import.meta.url), "utf8");
const TEXTS = { unchanged: installed, served: boundUnitReads(installed) };
const BOUND = { timeout: 30_000 };
const ADDRESS = "http://webrtc-proxy/a/index.m3u8";
const settled = () => new Promise(resolve => setImmediate(resolve));

/** The moments, in ms, at which a playlist that grows with every answer is asked for within `untilMs`. */
async function askedAt(t, text, lastPiece, untilMs) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
  const now = () => Date.now();
  const asked = [];
  const loader = answeringLoader(url => {
    if (!url.endsWith(".m3u8")) return null;
    asked.push(Date.now());
    return "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n" +
      Array.from({ length: asked.length + 2 }, (_, index) => `#EXTINF:${lastPiece},\nsegment-${index}.ts\n`).join("");
  }, now);
  const Hls = hlsModule(text, { performance: { now } });
  const hls = new Hls({ enableWorker: false, loader, startPosition: 0 });
  try {
    hls.loadSource(ADDRESS);
    await settled();
    while (Date.now() < untilMs) {
      t.mock.timers.tick(1);
      await settled();
    }
  } finally {
    hls.destroy();
    t.mock.timers.reset();
  }
  return asked;
}

test("a growing playlist whose last piece is 0.001 s is asked for every 500 ms", BOUND, async t => {
  assert.ok((await askedAt(t, TEXTS.unchanged, 0.001, 20)).length > 5, "the unchanged file asks at once");
  assert.deepEqual(await askedAt(t, TEXTS.served, 0.001, 1_100), [0, 500, 1_000]);
});

for (const [seconds, expected] of [[0.5, [0, 500, 1_000]], [1.5, [0, 1_500, 3_000]], [4, [0, 4_000]]]) {
  test(`a growing playlist whose last piece is ${seconds} s is asked for every ${seconds * 1000} ms, as by the unchanged file`, BOUND, async t => {
    const untilMs = expected.at(-1) + 100;
    assert.deepEqual(await askedAt(t, TEXTS.unchanged, seconds, untilMs), expected);
    assert.deepEqual(await askedAt(t, TEXTS.served, seconds, untilMs), expected);
  });
}

/**
 * The player at 10 s before a hole of 2 s in its buffer, asked to step over it. `pieceAt` answers which piece is loaded
 * at a moment; `asked` counts those questions, and more than `most` of them end the walk.
 */
function overHole(text, pieceAt, last, most = Infinity) {
  const Hls = hlsModule(text);
  const hls = new Hls({ enableWorker: false, maxBufferHole: 0.5 });
  let asked = 0;
  const { gapController } = hls;
  gapController.fragmentTracker = { getAppendedFrag: () => null, getPartialFragment: seconds => {
    asked += 1;
    if (asked > most) throw new Error("the walk does not end");
    return pieceAt(seconds);
  } };
  const ranges = [[9, 10], [12, 13]];
  gapController.media = { currentTime: 10, readyState: 2, buffered: { length: 2, start: index => ranges[index][0], end: index => ranges[index][1] } };
  Object.defineProperty(hls, "loadLevelObj", { value: { details: {} } });
  Object.defineProperty(hls, "inFlightFragments", { value: {} });
  try {
    return { target: gapController._trySkipBufferHole(last), asked };
  } finally {
    hls.destroy();
  }
}
const pieceOf = (start, duration) => ({ start, end: start + duration, duration, gap: false, type: "main" });

test("a film asked for again has no levels until its playlist is there, and loading it asks for nothing", BOUND, async () => {
  const asked = [];
  let isThere = true;
  const loader = answeringLoader(url => {
    asked.push(url.split("/").at(-1));
    if (url.endsWith("master.m3u8")) return isThere ? "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1280x720\nindex.m3u8\n" : null;
    return url.endsWith(".m3u8") ? "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:4,\nsegment-0.ts\n#EXT-X-ENDLIST\n" : null;
  }, () => 0);
  const Hls = hlsModule(TEXTS.served);
  const hls = new Hls({ enableWorker: false, autoStartLoad: false, loader });
  try {
    hls.loadSource("http://webrtc-proxy/a/master.m3u8");
    await settled();
    hls.startLoad(0);
    await settled();
    assert.equal(hls.levels.length, 1);
    assert.ok(asked.includes("index.m3u8"));
    asked.length = 0;
    isThere = false;
    hls.loadSource("http://webrtc-proxy/a/master.m3u8");
    hls.startLoad(-1);
    await settled();
    assert.equal(hls.levels.length, 0);
    assert.deepEqual(asked, ["master.m3u8"]);
  } finally {
    hls.destroy();
  }
});

test("a refused first playlist is asked for once: its error is fatal at once, has no action, and loading asks for nothing", BOUND, async () => {
  const asked = [];
  const Hls = hlsModule(TEXTS.served);
  const loader = class extends answeringLoader(() => null, () => 0) {
    load(context, _config, callbacks) {
      asked.push(context.url);
      setImmediate(() => { callbacks.onError({ code: 503, text: "" }, context, { canRetry: true }, this.stats); });
    }
  };
  const hls = new Hls({ enableWorker: false, autoStartLoad: false, loader });
  const errors = [];
  hls.on(Hls.Events.ERROR, (_event, { details, fatal, errorAction }) => { errors.push([details, fatal, errorAction]); });
  try {
    hls.loadSource(ADDRESS);
    await settled();
    await settled();
    hls.startLoad(100);
    await settled();
    assert.deepEqual(errors, [["manifestLoadError", true, undefined]]);
    assert.deepEqual(asked, [ADDRESS]);
  } finally {
    hls.destroy();
  }
});

test("a hole of 2 s after a piece of 0.000001 s is walked in at most 5 steps", BOUND, () => {
  const last = pieceOf(10, 1e-6);
  assert.throws(() => overHole(TEXTS.unchanged, () => last, last, 10_000), /does not end/);
  const { target, asked } = overHole(TEXTS.served, () => last, last, 10_000);
  assert.ok(asked > 0 && asked <= 5, `${asked} steps`);
  assert.ok(target >= 12, `the player goes to ${target}`);
});

for (const [name, pieceAt] of [
  ["whole pieces", seconds => pieceOf(Math.floor(seconds), 1)],
  ["pieces of 0.6 s", seconds => pieceOf(seconds, 0.6)],
  ["no piece", () => null],
  ["a piece missing after the first", seconds => seconds < 11.5 ? pieceOf(Math.floor(seconds), 1) : null]
]) {
  test(`a hole of 2 s with ${name} across it: the player goes where the unchanged file goes`, BOUND, () => {
    const [before, after] = [TEXTS.unchanged, TEXTS.served].map(text => overHole(text, pieceAt, pieceOf(9.5, 1)));
    assert.deepEqual(after, before);
  });
}

/** What hls.js makes of a master playlist whose `count` variants differ only in their address: their names, and those it offers. */
async function variantsOf(text, count) {
  const master = "#EXTM3U\n#EXT-X-VERSION:7\n" + Array.from({ length: count },
    (_, index) => `#EXT-X-STREAM-INF:BANDWIDTH=400000,AVERAGE-BANDWIDTH=400000\nv/${index}/index.m3u8\n`).join("");
  const Hls = hlsModule(text);
  const hls = new Hls({ enableWorker: false, autoStartLoad: false, loader: answeringLoader(() => master, () => performance.now()) });
  let variants;
  hls.on(Hls.Events.MANIFEST_LOADED, (_event, { levels }) => { variants = levels; });
  try {
    hls.loadSource(ADDRESS);
    await settled();
    return { names: variants.map(variant => variant.attrs["PATHWAY-ID"]), offered: hls.levels.map(level => level.uri) };
  } finally { hls.destroy(); }
}

test("100 variants that differ only in their address have names of at most 4 characters, each its own", BOUND, async () => {
  const before = await variantsOf(TEXTS.unchanged, 100);
  const after = await variantsOf(TEXTS.served, 100);
  assert.ok(before.offered.length > 0);
  assert.deepEqual(after.offered, before.offered);
  // The first of them needs no name.
  assert.equal(after.names.length, 100);
  const names = after.names.filter(name => name !== undefined);
  assert.equal(names.length, 99);
  assert.equal(new Set(names).size, 99);
  for (const name of names) assert.ok(name.length <= 4, name);
});

/** A text track as HTML describes it: its cues by their time, and the `track` of a cue while the cue is in the list. */
class TextTrack {
  mode = "hidden";
  searches = 0;
  cues = Object.assign([], { getCueById: id => { this.searches += 1; return this.cues.find(cue => cue.id === id) ?? null; } });
  addCue(cue) {
    if (cue.refused === "with an error") throw new TypeError("not a cue of this track's kind");
    if (cue.refused === "silently") return;
    let at = this.cues.length;
    while (at > 0 && this.cues[at - 1].startTime > cue.startTime) at -= 1;
    cue.track = this;
    this.cues.splice(at, 0, cue);
  }
  removeCue(cue) {
    this.cues.splice(this.cues.indexOf(cue), 1);
    cue.track = null;
  }
}
class Cue {
  id = "";
  track = null;
  constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); }
}

/** hls.js with a `video` that takes text tracks, and its list of captions of one channel. */
function captionsOf(text, { VTTCue = Cue } = {}) {
  const Hls = hlsModule(text, { VTTCue, TextTrackCue: Cue });
  const hls = new Hls({ enableWorker: false });
  const controller = [...hls.coreComponents, ...hls.networkControllers].find(component => component && "captionsTracks" in component);
  controller.media = { currentTime: 0, buffered: { length: 0 }, textTracks: Object.assign([], { addEventListener() {} }), appendChild() {},
    addEventListener() {}, removeEventListener() {}, ownerDocument: { createElement: () => ({ track: new TextTrack() }) } };
  controller.createCaptionsTrack("textTrack1");
  const { track } = controller.captionsTracks.textTrack1;
  return {
    track,
    /** Captions as `[start, end, text]`; `ranges` is the list of times hls.js keeps between two seeks. */
    read(captions, ranges = []) {
      for (const [start, end, said] of captions) {
        controller.addCues("textTrack1", start, end, { rows: [{ isEmpty: () => false, chars: [...said].map(uchar => ({ uchar })) }] }, ranges);
      }
      controller.onBufferAppended("", { type: "video", timeRanges: { video: { length: 1 } } });
    },
    /** As hls.js frees the media before the moment the player is at. */
    flush(endOffset) {
      controller.media.currentTime = endOffset + 10;
      controller.onBufferFlushing("", { startOffset: 0, endOffset, type: "video" });
    },
    shown: () => track.cues.map(({ id, startTime, endTime, text: said, line, position }) => ({ id, startTime, endTime, said, line, position })),
    end: () => hls.destroy()
  };
}
/** What a series of steps leaves in the text track, by both files. */
function shownByBoth(steps, options) {
  return [TEXTS.unchanged, TEXTS.served].map(text => {
    const captions = captionsOf(text, options);
    try {
      steps(captions);
      return captions.shown();
    } finally { captions.end(); }
  });
}

const THREE = [[0, 2, "one"], [2, 4, "two"], [5, 6, "three"]];
for (const [name, captions, count] of [
  ["in order", [[0, 2, "one"], [3, 5, "two"], [6, 8, "three"]], 3],
  ["that touch", [[0, 2, "one"], [2, 4, "two"], [4, 6, "three"]], 3],
  ["that overlap", [[0, 4, "one"], [3, 6, "two"], [5.5, 8, "three"]], 3],
  ["of which one is inside another", [[0, 8, "one"], [2, 4, "two"]], 1],
  ["covered by exactly half", [[0, 2, "one"], [1, 3, "two"]], 2],
  ["read twice", [...THREE, ...THREE], 3],
  ["out of order, the last one ending before it begins", [[10, 12, "one"], [1, 3, "two"], [5.5, 10.5, "three"], [12, 9, "four"]], 4],
  ["that join two stretches read apart", [[0, 2, "one"], [10, 12, "two"], [1.5, 10.5, "three"], [1, 11, "four"]], 3],
  // What the list of times then covers shows in a caption that begins or ends elsewhere, as after a seek.
  ["that touch, then one across both", [[0, 2, "one"], [2, 4, "two"], [1, 3, "three"]], 2],
  ["that touch, the later first, then one across both", [[2, 4, "one"], [0, 2, "two"], [1, 3, "three"]], 2],
  ["of which the last is covered by the second of three", [[0, 1, "one"], [2, 6, "two"], [6.4, 7, "three"], [0.5, 6.5, "four"]], 3],
  ["of which the later came first and covers a quarter", [[3, 8, "one"], [0, 4, "two"]], 2],
  ["covered by 0.55", [[0, 11, "one"], [5.5, 15.5, "two"]], 1],
  ["that overlap, then one inside each", [[0, 4, "one"], [3, 8, "two"], [0.5, 2.5, "three"], [5, 7, "four"]], 2],
  ["that overlap, the later first, then one inside each", [[3, 8, "one"], [0, 4, "two"], [0.5, 2.5, "three"], [5, 7, "four"]], 2],
  ["that join three stretches, then one between two of them",
    [[0, 1, "one"], [3, 4, "two"], [6, 7, "three"], [0.5, 6.5, "four"], [1.5, 2.5, "five"]], 4],
  ["out of order, then one inside the earlier", [[10, 12, "one"], [1, 3, "two"], [1.5, 3, "three"]], 2],
  ["with a time that is no number among them", [[0, 2, "one"], [NaN, NaN, "two"], [5, 6, "three"], [0.5, 2, "four"]], 3],
  ["of no length", [[6, 6, "one"], [6, 6, "one"]], 1]
]) {
  test(`captions ${name} are those of the unchanged file`, BOUND, () => {
    const [before, after] = shownByBoth(({ read }) => read(captions));
    assert.equal(before.length, count);
    assert.deepEqual(after, before);
  });
}

test("a film read again from inside a caption shows the captions of the unchanged file", BOUND, () => {
  const [before, after] = shownByBoth(({ read }) => {
    read([[0, 4, "one"], [5, 9, "two"], [10, 14, "three"]]);
    // The caption is cut where the reading begins.
    read([[7, 9, "two"], [10, 14, "three"], [15, 19, "four"]]);
  });
  assert.deepEqual(before.map(cue => cue.startTime), [0, 5, 7, 10, 15]);
  assert.deepEqual(after, before);
});

test("captions a flush of the buffer removed are added again when they are read again", BOUND, () => {
  const [before, after] = shownByBoth(({ read, flush, track }) => {
    read(THREE);
    flush(4.5);
    assert.equal(track.cues.length, 1, "the first two are removed");
    read(THREE);
  });
  assert.deepEqual(before.map(cue => cue.said), ["one", "two", "three"]);
  assert.deepEqual(after, before);
});

test("a caption that is in the track before hls.js reads the first is not added again", BOUND, () => {
  const [before, after] = shownByBoth(({ read, track }) => {
    // The id is made of the caption's times and text.
    const earlier = captionsOf(TEXTS.unchanged);
    earlier.read([THREE[0]]);
    track.addCue(earlier.track.cues[0]);
    earlier.end();
    read(THREE);
  });
  assert.deepEqual(before.map(cue => cue.said), ["one", "two", "three"]);
  assert.deepEqual(after, before);
});

for (const refused of ["with an error", "silently"]) {
  test(`a track that refuses the newer kind of cue ${refused} shows each caption once, as with the unchanged file`, BOUND, () => {
    class Refused extends Cue { refused = refused; }
    const [before, after] = shownByBoth(({ read }) => {
      read(THREE);
      read(THREE);
    }, { VTTCue: Refused });
    assert.deepEqual(before.map(cue => cue.said), ["one", "two", "three"]);
    assert.deepEqual(after, before);
  });
}

/**
 * Captions apart in time, read in two halves, and how often hls.js searched the track for one, read the id of a cue and
 * read an entry of its list of times; `again` is the last for one caption more, the first of them read again.
 */
function workFor(text, count) {
  let reads = 0;
  let ids = 0;
  class Counted extends Cue {
    constructor(...args) {
      super(...args);
      let own = "";
      Object.defineProperty(this, "id", { get() { ids += 1; return own; }, set(value) { own = value; } });
    }
  }
  const ranges = new Proxy([], { get(list, key) {
    if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
    return Reflect.get(list, key, list);
  } });
  const captions = captionsOf(text, { VTTCue: Counted });
  const spoken = Array.from({ length: count }, (_, index) => [2 * index, 2 * index + 1, `line ${index}`]);
  try {
    captions.read(spoken.slice(0, count / 2), ranges);
    captions.read(spoken.slice(count / 2), ranges);
    assert.equal(captions.track.cues.length, count);
    const work = { searches: captions.track.searches, ids, reads };
    captions.read([spoken[0]], ranges);
    return { ...work, again: reads - work.reads };
  } finally { captions.end(); }
}

test("twice as many captions apart in time read less than 3 times as many entries of the list of times", BOUND, () => {
  const [few, many] = [100, 200].map(count => workFor(TEXTS.served, count).reads);
  assert.ok(few > 0, "the list is read");
  assert.ok(many < 3 * few, `${many} for 200, ${few} for 100`);
});

test("in a list of four times as many times a caption is found in less than twice the reads", BOUND, () => {
  const [few, many] = [100, 400].map(count => workFor(TEXTS.served, count).again);
  assert.ok(few > 0, "the list is read");
  assert.ok(many < 2 * few, `${many} for 400, ${few} for 100`);
});

test("twice as many captions read less than 3 times as many ids of cues", BOUND, () => {
  const [few, many] = [100, 200].map(count => workFor(TEXTS.served, count).ids);
  assert.ok(few > 0, "the ids are read");
  assert.ok(many < 3 * few, `${many} for 200, ${few} for 100`);
});

test("the track is not searched for each caption", BOUND, () => {
  assert.ok(workFor(TEXTS.unchanged, 100).searches >= 100, "the unchanged file searches");
  assert.equal(workFor(TEXTS.served, 100).searches, 0);
});
