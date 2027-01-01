import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_ACTUAL_TRACE_BYTES, validateActualTrace } from "@torrent-tv/contract/envelope.js";
import { reconstructDeliveryCut } from "@torrent-tv/contract/delivery-trace-replay.js";
import { createHlsPlayer } from "../public/domain/hls-player.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { boundUnitReads } from "../utils/hls-js-file.js";
import { delivery, globals, references, settled, witnessed } from "./fixtures/delivery-observation.js";
import { answeringLoader, hlsModule } from "./fixtures/hls-module.js";
import { initSegment } from "./fixtures/mp4-fragment.js";

const BOUND = { timeout: 4_000 };
const INSTALLED = readFileSync(new URL("../node_modules/hls.js/dist/hls.min.js", import.meta.url), "utf8");
const TAPE = () => boundUnitReads(INSTALLED);
const VARIANTS = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Fixture",AUTOSELECT=YES,DEFAULT=YES,URI="same.m3u8"\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=1000,AVERAGE-BANDWIDTH=900,RESOLUTION=640x360,AUDIO="aud"\nsame.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=2000,AVERAGE-BANDWIDTH=1800,RESOLUTION=1280x720,AUDIO="aud"\nother.m3u8\n';
const MEDIA_LIST = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.m4s\n#EXT-X-ENDLIST\n";
const PAYLOAD = Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
const noTimes = () => ({ start: 0, first: 0, end: 0 });
const rangesOf = ranges => ({ length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1] });
const timings = () => ({ ...noTimes(), executeStart: 0, executeEnd: 0 });
const chunkOf = (frag, id) => ({ id, level: frag.level, sn: frag.sn, part: -1, partial: false,
  transmuxing: timings(), buffering: { video: timings(), audio: timings(), audiovideo: timings() } });

function fragOf(type, { sn = 0, cc = 4, level = 0, start = 0 } = {}) {
  return {
    type, sn, cc, level, start, duration: 4, end: start + 4, elementaryStreams: {},
    url: "http://webrtc-proxy/transcode/private-media/segment.m4s",
    byteRange: [], stats: { loaded: PAYLOAD.length, chunkCount: 1, loading: noTimes(), parsing: noTimes(), buffering: noTimes() },
    setElementaryStreamInfo(track, startPTS, endPTS, startDTS, endDTS) {
      this.elementaryStreams[track] = { startPTS, endPTS, startDTS, endDTS };
    },
    clearElementaryStreamInfo() { this.elementaryStreams = {}; },
    abortRequests() {}
  };
}

/** The installed HLS bundle runs its real controllers, with only the media and worker boundaries faked. */
function scene(t, { enabled = true, text = TAPE(), fetchPlaylist, playlistAnswer, preferredHeight, schedule = true, onAudioSwitched } = {}) {
  const trace = delivery(t, { enabled, installTimers: true });
  const native = [], workerMessages = [], errors = [], appended = [], loaderStats = [], fragmentFetches = [];
  let hls;
  class Buffer extends EventTarget {
    timestampOffset = 0;
    updating = false;
    ranges = [];
    refusesOne = false;
    unreadable = false;
    constructor(kind) { super(); this.kind = kind; }
    get buffered() {
      if (this.unreadable) throw new DOMException("fixture detached ranges", "InvalidStateError");
      return rangesOf(this.ranges);
    }
    appendBuffer(payload) {
      assert.equal(this.updating, false, "the real queue may execute only one operation on this buffer at a time");
      native.push({ buffer: this, type: this.kind, operation: "append", at: trace.host.now(), size: payload.byteLength });
      if (this.refusesOne) { this.refusesOne = false; throw new DOMException("fixture capacity", "QuotaExceededError"); }
      this.updating = true;
    }
    remove(start, end) {
      native.push({ buffer: this, type: this.kind, operation: "remove", at: trace.host.now(), start, end });
      this.updating = true;
    }
    finish(ranges = this.ranges) {
      assert.equal(this.updating, true);
      this.ranges = ranges;
      this.updating = false;
      this.dispatchEvent(new Event("updateend"));
    }
    error() { this.dispatchEvent(new Event("error")); }
    abort() { this.updating = false; }
  }
  class MediaSource extends EventTarget {
    static isTypeSupported() { return true; }
    static count = 0;
    readyState = "closed";
    duration = 30;
    sourceBuffers = [];
    get activeSourceBuffers() { return this.sourceBuffers; }
    constructor() { super(); this.ordinal = ++MediaSource.count; }
    addSourceBuffer(mime) {
      const buffer = new Buffer(mime.slice(0, mime.indexOf("/")));
      this.sourceBuffers.push(buffer);
      native.push({ buffer, type: buffer.kind, operation: "create", at: trace.host.now() });
      return buffer;
    }
    removeSourceBuffer(buffer) { this.sourceBuffers = this.sourceBuffers.filter(value => value !== buffer); }
    endOfStream() { this.readyState = "ended"; }
    open() { this.readyState = "open"; this.dispatchEvent(new Event("sourceopen")); }
  }
  class Video extends EventTarget {
    readyState = 0;
    networkState = 0;
    currentTime = 0;
    duration = 30;
    paused = true;
    seeking = false;
    playbackRate = 1;
    src = "";
    // This aggregate lies on purpose. SourceBuffer ranges, not the element union, are the oracle here.
    buffered = rangesOf([[0, 29]]);
    addTextTrack() { return { cues: [], mode: "disabled" }; }
    pause() { this.paused = true; }
    load() {}
    removeAttribute(name) { if (name === "src") this.src = ""; }
    getBoundingClientRect() { return { width: 640, height: 360 }; }
  }
  class Worker extends EventTarget {
    postMessage(message) { workerMessages.push({ message: structuredClone(message), worker: this, at: trace.host.now() }); }
    result(instanceNo, data, event = "transmuxComplete") { this.dispatchEvent(new MessageEvent("message", { data: { event, instanceNo, data } })); }
    terminate() {}
  }
  const source = new MediaSource();
  class BrowserURL extends URL {
    static createObjectURL() { return "blob:http://localhost/fixture"; }
    static revokeObjectURL() {}
  }
  const video = new Video();
  const doc = Object.assign(new EventTarget(), { contains: () => true, visibilityState: "visible" });
  const win = Object.assign(new EventTarget(), trace.host, { getComputedStyle: () => ({ display: "block", visibility: "visible" }) });
  const Hls = hlsModule(text, { Worker, MediaSource, SourceBuffer: Buffer, URL: BrowserURL,
    performance: { now: trace.host.now }, setTimeout: trace.host.setTimeout, clearTimeout: trace.host.clearTimeout,
    setInterval: trace.host.setInterval, clearInterval: trace.host.clearInterval, document: doc, HTMLMediaElement: Video });
  class PlayerHls extends Hls {
    constructor(config) {
      super({ ...config, workerPath: "/fixture-worker.js", enableWorker: true, appendTimeout: Infinity,
        ...(playlistAnswer && { pLoader: answeringLoader(playlistAnswer, trace.host.now) }) });
      hls = this;
    }
    attachMedia(media) { super.attachMedia({ media, mediaSource: source }); }
    startLoad(at) { if (schedule) super.startLoad(at); }
  }
  globals(t, { Hls: PlayerHls, document: doc, window: win, HTMLMediaElement: Video, HTMLVideoElement: Video,
    fetch: () => assert.fail("the test must not use native network") });
  for (const name of ["debug", "warn", "error", "log"]) t.mock.method(console, name, () => {});
  const player = createHlsPlayer(() => {});
  t.after(() => player.clear());
  const transport = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: async path => {
    if (path.includes(".m3u8")) return fetchPlaylist?.(path, loaderStats.at(-1)?.context.type) ?? new Promise(() => {});
    fragmentFetches.push(path);
    return new Response(PAYLOAD, { status: 200 });
  } });
  const BaseLoader = createWebRtcHlsLoader(transport, "fixture-viewer");
  class Loader extends BaseLoader {
    load(context, config, callbacks, ...args) {
      if (context.responseType !== "text") return super.load(context, config, callbacks, ...args);
      const observation = { context, acceptedStats: null };
      loaderStats.push(observation);
      return super.load(context, config, { ...callbacks, onSuccess(response, stats, ...rest) {
        observation.acceptedStats = stats;
        callbacks.onSuccess(response, stats, ...rest);
      } }, ...args);
    }
  }
  const playback = player.play(video, transport.url("/transcode/private-media/index.m3u8"), { loader: Loader, attemptId: 1, preferredHeight, onAudioSwitched });
  void playback.catch(error => errors.push(error));
  assert.ok(hls, "the real player constructed the served HLS class");
  const { Events } = Hls;
  hls.on(Events.ERROR, (_, data) => { errors.push(data); });
  hls.on(Events.BUFFER_APPENDED, (_, data) => { appended.push(data); });
  const buffers = () => hls.bufferController.sourceBuffers.filter(([name]) => name);
  return {
    ...trace, hls, Events, source, workerMessages, native, player, errors, appended, video, buffers, loaderStats, fragmentFetches,
    codec(type, id = type === "audio" ? "audio" : "main") {
      return { id, container: `${type}/mp4`, codec: type === "audio" ? "mp4a.40.2" : "avc1.42e01e" };
    },
    emit(name, data) { hls.trigger(Events[name], data); },
    async loadAudio(controller, frag) {
      // Use the real hls.js FragmentLoader and the page's actual custom loader; then give the result to the
      // audio controller at its fragment progress boundary without running its independent playlist scheduler.
      const result = await controller.fragmentLoader.load(frag);
      result.frag.stats.chunkCount = 1;
      hls.trigger(Events.FRAG_LOADED, result);
      controller._handleFragmentLoadProgress(result);
      return result;
    }
  };
}

function append(s, type, frag, chunkMeta, bytes = PAYLOAD, offset) {
  s.emit("BUFFER_APPENDING", { type, parent: frag.type, frag, part: null, chunkMeta, data: bytes, offset });
}

test("the queued numeric-SN init and media appends have separate native executions and exact range acknowledgements",
  BOUND, t => {
    const s = scene(t);
    const frag = fragOf("main"), chunk = chunkOf(frag, 1);
    s.source.open();
    s.hls.bufferController.onManifestParsed("", { audio: true, video: true, altAudio: true });
    s.at(20);
    s.hls.streamController.state = "PARSING";
    s.hls.streamController._bufferInitSegment({ videoCodec: "avc1.42e01e" },
      { video: { ...s.codec("video"), initSegment: initSegment() } }, frag, chunk);
    s.at(25);
    append(s, "video", frag, chunk);
    assert.ok(!s.native.some(e => e.operation === "append"), "both operations are genuinely waiting on setup");
    const held = s.records.slice();

    s.at(40);
    s.emit("BUFFER_CODECS", { audio: s.codec("audio") });
    const sourceBuffers = s.buffers();
    assert.equal(sourceBuffers.length, 2, "declared alternate audio finishes physical buffer setup");
    const [name, buffer] = sourceBuffers.find(([type]) => type === "video");
    assert.equal(name, "video");
    assert.deepEqual(s.native.filter(e => e.type === "video").map(e => [e.operation, e.at, e.size]), [
      ["create", 40, undefined], ["append", 40, initSegment().length]
    ]);
    const beforeInitAck = s.records.slice();
    s.at(50);
    buffer.finish([]);
    assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => [e.at, e.size]), [[40, initSegment().length], [50, PAYLOAD.length]]);
    const beforeMediaAck = s.records.slice();
    s.at(70);
    buffer.finish([[0, 4]]);
    assert.equal(s.appended.length, 2);
    assert.deepEqual(s.appended.map(e => e.frag.sn), [0, 0], "hls.js gave init and media the same numeric SN");
    assert.deepEqual(s.errors.filter(e => e.details === s.hls.constructor.ErrorDetails.INTERNAL_EXCEPTION), []);

    const init = witnessed(held, e => e.event === "delivery-edge" && e.row === "B10.v" && e.kind === "append-init" && e.phase === "queue",
      "the remux init queues as init even without a sentinel SN");
    const media = witnessed(held, e => e.event === "delivery-edge" && e.row === "B12.v" && e.kind === "append-media" && e.phase === "queue",
      "the exact next media append waits independently while the buffer is absent");
    assert.notEqual(init.op, media.op);
    assert.ok(!held.some(e => e.phase === "dispatch" && (e.op === init.op || e.op === media.op)));
    const created = witnessed(s.edges("B9", "buffer-created"), e => e.at === 40 && e.trackType === "video",
      "the actual SourceBuffer creation is recorded");
    for (const [queue, execution, end, prefix] of [[init, 40, 50, beforeInitAck], [media, 50, 70, beforeMediaAck]]) {
      const dispatch = witnessed(s.edges(queue.row, queue.kind), e => e.op === queue.op && e.phase === "dispatch" && e.at === execution,
        "dispatch occurs when the queue actually invokes the native append");
      assert.equal(dispatch.buffer, created.buffer);
      assert.ok(queue.sequence < dispatch.sequence);
      const release = witnessed(prefix, e => e.event === "delivery-edge" && e.phase === "release" && e.op === queue.op &&
        references(e.predecessor, queue), "the native queue release cites the exact enqueue that it unblocks");
      assert.ok(release.sequence < dispatch.sequence);
      assert.ok(references(dispatch.predecessor, release) || references(dispatch.predecessor, queue),
        "the real executor links this operation and not merely its timestamp");
      assert.ok(!prefix.some(e => e.op === queue.op && e.phase === "ack"), "no ACK edge or sample exists before its native callback");
      const ack = witnessed(s.edges(queue.row, queue.kind), e => e.op === queue.op && e.at === end && e.phase === "ack" && e.outcome === "success",
        "the matching updateend acknowledges only the executed operation");
      assert.equal(ack.attempt, dispatch.attempt);
    }
    const measured = witnessed(s.tape("delivery-range"), e => e.op === media.op && e.phase === "ack" && e.buffer === created.buffer,
      "the actual current video SourceBuffer is sampled on media acknowledgement");
    assert.deepEqual(measured.ranges, [[0, 4]], "the video element's aggregate range is not a buffer sample");
  });

test("SourceBuffer error then updateend retires the failed append but only the next succeeds", BOUND, t => {
  const s = scene(t);
  s.at(20);
  s.source.open();
  s.emit("BUFFER_CODECS", { video: s.codec("video") });
  const [[, buffer]] = s.buffers();
  const old = fragOf("main"), next = fragOf("main", { sn: 1, start: 4 });
  s.at(30);
  append(s, "video", old, chunkOf(old, 1));
  s.at(40);
  append(s, "video", next, chunkOf(next, 2));
  assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.at), [30]);
  s.at(55);
  buffer.error();
  s.at(60);
  buffer.finish();
  assert.ok(s.errors.some(e => e.details === "bufferAppendingError"), "the real hls.js controller received a native error");
  assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.at), [30, 60]);
  s.at(80);
  buffer.finish([[4, 8]]);
  assert.equal(s.appended.length, 2, "legacy updateend callback also fires for the genuinely failed operation");

  const media = s.edges("B12.v", "append-media");
  const failed = witnessed(media, e => e.phase === "dispatch" && e.at === 30, "diagnostics identify the failed operation before native error");
  const current = witnessed(media, e => e.phase === "dispatch" && e.at === 60, "the real queue runs the successor after failure");
  assert.notEqual(failed.op, current.op);
  assert.ok(media.some(e => e.op === failed.op && e.outcome === "failed" && e.reason === "append-error" && e.at >= 55 && e.at <= 60));
  assert.ok(!media.some(e => e.op === failed.op && e.outcome === "success"));
  assert.ok(!s.tape("delivery-range").some(e => e.op === failed.op && e.phase === "ack" && e.ranges.length));
  assert.ok(media.some(e => e.op === current.op && e.outcome === "success" && e.at === 80));
  assert.deepEqual(s.tape("delivery-range").find(e => e.op === current.op && e.phase === "ack")?.ranges, [[4, 8]]);
});

