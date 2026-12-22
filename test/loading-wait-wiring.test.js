import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SeekPosition } from "../public/domain/seek-position.js";

// The page builds the transcode wait inside one large method that needs a
// browser, so these two joins are read from its source, as
// test/prebuffer-supply-line.test.js cuts the page's methods out of it
// (torrent-tv/meta#239).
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
function seekingPage(reportNow, calls, logged) {
  const start = source.indexOf("  async #moveToPosition(");
  assert.ok(start >= 0, "#moveToPosition");
  const method = source.slice(start, source.indexOf("\n  }\n", start) + 4);
  const Component = new Function("SeekPosition", "reportNow", "waitTrace", "readUrlState", "location", "calls", "logged", `return class {
    #seekPosition = new SeekPosition();
    #seekReportTimer = null; #seekIntentTraceEnd = null; #pendingCurrentTime = null; #seekEventPosition = null;
    #isProcessing = false; #playbackLive = false; #playbackEpoch = 0; #activeFileIndex = -1;
    #videoElement = {}; #holds = { beginSeek: () => null, releaseSeek() {} };
    #waitingModel = { reset() {} };
    #hlsPlayer = { isActive: () => false, stopLoad: () => calls.push("stopLoad"), seekTo: () => calls.push("startLoad") };
    #session = { reportSeek: async () => { calls.push("reportSeek"); return {}; } };
    #writeHistory() {}
    #holdSeekUntilReady() {}
    #logEvt(line) { logged.push(line); }
    #failWith(_epoch, error) { calls.push("failWith: " + error.message); }
    #armRetryableStall() {}
    ${method}
    move(position) { return this.#moveToPosition(position); }
  }`);
  return { page: new (Component(SeekPosition, reportNow,
    { open: () => () => {}, run: (_name, action) => action(), finish() {} }, () => ({}), { search: "" }, calls, logged))() };
}

test("a failing report at the seek answer is logged once and does not stop loading",
  { timeout: 10_000 }, async (t) => {
    const calls = [];
    const logged = [];
    const warned = t.mock.method(console, "warn", () => {});
    const { page } = seekingPage(() => { calls.push("reportNow"); throw new Error("net reporter is down"); }, calls, logged);
    await page.move(30);
    assert.deepEqual(calls, ["stopLoad", "reportSeek", "reportNow", "startLoad"]);
    const said = [...logged, ...warned.mock.calls.map(call => String(call.arguments[0]))]
      .filter(line => line.includes("report at the seek answer failed"));
    assert.deepEqual(said, ["[torrent-tv][seek] report at the seek answer failed: net reporter is down"]);
  });
