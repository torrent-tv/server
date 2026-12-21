import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { sourceFileIndexesForOperations } from "../public/domain/waiting-text.js";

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
function pageWith(names, env, published = []) {
  const Component = new Function("HTMLVideoElement", "reportNow", "bufferedAheadSeconds", "bufferedEndSeconds",
    "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "sourceFileIndexesForOperations", "PROXY_EVENTS",
    "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "waitTrace", "setTimeout", "env", `${pageHelpers}
    return class {
    #playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = 0; #lastDownloadStats = env.initialStats;
    #browserBufferLimitSeconds = null; #progressPollFailing = false; #anotherProxyMayServe = true;
    #statsUnreadable = false; #bufferingResumeAnchorByteStart = null; #activeFileIndex = env.activeFileIndex;
    #waitingModel = { update: () => ({ cushionPercent: 0 }) };
    #hlsPlayer = { resumeLoadAt() {} };
    #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
    #transport = env.transport;
    #session = env.session;
    #throwIfCancelled() {}
    #logEvt() {}
    #logColdStart() {}
    #assertTranscodeProgress() {}
    #renderTranscodeProgress(progress) { env.render(progress, this.#lastDownloadStats); }
    ${names.map(method).join("\n")}
    grow(seconds) { this.#lastBufferedAhead += seconds; }
    ${names.includes("#waitForPrebuffer") ? "wait(video, fileIndex) { return this.#waitForPrebuffer(video, 0, fileIndex); }" : ""}
    ${names.includes("#startTranscodeProgressPoll") ? "poll(fileIndex) { return this.#startTranscodeProgressPoll(() => {}, fileIndex); }" : ""}
    stats(...args) { return this.#fetchBufferingStats(...args); }
    held() { return this.#lastDownloadStats; }
  }`)(HTMLVideoElement, () => {}, () => 0, () => 0, () => {}, subtitleStartHold, readinessVerdict,
    sourceFileIndexesForOperations, { MEASURED: "measured" }, 60_000,
    { dispatchEvent(event) { published.push(event.detail); } },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { event() {}, run(_name, action) { return action(); } }, (resolve) => setImmediate(resolve), env);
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

test("the start wait hands the file being opened to both of its waits",
  async () => {
    const seen = [];
    const Page = new Function("waitTrace", "seen", `return class {
      #session = { abortController: new AbortController() };
      #videoElement = {};
      #startTranscodeProgressPoll(onFailure, fileIndex) { seen.push({ wait: "first segment", fileIndex }); return () => {}; }
      async #ensureVideoReady() {}
      async #waitForPrebuffer(video, epoch, fileIndex) { seen.push({ wait: "prebuffer", fileIndex }); }
      ${method("#waitForStart")}
      start(epoch, fileIndex) { return this.#waitForStart(epoch, fileIndex); }
    }`)({ run: (_name, action) => action() }, seen);
    await new Page().start(0, OPENING);
    assert.deepEqual(seen, [{ wait: "first segment", fileIndex: OPENING }, { wait: "prebuffer", fileIndex: OPENING }]);
  });

test("every call of the start wait names the file being opened",
  () => {
    const calls = source.match(/this\.#waitForStart\([^)]*\)/g);
    assert.equal(calls?.length, 2, "the opening and its retry on another proxy");
    for (const call of calls) assert.equal(call, "this.#waitForStart(playerEpoch, fileIndex)");
  });