test("audio consumes the exact matching MAIN clock after acceptance, not its announcement", BOUND, async t => {
  const s = scene(t);
  const frag = fragOf("audio");
  const audio = s.hls.audioStreamController;
  assert.ok(audio, "the actual pinned audio-stream-controller is loaded");
  const level = { audioCodec: "mp4a.40.2", details: { fragments: [frag], startSN: 0, endSN: 0, totalduration: 4, live: false } };
  audio.trackId = 0;
  audio.levels = [level];
  audio.fragCurrent = frag;
  audio.state = "FRAG_LOADING";
  const clock = { baseTime: 91, timescale: 90_000, trackId: 1 };
  const wrongClock = { baseTime: 72, timescale: 90_000, trackId: 1 };
  const otherClock = { baseTime: 63, timescale: 48_000, trackId: 2 };
  const announce = (cc, id, timing) => s.emit("INIT_PTS_FOUND", { frag: fragOf("main", { cc }),
    id, trackId: timing.trackId, initPTS: timing.baseTime, timescale: timing.timescale, timestampOffsets: { [cc]: timing } });
  s.at(20);
  const arrived = await s.loadAudio(audio, frag);
  assert.equal(arrived.payload.byteLength, PAYLOAD.byteLength);
  assert.ok(audio.waitingData, "the audio bytes reached the actual hls pending cache");
  assert.equal(audio.state, "WAITING_INIT_PTS");
  const blocked = s.records.slice();
  s.at(30);
  announce(5, "main", wrongClock);
  assert.equal(audio.initPTS[5], wrongClock);
  s.at(35);
  announce(4, "audio", otherClock);
  assert.equal(s.workerMessages.filter(e => e.message.cmd === "demux").length, 0);
  s.at(40);
  announce(4, "main", clock);
  assert.equal(audio.initPTS[4], clock, "MAIN's clock is now present by the owner's own read");
  assert.ok(audio.waitingData, "a timing notification is not the same as consuming the pending cache");
  assert.equal(s.workerMessages.filter(e => e.message.cmd === "demux").length, 0);
  const onlyAvailable = s.records.slice();
  s.at(50);
  audio.doTick();
  assert.equal(audio.waitingData, null);
  const push = s.workerMessages.find(e => e.message.cmd === "demux");
  assert.equal(push?.at, 50, "the real transmux interface hands off the cached bytes on the consuming tick");
  assert.equal(push.message.data.byteLength, PAYLOAD.byteLength);

  const waiting = witnessed(blocked, e => e.event === "delivery-edge" && e.row === "AudioClock" && e.kind === "missing-picture-clock" &&
    e.phase === "block", "accepted audio has a named missing picture-clock predecessor");
  assert.equal(waiting.cc, 4);
  const accepted = witnessed(blocked, e => e.event === "delivery-edge" && e.row === "B7.a" && e.kind === "body-validated" && e.outcome === "success",
    "audio can be fully accepted on the earlier cut while Page is still blocked");
  assert.equal(waiting.item, accepted.item);
  assert.ok(!onlyAvailable.some(e => e.kind === "clock-consumed" || e.kind === "parse-dispatch" && e.row === "B8.a"));
  const available = witnessed(s.edges("AudioClock", "clock-available"), e => e.cc === 4 && e.at === 40,
    "only the matching MAIN notification is the published availability witness");
  const consumed = witnessed(s.edges("AudioClock", "clock-consumed"), e => e.cc === 4 && e.at === 50 &&
    e.item === waiting.item && references(e.predecessor, available),
  "the cache-consuming branch names the exact current MAIN clock and waiting audio");
  const parse = witnessed(s.edges("B8.a", "parse-dispatch"), e => e.at === 50 && e.item === waiting.item,
    "processing starts at the actual demux handoff");
  assert.ok(consumed.sequence < parse.sequence);
  assert.ok(references(parse.predecessor, consumed), "parser dispatch names the clock actually consumed, not just delivered bytes");
  assert.ok(!s.edges("B8.a", "parse-result").some(e => e.item === parse.item), "the held worker has not completed any parsing");
});

test("a late long-task callback keeps the measured interval separate from its publication", BOUND, async t => {
  let now = 10;
  const callbacks = [], records = [];
  class Observer {
    constructor(callback) { callbacks.push(callback); }
    observe() {}
    disconnect() {}
  }
  const win = Object.assign(new EventTarget(), { __ttvClientLogger: { recordWaitTrace: e => records.push(structuredClone(e)) } });
  globals(t, { PerformanceObserver: Observer, window: win, location: new URL("https://page.invalid/?waitTrace=1") });
  t.mock.method(performance, "now", () => now);
  const { waitTrace } = await import("../public/domain/wait-trace.js?delivery-longtask-test");
  waitTrace.actual.setViewer(() => ({ consumer: "fixture-viewer", seekId: "fixture-seek", generation: 1 }));
  waitTrace.begin("torrent-file", 10);
  assert.ok(callbacks.length, "the actual page subscribes to native long tasks");
  now = 95;
  for (const callback of callbacks) callback({ getEntries: () => [{ startTime: 20, duration: 55, name: "private-frame-name" }] });
  await settled();
  assert.ok(records.some(e => e.version === 1 && e.event === "R6.long-task"), "legacy contention reporting still runs");
  const task = witnessed(records, e => e.event === "delivery-edge" && e.row === "R6" && e.kind === "long-task",
    "the version-2 tape reports actual contention without treating it as page work");
  assert.deepEqual([task.startedAt, task.endedAt, task.at], [20, 75, 95]);
  assert.ok(!JSON.stringify(task).includes("private-frame-name"));
  assert.ok(!records.some(e => e.version === 2 && e.row?.startsWith("B8.") && e.at === 95));
});

test("current audio can be parsed while its append still waits for picture coverage, then acknowledges only its own range",
  BOUND, async t => {
    const s = scene(t);
    s.source.open();
    s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
    const buffers = new Map(s.buffers());
    const audioBuffer = buffers.get("audio"), videoBuffer = buffers.get("video");
    assert.ok(audioBuffer && videoBuffer);
    audioBuffer.ranges = [[0, 2]];
    const frag = fragOf("audio", { start: 4 });
    const main = fragOf("main", { start: 4 });
    const audio = s.hls.audioStreamController;
    audio.trackId = 0;
    audio.levels = [{ audioCodec: "mp4a.40.2", details: { fragments: [frag], startSN: 0, endSN: 0, totalduration: 8, live: false } }];
    audio.fragCurrent = frag;
    audio.state = "FRAG_LOADING";
    s.at(20);
    await s.loadAudio(audio, frag);
    s.at(30);
    s.emit("INIT_PTS_FOUND", { frag: main, id: "main", trackId: 1, initPTS: 0, timescale: 90_000,
      timestampOffsets: { 4: { baseTime: 0, timescale: 90_000, trackId: 1 } } });
    s.at(40);
    audio.doTick();
    const dispatched = s.workerMessages.find(e => e.message.cmd === "demux");
    assert.equal(dispatched?.at, 40);
    s.at(50);
    dispatched.worker.result(dispatched.message.instanceNo, { chunkMeta: dispatched.message.chunkMeta, remuxResult: {
      audio: { type: "audio", data1: PAYLOAD, startPTS: 4, endPTS: 8, startDTS: 4, endDTS: 8 }
    } });
    assert.deepEqual(frag.elementaryStreams.audio, { startPTS: 4, endPTS: 8, startDTS: 4, endDTS: 8 });
    assert.ok(!s.native.some(e => e.operation === "append" && e.type === "audio"), "the real queue waits for picture coverage after parse");
    const cut = s.records.slice();

    s.at(60);
    append(s, "video", main, chunkOf(main, 1), PAYLOAD, 0);
    s.at(65);
    videoBuffer.finish([[4, 8]]);
    assert.ok(s.native.some(e => e.operation === "append" && e.type === "audio" && e.at >= 60 && e.at <= 65),
      "the real picture operation lets the audio queue run");
    s.at(70);
    audioBuffer.finish([[0, 2], [4, 8]]);
    assert.equal(s.appended.at(-1).type, "audio");
    assert.deepEqual(s.errors.filter(e => e.details === s.hls.constructor.ErrorDetails.INTERNAL_EXCEPTION), []);

    const parsed = witnessed(cut, e => e.event === "delivery-edge" && e.row === "B8.a" && e.kind === "parse-result" && e.at === 50,
      "the actual worker result is visible without waiting for native append acknowledgement");
    const queued = witnessed(cut, e => e.event === "delivery-edge" && e.row === "B12.a" && e.kind === "append-media" && e.phase === "queue",
      "the processed audio chunk has reached the actual append queue");
    assert.equal(queued.item, parsed.item);
    assert.equal(queued.chunk, parsed.chunk);
    assert.deepEqual([parsed.startedAt, parsed.endedAt], [dispatched.at, 50], "only real worker dispatch-to-result time is measured");
    const parseStart = witnessed(cut, e => e.event === "delivery-edge" && e.row === "B8.a" && e.kind === "parse-dispatch" &&
      e.at === dispatched.at && e.item === parsed.item, "the actual worker dispatch precedes its exact parse result");
    assert.ok(parseStart.op === parsed.op || references(parsed.predecessor, parseStart));
    assert.ok(references(queued.predecessor, parsed), "the queue cites this completed worker chunk, not merely the body");
    assert.ok(parsed.sequence < queued.sequence);
    assert.ok(!cut.some(e => e.op === queued.op && e.phase === "dispatch"));
    assert.ok(cut.some(e => e.row === "B12.a" && e.phase === "block" && e.reason === "video-append"),
      "the second blocker is a picture append, not missing AudioClock");
    const started = witnessed(s.edges("B12.a", "append-media"), e => e.op === queued.op && e.phase === "dispatch",
      "only the later actual SourceBuffer call executes the queued audio");
    const ranges = witnessed(s.tape("delivery-range"), e => e.op === queued.op && e.trackType === "audio" && e.phase === "ack" &&
      e.at === 70 && e.buffer === started.buffer, "only exact current audio ranges acknowledge the processed chunk");
    assert.deepEqual(ranges.ranges, [[0, 2], [4, 8]]);
    assert.notDeepEqual(ranges.ranges, [[0, 29]], "HTML media-element aggregate is not proof");
    assert.ok(s.tape("delivery-cut").some(e => e.kind === "append-queued" && e.op === queued.op && e.sequence >= queued.sequence &&
      e.sequence < started.sequence), "the intermediate cut cannot see future execution");
  });

test("only the same encountered init object supplies page retention without a second fetch", BOUND, async t => {
  const s = scene(t);
  const controller = s.hls.streamController;
  const old = fragOf("main");
  const oldMap = fragOf("main", { sn: "initSegment" });
  const mapUrl = "http://webrtc-proxy/transcode/private-media/init.mp4";
  oldMap.url = mapUrl;
  old.initSegment = oldMap;
  controller.levels = [{ details: { fragments: [old], startSN: 0, endSN: 0, totalduration: 4 } }];
  controller.fragCurrent = old;
  controller.state = "FRAG_LOADING";
  s.at(20);
  const first = controller.loadInitSegmentIfNeeded(old);
  assert.ok(first, "a new map needs the real HLS loader");
  await first;
  assert.deepEqual(oldMap.data, PAYLOAD, "the init bytes are held by the actual owner after fetching");
  s.at(30);
  assert.equal(controller.loadInitSegmentIfNeeded(old), undefined, "the same current page-held bytes bypass the loader");
  const reused = s.records.slice();
  s.at(40);
  const next = fragOf("main", { level: 1 });
  const nextMap = fragOf("main", { sn: "initSegment", level: 1 });
  nextMap.url = mapUrl;
  next.initSegment = nextMap;
  s.viewing.generation = 2;
  controller.levels.push({ details: { fragments: [next], startSN: 0, endSN: 0, totalduration: 4 } });
  controller.fragCurrent = next;
  const second = controller.loadInitSegmentIfNeeded(next);
  assert.ok(second, "the changed current map has the same URL but no page-held bytes");
  await second;
  assert.deepEqual(nextMap.data, PAYLOAD);
  const oldFetch = witnessed(s.edges("B6.v", "init-map"), e => e.phase === "dispatch" && e.at === 20,
    "the initial map was fetched rather than assumed retained");
  const pageHeld = witnessed(reused, e => e.event === "delivery-edge" && e.row === "B6.v" &&
    e.kind === "page-retained" && e.initMode === "page-retained" && e.at === 30,
  "init retention records the actual cache use and not merely proxy availability");
  assert.equal(pageHeld.item, oldFetch.item);
  assert.ok(pageHeld.predecessor?.sequence < pageHeld.sequence);
  const newFetch = witnessed(s.edges("B6.v", "init-map"), e => e.phase === "dispatch" && e.at === 40,
    "the actual loader asks again for the new current map");
  assert.notEqual(newFetch.request, oldFetch.request);
  assert.notEqual(newFetch.item, oldFetch.item);
  assert.ok(!s.edges("B6.v", "page-retained").some(e => e.scope.generation === 2));
});

test("a current buffer retirement prevents an old native updateend from proving coverage of the replacement",
  BOUND, t => {
    const s = scene(t);
    s.source.open();
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, oldBuffer]] = s.buffers();
    const oldFrag = fragOf("main");
    s.at(20);
    append(s, "video", oldFrag, chunkOf(oldFrag, 1));
    assert.equal(oldBuffer.updating, true);
    s.at(30);
    s.emit("BUFFER_RESET");
    assert.equal(s.buffers().length, 0);
    s.viewing.generation = 2;
    const pending = s.records.slice();
    s.at(40);
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, nextBuffer]] = s.buffers();
    const nextFrag = fragOf("main", { level: 1 });
    assert.notEqual(nextBuffer, oldBuffer);
    append(s, "video", nextFrag, chunkOf(nextFrag, 1));
    assert.equal(nextBuffer.updating, true);
    s.at(50);
    oldBuffer.ranges = [[0, 99]];
    oldBuffer.dispatchEvent(new Event("updateend"));
    assert.deepEqual(s.appended, [], "the retired buffer does not acknowledge the current queue");
    s.at(60);
    nextBuffer.finish([[0, 4]]);
    assert.equal(s.appended.length, 1);

    const old = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === 20,
      "the exact old SourceBuffer's append is observed before retirement");
    const retired = witnessed(pending, e => e.event === "delivery-edge" && e.row === "B9" && e.kind === "buffer-retired" && e.buffer === old.buffer,
      "retirement is recorded on the physical old buffer lifetime before replacement");
    assert.ok(retired.sequence > old.sequence);
    const created = new Set(s.edges("B9", "buffer-created").map(e => e.buffer));
    const retirements = s.edges("B9", "buffer-retired");
    assert.ok(retirements.length > 0);
    assert.ok(retirements.every(e => created.has(e.buffer) && e.buffer === old.buffer),
      "no retirement can name a new or invented lifetime when the native owner removed only the old buffer");
    const current = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === 40 && e.scope.generation === 2,
      "the replacement has its own current physical append");
    assert.notEqual(old.buffer, current.buffer);
    assert.notEqual(old.op, current.op);
    assert.ok(!s.tape("delivery-range").some(e => e.phase === "ack" && e.op === old.op));
    assert.deepEqual(s.tape("delivery-range").find(e => e.buffer === current.buffer && e.op === current.op)?.ranges, [[0, 4]]);
  });

