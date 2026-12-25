import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PictureHolds } from "../public/domain/picture-holds.js";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

const frameScope = { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame, PictureHolds };

// The start reads the forecast through the readiness gate (torrent-tv/meta#289).
const gate = await import("../public/domain/readiness-gate.js").catch(error => ({ missing: error }));
const readinessVerdict = gate.readinessVerdict;
const requireGate = () => assert.equal(gate.missing, undefined, `public/domain/readiness-gate.js does not load: ${gate.missing?.message}`);

// The start waits for the proxy to say the trajectory is safe, and the piece
// that makes it safe is one the page appends. Asked only every 1.5 s, the
// answer came up to 1.5 s after that piece: r68 (torrent-tv/meta#178). The
// production method runs here without a browser, transport or player.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function method(name) {
  const start = source.indexOf(`  async ${name}(`);
  assert.ok(start >= 0, name);
  // The retired progress-bar calls are not what these tests are about: leave
  // them out of the method text, whether or not the page still makes them.
  return source.slice(start, source.indexOf("\n  }\n", start) + 4)
    .replace(/^[ \t]*this\.#set\w*Progress\([^\n]*\n/gm, "");
}
// The page's wait-estimate helpers are in the page while it still has them and
// gone after it stops: take the real ones when present so this test runs the
// same on either side, and does not name them.
const pageHelpers = [...source.matchAll(/^function \w*[wW]aitEstimate\w*\(.*?^}$/gms)].map(match => match[0]).join("\n");

class HTMLVideoElement { constructor() { this.paused = true; this.error = null; } }

test("the page asks again as soon as a piece has arrived, after reporting it", async () => {
  requireGate();
  const calls = [];
  const Component = new Function(...Object.keys(frameScope), "HTMLVideoElement", "reportNow", "bufferedAheadSeconds", "bufferedEndSeconds",
    "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "observeReadiness", "PROXY_EVENTS", "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "calls", "waitTrace", withPageMembers(source, `${pageHelpers}
    return class {
    #playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = 0; #lastDownloadStats = null;
    #browserBufferLimitSeconds = null; #progressPollFailing = false; #anotherProxyMayServe = true;
    #waitingModel = { update: () => ({ cushionPercent: 0 }) };
    #hlsPlayer = { resumeLoadAt() {} };
    #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
    #session = { fetchActiveTranscodeProgress: async () => {
      calls.push({ what: "ask", at: Date.now() });
      // The first answer holds the start; the piece arrives meanwhile.
      if (calls.filter(call => call.what === "ask").length === 1) {
        setTimeout(() => { this.#lastBufferedAhead = 6; }, 100);
        return { playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 0.2 } };
      }
      return { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0 } };
    } };
    async #fetchBufferingStats() { calls.push({ what: "stats", at: Date.now() }); return { downloadSpeed: 600_000 }; }
    #throwIfCancelled() {}
    #logEvt() {}
    #logColdStart() {}
    #assertTranscodeProgress() {}
    ${method("#waitForPrebuffer")}
    wait(video) { return this.#waitForPrebuffer(video); }
  }`))(...Object.values(frameScope), HTMLVideoElement, () => calls.push({ what: "report", at: Date.now() }), () => 0, () => 0, () => {}, subtitleStartHold, readinessVerdict, observeReadiness,
    { MEASURED: "measured" }, 60_000, { dispatchEvent() {} }, class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, calls, { event() {}, run(_name, action) { return action(); } });
  const component = new Component();
  const startedAt = Date.now();
  await component.wait(new HTMLVideoElement());
  const asks = calls.filter(call => call.what === "ask");
  assert.equal(asks.length, 2);
  assert.ok(asks[1].at - startedAt < 1000, `asked again after ${asks[1].at - startedAt} ms, not on the 1.5 s poll`);
  const order = calls.filter(call => call.what !== "stats");
  assert.equal(order.at(-2).what, "report", "the report of the new buffer went before the question");
});

test("the supply row is read again with each answer the start waits on", async () => {
  requireGate();
  // Home Assistant 2026-10-26 (torrent-tv/meta#239): read once while the file
  // opened, "1.7 MB/s • 0 B of 2 B needed" stood for a twelve-minute wait.
  const calls = [];
  const published = [];
  const Component = new Function(...Object.keys(frameScope), "HTMLVideoElement", "reportNow", "bufferedAheadSeconds", "bufferedEndSeconds",
    "pauseWithoutIntent", "subtitleStartHold", "readinessVerdict", "observeReadiness", "PROXY_EVENTS", "PREBUFFER_NUDGE_AFTER_MS", "document", "CustomEvent", "calls", "waitTrace", withPageMembers(source, `${pageHelpers}
    return class {
    #playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = 0; #lastDownloadStats = { downloadSpeed: 1_700_000, resumeNeededBytes: 2, resumeDownloadedBytes: 0 };
    #browserBufferLimitSeconds = null; #progressPollFailing = false; #anotherProxyMayServe = true;
    #waitingModel = { update: () => ({ cushionPercent: 0 }) };
    #hlsPlayer = { resumeLoadAt() {} };
    #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
    #asked = 0;
    #session = { fetchActiveTranscodeProgress: async () => {
      calls.push({ what: "ask" });
      this.#asked += 1;
      if (this.#asked === 1) setTimeout(() => { this.#lastBufferedAhead = 6; }, 50);
      return this.#asked === 1
        ? { playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 433 } }
        : { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0 } };
    } };
    async #fetchBufferingStats(operations) { calls.push({ what: "stats", operations }); return { downloadSpeed: 600_000 }; }
    #throwIfCancelled() {}
    #logEvt() {}
    #logColdStart() {}
    #assertTranscodeProgress() {}
    ${method("#waitForPrebuffer")}
    wait(video) { return this.#waitForPrebuffer(video); }
  }`))(...Object.values(frameScope), HTMLVideoElement, () => {}, () => 0, () => 0, () => {}, subtitleStartHold, readinessVerdict, observeReadiness,
    { MEASURED: "measured" }, 60_000, { dispatchEvent(event) { published.push(event.detail); } },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, calls,
    { event() {}, run(_name, action) { return action(); } });
  await new Component().wait(new HTMLVideoElement());
  assert.deepEqual(calls.map(call => call.what), ["ask", "stats", "ask", "stats"]);
  const shown = published.map(detail => detail?.downloadStats).filter(Boolean);
  assert.ok(shown.length > 0 && shown.every(stats => stats.downloadSpeed === 600_000 && !("resumeNeededBytes" in stats)),
    "every published supply row is the fresh one, not the snapshot taken while the file opened");
});
