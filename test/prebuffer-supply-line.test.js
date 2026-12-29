import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PictureHolds } from "../public/domain/picture-holds.js";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { waitForHlsPlaylist } from "../public/domain/torrent-session.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { sourceFileIndexesForOperations } from "../public/domain/waiting-text.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

const frameScope = { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame, PictureHolds };

// While a film waits to start, the supply line (peers, download rate, bytes) is
// read for the file being opened, with each forecast read of the first-segment
// wait and of the prebuffer wait. The page's index of "the file now playing" is
// set only after the whole wait, so the reading cannot take it from there
// (torrent-tv/meta#239, Home Assistant 2026-10-26: one reading stood for twelve
// minutes). The production methods run here without a browser, transport or
// player, cut out of the page as test/prebuffer-asks-on-arrival.test.js does.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function method(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  const start = match.index;
  // The retired progress-bar calls are not what these tests are about.
  return source.slice(start, source.indexOf("\n  }\n", start) + 4)
    .replace(/^[ \t]*this\.#set\w*Progress\([^\n]*\n/gm, "");
}
const pageHelpers = [...source.matchAll(/^function \w*[wW]aitEstimate\w*\(.*?^}$/gms)].map(match => match[0]).join("\n");

class HTMLVideoElement { constructor() { this.paused = true; this.error = null; } }

const OPENING = 3;
const SOURCE_PATH = "/api/sources/torrent%3Aabc/stats?fileIndex=";
const readiness = (ready, extra = {}) => ({ playbackReadiness: { version: 1, ready,
  reason: ready ? "trajectory-safe-now" : "minimum-safe-delay", delaySeconds: ready ? 0 : 433,
  operations: [{ sourceFileIndexes: [OPENING] }], ...extra } });
// The proxy's answers to the stats request, one per request, each different.
const statsAnswers = [
  { numPeers: 4, downloadSpeed: 1_700_000, resumeNeededBytes: 9_000, resumeDownloadedBytes: 1_000 },
  { numPeers: 3, downloadSpeed: 900_000, resumeNeededBytes: 9_000, resumeDownloadedBytes: 4_000 },
  { numPeers: 2, downloadSpeed: 600_000, resumeNeededBytes: 9_000, resumeDownloadedBytes: 7_000 }
];
const suppliedBy = answer => ({ numPeers: answer.numPeers, downloadSpeed: answer.downloadSpeed,
  resumeNeededBytes: answer.resumeNeededBytes, resumeDownloadedBytes: answer.resumeDownloadedBytes });