test("native quota recovery and eviction retry the same append with a distinct execution attempt",
  BOUND, t => {
    const s = scene(t);
    s.source.open();
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, buffer]] = s.buffers();
    buffer.ranges = [[0, 12]];
    buffer.refusesOne = true;
    s.video.currentTime = 9;
    // The tracker owns the eviction bound; supply a known evictable prefix so the real controller, queue and
    // SourceBuffer callbacks decide how the rejected operation is actually retried.
    const eviction = t.mock.method(s.hls.bufferController.fragmentTracker, "getBackBufferEvictionEnd", () => 4);
    const frag = fragOf("main", { sn: 3, start: 12 });
    s.at(30);
    append(s, "video", frag, chunkOf(frag, 1));
    assert.equal(eviction.mock.callCount(), 1);
    assert.deepEqual(s.native.filter(e => e.operation !== "create").map(e => [e.operation, e.at]),
      [["append", 30], ["remove", 30]], "quota failure invokes the existing eviction before it can retry the append");
    s.at(40);
    buffer.finish([[4, 12]]);
    const afterEviction = s.records.slice();
    assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.at), [30, 40]);
    s.at(50);
    buffer.finish([[4, 16]]);
    assert.equal(s.appended.length, 1);

    const edges = s.edges("B12.v", "append-media");
    const attempts = edges.filter(e => e.phase === "dispatch");
    assert.equal(attempts.length, 2, "both actual native executions are independently traced");
    const [first, second] = attempts;
    assert.equal(first.op, second.op);
    assert.deepEqual([first.at, second.at], [30, 40]);
    assert.deepEqual([first.attempt, second.attempt], [0, 1]);
    assert.equal(first.buffer, second.buffer);
    const removed = witnessed(afterEviction, e => e.event === "delivery-range" && e.phase === "removed" && e.buffer === first.buffer &&
      e.at === 40, "the real eviction updateend observes removal, not append acknowledgement");
    assert.deepEqual(removed.ranges, [[4, 12]]);
    assert.ok(!afterEviction.some(e => e.event === "delivery-range" && e.phase === "ack" && e.buffer === first.buffer));
    assert.ok(edges.some(e => e.op === first.op && e.attempt === first.attempt && e.reason === "quota-retry" && e.outcome === "failed"));
    assert.ok(!edges.some(e => e.op === first.op && e.attempt === first.attempt && e.outcome === "success"));
    assert.ok(edges.some(e => e.op === second.op && e.attempt === second.attempt && e.outcome === "success" && e.at === 50));
    assert.deepEqual(s.tape("delivery-range").find(e => e.op === second.op && e.attempt === second.attempt)?.ranges, [[4, 16]]);
  });

test("an unadapted library leaves the native append running without guessing the unavailable internal edge",
  BOUND, t => {
    const s = scene(t, { text: INSTALLED });
    s.source.open();
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, buffer]] = s.buffers();
    const frag = fragOf("main");
    s.at(20);
    append(s, "video", frag, chunkOf(frag, 1));
    s.at(50);
    buffer.finish([[0, 4]]);
    assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.at), [20]);
    assert.equal(s.appended.length, 1);
    const edges = s.edges("B12.v");
    assert.ok(edges.some(e => ["native-internals", "unsupported", "unobserved"].includes(e.reason)),
      "a missing pinned producer is explicit instead of inferred from the later acknowledgement");
    assert.ok(!edges.some(e => e.phase === "dispatch" && e.at === 50), "later acknowledgement cannot manufacture executor time");
  });

test("one main-stream body used by a muxed SourceBuffer is not charged again as separate audio",
  BOUND, async t => {
    const s = scene(t);
    s.source.open();
    const controller = s.hls.streamController;
    const frag = fragOf("main");
    const chunk = chunkOf(frag, 1);
    s.at(20);
    const loaded = await controller.fragmentLoader.load(frag);
    s.emit("FRAG_LOADED", loaded);
    assert.equal(loaded.payload.byteLength, PAYLOAD.byteLength);
    s.at(30);
    controller.state = "PARSING";
    controller._bufferInitSegment({ codecs: "avc1.42e01e,mp4a.40.2" }, { audiovideo: {
      id: "main", container: "video/mp4", codec: "avc1.42e01e,mp4a.40.2", initSegment: initSegment()
    } }, frag, chunk);
    const [[name, buffer]] = s.buffers();
    assert.equal(name, "audiovideo");
    s.at(40);
    buffer.finish([]);
    append(s, "audiovideo", frag, chunk);
    s.at(50);
    buffer.finish([[0, 4]]);
    assert.equal(s.native.filter(e => e.operation === "create").length, 1);
    assert.deepEqual(s.appended.map(e => e.type), ["audiovideo", "audiovideo"]);

    const body = witnessed(s.edges("B7.v", "body-validated"), e => e.outcome === "success" && e.sizeBytes === PAYLOAD.byteLength,
      "the muxed material has its single actual loader body");
    assert.ok(!s.edges("B7.a", "fragment").some(e => e.phase === "dispatch"), "muxed audio has no second physical load");
    const created = witnessed(s.edges("B9", "buffer-created"), e => e.trackType === "audiovideo",
      "record the physical muxed lifetime instead of manufacturing distinct native buffers");
    assert.ok(s.tape("delivery-range").some(e => e.phase === "ack" && e.trackType === "audiovideo" &&
      e.buffer === created.buffer && e.item === body.item && e.ranges.length === 1),
    "the shared body is linked to the real muxed range through parse and append identity");
  });


test("an already retained current MAIN clock releases audio without a pending-cache wake",
  BOUND, async t => {
    const s = scene(t);
    const frag = fragOf("audio");
    const audio = s.hls.audioStreamController;
    audio.trackId = 0;
    audio.levels = [{ audioCodec: "mp4a.40.2", details: { fragments: [frag], startSN: 0, endSN: 0, totalduration: 4, live: false } }];
    audio.fragCurrent = frag;
    audio.state = "FRAG_LOADING";
    const clock = { baseTime: 77, timescale: 90_000, trackId: 1 };
    s.at(20);
    s.emit("INIT_PTS_FOUND", { frag: fragOf("main"), id: "main", trackId: 1, initPTS: 77, timescale: 90_000,
      timestampOffsets: { 4: clock } });
    assert.equal(audio.initPTS[4], clock);
    s.at(40);
    const result = await s.loadAudio(audio, frag);
    assert.deepEqual(new Uint8Array(result.payload), PAYLOAD);
    assert.equal(audio.waitingData, null, "the owner already has the clock; no cache take or waiting tick occurred");
    const pushed = s.workerMessages.find(e => e.message.cmd === "demux");
    assert.equal(pushed?.at, 40, "the worker received the regular immediate dispatch");

    const prior = witnessed(s.edges("AudioClock", "clock-available"), e => e.cc === frag.cc && e.at === 20,
      "the real MAIN clock was observed before audio was loaded");
    const retained = witnessed(s.edges("AudioClock", "clock-retained"), e => e.cc === frag.cc && e.at === 40 &&
      references(e.predecessor, prior), "the parser uses the exact already-held MAIN clock, not a cache-consume event");
    assert.ok(!s.edges("AudioClock").some(e => e.item === retained.item && ["clock-consumed", "missing-picture-clock"].includes(e.kind)));
    assert.ok(s.edges("B8.a", "parse-dispatch").some(e => e.item === retained.item && references(e.predecessor, retained)));
  });

for (const changed of ["generation", "level"]) {
  test(`changing the current ${changed} before updateend cannot acknowledge old media on the same live buffer`,
    BOUND, async t => {
      const s = scene(t, { fetchPlaylist: path => path.includes("index.m3u8")
        ? new Response(VARIANTS) : new Promise(() => {}) });
      s.source.open();
      await settled();
      assert.equal(s.hls.levels.length, 2, "the actual master presents both quality levels");
      s.hls.loadLevel = 0;
      s.hls.streamController.fragPlaying = fragOf("main");
      s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
      const buffer = new Map(s.buffers()).get("video");
      assert.ok(buffer);
      const old = fragOf("main");
      s.at(20);
      append(s, "video", old, chunkOf(old, 1));
      assert.equal(buffer.updating, true);
      s.at(25);
      if (changed === "generation") s.viewing.generation++;
      else {
        s.hls.loadLevel = 1;
        s.hls.streamController.fragPlaying = fragOf("main", { level: 1 });
        assert.equal(s.hls.currentLevel, 1, "the owning stream controller sees the new variant");
      }
      const current = fragOf("main", { level: changed === "level" ? 1 : 0, sn: 1, start: 4 });
      assert.equal(new Map(s.buffers()).get("video"), buffer, "the same native buffer and listeners stay live");
      s.at(30);
      buffer.finish([[0, 4]]);
      assert.equal(s.appended.at(-1).frag, old, "the old updateend really reached the live library listener");
      const stale = s.records.slice();
      s.at(40);
      append(s, "video", current, chunkOf(current, 2));
      s.at(50);
      buffer.finish([[4, 8]]);
      assert.equal(s.appended.at(-1).frag, current);
      assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => [e.buffer, e.at]), [[buffer, 20], [buffer, 40]]);

      const oldDispatch = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === 20,
        "the original native append is observable before its scope or selection changes");
      const newDispatch = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === 40,
        "the next native append is bound to the now-current owner");
      assert.equal(oldDispatch.buffer, newDispatch.buffer);
      assert.notEqual(oldDispatch.op, newDispatch.op);
      assert.equal(oldDispatch.scope.seekId, newDispatch.scope.seekId, "seek identity was held fixed");
      if (changed === "level") {
        assert.equal(oldDispatch.scope.generation, newDispatch.scope.generation);
        assert.notEqual(oldDispatch.selection, newDispatch.selection);
      } else {
        assert.equal(newDispatch.scope.generation, oldDispatch.scope.generation + 1);
        assert.equal(newDispatch.level, oldDispatch.level);
      }
      assert.ok(!stale.some(e => e.op === oldDispatch.op && e.phase === "ack" && (e.outcome === "success" || e.event === "delivery-range")),
        "a stale native updateend is not a successful current append");
      const ack = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.op === newDispatch.op &&
        e.buffer === newDispatch.buffer && e.selection === newDispatch.selection, "only the matching later append yields current coverage");
      assert.deepEqual(ack.ranges, [[4, 8]]);
    });
}

test("one native acknowledgement yields complete bounded range slices or an explicit gap, never empty coverage",
  BOUND, t => {
    const s = scene(t);
    s.source.open();
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, buffer]] = s.buffers();
    const snapshots = [];
    for (const [i, count] of [33, 128, 129, null].entries()) {
      const frag = fragOf("main", { sn: i, start: i * 4 });
      const pairs = Array.from({ length: count ?? 1 }, (_, index) => [index / 10, index / 10 + 0.04]);
      const at = 20 + i * 20;
      s.at(at);
      append(s, "video", frag, chunkOf(frag, i + 1));
      buffer.unreadable = count === null;
      s.at(at + 10);
      buffer.finish(pairs);
      buffer.unreadable = false;
      snapshots.push({ at, pairs, count });
    }
    assert.equal(s.native.filter(e => e.operation === "append").length, snapshots.length);
    assert.equal(s.appended.length, snapshots.length);
    for (const { at, count, pairs } of snapshots) {
      const dispatch = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === at,
        "each actual native append has its own operation");
      const ranges = s.tape("delivery-range").filter(e => e.phase === "ack" && e.op === dispatch.op);
      if (count === null || count > 128) {
        assert.ok(!ranges.some(e => e.ranges.length === 0), "unreadable or overbound is not a zero-range observation");
        assert.ok(ranges.length === 0 || ranges.length < ranges[0].slices);
        assert.ok(s.records.some(e => e.at === at + 10 && (e.event === "loss" ||
          e.op === dispatch.op && ["overflow", "missing-bound", "unsupported", "unobserved", "native-internals"].includes(e.reason))),
        "the operation must disclose its unavailable or over-limit range snapshot");
      } else {
        const parts = Math.ceil(count / 32);
        assert.equal(ranges.length, parts);
        assert.equal(new Set(ranges.map(e => e.snapshot)).size, 1);
        assert.deepEqual(ranges.map(e => [e.slice, e.slices]), Array.from({ length: parts }, (_, i) => [i, parts]));
        assert.ok(ranges.every(e => e.buffer === dispatch.buffer && e.at === at + 10 && e.ranges.length <= 32));
        assert.deepEqual(ranges.flatMap(e => e.ranges), pairs, "the bounded slices reconstruct the exact native snapshot");
      }
    }
  });

test("pinned hls playlist parsing cites the accepted loader attempt carrying the very same stats token",
  BOUND, async t => {
    const initial = Promise.withResolvers(), level = Promise.withResolvers(), audio = Promise.withResolvers();
    const requested = [];
    const s = scene(t, { preferredHeight: 360, schedule: false, fetchPlaylist(path, type) {
      requested.push({ path, type });
      if (path.includes("index.m3u8")) return initial.promise;
      assert.ok(path.includes("same.m3u8"));
      return type === "level" ? level.promise : audio.promise;
    } });
    const parsed = [];
    for (const name of ["MANIFEST_LOADED", "LEVEL_LOADED", "AUDIO_TRACK_LOADED"]) {
      s.hls.on(s.Events[name], (_, event) => parsed.push({ name, event, at: s.host.now() }));
    }
    s.source.open();
    s.at(20);
    initial.resolve(new Response(VARIANTS));
    await settled();
    const vl = s.hls.levels[0];
    assert.equal(vl?.height, 360, "the actual parser loaded the master");
    s.hls.loadLevel = 0;
    const at = s.hls.audioTracks[0];
    assert.ok(at, "the real rendition controller selected the declared audio group");
    const same = vl.uri;
    assert.equal(at.url, same);
    if (!requested.some(e => e.type === "level" && e.path.includes("same.m3u8"))) s.emit("LEVEL_LOADING", { level: 0, id: 0, url: same, levelInfo: vl });
    if (!requested.some(e => e.type === "audioTrack")) s.emit("AUDIO_TRACK_LOADING", { id: at.id, groupId: at.groupId, url: same, track: at });
    const shared = requested.filter(e => e.path.includes("same.m3u8"));
    assert.deepEqual(shared.map(e => e.type).sort(), ["audioTrack", "level"]);
    assert.equal(shared[0].path, shared[1].path);
    s.at(50);
    audio.resolve(new Response(MEDIA_LIST));
    await settled();
    assert.deepEqual(parsed.map(e => e.name), ["MANIFEST_LOADED", "AUDIO_TRACK_LOADED"], "the shared URL's later audio request parsed first");
    s.at(70);
    level.resolve(new Response(MEDIA_LIST));
    await settled();
    assert.deepEqual(parsed.map(e => e.name), ["MANIFEST_LOADED", "AUDIO_TRACK_LOADED", "LEVEL_LOADED"],
      JSON.stringify(s.errors.map(e => ({ details: e.details, reason: e.reason, error: String(e.error ?? e) }))));

    const observed = [];
    for (const [name, type, row] of [["MANIFEST_LOADED", "manifest", "B5"], ["LEVEL_LOADED", "level", "B5"],
      ["AUDIO_TRACK_LOADED", "audioTrack", "B6.a.p"]]) {
      const source = parsed.find(e => e.name === name);
      const actual = s.loaderStats.find(e => e.context.type === type);
      assert.equal(source.event.stats, actual.acceptedStats, "the pinned parser preserves the real successful loader's token");
      const proof = witnessed(s.edges(row, "parse-playlist"), e => e.at === source.at && e.outcome === "success",
        "the actual playlist parser callback yields a typed parse milestone");
      const accepted = witnessed(s.edges(row), e => e.request === proof.request && e.outcome === "success" &&
        e.sequence < proof.sequence && references(proof.predecessor, e),
      "the parse milestone must cite the actual earlier accepted request, not merely an equal URL");
      observed.push(accepted.request);
    }
    assert.equal(new Set(observed).size, 3);
  });

