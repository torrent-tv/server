import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope } from "../public/domain/first-advancing-frame.js";
import * as playbackIntent from "../public/domain/playback-intent.js";
import { SeekPosition } from "../public/domain/seek-position.js";

// The page builds the transcode wait inside one large method that needs a
// browser, so these two joins are read from its source, as
// test/prebuffer-supply-line.test.js cuts the page's methods out of it
// (torrent-tv/meta#239).
class HTMLVideoElement {}
// The seek hold and the seek ask whether a seek of a picture the viewer stopped is done (torrent-tv/meta#247, item 9):
// the export, read at run time, or a stand-in that answers false while the module has none. It reads
// `HTMLVideoElement` from the global scope, which Node lacks: the harness's own class stands in there.
globalThis.HTMLVideoElement ??= HTMLVideoElement;
const pausedSeekDone = playbackIntent.pausedSeekDone ?? (() => false);

const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the request report names the seek's restating window as the reason streams stopped", () => {
  assert.match(source, /getRequestStreams: \(now\) =>\s*this\.#hlsPlayer\.requestStreams\(now, this\.#seekPosition\.restating \? "seek-restatement" : null\)/);
});

test("the page states its demand at the proxy's seek answer: the seek hands the net report to SeekPosition as restated", () => {
  const start = source.indexOf("this.#seekPosition.move(position, {");
  assert.ok(start >= 0, "the page's seek call");
  const call = source.slice(start, source.indexOf("\n        });", start));
  assert.match(call, /restated: (?:\(\) => (?:\{[\s\S]*?)?reportNow\(\)|reportNow\b)/);
});

test("the playlist wait shows each progress read through the shared handler for the file being opened, with a stop check bound to its attempt",
  () => {
    assert.match(source, /onTranscodeProgress: \(progress\) =>\s*this\.#showWaitProgress\(progress, fileIndex, \(\) => playerEpoch !== this\.#playbackEpoch\)/);
  });

// The seek method cut out of the page over fakes, with the real SeekPosition. `reportNow` is the fake under test.
function seekingPage(reportNow, calls, logged, session = { reportSeek: async () => { calls.push("reportSeek"); return 0; } }) {
  const start = source.indexOf("  async #moveToPosition(");
  assert.ok(start >= 0, "#moveToPosition");
  const method = source.slice(start, source.indexOf("\n  }\n", start) + 4);
  const frameMethods = ["#beginFrameReport", "#settleFrameReport"].map(name => {
    const at = source.indexOf(`  ${name}(`);
    return source.slice(at, source.indexOf("\n  }\n", at) + 4);
  }).join("\n");
  const Component = new Function("pausedSeekDone", "SeekPosition", "reportNow", "waitTrace", "readUrlState", "location", "calls", "logged", "session", "sameFrameScope", `return class {
    #seekPosition = new SeekPosition();
    #seekReportTimer = null; #seekIntentTraceEnd = null; #pendingCurrentTime = null; #seekEventPosition = null;
    #isProcessing = false; #playbackLive = false; #playbackEpoch = 0; #playAwaitsForecast = null; #activeFileIndex = -1;
    #videoElement = {}; #holds = { beginSeek: () => null, releaseSeek() {} };
    #waitingModel = { reset() {} };
    #frameAction = null; #frameComplete = false; #frameAttemptSuspended = false; #frameReportState = "not-scheduled";
    #frameReportRequired = false; #frameReportDueAt = null; #frameReportSubmission = null; #frameGate = null;
    #refreshFrameEndpoint() {}
    ${frameMethods}
    #hlsPlayer = { isActive: () => false, stopLoad: () => calls.push("stopLoad"), seekTo: () => calls.push("startLoad") };
    #session = session;
    #writeHistory() {}
    #holdSeekUntilReady() {}
    #logEvt(line) { logged.push(line); }
    #failWith(_epoch, error) { calls.push("failWith: " + error.message); }
    #armRetryableStall() {}
    ${method}
    move(position) { return this.#moveToPosition(position); }
  }`);
  return { page: new (Component(pausedSeekDone, SeekPosition, reportNow,
    { open: () => () => {}, run: (_name, action) => action(), finish() {} }, () => ({}), { search: "" }, calls, logged, session, sameFrameScope))() };
}

// The announcement line in each of its wordings (torrent-tv/meta#247 item 10); its text is checked by
// test/seek-log-lines.test.js over the production session.
const ANNOUNCEMENT = /\/seek sent to|\/seek reached none of|no proxy session to tell/;

/** Every line the page said about the seek, whichever way it writes it. */
function saidLines(t, logged) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, text => { lines.push(String(text)); });
  return () => [...logged, ...lines];
}

test("a failing report with the seek and a failing report at its answer are each logged once and neither stops loading",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const logged = [];
    const said = saidLines(t, logged);
    const { page } = seekingPage(() => { calls.push("reportNow"); throw new Error("net reporter is down"); }, calls, logged);
    await page.move(30);
    assert.deepEqual(calls, ["stopLoad", "reportSeek", "reportNow", "reportNow", "startLoad"]);
    assert.deepEqual(said().filter(line => line.includes("failed: net reporter is down")), [
      "[torrent-tv][seek] report with the seek failed: net reporter is down",
      "[torrent-tv][seek] report at the seek answer failed: net reporter is down"
    ]);
  });

test("the page announces its demand with the seek, before the answer, once",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const logged = [];
    const said = saidLines(t, logged);
    let answer;
    const session = {
      viewGeneration: 4,
      reportSeek: () => { calls.push("reportSeek"); return new Promise(resolve => { answer = resolve; }); }
    };
    const { page } = seekingPage(() => calls.push("reportNow"), calls, logged, session);
    const moved = page.move(30.5);

    assert.deepEqual(calls, ["stopLoad", "reportSeek", "reportNow"], "announced in the step that sends the /seek");
    answer(1);
    await moved;
    assert.deepEqual(calls, ["stopLoad", "reportSeek", "reportNow", "reportNow", "startLoad"]);
    assert.equal(said().filter(line => ANNOUNCEMENT.test(line)).length, 1, "the report at the answer is not an announcement");
  });

test("a failing report with the seek is logged once and the seek still restarts loading, with no announcement line",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const logged = [];
    const said = saidLines(t, logged);
    let reports = 0;
    const { page } = seekingPage(() => { reports += 1; calls.push("reportNow"); if (reports === 1) throw new Error("net reporter is down"); },
      calls, logged);
    await page.move(30);

    assert.deepEqual(calls, ["stopLoad", "reportSeek", "reportNow", "reportNow", "startLoad"]);
    assert.deepEqual(said().filter(line => line.includes("report with the seek failed")),
      ["[torrent-tv][seek] report with the seek failed: net reporter is down"]);
    assert.equal(said().some(line => ANNOUNCEMENT.test(line)), false);
    assert.equal(said().some(line => line.includes("report at the seek answer failed")), false);
  });