// The page with the production methods named, and fakes at every boundary.
// `env.session`, `env.activeFileIndex`, `env.initialStats` and `env.render`
// are the fixtures; the timers run on the next macrotask, not on the clock.
function pageWith(requested, env, published = []) {
  // The first-segment poll hands each progress to the shared handler once the page has one.
  const names = requested.includes("#startTranscodeProgressPoll") ? [...new Set([...requested, "#showWaitProgress"])] : requested;
  const Component = new Function(...Object.keys(frameScope), "HTMLVideoElement", "reportNow", "bufferedAheadSeconds", "bufferedEndSeconds",
    "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "observeReadiness", "sourceFileIndexesForOperations", "PROXY_EVENTS",
    "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "waitTrace", "setTimeout", "env", withPageMembers(source, `${pageHelpers}
    return class {
    #playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = 0; #lastDownloadStats = env.initialStats;
    #browserBufferLimitSeconds = null; #progressPollFailing = false; #anotherProxyMayServe = true;
    #statsUnreadable = false; #bufferingResumeAnchorByteStart = null; #activeFileIndex = env.activeFileIndex;
    #waitingModel = { update: () => ({ cushionPercent: 0 }) };
    #hlsPlayer = { resumeLoadAt() {} };
    #subtitlePlayback = { startSelection: () => env.startSelection?.() ?? { state: "none" } };
    #transport = env.transport;
    #session = env.session;
    #videoElement = env.videoElement;
    #ensureVideoReady(options) { return env.ensureVideoReady(options); }
    #throwIfCancelled() {}
    #logEvt() {}
    #logColdStart() {}
    #assertTranscodeProgress() {}
    #renderTranscodeProgress(progress) { env.render(progress, this.#lastDownloadStats); }
    ${names.map(method).join("\n")}
    grow(seconds) { this.#lastBufferedAhead += seconds; }
    ${names.includes("#waitForPrebuffer") ? "wait(video, fileIndex, handedOver) { return this.#waitForPrebuffer(video, 0, fileIndex, handedOver); }" : ""}
    ${names.includes("#waitForStart") ? "start(epoch, fileIndex) { return this.#waitForStart(epoch, fileIndex); }" : ""}
    ${names.includes("#startTranscodeProgressPoll") ? "poll(fileIndex) { return this.#startTranscodeProgressPoll(() => {}, fileIndex); }" : ""}
    ${names.includes("#showWaitProgress") ? "show(progress, fileIndex, isStopped) { return this.#showWaitProgress(progress, fileIndex, isStopped); }" : ""}
    stats(...args) { return this.#fetchBufferingStats(...args); }
    held() { return this.#lastDownloadStats; }
  }`))(...Object.values(frameScope), HTMLVideoElement, () => {}, () => 0, () => 0, () => {}, subtitleStartHold, readinessVerdict, observeReadiness,
    sourceFileIndexesForOperations, { MEASURED: "measured" }, 60_000,
    { dispatchEvent(event) { published.push(event.detail); } },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { event() {}, open() { return () => {}; }, run(_name, action) { return action(); } }, (resolve) => setImmediate(resolve), env);
  return new Component();
}

// A proxy session and transport that record every request in `calls`.
function fakes(calls, { forecasts, onAsk }) {
  let asked = 0;
  let answered = 0;
  const transport = { fetch: async path => {
    calls.push({ what: "stats", path });
    const answer = statsAnswers[answered];
    answered += 1;
    return { ok: true, json: async () => answer };
  } };
  const session = {
    registerSourceOnProxy: async () => "torrent:abc",
    fetchActiveTranscodeProgress: async () => {
      calls.push({ what: "ask" });
      const answer = forecasts[Math.min(asked, forecasts.length - 1)];
      asked += 1;
      onAsk?.(asked);
      return answer;
    }
  };
  return { transport, session };
}

test("each forecast read of the prebuffer wait is followed by a supply read for the file being opened, published with it",
  async () => {
    const calls = [];
    const published = [];
    const env = { activeFileIndex: -1, initialStats: null, render() {} };
    let page;
    Object.assign(env, fakes(calls, {
      // Two reads hold the start; the page's buffer grows meanwhile, so each next read is asked at once.
      forecasts: [readiness(false), readiness(false), readiness(true)],
      onAsk: () => page.grow(2)
    }));
    page = pageWith(["#waitForPrebuffer", "#fetchBufferingStats"], env, published);
    await page.wait(new HTMLVideoElement(), OPENING);
    assert.deepEqual(calls.map(call => call.what), ["ask", "stats", "ask", "stats", "ask", "stats"]);
    assert.deepEqual(calls.filter(call => call.what === "stats").map(call => call.path),
      Array(3).fill(`${SOURCE_PATH}${OPENING}`));
    const shown = published.map(detail => detail.downloadStats);
    assert.equal(shown.length, 2, "one published reading after each of the two holding reads");
    assert.deepEqual(shown[0], suppliedBy(statsAnswers[0]));
    assert.deepEqual(shown[1], suppliedBy(statsAnswers[1]),
      "the reading after the second read is the second answer, with its own rate and bytes");
  });

test("each progress read of the first-segment wait is followed by a supply read for the file being opened, kept before the progress renders",
  async () => {
    const calls = [];
    const env = { activeFileIndex: -1, initialStats: { numPeers: 1, downloadSpeed: 50 } };
    let finished;
    const twoRenders = new Promise(resolve => { finished = resolve; });
    env.render = (_progress, held) => {
      calls.push({ what: "render", held });
      if (calls.filter(call => call.what === "render").length === 2) finished();
    };
    Object.assign(env, fakes(calls, { forecasts: [readiness(false), readiness(false)] }));
    const stop = pageWith(["#startTranscodeProgressPoll", "#fetchBufferingStats"], env).poll(OPENING);
    await twoRenders;
    stop();
    assert.deepEqual(calls.map(call => call.what), ["ask", "stats", "render", "ask", "stats", "render"]);
    assert.deepEqual(calls.filter(call => call.what === "stats").map(call => call.path),
      Array(2).fill(`${SOURCE_PATH}${OPENING}`));
    assert.deepEqual(calls.filter(call => call.what === "render").map(call => call.held),
      [suppliedBy(statsAnswers[0]), suppliedBy(statsAnswers[1])],
      "each render holds the newest answer, not the reading taken before the wait");
  });

test("the supply read asks for the file it is given, not for the file now playing",
  async () => {
    const calls = [];
    const env = { activeFileIndex: 1, initialStats: null, render() {} };
    Object.assign(env, fakes(calls, { forecasts: [] }));
    const answer = await pageWith(["#fetchBufferingStats"], env).stats(OPENING, []);
    assert.deepEqual(calls.map(call => call.path), [`${SOURCE_PATH}${OPENING}`]);
    assert.equal(answer?.downloadSpeed, statsAnswers[0].downloadSpeed);
  });

for (const [label, fileIndex] of [["-1", -1], ["undefined", undefined], ["1.5", 1.5]]) {
  test(`a supply read for file index ${label} answers null without a request`,
    async () => {
      const calls = [];
      // A file is playing, so the answer cannot come from the page's own index.
      const env = { activeFileIndex: 2, initialStats: null, render() {} };
      Object.assign(env, fakes(calls, { forecasts: [] }));
      assert.equal(await pageWith(["#fetchBufferingStats"], env).stats(fileIndex, []), null);
      assert.deepEqual(calls, []);
    });
}

test("a progress poll stopped during its supply read publishes and renders nothing more",
  async () => {
    const calls = [];
    const env = { activeFileIndex: -1, initialStats: { numPeers: 1, downloadSpeed: 50 } };
    let stop;
    let page;
    env.render = () => calls.push({ what: "render" });
    Object.assign(env, fakes(calls, { forecasts: [readiness(false)] }));
    // The viewer's wait ends while the supply read is in flight.
    const answering = env.transport.fetch;
    env.transport.fetch = async path => { stop(); return answering(path); };
    page = pageWith(["#startTranscodeProgressPoll", "#fetchBufferingStats"], env);
    stop = page.poll(OPENING);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.map(call => call.what), ["ask", "stats"], "no render after the stop");
    assert.deepEqual(page.held(), { numPeers: 1, downloadSpeed: 50 }, "the stopped poll's reading is not kept");
  });

test("a handler whose stop check turns true during the stats read keeps no stats and renders nothing",
  async () => {
    const calls = [];
    const before = { numPeers: 1, downloadSpeed: 50 };
    const env = { activeFileIndex: -1, initialStats: before, render: () => calls.push({ what: "render" }) };
    Object.assign(env, fakes(calls, { forecasts: [] }));
    let stopped = false;
    const answering = env.transport.fetch;
    env.transport.fetch = async path => { stopped = true; return answering(path); };
    const page = pageWith(["#showWaitProgress", "#fetchBufferingStats"], env);
    await page.show(readiness(false), OPENING, () => stopped);
    assert.deepEqual(calls.map(call => call.what), ["stats"], "the stats were read, nothing rendered");
    assert.deepEqual(page.held(), before, "the cancelled wait's reading is not kept");
  });

test("the start wait hands the file being opened to both of its waits",
  async () => {
    const seen = [];
    const Page = new Function("waitTrace", "seen", withPageMembers(source, `return class {
      #session = { abortController: new AbortController() };
      #videoElement = {};
      #startTranscodeProgressPoll(onFailure, fileIndex) { seen.push({ wait: "first segment", fileIndex }); return () => {}; }
      async #ensureVideoReady() {}
      async #waitForPrebuffer(video, epoch, fileIndex) { seen.push({ wait: "prebuffer", fileIndex }); }
      ${method("#waitForStart")}
      start(epoch, fileIndex) { return this.#waitForStart(epoch, fileIndex); }
    }`))({ run: (_name, action) => action() }, seen);
    await new Page().start(0, OPENING);
    assert.deepEqual(seen, [{ wait: "first segment", fileIndex: OPENING }, { wait: "prebuffer", fileIndex: OPENING }]);
  });

test("every call of the start wait names the file being opened",
  () => {
    const calls = source.match(/this\.#waitForStart\([^)]*\)/g);
    assert.equal(calls?.length, 2, "the opening and its retry on another proxy");
    for (const call of calls) assert.equal(call, "this.#waitForStart(playerEpoch, fileIndex)");
  });

// The playlist wait of the session reads progress through the page's handler. Each request is recorded in `calls`;
// the mocked clock moves 500 ms per step, so two progress reads fall in a wait of two 202 answers.
const SEGMENT_PLAYLIST = "#EXTM3U\n#EXTINF:4,\nsegment.m4s";
async function playlistWait(t, calls, page, fileIndex) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  let playlistAnswers = 0;
  let progressAnswers = 0;
  const fetchFn = async url => {
    if (url === "/progress") {
      calls.push({ what: "progress" });
      progressAnswers += 1;
      return Response.json({ ...readiness(false), sequence: progressAnswers });
    }
    calls.push({ what: "playlist" });
    playlistAnswers += 1;
    return playlistAnswers <= 2 ? new Response(null, { status: 202 }) : new Response(SEGMENT_PLAYLIST, { status: 200 });
  };
  let done = false;
  const waiting = waitForHlsPlaylist("/playlist", { progressUrl: "/progress", fetchFn,
    onProgress: progress => page.show(progress, fileIndex) });
  waiting.then(() => { done = true; }, () => { done = true; });
  while (!done) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(500);
  }
  await waiting;
}

test("each progress read of the playlist wait is followed by a supply read for the file being opened, before the next request",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const env = { activeFileIndex: -1, initialStats: null, render: (progress, held) => calls.push({ what: "render", held,
      sequence: progress.sequence }) };
    Object.assign(env, fakes(calls, { forecasts: [] }));
    await playlistWait(t, calls, pageWith(["#showWaitProgress", "#fetchBufferingStats"], env), OPENING);
    assert.deepEqual(calls.map(call => call.what),
      ["progress", "stats", "render", "playlist", "playlist", "progress", "stats", "render", "playlist"]);
    assert.deepEqual(calls.filter(call => call.what === "stats").map(call => call.path),
      Array(2).fill(`${SOURCE_PATH}${OPENING}`));
    assert.deepEqual(calls.filter(call => call.what === "render").map(call => [call.sequence, call.held]),
      [[1, suppliedBy(statsAnswers[0])], [2, suppliedBy(statsAnswers[1])]],
      "each render holds the answer read after its own progress");
  });

test("the first-segment poll and the playlist wait make the same requests for the same progress",
  { timeout: 10_000 }, async (t) => {
    const polled = [];
    const pollEnv = { activeFileIndex: -1, initialStats: null };
    let rendered;
    const oneRender = new Promise(resolve => { rendered = resolve; });
    pollEnv.render = () => { polled.push({ what: "render" }); rendered(); };
    Object.assign(pollEnv, fakes(polled, { forecasts: [readiness(false)] }));
    const stop = pageWith(["#startTranscodeProgressPoll", "#showWaitProgress", "#fetchBufferingStats"], pollEnv).poll(OPENING);
    await oneRender;
    stop();
    const waited = [];
    const waitEnv = { activeFileIndex: -1, initialStats: null, render: () => waited.push({ what: "render" }) };
    Object.assign(waitEnv, fakes(waited, { forecasts: [] }));
    await playlistWait(t, waited, pageWith(["#showWaitProgress", "#fetchBufferingStats"], waitEnv), OPENING);
    const firstProgress = list => list.slice(0, list.findIndex(call => call.what === "render") + 1)
      .map(call => call.what === "ask" ? "progress" : call.what);
    assert.deepEqual(firstProgress(waited), firstProgress(polled));
    assert.deepEqual(firstProgress(polled), ["progress", "stats", "render"]);
  });

test("a failing supply read leaves the previous answer, the progress is rendered and the wait ends",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const before = { numPeers: 1, downloadSpeed: 50 };
    const env = { activeFileIndex: -1, initialStats: before,
      render: (_progress, held) => calls.push({ what: "render", held }) };
    env.transport = { fetch: async path => { calls.push({ what: "stats", path }); throw new Error("proxy unreachable"); } };
    env.session = { registerSourceOnProxy: async () => "torrent:abc" };
    await playlistWait(t, calls, pageWith(["#showWaitProgress", "#fetchBufferingStats"], env), OPENING);
    assert.deepEqual(calls.map(call => call.what),
      ["progress", "stats", "render", "playlist", "playlist", "progress", "stats", "render", "playlist"]);
    assert.deepEqual(calls.filter(call => call.what === "render").map(call => call.held), [before, before]);
  });

for (const [label, fileIndex] of [["-1", -1], ["undefined", undefined]]) {
  test(`a progress of the playlist wait for file index ${label} is rendered without a supply read`,
    { timeout: 10_000 }, async (t) => {
      const calls = [];
      // A file is playing, so a request could only come from the page's own index.
      const env = { activeFileIndex: 2, initialStats: null, render: () => calls.push({ what: "render" }) };
      Object.assign(env, fakes(calls, { forecasts: [] }));
      await playlistWait(t, calls, pageWith(["#showWaitProgress", "#fetchBufferingStats"], env), fileIndex);
      assert.deepEqual(calls.map(call => call.what),
        ["progress", "render", "playlist", "playlist", "progress", "render", "playlist"]);
    });
}

// The hand-over between the two start waits. The first-segment poll has a progress read in flight (held by the test)
// when the player's metadata resolves; the start wait stops the poll and starts the pre-buffer wait. Every request
// is recorded in `calls`; the first progress answer is the held one, the later ones are `later`.
function heldFirstRead(calls, later) {
  let release;
  let fail;
  const held = new Promise((resolve, reject) => { release = resolve; fail = reject; });
  let asked = 0;
  const { transport } = fakes(calls, { forecasts: [] });
  const session = {
    abortController: new AbortController(),
    registerSourceOnProxy: async () => "torrent:abc",
    fetchActiveTranscodeProgress: () => {
      calls.push({ what: "ask" });
      asked += 1;
      return asked === 1 ? held : Promise.resolve(later[Math.min(asked - 2, later.length - 1)]);
    }
  };
  return { transport, session, release, fail };
}

const nextTask = () => new Promise(resolve => setImmediate(resolve));
const STARTS = ["#waitForStart", "#startTranscodeProgressPoll", "#waitForPrebuffer", "#fetchBufferingStats"];

// Opens the file, lets the poll ask and hold its read, then resolves the metadata while that read is in flight.
async function metadataDuringPollRead(calls, later, extra = {}, beforeMetadata = async () => {}) {
  const env = Object.assign(extra, { activeFileIndex: -1, initialStats: null, videoElement: new HTMLVideoElement(),
    render: () => calls.push({ what: "render" }),
    startSelection: () => extra.chosen ?? { state: "none" } });
  let metadata;
  env.ensureVideoReady = () => new Promise(resolve => { metadata = resolve; });
  const read = heldFirstRead(calls, later);
  Object.assign(env, { transport: read.transport, session: read.session });
  const page = pageWith(STARTS, env);
  const starting = page.start(0, OPENING);
  await nextTask();
  await beforeMetadata();
  metadata();
  await nextTask();
  return { page, read, starting };
}

test("metadata resolving while the poll's progress read is in flight: that read is the pre-buffer wait's first read, followed by its supply read before the next progress read",
  { timeout: 10_000 }, async () => {
    const calls = [];
    const { page, read, starting } = await metadataDuringPollRead(calls, [readiness(true)]);
    read.release(readiness(false));
    // The page's buffer grows meanwhile, so the next read is asked at once.
    page.grow(2);
    await starting;
    assert.deepEqual(calls.map(call => call.what), ["ask", "stats", "ask", "stats"]);
    assert.deepEqual(calls.filter(call => call.what === "stats").map(call => call.path),
      Array(2).fill(`${SOURCE_PATH}${OPENING}`));
  });

test("the stopped poll renders nothing of the handed-over read's answer",
  { timeout: 10_000 }, async () => {
    const calls = [];
    const { page, read, starting } = await metadataDuringPollRead(calls, [readiness(true)]);
    read.release(readiness(false));
    page.grow(2);
    await starting;
    assert.deepEqual(calls.filter(call => call.what === "render"), []);
  });

test("a handed-over read that fails with no-capacity is the pre-buffer wait's failure, with no second progress request",
  { timeout: 10_000 }, async () => {
    const calls = [];
    const { read, starting } = await metadataDuringPollRead(calls, [readiness(true)]);
    const refusal = Object.assign(new Error("no capacity"), { outcome: "no-capacity" });
    read.fail(refusal);
    await assert.rejects(starting, refusal);
    assert.deepEqual(calls.map(call => call.what), ["ask"]);
  });

test("a poll stopped between its reads returns null", { timeout: 10_000 }, async () => {
  const calls = [];
  const env = { activeFileIndex: -1, initialStats: null };
  let stop;
  let stopped = "never stopped";
  env.render = () => { stopped = stop(); };
  Object.assign(env, fakes(calls, { forecasts: [readiness(false)] }));
  stop = pageWith(["#startTranscodeProgressPoll", "#fetchBufferingStats"], env).poll(OPENING);
  while (stopped === "never stopped") await nextTask();
  assert.equal(stopped, null);
});

test("a pre-buffer wait given no read sends its own first progress request, then its supply read", { timeout: 10_000 }, async () => {
  const calls = [];
  const env = { activeFileIndex: -1, initialStats: null, render() {} };
  Object.assign(env, fakes(calls, { forecasts: [readiness(true)] }));
  await pageWith(["#waitForPrebuffer", "#fetchBufferingStats"], env).wait(new HTMLVideoElement(), OPENING, null);
  assert.deepEqual(calls.map(call => call.what), ["ask", "stats"]);
});

test("a handed-over read that does not name the track chosen after the poll asked it is followed by an ask at the next pass",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const naming = trackIndex => readiness(true, { subtitles: { fileIndex: OPENING, trackIndex, ready: true } });
    const env = {};
    // The poll asks its read; the viewer chooses the track after that; then the metadata resolves.
    const { read, starting } = await metadataDuringPollRead(calls, [naming(1)], env, async () => {
      env.chosen = { state: "chosen", fileIndex: OPENING, trackIndex: 1 };
      // The clock stands still from here, so no ask of the wait's own period can come.
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    });
    read.release(naming(0));
    for (let pass = 0; pass < 20; pass += 1) await nextTask();
    const asks = calls.filter(call => call.what === "ask").length;
    // Whatever was asked, the wait ends here.
    env.chosen = { state: "none" };
    await starting;

    assert.equal(asks, 2);
  });