const R4_GROUP_MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="A",NAME="First",AUTOSELECT=YES,DEFAULT=YES,URI="sound.m3u8"\n' +
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="B",NAME="Second",AUTOSELECT=YES,DEFAULT=YES,URI="sound.m3u8"\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="A"\nlow.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=2000,RESOLUTION=1280x720,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="B"\nhigh.m3u8\n';

const r4Playlist = codecs => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360,CODECS="' + codecs + '"\nlow.m3u8\n';

function useR4Level(s, level) {
  assert.ok(s.hls.levels[level], JSON.stringify(s.errors.map(e => [e.details, e.reason, String(e.error ?? e)])));
  if (s.hls.loadLevel !== level) assert.equal(s.player.switchLevel(level), true);
  assert.equal(s.hls.loadLevel, level);
  s.hls.streamController.fragPlaying = fragOf("main", { level });
  assert.equal(s.hls.currentLevel, level, "the pinned picture owner actually has the chosen level");
}

test("R4 HLS old audio group A slot zero cannot acknowledge current group B slot zero",
  BOUND, async t => {
    const s = scene(t, { schedule: false, preferredHeight: 360, playlistAnswer: url => url.includes("index.m3u8") ? R4_GROUP_MASTER : MEDIA_LIST });
    const picks = [];
    s.hls.on(s.Events.AUDIO_TRACK_SWITCHING, (_, value) => picks.push(value));
    s.source.open();
    await settled();
    useR4Level(s, 0);
    const a = s.hls.audioTracks[0];
    assert.equal(s.hls.audioTrack, 0);
    assert.equal(a?.groupId, "A", JSON.stringify({ levels: s.hls.levels.map(l => [l.height, l.audioGroups]),
      loadLevel: s.hls.loadLevel, picks: picks.map(p => [p.groupId, p.id]) }));
    s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
    const buffers = new Map(s.buffers());
    const nativeAudio = buffers.get("audio"), nativeVideo = buffers.get("video");
    assert.ok(nativeAudio && nativeVideo);
    nativeVideo.ranges = [[0, 8]];
    const fetchTrack = async track => {
      s.emit("AUDIO_TRACK_LOADING", { id: track.id, groupId: track.groupId, url: track.url, track });
      await settled();
      const frag = track.details?.fragments[0];
      assert.ok(frag, "the actual selected audio playlist yielded its own fragment object");
      const audio = s.hls.audioStreamController;
      s.emit("FRAG_LOADING", { frag, targetBufferTime: 0 });
      const loaded = await audio.fragmentLoader.load(frag);
      s.emit("FRAG_LOADED", loaded);
      return frag;
    };
    s.at(20);
    const oldFrag = await fetchTrack(a);
    append(s, "audio", oldFrag, chunkOf(oldFrag, 1));
    assert.equal(nativeAudio.updating, true);
    s.at(30);
    useR4Level(s, 1);
    const b = s.hls.audioTracks[0];
    assert.notEqual(a, b, "the real HLS track objects differ");
    assert.equal(a.url, b.url, "URL alone cannot identify which soundtrack owns the same-slot fragment");
    assert.equal(s.hls.audioTrack, 0);
    assert.equal(b?.groupId, "B");
    assert.deepEqual(picks.map(p => [p.groupId, p.id]), [["A", 0], ["B", 0]]);
    assert.equal(new Map(s.buffers()).get("audio"), nativeAudio);
    s.at(40);
    nativeAudio.finish([[0, 4]]);
    assert.equal(s.appended.at(-1)?.frag, oldFrag, "the actual same-buffer owner's old updateend was not ignored by the library");
    const stale = s.records.slice();
    s.at(50);
    const newFrag = await fetchTrack(b);
    assert.notEqual(oldFrag, newFrag);
    assert.deepEqual([newFrag.sn, newFrag.level, newFrag.url], [oldFrag.sn, oldFrag.level, oldFrag.url]);
    append(s, "audio", newFrag, chunkOf(newFrag, 1));
    s.at(60);
    nativeAudio.finish([[0, 4]]);
    assert.equal(s.appended.at(-1)?.frag, newFrag);
    assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => [e.at, e.buffer]), [[20, nativeAudio], [50, nativeAudio]]);

    const dispatch = s.edges("B12.a", "append-media").filter(e => e.phase === "dispatch");
    const old = witnessed(dispatch, e => e.at === 20, "the exact old A/0 native dispatch is observed");
    const next = witnessed(dispatch, e => e.at === 50, "the exact current B/0 native dispatch is observed");
    assert.equal(old.buffer, next.buffer);
    assert.deepEqual(old.scope, next.scope, "no change in canonical scope masks the same-slot failure");
    assert.equal(old.level, next.level, "alternate audio keeps the same numeric slot when the picture variant changes");
    assert.ok(old.selection && next.selection);
    assert.notEqual(old.selection, next.selection);
    assert.ok(!stale.some(e => e.op === old.op && e.phase === "ack" && (e.event === "delivery-range" || e.outcome === "success")),
      "old track updateend cannot prove current selected audio even with overlapping ranges");
    const covered = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.op === next.op &&
      e.trackType === "audio" && e.buffer === next.buffer && e.selection === next.selection, "only B's real append proves current audio");
    assert.deepEqual(covered.ranges, [[0, 4]]);
  });

for (const kind of ["pending", "absent", "separate", "muxed"]) {
  test(`R4 HLS observes ${kind} audio membership without inventing a physical transfer`,
    BOUND, async t => {
    const master = kind === "separate" ? R4_GROUP_MASTER :
      r4Playlist(kind === "muxed" ? "avc1.42e01e,mp4a.40.2" : "avc1.42e01e");
    const fetched = [];
    const s = scene(t, { schedule: false, playlistAnswer: url => kind !== "pending" && url.includes("index.m3u8") ? master : null });
    const loader = s.hls.streamController.fragmentLoader;
    const load = loader.load;
    t.mock.method(loader, "load", function (...args) { fetched.push(args[0]); return load.apply(this, args); });
    s.source.open();
    await settled();
    const track = kind === "muxed" ? "audiovideo" : "video";
    if (kind !== "pending") useR4Level(s, 0);
    assert.equal(s.hls.levels.length, kind === "pending" ? 0 : kind === "separate" ? 2 : 1);
    assert.equal(s.hls.audioTrack, kind === "separate" ? 0 : -1);
    assert.equal(s.hls.levels[0]?.audioCodec || "", ["separate", "muxed"].includes(kind) ? "mp4a.40.2" : "");
    const frag = fragOf("main");
    const chunk = chunkOf(frag, 1);
    s.at(20);
    s.emit("FRAG_LOADING", { frag, targetBufferTime: 0 });
    const controller = s.hls.streamController;
    const loaded = await controller.fragmentLoader.load(frag);
    s.emit("FRAG_LOADED", loaded);
    assert.equal(loaded.payload.byteLength, PAYLOAD.length);
    s.at(30);
    if (kind === "separate") s.emit("BUFFER_CODECS", { audio: s.codec("audio") });
    s.emit("BUFFER_CODECS", { [track]: kind === "muxed"
      ? { id: "main", container: "video/mp4", codec: "avc1.42e01e,mp4a.40.2" } : s.codec("video") });
    const buffer = new Map(s.buffers()).get(track);
    assert.ok(buffer, "the library created the native MAIN buffer");
    append(s, track, frag, chunk);
    s.at(40);
    buffer.finish([[0, 4]]);
    assert.equal(s.appended.at(-1)?.frag, frag);
    assert.equal(s.appended.at(-1)?.type, track);
    assert.deepEqual(fetched, [frag], "only one physical MAIN fragment went through the actual custom loader");
    assert.equal(s.native.filter(e => e.operation === "append").length, 1);

    const inventory = s.edges("AudioList", "inventory");
    const state = kind === "pending" ? "unknown" : kind;
    const classification = witnessed(inventory, e => e.audioState === state,
      `the HLS owner distinguishes ${kind} audio from the other states`);
    if (kind === "pending") assert.ok(inventory.every(e => e.audioState === "unknown" && e.track === undefined));
    if (kind === "separate") assert.ok(classification.selection, "the real selected group/track is identified");
    const body = witnessed(s.edges("B7.v", "body-validated"), e => e.outcome === "success" &&
      e.sizeBytes === PAYLOAD.length, "the one physical validated MAIN body is visible");
    const ack = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.trackType === track && e.at === 40 &&
      e.item === body.item, "the actual MAIN buffer acknowledges the one body");
    assert.deepEqual(ack.ranges, [[0, 4]]);
    const members = s.edges("B9", "buffer-attached").filter(e => e.item === body.item && e.buffer === ack.buffer &&
      e.phase === "end" && e.outcome === "success");
    if (kind === "muxed") {
      const created = witnessed(s.edges("B9", "buffer-created"), e => e.buffer === ack.buffer && e.trackType === "audiovideo",
        "the two logical tracks use the one real physical A/V buffer");
      const audio = witnessed(members, e => e.trackType === "audio" && e.stream === "muxed", "the required sound is a proven logical member");
      const picture = witnessed(members, e => e.trackType === "video" && e.stream === "muxed", "the required picture is a proven logical member");
      assert.ok(audio.track && picture.track && audio.track !== picture.track);
      for (const member of [audio, picture]) {
        assert.equal(member.player, created.player);
        assert.ok(s.edges("B9").some(e => e.buffer === created.buffer && references(member.predecessor, e)),
          "member cites actual same-buffer ownership");
        assert.equal(member.sizeBytes, undefined, "logical track membership does not allocate a share of the physical bytes");
      }
    } else {
      assert.ok(!members.some(e => e.trackType === "audio"), "a video-only completion cannot qualify as current audio");
    }
    assert.equal(s.edges("B7.a", "fragment").filter(e => e.phase === "dispatch").length, 0);
    assert.equal(s.edges().filter(e => ["B7.a", "B7.v"].includes(e.row) && e.kind === "body-validated" &&
      e.outcome === "success").length, 1);
    });
}

for (const adapted of [true, false]) {
  test(`R4 HLS ${adapted ? "worker flush owns its fresh parser chunk" : "downstream append leaves unavailable parser explicit"}`,
    BOUND, async t => {
      const s = scene(t, { text: adapted ? TAPE() : INSTALLED, playlistAnswer: url =>
        url.includes("index.m3u8") ? r4Playlist("avc1.42e01e") : MEDIA_LIST });
      s.source.open();
      await settled();
      useR4Level(s, 0);
      await settled();
      const [level] = s.hls.levels;
      const main = s.hls.streamController;
      const frag = level.details?.fragments[0];
      assert.ok(frag, "the actual level playlist parser produced the MAIN fragment");
      s.emit("BUFFER_CODECS", { video: s.codec("video") });
      const [[, buffer]] = s.buffers();
      s.at(20);
      main.loadFragment(frag, level, 0);
      await settled();
      const demux = s.workerMessages.find(e => e.message.cmd === "demux");
      const flush = s.workerMessages.find(e => e.message.cmd === "flush");
      assert.ok(demux && flush, "the real transmux interface pushed loader data and requested flush");
      assert.equal(flush.message.chunkMeta.id, demux.message.chunkMeta.id + 1, "flush supplies a fresh chunk ordinal");
      assert.equal(demux.message.data.byteLength, PAYLOAD.length);
      const pendingFlush = s.records.slice();
      assert.equal(s.native.filter(e => e.operation === "append").length, 0, "no append before the held worker result");
      s.at(40);
      const data = { type: "video", data1: PAYLOAD, startPTS: 0, endPTS: 4, startDTS: 0, endDTS: 4 };
      flush.worker.result(flush.message.instanceNo, { chunkMeta: flush.message.chunkMeta, remuxResult: { video: data } });
      flush.worker.result(flush.message.instanceNo, flush.message.chunkMeta, "flush");
      assert.ok(frag.elementaryStreams.video, "the actual stream controller processed the worker result at the fresh ordinal");
      assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.at), [40]);
      const queued = s.records.slice();
      s.at(50);
      buffer.finish([[0, 4]]);
      assert.equal(s.appended.at(-1)?.frag, frag);

      if (!adapted) {
        const reason = witnessed(s.edges("B8.v", "parse-bound"), e =>
          ["native-internals", "unsupported", "unobserved", "missing-predecessor"].includes(e.reason),
        "opaque parser work remains a named unknown despite the actual downstream append");
        assert.ok(reason.at <= 40);
        assert.ok(!s.edges("B8.v", "parse-result").some(e => e.outcome === "success"));
        return;
      }
      const dispatches = pendingFlush.filter(e => e.event === "delivery-edge" && e.row === "B8.v" && e.kind === "parse-dispatch");
      assert.equal(new Set(dispatches.map(e => e.chunk)).size, 2, "actual push and flush dispatch are separate processing chunks");
      const queuedMedia = witnessed(queued, e => e.event === "delivery-edge" && e.row === "B12.v" && e.kind === "append-media" &&
        e.phase === "queue" && e.at === 40, "the real flush output reached the real append queue");
      const result = witnessed(s.edges("B8.v", "parse-result"), e => e.at === 40 && e.chunk === queuedMedia.chunk &&
        e.item === queuedMedia.item, "the actual flush produces completion on the independent chunk before queue");
      const start = witnessed(dispatches, e => e.chunk === result.chunk && e.item === result.item &&
        (e.op === result.op || references(result.predecessor, e)), "flush completion cites the actual flush request, not first push");
      assert.deepEqual([start.at, result.startedAt, result.endedAt], [flush.at, flush.at, 40]);
      assert.ok(references(queuedMedia.predecessor, result));
      assert.ok(result.sequence < queuedMedia.sequence);
      assert.ok(!pendingFlush.some(e => e.kind === "parse-result" && e.chunk === result.chunk));
    });
}

test("R4 HLS current seek samples proven live retained picture and audio ranges without another append",
  BOUND, async t => {
    const s = scene(t, { schedule: false, preferredHeight: 360,
      playlistAnswer: url => url.includes("index.m3u8") ? R4_GROUP_MASTER : null });
    s.source.open();
    await settled();
    useR4Level(s, 0);
    assert.equal(s.hls.audioTracks[0]?.groupId, "A");
    s.action("fixture-open", 1, 10, "open");
    s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
    const buffers = new Map(s.buffers());
    const ranges = { video: [[1.2345678901234567, 4.987654321098765]], audio: [[1.45, 3.987654321098765]] };
    for (const [track, at] of [["video", 20], ["audio", 30]]) {
      const buffer = buffers.get(track);
      const frag = fragOf(track === "video" ? "main" : "audio", { start: 1.5 });
      s.at(at);
      append(s, track, frag, chunkOf(frag, 1));
      s.at(at + 5);
      buffer.finish(ranges[track]);
      assert.equal(s.appended.at(-1)?.frag, frag);
    }
    const move = (action, target, at, generation) => {
      s.at(at);
      s.viewing.seekId = action;
      s.viewing.generation = generation;
      s.action(action, 1, at, "seek");
      s.video.seeking = true;
      s.video.currentTime = target;
      s.video.dispatchEvent(new Event("seeking"));
      s.at(at + 5);
      s.video.seeking = false;
      s.video.dispatchEvent(new Event("seeked"));
      assert.equal(s.video.currentTime, target);
      const report = s.player.getBufferedRanges(s.video);
      for (const track of ["video", "audio"]) {
        assert.equal(new Map(s.buffers()).get(track), buffers.get(track));
        assert.deepEqual(report[track].map(({ start, end }) => [start, end]), ranges[track]);
      }
      assert.deepEqual(report.media, [{ start: 0, end: 29 }], "the element reports a different aggregate");
      assert.deepEqual(s.native.filter(e => e.operation !== "create").map(e => [e.operation, e.at]), [["append", 20], ["append", 30]]);
      assert.equal(s.appended.length, 2);
      assert.deepEqual(s.fragmentFetches, []);
      assert.deepEqual(s.workerMessages, []);
    };
    const seek = "fixture-retained-seek", position = 2.175;
    move(seek, position, 45, 2);
    const endpoint = "fixture-audio-endpoint";
    move(endpoint, ranges.audio[0][1], 60, 3);
    const current = s.tape("delivery-range").filter(e => e.phase === "retained" && e.scope.action === seek &&
      e.scope.seekId === seek && e.scope.generation === 2);
    for (const [track, at] of [["video", 25], ["audio", 35]]) {
      const retained = witnessed(current, e => e.trackType === track,
        `the actual current seek explicitly samples its proven live retained ${track} buffer`);
      const membership = witnessed(s.edges("B9", "buffer-attached"), e => e.op === retained.op && e.phase === "end" &&
        e.reason === "retained-page" && e.outcome === "success" && e.buffer === retained.buffer && e.track === retained.track,
      "the retained sample cites the exact still-current buffer membership");
      const old = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.at === at && e.buffer === retained.buffer,
        "the old native range has acknowledged provenance on this same SourceBuffer");
      assert.ok(s.edges("B9").some(e => e.buffer === old.buffer && references(membership.predecessor, e)),
        "retained membership explicitly cites the earlier same physical lifetime");
      assert.equal(retained.targetPosition, position);
      assert.equal(retained.selection, old.selection);
      assert.equal(retained.player, old.player);
      assert.deepEqual(retained.ranges, ranges[track], "the native range is exact rather than the video element union");
      assert.notEqual(retained.op, old.op, "reuse is a current observation, not replayed old append success");
      assert.ok(s.tape("delivery-cut").some(e => e.kind === "buffer-observed" && e.op === retained.op && e.originAt === 45));
    }
    const endpointAudio = s.tape("delivery-range").filter(e => e.scope.action === endpoint && e.phase === "retained" && e.trackType === "audio");
    assert.ok(!s.tape("delivery-cut").some(e => e.kind === "buffer-observed" && e.scope.action === endpoint &&
      endpointAudio.some(range => range.op === e.op)), "the upper endpoint is outside the half-open audio range");
  });

test("R4 HLS shared writer encodes all 128 full-precision native ranges under its byte envelope",
  BOUND, t => {
    const s = scene(t);
    s.source.open();
    s.viewing.consumer = "c".repeat(120);
    s.viewing.seekId = "s".repeat(120);
    const action = "a".repeat(120);
    s.action(action, 1, 10);
    s.emit("BUFFER_CODECS", { video: s.codec("video") });
    const [[, buffer]] = s.buffers();
    // Distinct endpoints with long exact JSON representations, without sorting or rounding away gaps.
    const pairs = Array.from({ length: 128 }, (_, i) => [(i + 0.17320508075688773) * 1e-180, (i + 0.6180339887498948) * 1e-180]);
    const snapshots = [0, 32, 33, 128].map((count, i) => {
      const frag = fragOf("main", { sn: i });
      const at = 20 + i * 20;
      s.at(at);
      append(s, "video", frag, chunkOf(frag, i + 1));
      s.at(at + 10);
      const entries = pairs.slice(0, count);
      buffer.finish(entries);
      assert.equal(s.appended.at(-1)?.frag, frag);
      assert.equal(buffer.buffered.length, count);
      if (count !== 0) assert.equal(buffer.buffered.end(count - 1), entries.at(-1)[1]);
      return { entries, at };
    });

    for (const { at, entries } of snapshots) {
      const dispatch = witnessed(s.edges("B12.v", "append-media"), e => e.phase === "dispatch" && e.at === at,
        "a current physical operation owns each actual snapshot including 128 native samples");
      assert.equal(dispatch.scope.action, action);
      assert.equal(dispatch.scope.consumer, s.viewing.consumer);
      assert.equal(dispatch.scope.seekId, s.viewing.seekId);
      const slices = s.tape("delivery-range").filter(e => e.phase === "ack" && e.op === dispatch.op);
      assert.ok(slices.length > 0, "writer refusal cannot erase a within-bound native snapshot");
      if (entries.length >= 32) {
        const countOnly = Buffer.byteLength(JSON.stringify({ ...slices[0], ranges: entries.slice(0, 32) }));
        assert.ok(countOnly > MAX_ACTUAL_TRACE_BYTES, "long scope and endpoints falsify fixed-count-only slicing at 32");
      }
      const decoded = slices.map(slice => {
        const line = JSON.stringify(slice);
        assert.ok(Buffer.byteLength(line) <= MAX_ACTUAL_TRACE_BYTES);
        const parsed = JSON.parse(line);
        assert.equal(validateActualTrace(parsed), null);
        return parsed;
      });
      if (decoded.length > 1) {
        assert.deepEqual(decoded.map(e => [e.slice, e.slices]), decoded.map((_, i) => [i, decoded.length]));
      }
      assert.equal(new Set(decoded.map(e => e.snapshot)).size, 1);
      assert.ok(decoded.every(e => e.buffer === dispatch.buffer && e.at === at + 10 && e.ranges.length <= 32));
      assert.deepEqual(decoded.flatMap(e => e.ranges), entries);
      assert.ok(!s.records.some(e => e.event === "loss" && e.at === at + 10), "the within-bound native snapshot was not lost");
    }
  });

const R4_PARTS = '#EXTM3U\n#EXT-X-VERSION:9\n#EXT-X-TARGETDURATION:4\n#EXT-X-PART-INF:PART-TARGET=2\n' +
  '#EXT-X-DISCONTINUITY-SEQUENCE:4\n#EXT-X-PART:DURATION=2,URI="left.m4s",INDEPENDENT=YES\n' +
  '#EXT-X-PART:DURATION=2,URI="right.m4s",INDEPENDENT=YES\n#EXTINF:4,\nsegment.m4s\n#EXT-X-ENDLIST\n';

async function r4LoadMainPart(s, levelIndex, partIndex) {
  const main = s.hls.streamController, level = s.hls.levels[levelIndex];
  const part = level.details?.partList?.find(p => p.index === partIndex);
  assert.ok(part, "the real playlist parser returned the exact low-latency part");
  assert.equal(part.fragment.level, levelIndex);
  const frag = part.fragment;
  main.fragCurrent = frag;
  main.state = "FRAG_LOADING";
  s.emit("FRAG_LOADING", { frag, part, targetBufferTime: part.start });
  const loaded = await main.fragmentLoader.loadPart(frag, part, value => {
    assert.equal(value.part, part);
    frag.stats.chunkCount++;
    main._handleFragmentLoadProgress(value);
  });
  s.emit("FRAG_LOADED", loaded);
  assert.equal(loaded.part, part);
  const sent = s.workerMessages.findLast(e => e.message.cmd === "demux");
  assert.equal(sent?.message.chunkMeta.part, partIndex);
  assert.equal(sent.message.chunkMeta.sn, frag.sn);
  assert.equal(sent.message.chunkMeta.level, levelIndex);
  return { sent, frag, part };
}

for (const changed of ["picture-level", "part"]) {
  test(`R4 HLS a same-CC MAIN clock from an old ${changed} cannot certify current alternate audio`,
    BOUND, async t => {
      const master = R4_GROUP_MASTER.split('\n').filter(line => !line.includes('TYPE=AUDIO,GROUP-ID="B"')).join('\n').replace('AUDIO="B"', 'AUDIO="A"');
      const s = scene(t, { preferredHeight: 360, schedule: false, playlistAnswer: url => url.includes("index.m3u8") ? master : R4_PARTS });
      const anchors = [];
      s.hls.on(s.Events.INIT_PTS_FOUND, (_, value) => anchors.push(value));
      s.source.open();
      await settled();
      useR4Level(s, 0);
      const [track] = s.hls.audioTracks;
      assert.equal(track?.groupId, "A");
      const audio = s.hls.audioStreamController;
      const main = s.hls.streamController;
      for (const [index, level] of s.hls.levels.entries()) {
        s.emit("LEVEL_LOADING", { level: index, id: 0, url: level.uri, levelInfo: level });
        await settled();
      }

      s.at(20);
      const old = await r4LoadMainPart(s, 0, 0);
      const clockResult = ({ sent }, baseTime) => sent.worker.result(sent.message.instanceNo, {
        chunkMeta: sent.message.chunkMeta, remuxResult: { initSegment: { initPTS: baseTime, timescale: 90_000, trackId: 1 } }
      });
      s.at(30);
      clockResult(old, 111);
      assert.equal(anchors.at(-1)?.frag, old.frag, "pinned worker output actually published the old MAIN anchor");
      assert.equal(Object.hasOwn(anchors.at(-1), "part"), false, "the public timestamp callback alone does not say which part produced it");
      const staleAnchorPrefix = s.records.slice();

      s.at(40);
      const newLevel = changed === "picture-level" ? 1 : 0;
      const newPart = changed === "part" ? 1 : 0;
      useR4Level(s, newLevel);
      assert.equal(s.hls.audioTracks[0], track, "only the MAIN coordinate has changed; the actual selected audio object stays the same");
      const current = await r4LoadMainPart(s, newLevel, newPart);
      assert.equal(current.frag.cc, old.frag.cc);
      assert.equal(current.frag.sn, old.frag.sn);
      assert.notEqual(current.part, old.part);
      assert.equal(current.frag.level === old.frag.level, changed === "part");
      assert.equal(current.part.index === old.part.index, changed === "picture-level");
      assert.equal(audio.mainAnchor, old.frag, "the library still holds the old MAIN timing context");
      const warmAudio = (sn) => {
        const frag = fragOf("audio", { sn, cc: current.frag.cc });
        audio.levels[0].details = { fragments: [frag], startSN: sn, endSN: sn, totalduration: 4, live: false };
        audio.fragCurrent = frag;
        audio.state = "FRAG_LOADING";
        return frag;
      };
      s.at(50);
      const usedOld = warmAudio(0);
      await s.loadAudio(audio, usedOld);
      assert.equal(s.workerMessages.filter(e => e.message.cmd === "demux").at(-1)?.message.chunkMeta.sn, usedOld.sn);
      assert.equal(s.workerMessages.findLast(e => e.message.cmd === "configure")?.message.config.defaultInitPts?.baseTime, 111,
        "the actual HLS control path can reuse stale timing; the observer must not certify it");
      const staleAudioPrefix = s.records.slice();

      // Recreate the real pending-owner condition for a distinct current audio fragment. The positive receiver
      // intentionally caches without a clock, observes current MAIN, then consumes on the real pinned tick.
      audio.initPTS = {};
      audio.resetTransmuxer();
      s.at(60);
      const usedCurrent = warmAudio(1);
      await s.loadAudio(audio, usedCurrent);
      assert.equal(audio.waitingData?.frag, usedCurrent);
      s.at(70);
      assert.equal(main.fragCurrent, current.frag);
      clockResult(current, 222);
      assert.equal(anchors.at(-1)?.frag, current.frag, "the actual current worker produced the new MAIN anchor");
      assert.equal(audio.mainAnchor, current.frag);
      assert.equal(audio.waitingData?.frag, usedCurrent);
      const beforeTake = s.records.slice();
      s.at(80);
      audio.doTick();
      assert.equal(audio.waitingData, null);
      const handoff = s.workerMessages.findLast(e => e.message.cmd === "demux");
      assert.equal(handoff?.at, 80);
      assert.equal(handoff.message.chunkMeta.sn, usedCurrent.sn);
      assert.equal(s.workerMessages.findLast(e => e.message.cmd === "configure")?.message.config.defaultInitPts?.baseTime, 222);

      const earlier = witnessed(staleAnchorPrefix, e => e.event === "delivery-edge" && e.row === "AudioClock" &&
        e.kind === "clock-available" && e.cc === old.frag.cc && e.sn === old.frag.sn && e.level === old.frag.level &&
        e.part === old.part.index && e.at === 30, "actual old MAIN availability names the producing part coordinates");
      assert.ok(!staleAudioPrefix.some(e => e.at === 50 && e.row === "AudioClock" &&
        ["clock-consumed", "clock-retained"].includes(e.kind) && (e.outcome === "success" || references(e.predecessor, earlier))),
      "same CC and fragment number do not qualify old MAIN as this current audio's timing owner");
      assert.ok(staleAudioPrefix.some(e => e.at === 50 && e.row === "AudioClock" &&
        ["clock-mismatch", "unobserved", "missing-identity", "missing-predecessor", "stale"].includes(e.reason)),
      "the stale/ambiguous clock path is explicitly unresolved");
      const available = witnessed(s.edges("AudioClock", "clock-available"), e => e.at === 70 &&
        e.cc === current.frag.cc && e.sn === current.frag.sn && e.level === current.frag.level && e.part === current.part.index,
      "the current clock publishes the exact MAIN part whose actual worker result produced it");
      assert.ok(earlier.chunk && available.chunk && earlier.chunk !== available.chunk, "different actual MAIN worker chunks have distinct identities");
      assert.ok(!beforeTake.some(e => e.row === "AudioClock" && e.kind === "clock-consumed" && e.at >= 60));
      const take = witnessed(s.edges("AudioClock", "clock-consumed"), e => e.at === 80 && references(e.predecessor, available),
        "the actual cache take proves precisely that new MAIN predecessor");
      const parse = witnessed(s.edges("B8.a", "parse-dispatch"), e => e.at === 80 && e.item === take.item &&
        references(e.predecessor, take), "the actual queued audio piece consumes the exact current witness before dispatch");
      assert.equal(parse.sn, usedCurrent.sn);
      assert.notEqual(take.selection, available.selection, "alternate audio selection and MAIN picture selection are distinct owners");
    });
}

const r5Ref = ({ incarnation, sequence }) => ({ owner: incarnation, sequence });
const r5Predecessor = edge => ({ ...r5Ref(edge), op: edge.op, phase: edge.phase });
const r5HasRef = (refs, record) => refs.some(ref => ref.owner === record.incarnation && ref.sequence === record.sequence);

function r5Replay(s, kind, match, edit = tape => tape) {
  const cut = witnessed(s.tape("delivery-cut"), e => e.kind === kind && match(e), `the browser emitted the actual ${kind} cut`);
  const tape = edit(s.records.filter(e => e.version === 2));
  for (const e of tape) assert.equal(validateActualTrace(e), null, `actual trace record ${e.sequence} validates`);
  const { page, action, revision, generation } = cut.scope;
  const result = reconstructDeliveryCut(tape, { page, action, revision, generation, cut: cut.cut });
  assert.deepEqual(result.cut, cut, "replay selects the exact emitted browser cut");
  return result;
}

const R5_AUDIO_PARTS = R4_PARTS.replace("#EXT-X-DISCONTINUITY-SEQUENCE:4\n",
  "#EXT-X-MEDIA-SEQUENCE:17\n#EXT-X-DISCONTINUITY-SEQUENCE:4\n").replaceAll(".m4s", "-audio.m4s");

async function r5ReadLevel(s, index) {
  useR4Level(s, index);
  const level = s.hls.levels[index];
  s.emit("LEVEL_LOADING", { level: index, id: 0, url: level.uri, levelInfo: level });
  await settled();
  assert.ok(level.details?.fragments.length);
  return level;
}

async function r5ReadAudio(s) {
  const track = s.hls.audioTracks[0];
  s.emit("AUDIO_TRACK_LOADING", { id: track.id, groupId: track.groupId, url: track.url, track });
  await settled();
  assert.ok(track.details?.fragments.length, "the actual selected track's playlist parser ran");
  return track;
}

async function r5LoadAudioPart(s, track, index) {
  const audio = s.hls.audioStreamController;
  const part = track.details.partList.find(p => p.index === index);
  assert.ok(part && audio.levels[audio.trackId].details === track.details);
  const frag = part.fragment;
  audio.fragCurrent = frag;
  audio.state = "FRAG_LOADING";
  s.emit("FRAG_LOADING", { frag, part, targetBufferTime: part.start });
  const loaded = await audio.fragmentLoader.loadPart(frag, part, value => {
    frag.stats.chunkCount++;
    audio._handleFragmentLoadProgress(value);
  });
  s.emit("FRAG_LOADED", loaded);
  assert.equal(loaded.part, part);
  assert.deepEqual(new Uint8Array(loaded.payload), PAYLOAD);
  return { frag, part };
}

function r5WorkerReply(sent, remuxResult) {
  assert.ok(sent, "the actual pinned controller sent a worker request");
  sent.worker.result(sent.message.instanceNo, { chunkMeta: sent.message.chunkMeta, remuxResult });
}

const r5Media = (type, startPTS, endPTS) => ({ type, data1: PAYLOAD, startPTS, endPTS, startDTS: startPTS, endDTS: endPTS });
const r5Coordinates = e => [e.player, e.stream, e.selection, e.item, e.track, e.sn, e.part, e.cc, e.chunk];

for (const cached of [false, true]) {
  test(`R5 HLS shared replay proves ${cached ? "the actual pending-cache take" : "direct warm use"} from the current MAIN clock`,
    BOUND, async t => {
      const s = scene(t, { preferredHeight: 360, schedule: false, playlistAnswer: url => url.includes("index.m3u8")
        ? R4_GROUP_MASTER : url.endsWith("sound.m3u8") ? R5_AUDIO_PARTS : R4_PARTS });
      const anchors = [];
      s.hls.on(s.Events.INIT_PTS_FOUND, (_, value) => anchors.push(value));
      s.source.open();
      await settled();
      const audio = s.hls.audioStreamController;
      let staleMain;
      if (cached) {
        s.at(11);
        await r5ReadLevel(s, 1);
        staleMain = await r4LoadMainPart(s, 1, 0);
        s.at(15);
        r5WorkerReply(staleMain.sent, { initSegment: { initPTS: 97, timescale: 90_000, trackId: 1 } });
        assert.equal(anchors.at(-1)?.frag, staleMain.frag);
        // A later audio load must exercise the actual no-clock cache after the owner changes.
        audio.initPTS = {};
      }
      await r5ReadLevel(s, 0);
      const track = await r5ReadAudio(s);
      assert.equal(track.groupId, "A");
      s.at(20);
      const main = await r4LoadMainPart(s, 0, 0);
      let alternate;
      if (cached) {
        s.at(25);
        alternate = await r5LoadAudioPart(s, track, 1);
        assert.equal(audio.waitingData?.frag, alternate.frag);
        assert.equal(audio.waitingData?.part, alternate.part);
      }
      s.at(30);
      r5WorkerReply(main.sent, { initSegment: { initPTS: 111, timescale: 90_000, trackId: 1 } });
      assert.equal(anchors.at(-1)?.frag, main.frag);
      assert.equal(audio.mainAnchor, main.frag);
      const readyPrefix = s.records.slice();
      if (cached) {
        assert.equal(audio.waitingData?.part, alternate.part, "publishing MAIN availability cannot itself take the pending cache");
        assert.equal(s.workerMessages.filter(e => e.message.cmd === "demux").length, 2, "only the two real MAIN pushes have run");
      }
      s.at(40);
      if (cached) audio.doTick();
      else alternate = await r5LoadAudioPart(s, track, 1);
      assert.equal(audio.waitingData, null);
      assert.equal(alternate.frag.cc, main.frag.cc);
      assert.notEqual(alternate.frag.sn, main.frag.sn);
      assert.notEqual(alternate.part.index, main.part.index);
      const push = s.workerMessages.findLast(e => e.message.cmd === "demux");
      assert.deepEqual([push?.at, push?.message.chunkMeta.sn, push?.message.chunkMeta.part], [40, alternate.frag.sn, alternate.part.index]);
      assert.deepEqual(new Uint8Array(push.message.data), PAYLOAD);
      assert.equal(s.workerMessages.findLast(e => e.message.cmd === "configure")?.message.config.defaultInitPts?.baseTime, 111);
      s.at(50);
      r5WorkerReply(push, { audio: r5Media("audio", 2, 4) });
      assert.ok(alternate.part.elementaryStreams.audio, "the actual alternate parser result reached its controller");

      const available = witnessed(s.edges("AudioClock", "clock-available"), e => e.at === 30 && e.phase === "ready" &&
        e.stream === "main" && e.track && e.sn === main.frag.sn && e.part === main.part.index && e.cc === main.frag.cc,
      "the exact actual MAIN worker part publishes its own ready coordinates");
      const mainParse = witnessed(s.edges("B8.v", "parse-result"), e => e.at === 30 && e.outcome === "success" &&
        e.item === available.item && e.chunk === available.chunk && e.selection === available.selection &&
        references(available.predecessor, e), "MAIN availability cites the real result of that exact parse");
      assert.deepEqual(available.scope, mainParse.scope);
      const audioDispatch = witnessed(s.edges("B8.a", "parse-dispatch"), e => e.at === 40 && e.sn === alternate.frag.sn &&
        e.part === alternate.part.index && e.cc === alternate.frag.cc, "the real alternate dispatch is keyed by its own part");
      assert.notEqual(audioDispatch.selection, available.selection);
      assert.notEqual(audioDispatch.item, available.item);
      assert.notEqual(audioDispatch.chunk, available.chunk);
      assert.equal(audioDispatch.player, available.player);
      assert.deepEqual(audioDispatch.scope, available.scope);

      const blocked = s.edges("AudioClock", "missing-picture-clock").filter(e => e.item === audioDispatch.item && e.phase === "block");
      let ready = available;
      if (cached) {
        assert.equal(blocked.length, 1);
        assert.ok(!readyPrefix.some(e => e.row === "AudioClock" && e.kind === "clock-consumed"));
        const early = r5Replay(s, "page-blocked", e => e.item === audioDispatch.item);
        const waiting = witnessed(early.rows.AudioClock.operations, e => e.op === blocked[0].op, "the early cut still reports the exact audio wait");
        assert.equal(waiting.state, "blocked");
        assert.ok(r5HasRef(waiting.evidence, blocked[0]));
      } else {
        assert.deepEqual(blocked, [], "warm use does not manufacture a pending-cache wait");
        ready = witnessed(s.edges("AudioClock", "clock-retained"), e => e.at === 40 && e.phase === "ready" &&
          references(e.predecessor, available), "warm reuse retains the verified actual MAIN availability");
        assert.deepEqual(r5Coordinates(ready), r5Coordinates(available), "the retained ready edge is still owned by MAIN, not audio");
      }
      const use = witnessed(s.edges("AudioClock", "clock-consumed"), e => e.phase === "release" && e.at === 40 &&
        references(audioDispatch.predecessor, e), "the actual alternate dispatch names precisely its clock use");
      const sameAudio = e => e.stream === "alt-audio" && e.player === audioDispatch.player && e.selection === audioDispatch.selection &&
        e.item === audioDispatch.item && e.sn === alternate.frag.sn && e.part === alternate.part.index && e.cc === alternate.frag.cc;
      assert.ok(sameAudio(use), "clock consumption keeps the distinct actual audio coordinates");
      if (cached && !references(use.predecessor, ready)) {
        ready = witnessed(s.edges("AudioClock", "clock-retained"), e => e.phase === "ready" &&
          references(e.predecessor, available) && references(use.predecessor, e), "cache take may reverify the same MAIN owner");
        assert.deepEqual(r5Coordinates(ready), r5Coordinates(available));
      }
      assert.ok(references(use.predecessor, ready), "the real audio use names the exact verified MAIN clock");
      const terminal = witnessed(s.edges("AudioClock", "clock-consumed"), e => e.op === use.op && e.phase === "end" &&
        e.outcome === "success" && sameAudio(e), "the actual consumption operation closes successfully on the audio coordinates");
      assert.ok(!s.tape("loss").some(e => e.at >= 30 && e.reason === "invalid-context"));
      assert.notEqual(audioDispatch.reason, "missing-predecessor");

      const replay = r5Replay(s, "parsed", e => e.item === use.item);
      const clock = witnessed(replay.rows.AudioClock.operations, e => e.op === use.op &&
        r5HasRef(e.evidence, use) && r5HasRef(e.evidence, terminal), "shared replay admits the actual release and terminal");
      assert.equal(clock.state, "completed");
      assert.ok(r5HasRef(clock.predecessors, ready), "shared replay binds the real audio clock to MAIN despite independent coordinates");
      const parser = witnessed(replay.rows["B8.a"].operations, e => e.op === audioDispatch.op,
        "the selected audio parse result still owns the actual earlier dispatch");
      assert.equal(parser.state, "completed");
      assert.ok(r5HasRef(parser.predecessors, use), "replay preserves the exact alternate dispatch dependency");
      if (cached) {
        const oldReady = witnessed(s.edges("AudioClock", "clock-available"), e => e.at === 15 && e.phase === "ready" &&
          e.cc === ready.cc && e.sn === ready.sn && e.part === ready.part && e.player === ready.player &&
          e.selection !== ready.selection && e.level === staleMain.frag.level,
        "another real MAIN owner has a same-player, same-CC, same-SN/part availability");
        assert.deepEqual(oldReady.scope, ready.scope);
        const substituted = r5Replay(s, "parsed", e => e.item === use.item, tape => tape.map(e => e === use
          ? { ...e, predecessor: r5Predecessor(oldReady) } : e));
        const rejected = substituted.rows.AudioClock.operations.find(e => e.op === use.op);
        assert.notEqual(rejected?.state, "completed", "an exact but stale MAIN proof cannot certify current audio");
        assert.ok(!r5HasRef(rejected?.predecessors ?? [], oldReady));
      }
    });
}

for (const kind of ["muxed", "separate", "absent"]) {
  test(`R5 HLS shared replay projects ${kind} audio from the actual MAIN append without a second physical charge`,
    BOUND, async t => {
      const master = kind === "separate" ? R4_GROUP_MASTER : r4Playlist(kind === "muxed" ? "avc1.42e01e,mp4a.40.2" : "avc1.42e01e");
      const s = scene(t, { schedule: false, preferredHeight: 360, playlistAnswer: url => url.includes("index.m3u8") ? master : R4_PARTS });
      s.source.open();
      await settled();
      await r5ReadLevel(s, 0);
      const type = kind === "muxed" ? "audiovideo" : "video";
      if (kind === "separate") s.emit("BUFFER_CODECS", { audio: s.codec("audio") });
      s.emit("BUFFER_CODECS", { [type]: kind === "muxed"
        ? { id: "main", container: "video/mp4", codec: "avc1.42e01e,mp4a.40.2" } : s.codec("video") });
      const native = new Map(s.buffers()).get(type);
      assert.ok(native);
      s.at(20);
      const { sent, frag, part } = await r4LoadMainPart(s, 0, 0);
      s.at(30);
      r5WorkerReply(sent, { video: r5Media(type, 0, 2) });
      assert.ok(part.elementaryStreams[type], "the actual pinned parser emitted this native type");
      assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => [e.buffer, e.size]), [[native, PAYLOAD.length]]);
      const ranges = [[0.125, 1.875]];
      s.at(40);
      native.finish(ranges);
      assert.equal(s.appended.at(-1)?.frag, frag);
      assert.equal(s.appended.at(-1)?.part, part);
      assert.equal(s.appended.at(-1)?.type, type);
      assert.equal(s.fragmentFetches.length, 1);
      const inventory = witnessed(s.edges("AudioList", "inventory"), e => e.audioState === kind, "actual parsed inventory selects the branch");
      const body = witnessed(s.edges("B7.v", "body-validated"), e => e.outcome === "success" && e.sizeBytes === PAYLOAD.length,
        "only the true single semantic body carries the physical bytes");
      const dispatch = witnessed(s.edges("B12.v", "append-media"), e => e.item === body.item && e.phase === "dispatch",
        "the one real physical MAIN execution belongs to that body");
      assert.equal(dispatch.stream, "main", "the physical append is not relabelled to logical muxed audio");
      const ack = witnessed(s.tape("delivery-range"), e => e.item === body.item && e.phase === "ack" && e.op === dispatch.op &&
        e.trackType === type && e.buffer === dispatch.buffer, "the browser records the single physical acknowledgement");
      assert.deepEqual(ack.ranges, ranges);
      const cut = e => e.op === dispatch.op && e.item === body.item;
      const replay = r5Replay(s, "buffer-observed", cut);
      const item = witnessed(replay.items, e => e.item === body.item, "shared replay retains the actual MAIN item");
      assert.equal(replay.items.length, 1, "the logical memberships do not create another transfer item");
      assert.equal(item.stream, "main");
      const load = witnessed(s.edges("B7.v", "fragment"), e => e.phase === "dispatch" && e.item === body.item,
        "the one semantic body belongs to the actual MAIN loading attempt");
      assert.deepEqual(item.transfer.attempts.map(e => [e.owner, e.op, e.request]), [[load.incarnation, load.op, load.request]],
        "membership cannot duplicate or rename the one observed transfer attempt");
      const executions = replay.rows["B12.v"].operations.filter(e => e.op === dispatch.op);
      assert.equal(executions.length, 1);
      assert.equal(replay.rows["B12.a"].operations.filter(e => e.item === body.item).length, 0);
      if (kind !== "muxed") {
        assert.ok(!item.buffers.some(e => e.trackType === "audio" && e.state === "completed"), "MAIN picture cannot fulfill separate or absent audio");
        assert.ok(r5HasRef(replay.rows.AudioList.operations.find(e => e.op === inventory.op)?.evidence ?? [], inventory));
        return;
      }

      const members = ["audio", "video"].map(trackType => witnessed(s.edges("B9", "buffer-attached"), e => e.item === body.item &&
        e.trackType === trackType && e.stream === "muxed" && e.buffer === ack.buffer && e.player === ack.player &&
        e.selection === ack.selection && e.track, "the real B9 owner emitted each logical child on this same physical buffer"));
      assert.notEqual(members[0].track, members[1].track);
      for (const member of members) {
        assert.equal(member.sizeBytes, undefined);
        assert.ok(s.edges("B9").some(e => e.buffer === ack.buffer && references(member.predecessor, e)));
      }
      assert.deepEqual(item.buffers.filter(e => e.required === true).map(e => e.trackType).sort(), ["audio", "video"],
        "shared replay projects both required logical tracks from the immutable MAIN append");
      for (const member of members) {
        const covered = witnessed(item.buffers, e => e.trackType === member.trackType && e.track === member.track &&
          e.buffer === ack.buffer && e.player === ack.player && e.selection === ack.selection, "replay keeps the original same-buffer membership");
        assert.equal(covered.state, "completed");
        assert.equal(covered.snapshot, ack.snapshot);
        assert.deepEqual(covered.ranges, ranges);
        assert.ok(r5HasRef(covered.evidence, member));
        assert.ok(r5HasRef(covered.evidence, ack));
      }
      const incomplete = r5Replay(s, "buffer-observed", cut, tape => tape.map(e => e === members[0]
        ? { ...e, predecessor: r5Predecessor(body) } : e));
      const incompleteItem = witnessed(incomplete.items, e => e.item === body.item, "with a missing member the actual item remains");
      assert.equal(incomplete.coverage, false);
      assert.ok(!incompleteItem.buffers.some(e => e.trackType === "audio" && e.state === "completed"),
        "the remaining same-buffer picture and bytes cannot manufacture missing logical audio");
    });
}

async function r5SwitchGroups(t) {
  const callbacks = [];
  const s = scene(t, { preferredHeight: 360, schedule: false,
    onAudioSwitched: (...args) => callbacks.push(args), playlistAnswer: url =>
    url.includes("index.m3u8") ? R4_GROUP_MASTER : R4_PARTS });
  const notifications = [];
  const trigger = s.hls.trigger;
  let held;
  let delay = true;
  t.mock.method(s.hls, "trigger", function (name, data, ...rest) {
    if (name === s.Events.AUDIO_TRACK_SWITCHED && delay) {
      assert.equal(held, undefined, "only the original native A notification is delayed");
      held = data;
      return false;
    }
    return trigger.call(this, name, data, ...rest);
  });
  s.hls.on(s.Events.AUDIO_TRACK_SWITCHED, (_, value) => notifications.push(value));
  s.source.open();
  await settled();
  const audio = s.hls.audioStreamController;
  await r5ReadLevel(s, 0);
  const a = await r5ReadAudio(s);
  s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
  const buffers = new Map(s.buffers());
  const audioBuffer = buffers.get("audio");
  assert.ok(audioBuffer && buffers.get("video"));
  buffers.get("video").ranges = [[0, 4]];
  const load = async track => {
    const frag = track.details.fragments[0];
    s.emit("FRAG_LOADING", { frag, targetBufferTime: 0 });
    const loaded = await audio.fragmentLoader.load(frag);
    s.emit("FRAG_LOADED", loaded);
    assert.deepEqual(new Uint8Array(loaded.payload), PAYLOAD);
    append(s, "audio", frag, chunkOf(frag, 1));
    assert.ok(audioBuffer.updating);
    return frag;
  };
  const complete = track => {
    const owner = audio.switchingTrack;
    assert.deepEqual([owner?.groupId, owner?.id, owner?.url], [track.groupId, track.id, track.url],
      "the actual pinned controller's pending switch belongs to the selected track");
    audio.completeAudioSwitch(owner);
  };
  s.at(20);
  const old = await load(a);
  s.at(25);
  audioBuffer.finish([[0, 4]]);
  assert.equal(s.appended.at(-1)?.frag, old);
  complete(a);
  assert.deepEqual([held?.groupId, held?.id], ["A", 0], "the pinned library generated, but has not delivered, A's real callback");
  assert.deepEqual(notifications, []);
  s.at(30);
  await r5ReadLevel(s, 1);
  const b = await r5ReadAudio(s);
  assert.deepEqual([b.groupId, b.id, s.hls.audioTrack], ["B", 0, 0]);
  assert.notEqual(a, b);
  assert.equal(a.url, b.url);
  assert.equal(new Map(s.buffers()).get("audio"), audioBuffer);
  s.at(35);
  delay = false;
  s.hls.trigger(s.Events.AUDIO_TRACK_SWITCHED, held);
  assert.deepEqual(notifications, [held], "the delayed notification still reaches real product listeners unchanged");
  assert.equal(s.hls.audioTracks[s.hls.audioTrack], b);
  assert.equal(audio.switchingTrack?.groupId, "B");
  if (audioBuffer.updating) {
    assert.equal(s.native.findLast(e => e.buffer === audioBuffer)?.operation, "remove", "the actual native audio switch flushed A");
    s.at(37);
    audioBuffer.finish([]);
  }
  s.at(40);
  const current = await load(b);
  s.at(45);
  audioBuffer.finish([[0, 4]]);
  assert.equal(s.appended.at(-1)?.frag, current);
  complete(b);
  assert.deepEqual(notifications.map(e => [e.groupId, e.id]), [["A", 0], ["B", 0]]);
  assert.equal(audio.bufferedTrack?.groupId, "B");
  assert.equal(s.hls.audioTracks[s.hls.audioTrack], b);
  assert.equal(new Map(s.buffers()).get("audio"), audioBuffer);
  assert.deepEqual(s.native.filter(e => e.operation === "append").map(e => e.buffer), [audioBuffer, audioBuffer]);

  const bodies = s.edges("B7.a", "body-validated"), oldBody = witnessed(bodies, e => e.at === 20 && e.outcome === "success",
    "the actual former A loading operation retains its own observed item");
  const currentBody = witnessed(bodies, e => e.at === 40 && e.outcome === "success",
    "the genuine B body has an independently current item");
  assert.notEqual(oldBody.item, currentBody.item);
  assert.notEqual(oldBody.selection, currentBody.selection);
  assert.deepEqual(oldBody.scope, currentBody.scope);
  return { s, callbacks, notifications, oldBody, currentBody };
}

test("R5 HLS the diagnostic soundtrack callback retains the actual native group despite a reused numeric slot",
  BOUND, async t => {
    const { callbacks, notifications, oldBody, currentBody } = await r5SwitchGroups(t);
    assert.deepEqual(callbacks.map(([slot]) => slot), [0, 0], "both native notifications preserve the ordinary numeric callback");
    const describes = (owner, event, body) => owner?.groupId === event.groupId || owner?.selection === body.selection;
    const [, delayed] = callbacks[0], [, current] = callbacks[1];
    assert.ok(!describes(delayed, notifications[1], currentBody), "A/0 never carries diagnostic ownership of B/0");
    assert.ok(delayed == null || describes(delayed, notifications[0], oldBody) ||
      ["stale", "superseded", "replaced", "missing-identity"].includes(delayed.reason),
    "the delayed callback can attest its own historical group or explicit lack of current proof");
    assert.ok(describes(current, notifications[1], currentBody),
      "the genuine B/0 callback provides its actual group or selection lifetime to the diagnostic consumer");
  });

test("R5 HLS the replay of B/0's real buffer never promotes A/0's earlier physical load",
  BOUND, async t => {
    const { s, oldBody, currentBody } = await r5SwitchGroups(t);
    const original = r5Replay(s, "buffer-observed", e => e.item === oldBody.item && e.at === 25);
    const before = witnessed(original.items, e => e.item === oldBody.item, "the earlier cut included A's genuine media item");
    assert.equal(before.required, true);
    assert.ok(before.buffers.some(e => e.trackType === "audio" && e.selection === oldBody.selection && e.state === "completed"));
    const atCurrentBuffer = e => e.item === currentBody.item && e.at === 45;
    const replay = r5Replay(s, "buffer-observed", atCurrentBuffer);
    const projected = witnessed(replay.items, e => e.item === currentBody.item, "B's real item survives the owner switch");
    assert.equal(projected.selection, currentBody.selection);
    assert.ok(projected.buffers.some(e => e.trackType === "audio" && e.selection === currentBody.selection && e.state === "completed"));
    const oldCurrent = e => e.item === oldBody.item && (e.required === true || e.transfer.attempts.some(a => a.relation === "current") ||
      e.buffers.some(b => b.selection === currentBody.selection && b.state === "completed"));
    assert.ok(!replay.items.some(oldCurrent), "the old observed A item cannot become current audio or fulfill B's buffer");

    const altered = r5Replay(s, "buffer-observed", atCurrentBuffer, tape => tape.map(e => e === oldBody
      ? { ...e, selection: currentBody.selection } : e));
    assert.ok(!altered.items.some(oldCurrent), "one spurious B selection on A's old transfer cannot make it a current B item");
  });


test("R5 HLS a real audio part with different continuity still waits at its emitted cut", BOUND, async t => {
  const s = scene(t, { schedule: false, preferredHeight: 360, playlistAnswer: url => url.includes("index.m3u8")
    ? R4_GROUP_MASTER : url.endsWith("sound.m3u8") ? R5_AUDIO_PARTS.replace("SEQUENCE:4", "SEQUENCE:3") : R4_PARTS });
  s.source.open();
  await settled();
  await r5ReadLevel(s, 0);
  const track = await r5ReadAudio(s);
  s.at(20);
  const main = await r4LoadMainPart(s, 0, 0);
  s.at(25);
  r5WorkerReply(main.sent, { initSegment: { initPTS: 111, timescale: 90_000, trackId: 1 } });
  s.at(30);
  const audio = await r5LoadAudioPart(s, track, 1);
  assert.notEqual(main.frag.cc, audio.frag.cc);
  assert.equal(s.hls.audioStreamController.waitingData?.part, audio.part);
  assert.equal(s.workerMessages.filter(e => e.message.cmd === "demux").length, 1, "only actual MAIN bytes got a worker handoff");
  const block = witnessed(s.edges("AudioClock", "missing-picture-clock"), e => e.phase === "block" && e.cc === audio.frag.cc,
    "the alternate part has its own actual unresolved continuity");
  const replay = r5Replay(s, "page-blocked", e => e.item === block.item);
  const wait = witnessed(replay.rows.AudioClock.operations, e => e.op === block.op, "the replay exposes the actual audio wait");
  assert.equal(wait.state, "blocked");
  assert.ok(!replay.rows.AudioClock.operations.some(e => e.item === block.item && e.state === "completed"));
});

test("R8 each current media ACK cut observes actual separate audio after revision and seek", { ...BOUND }, async t => {
  const s = scene(t, { schedule: false, preferredHeight: 360,
    playlistAnswer: url => url.includes("index.m3u8") ? R4_GROUP_MASTER : null });
  s.source.open();
  await settled();
  useR4Level(s, 0);
  assert.equal(s.hls.audioTracks[0]?.groupId, "A");
  s.action("fixture-open", 3, 10, "open");
  s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
  const video = new Map(s.buffers()).get("video");
  const audio = new Map(s.buffers()).get("audio");
  assert.ok(video && audio);
  const initial = witnessed(s.edges("AudioList", "inventory"), e => e.audioState === "separate" && e.scope.action === "fixture-open" &&
    e.scope.revision === 3, "the actual HLS owner initially knows the separate selected audio group");
  const cuts = [];
  for (const [sn, at, action, revision] of [[0, 20, "fixture-open", 3], [1, 40, "fixture-open", 4], [15, 60, "fixture-seek", 1]]) {
    s.at(at);
    if (action === "fixture-seek") { s.viewing.seekId = action; s.viewing.generation++; }
    s.action(action, revision, action === "fixture-seek" ? at : 10, action === "fixture-seek" ? "seek" : "open");
    const frag = fragOf("main", { sn, start: sn * 4 });
    append(s, "video", frag, chunkOf(frag, sn + 1));
    s.at(at + 5);
    video.finish([[sn * 4, sn * 4 + 4]]);
    assert.equal(s.appended.at(-1)?.frag, frag);
    assert.equal(new Map(s.buffers()).get("audio"), audio, "the same actually selected audio buffer is still live");
    const ack = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.trackType === "video" &&
      e.scope.action === action && e.scope.revision === revision && e.at === at + 5, "the current native video append owns an ACK");
    const cut = witnessed(s.tape("delivery-cut"), e => e.kind === "buffer-observed" && e.op === ack.op && e.sequence > ack.sequence,
      "the native ACK yields a cut, not an invented buffer sample");
    cuts.push(cut);
  }
  const inventory = s.edges("AudioList", "inventory");
  assert.deepEqual(cuts.map(cut => inventory.some(e => e.audioState === "separate" && e.selection === initial.selection &&
    e.player === cut.player && e.scope.action === cut.scope.action && e.scope.revision === cut.scope.revision &&
    e.scope.generation === cut.scope.generation && e.scope.seekId === cut.scope.seekId && e.sequence < cut.sequence)),
  [true, true, true], "each fresh media cut must witness the currently selected separate inventory, not reuse an old scope");
});

async function nativePlaylistFixture(t, { use = false, enabled = true, typedPrep = false, cachedPrep = false } = {}) {
  const initial = Promise.withResolvers(), level = Promise.withResolvers(), audio = Promise.withResolvers(), replacement = Promise.withResolvers();
  const requested = [];
  const s = scene(t, { enabled, preferredHeight: 360, schedule: false, fetchPlaylist(path, type) {
    requested.push({ path, type });
    if (path.includes("index.m3u8")) return initial.promise;
    return type === "level" ? level.promise : requested.filter(e => e.type === "audioTrack").length === 1 ? audio.promise : replacement.promise;
  } });
  const parsed = [], updated = [], hooks = [];
  const original = s.hls.__ttvDelivery;
  if (enabled) assert.equal(typeof original, "function", "the real optional observer port is installed");
  else assert.equal(original, undefined, "trace-off does not install the optional observation port");
  if (enabled) t.mock.method(s.hls, "__ttvDelivery", function (name, ...args) {
    if (name === "playlistInstalled" || name === "playlistRead") hooks.push({
      name, args, at: s.host.now(), installed: args[1]?.details, lastLoaded: args[0]?.levelLastLoaded,
      selected: args[0]?.levels?.[args[0]?.trackId], main: args[0]?.mainDetails
    });
    return original.call(this, name, ...args);
  });
  s.hls.on(s.Events.AUDIO_TRACK_LOADED, (_, event) => parsed.push(event));
  s.hls.on(s.Events.AUDIO_TRACK_UPDATED, (_, event) => updated.push(event));
  s.action("fixture-open", 3, 10, "open");
  s.source.open();
  s.at(20);
  initial.resolve(new Response(VARIANTS));
  await settled();
  s.hls.loadLevel = 0;
  const vl = s.hls.levels[0], at = s.hls.audioTracks[0];
  assert.ok(vl && at);
  const same = vl.uri;
  assert.equal(at.url, same);
  if (!requested.some(e => e.type === "level")) s.emit("LEVEL_LOADING", { level: 0, id: 0, url: same, levelInfo: vl });
  if (!requested.some(e => e.type === "audioTrack")) s.emit("AUDIO_TRACK_LOADING", { id: at.id, groupId: at.groupId, url: same, track: at });
  s.at(50);
  audio.resolve(new Response(MEDIA_LIST));
  await settled();
  assert.equal(parsed.length, 1);
  const controller = s.hls.audioStreamController;
  const accepted = parsed[0];
  assert.equal(controller.cachedTrackLoadedData?.details, accepted.details);
  assert.notEqual(controller.levels[at.id]?.details, accepted.details);
  assert.equal(updated.length, 0);
  if (use) {
    controller.startLoad(0);
    assert.equal(controller.state, "WAITING_TRACK", "native idle selection refuses an absent installed playlist");
  }
  assert.equal(hooks.length, 0, "cached parser input and failed native read do not cross either native hook");
  if (cachedPrep) {
    const prior = witnessed(s.edges("B6.a.p", "parse-playlist"), e => e.outcome === "success", "the old parser accepted actual bytes");
    s.at(55);
    s.action("fixture-open", 4, 10, "open");
    s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
    const video = new Map(s.buffers()).get("video");
    const frag = fragOf("main", { sn: 1, start: 4 });
    append(s, "video", frag, chunkOf(frag, 1));
    s.at(56);
    video.finish([[4, 8]]);
    const cut = witnessed(s.tape("delivery-cut"), e => e.kind === "buffer-observed" && e.scope.revision === 4,
      "a genuinely current selected inventory read happens while audio details remain cached");
    assert.ok(s.edges("AudioList", "inventory").some(e => e.scope.revision === 4 && e.audioState === "separate" &&
      e.sequence < cut.sequence));
    assert.equal(controller.cachedTrackLoadedData?.details, accepted.details);
    assert.notEqual(controller.levels[at.id]?.details, accepted.details);
    assert.equal(updated.length, 0);
    assert.equal(hooks.length, 0);
    return { s, prior, cut, active: waitTrace.actual.capture(), accepted, controller };
  }

  s.at(70);
  level.resolve(new Response(MEDIA_LIST));
  await settled();
  assert.equal(updated.length, 1);
  assert.equal(updated[0].details, accepted.details);
  assert.equal(controller.levels[at.id].details, accepted.details);
  assert.equal(controller.levelLastLoaded, controller.levels[at.id]);
  assert.equal(controller.cachedTrackLoadedData, null);
  if (use) {
    assert.equal(controller.trackId, at.id);
    assert.equal(controller.fragCurrent?.type, "audio");
    assert.equal(controller.state, "WAITING_INIT_PTS");
    assert.equal(s.fragmentFetches.length, 1, "the native controller reached a real audio fragment load, not a synthetic hook");
    return { s, hooks, controller, oldLevel: controller.levels[at.id], accepted, at, requested };
  }
  const prior = witnessed(s.edges("B6.a.p", "parse-playlist"), e => e.outcome === "success", "the accepted old parse exists");
  const actual = s.loaderStats.find(e => e.context.type === "audioTrack");
  assert.equal(accepted.stats, actual.acceptedStats);
  assert.ok(s.edges("B6.a.p").some(e => e.kind === "body-validated" && references(prior.predecessor, e)));
  assert.equal(prior.scope.revision, 3);
  assert.equal(s.hls.audioTrack, at.id);
  assert.equal(s.hls.audioTracks[at.id], at);
  const oldLevel = controller.levels[at.id];

  const before = requested.length;
  s.at(90);
  s.action("fixture-open", 4, 10, "open");
  s.emit("BUFFER_CODECS", { video: s.codec("video"), audio: s.codec("audio") });
  const video = new Map(s.buffers()).get("video");
  const frag = fragOf("main", { sn: 1, start: 4 });
  append(s, "video", frag, chunkOf(frag, 1));
  s.at(95);
  video.finish([[4, 8]]);
  const ack = witnessed(s.tape("delivery-range"), e => e.phase === "ack" && e.scope.revision === 4,
    "actual post-revision native buffer ack");
  const cut = witnessed(s.tape("delivery-cut"), e => e.kind === "buffer-observed" && e.op === ack.op,
    "actual current delivery cut");
  assert.ok(s.edges("AudioList", "inventory").some(e => e.scope.revision === 4 && e.audioState === "separate" &&
    e.player === cut.player && e.sequence < cut.sequence));
  assert.equal(controller.levels[at.id], oldLevel);
  assert.equal(controller.levels[at.id].details, accepted.details);
  assert.equal(s.hls.audioTracks[at.id], at);
  assert.equal(updated.length, 1);
  assert.equal(requested.length, before, "the current action has not reloaded the old accepted playlist");
  const points = [];
  if (typedPrep) {
    points.push({ name: "held", active: waitTrace.actual.capture(), cut, prior, details: accepted.details });
    assert.equal(points[0].active.revision, 4);
    s.at(96);
    const sameScope = fragOf("main", { sn: 2, start: 8 });
    append(s, "video", sameScope, chunkOf(sameScope, 2));
    s.at(97);
    video.finish([[4, 12]]);
    const duplicateCut = s.tape("delivery-cut").findLast(e => e.kind === "buffer-observed");
    assert.ok(duplicateCut.sequence > cut.sequence);
    assert.deepEqual(duplicateCut.scope, cut.scope);
    points.push({ name: "same-scope", active: waitTrace.actual.capture(), cut: duplicateCut, prior, details: accepted.details });
    assert.equal(requested.length, before);
  }

  s.at(100);
  s.emit("AUDIO_TRACK_LOADING", { id: at.id, groupId: at.groupId, url: same, track: at });
  replacement.resolve(new Response(MEDIA_LIST));
  await settled();
  assert.equal(parsed.length, 2);
  assert.equal(updated.length, 2);
  assert.notEqual(parsed[1].details, accepted.details, "same URL and equal response do not preserve native identity");
  assert.equal(updated[1].details, parsed[1].details);
  assert.equal(controller.levels[at.id].details, parsed[1].details);
  assert.equal(s.hls.audioTracks[at.id], at);
  if (typedPrep) {
    const newParse = s.edges("B6.a.p", "parse-playlist").findLast(e => e.outcome === "success");
    assert.ok(newParse.sequence > prior.sequence);
    assert.equal(newParse.scope.revision, 4);
    assert.notEqual(newParse.item, prior.item);
    const nativeRead = (name, sn, at) => {
      s.at(at);
      const currentFrag = fragOf("main", { sn, start: sn * 4 });
      append(s, "video", currentFrag, chunkOf(currentFrag, sn + 1));
      s.at(at + 1);
      video.finish([[4, sn * 4 + 4]]);
      const currentCut = s.tape("delivery-cut").findLast(e => e.kind === "buffer-observed");
      assert.equal(currentCut.at, at + 1, "the actual native ACK owns this cut");
      points.push({ name, active: waitTrace.actual.capture(), cut: currentCut, prior: newParse,
        details: controller.levels[controller.trackId].details });
    };
    nativeRead("same-scope-replacement", 3, 105);
    s.at(110);
    s.action("fixture-open", 5, 10, "open");
    nativeRead("new-install", 4, 111);
    s.at(120);
    s.viewing.seekId = "fixture-return-seek";
    s.viewing.generation++;
    s.action("fixture-return", 1, 120, "seek");
    nativeRead("new-seek", 5, 121);
    s.at(130);
    waitTrace.actual.finish("success");
    assert.equal(waitTrace.actual.capture(), null);
    const fallback = waitTrace.delivery.capture();
    assert.equal(fallback.scope.action, "fixture-return", "existing late delivery capture is deliberately historical");
    nativeRead("late-after-terminal", 6, 131);
    assert.equal(points.at(-1).active, null, "late buffer ACK does not reopen the actual action");
    assert.equal(requested.length, before + 1, "only the deliberately requested replacement added traffic");
  }
  return { s, hooks, controller, oldLevel, accepted, at, parsed, updated, prior, points, requested };
}

test("native playlist retention fixture distinguishes parser callback, cached input, and accepted installed details", BOUND, async t => {
  await nativePlaylistFixture(t);
});

test("only real native audio stream installation reports the installed identity and exact loader payload", BOUND, async t => {
  const { hooks, controller, oldLevel, parsed } = await nativePlaylistFixture(t);
  const installs = hooks.filter(hook => hook.name === "playlistInstalled");
  assert.equal(installs.length, 2, "each actual native install crosses the optional observation seam once");
  for (const [index, hook] of installs.entries()) {
    const [owner, level, details, payload, main] = hook.args;
    assert.equal(owner, controller);
    assert.equal(level, oldLevel);
    assert.equal(details, parsed[index].details);
    assert.equal(payload, parsed[index]);
    assert.equal(hook.installed, details, "the native assignment has actually executed");
    assert.equal(hook.lastLoaded, level);
    assert.equal(main, hook.main);
    assert.ok(main);
  }
  assert.notEqual(installs[0].args[2], installs[1].args[2]);
});

test("the native selected audio use seam runs only after current installed details pass the idle guards", BOUND, async t => {
  const { hooks, controller, oldLevel, accepted, at } = await nativePlaylistFixture(t, { use: true });
  const reads = hooks.filter(hook => hook.name === "playlistRead");
  assert.ok(reads.length > 0, "normal native audio loading uses the selected installed playlist through the read seam");
  for (const hook of reads) {
    const [owner, level, details, trackId] = hook.args;
    assert.equal(owner, controller);
    assert.equal(level, oldLevel);
    assert.equal(details, accepted.details);
    assert.equal(trackId, at.id);
    assert.equal(hook.selected, level);
    assert.equal(hook.installed, details);
    assert.ok(hook.at >= 70);
  }
});

test("trace-off leaves the native audio install and selected fragment load unchanged", BOUND, async t => {
  const { s, hooks, requested } = await nativePlaylistFixture(t, { use: true, enabled: false });
  assert.deepEqual(requested.map(request => request.type).sort(), ["audioTrack", "level", "manifest"]);
  assert.equal(s.fragmentFetches.length, 1);
  assert.equal(hooks.length, 0);
  assert.equal(s.records.length, 0);
});

test("current selected native playlist retention cites only the exact prior installed parser across actual revisions and seek", BOUND, async t => {
  const { s, points, parsed } = await nativePlaylistFixture(t, { typedPrep: true });
  assert.deepEqual(points.map(point => [point.name, point.active?.action, point.active?.revision, point.prior.scope.revision]), [
    ["held", "fixture-open", 4, 3], ["same-scope", "fixture-open", 4, 3],
    ["same-scope-replacement", "fixture-open", 4, 4],
    ["new-install", "fixture-open", 5, 4], ["new-seek", "fixture-return", 1, 4],
    ["late-after-terminal", undefined, undefined, 4]
  ]);
  assert.equal(points[0].details, parsed[0].details);
  assert.equal(points[2].details, parsed[1].details);
  assert.equal(points[3].details, points[2].details);
  assert.equal(points[4].details, points[2].details);
  assert.equal(points[5].cut.scope.action, "fixture-return");
  const positive = s.edges("B6.a.p", "playlist-retained").filter(e => e.phase === "end" && e.outcome === "success");
  const distinct = new Set();
  for (const point of points.slice(0, -1)) {
    const { page, action, revision, consumer, seekId, generation } = point.active;
    assert.deepEqual(point.cut.scope, { page, action, revision, consumer, seekId, generation });
    assert.ok(s.edges("AudioList", "inventory").some(e => e.scope.action === action && e.scope.revision === revision &&
      e.scope.generation === generation && e.scope.seekId === seekId && e.player === point.prior.player &&
      e.selection === point.prior.selection && e.audioState === "separate" && e.sequence < point.cut.sequence),
    "real current inventory independently names the same selected audio lifetime as the earlier parse");
    if (point.name === "same-scope-replacement") {
      const current = s.edges("B6.a.p", "playlist-retained").filter(e => e.sequence > point.prior.sequence &&
        e.sequence < point.cut.sequence && Object.keys(point.cut.scope).every(key => e.scope?.[key] === point.cut.scope[key]));
      assert.equal(current.length, 1, "same-scope native replacement must explicitly retract the earlier retained association");
      const [retraction] = current;
      assert.equal(validateActualTrace(retraction), null);
      assert.equal(retraction.phase, "observe", "the fresh same-scope parser is not retained earlier work");
      assert.ok(["missing-bound", "missing-predecessor", "missing-identity", "unobserved"].includes(retraction.reason));
      assert.deepEqual([retraction.player, retraction.selection, retraction.stream],
        [point.prior.player, point.prior.selection, "alt-audio"]);
      assert.ok(!retraction.predecessor && !retraction.outcome && retraction.sizeBytes === undefined);
      continue;
    }
    const current = positive.filter(e => e.sequence < point.cut.sequence && Object.keys(point.cut.scope).every(key => e.scope?.[key] === point.cut.scope[key]));
    assert.equal(current.length, 1, `${point.name}: one current native retained playlist observation before the actual cut`);
    const held = current[0];
    assert.equal(validateActualTrace(held), null);
    assert.deepEqual([held.reason, held.stream, held.player, held.selection, held.item],
      ["retained-page", "alt-audio", point.prior.player, point.prior.selection, point.prior.item]);
    assert.ok(references(held.predecessor, point.prior), "the exact older native parser, not equal bytes or the current ordinal, is the predecessor");
    assert.ok(point.prior.sequence < held.sequence);
    assert.notEqual(held.op, point.prior.op);
    assert.ok(["request", "wire", "attempt", "sizeBytes", "startedAt", "endedAt", "dueAt", "work", "service", "duration"].every(key => !(key in held)));
    distinct.add(held.op);
  }
  assert.equal(distinct.size, 3, "deduplicated same-scope read, distinct exact current revisions and seek");
  assert.ok(!positive.some(e => e.scope.revision === 3 && e.scope.action === "fixture-open"),
    "a fresh native parse is not a retained-earlier-work observation");
  const terminal = s.tape("action").findLast(e => e.phase === "end" && e.action === "fixture-return");
  assert.ok(terminal && terminal.sequence < points[5].cut.sequence);
  assert.ok(!s.edges("B6.a.p", "playlist-retained").some(e => e.sequence > terminal.sequence),
    "real late ACK cannot publish new current retention via the historical delivery fallback");
});

test("current separate selected audio with parser-only cached details remains explicitly unavailable", BOUND, async t => {
  const { s, active, prior, cut } = await nativePlaylistFixture(t, { cachedPrep: true });
  assert.equal(prior.scope.revision, 3);
  assert.equal(active.revision, 4);
  assert.equal(cut.scope.action, active.action);
  assert.equal(cut.scope.revision, active.revision);
  const observed = s.edges("B6.a.p", "playlist-retained").filter(e => e.sequence < cut.sequence &&
    Object.keys(cut.scope).every(key => e.scope?.[key] === cut.scope[key]));
  assert.equal(observed.length, 1, "the native current separate audio decision needs one explicit unavailable observation");
  const [unavailable] = observed;
  assert.equal(validateActualTrace(unavailable), null);
  assert.equal(unavailable.phase, "observe");
  assert.ok(["missing-bound", "missing-predecessor", "missing-identity", "unobserved"].includes(unavailable.reason));
  assert.deepEqual([unavailable.player, unavailable.selection, unavailable.stream],
    [prior.player, prior.selection, "alt-audio"]);
  assert.ok(["outcome", "predecessor", "sizeBytes", "startedAt", "endedAt", "dueAt"].every(key => !(key in unavailable)),
    "parser-only cached data cannot provide positive lineage or faux measurement");
});
