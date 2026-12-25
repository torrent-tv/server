import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { coversFrame, sameFrameScope } from "../public/domain/first-advancing-frame.js";
import { PictureHolds } from "../public/domain/picture-holds.js";
import * as playbackIntent from "../public/domain/playback-intent.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { seekFramePrerequisites } from "./fixtures/readiness-observation.js";

// What the page's seek lines say (torrent-tv/meta#247, item 10). The announcement names how many proxy sessions the
// `/seek` reached, or says that none was there and the generation goes with the next session start (AC-33). The
// `seek intent` line names its input: a time bar request with the element it came from, or the element's own `seeking`
// (AC-34). The page's `#onMediaSeekRequest`, `#reportSeekIntent`, `#beginSeekWaitTrace` and `#moveToPosition` are cut
// out of `public/components/loading/loading.js`, as test/seek-restart-own-move.test.js cuts them, and run over the
// production `SeekPosition` and `TorrentSession` with fake transports, a fake player and a fake clock. No browser,
// network, proxy or torrent is involved.
const previousGlobals = { document: globalThis.document, HTMLVideoElement: globalThis.HTMLVideoElement,
  HTMLMediaElement: globalThis.HTMLMediaElement };
globalThis.document = { querySelector: () => null, dispatchEvent: () => true };
globalThis.HTMLVideoElement = class {};
globalThis.HTMLMediaElement = class {};
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});
// The seek asks whether a seek of a picture the viewer stopped is done (item 9): the export, read at run time.
const pausedSeekDone = playbackIntent.pausedSeekDone ?? (() => false);

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = 10_000;

const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** A method or an arrow-function field of the page, whole. */
function cut(name) {
  const method = new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);
  if (method) return source.slice(method.index, source.indexOf("\n  }\n", method.index) + 4);
  const field = new RegExp(`^  ${name} = (?:async )?\\([^)]*\\) => \\{`, "m").exec(source);
  assert.ok(field, `public/components/loading/loading.js has no ${name}`);
  return source.slice(field.index, source.indexOf("\n  };\n", field.index) + 5);
}

const debounce = /^const SEEK_REPORT_DEBOUNCE_MS = (\d+);$/m.exec(source);
assert.ok(debounce, "public/components/loading/loading.js has SEEK_REPORT_DEBOUNCE_MS");
const SEEK_REPORT_DEBOUNCE_MS = Number(debounce[1]);

const CUT = ["#onMediaSeekRequest", "#reportSeekIntent", "#beginSeekWaitTrace", "#moveToPosition", "#frameRanges", "#frameAudioRequirement", "#beginFrameReport", "#settleFrameReport"].map(cut);
const MEMBERS = `
    #seekPosition = new SeekPosition();
    #seekReportTimer = null; #seekIntentTraceEnd = null; #seekTraceWaitId = null; #pendingCurrentTime = null;
    #seekEventPosition = null; #isProcessing = false; #playbackLive = false; #playbackEpoch = 0; #playAwaitsForecast = null;
    #activeFileIndex = -1;
    #videoElement = env.video; #holds = new PictureHolds({ held() {}, released() {} });
    #waitingModel = { reset() {} };
    #hlsPlayer = { isActive: () => true, stopLoad() {}, seekTo() {}, wasOwnMove: () => null,
      getBufferedRanges: video => ({ video: env.aheadSeconds > 0 ? [{ start: video.currentTime, end: video.currentTime + env.aheadSeconds }] : [] }) };
    #audioInventoryKnown = true; #audioInventoryPending = false; #audioRequired = false; #audioTracks = [];
    #session = env.session;
    #writeHistory() {}
    #holdSeekUntilReady() {}
    #logEvt(line) { env.logged.push(line); }
    #failWith(_epoch, error) { env.failures.push(error.message); }
    #armRetryableStall() {}`;
const declared = new Set([...MEMBERS.matchAll(/(#\w+)/g)].map(match => match[1])
  .concat(CUT.map(text => /^ {2}(?:async )?(#\w+)/.exec(text)[1])));
// Any other page member the cut methods name is a no-op method or an inert field.
const used = new Map();
for (const text of CUT) {
  for (const [, name, call] of text.matchAll(/this\.(#\w+)(\??\.?\()?/g)) {
    if (!declared.has(name)) used.set(name, used.get(name) === "call" || call ? "call" : "field");
  }
}
const stubs = [...used].map(([name, kind]) => kind === "call" ? `${name}() {}` : `${name} = null;`);

const Page = new Function("pausedSeekDone", "SeekPosition", "reportNow", "waitTrace", "readUrlState", "location", "window",
  "clearTimeout", "document", "SEEK_REPORT_DEBOUNCE_MS",
  "bufferedAheadSeconds", "seekFramePrerequisites", "PictureHolds", "performance", "env", "coversFrame", "sameFrameScope", `return class {
    ${MEMBERS}
    ${stubs.join("\n    ")}
    ${CUT.join("\n")}
    request(event) { return this.#onMediaSeekRequest(event); }
    move(position) { return this.#moveToPosition(position); }
    seeking(video) { this.#reportSeekIntent("seeking", video); }
    hold() { this.#holds.beginSeek(); }
  }`);

/** A clock the test advances: the page's debounce fires only when it says. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    now: () => now,
    setTimeout: (callback, ms) => { const id = next++; pending.set(id, { at: now + ms, callback }); return id; },
    clearTimeout: id => { pending.delete(id); },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = until;
    }
  };
}

/** A transport of one proxy that answers every request; a seek or a seek report with `seekStatus`. */
function fakeTransport(label, sent, seekStatus = 200) {
  return {
    baseUrl: `http://${label}.invalid/`,
    connection: { label },
    isHttp: false,
    url: path => `http://${label}.invalid${path}`,
    async fetch(path, init = {}) {
      sent.push(path);
      if (path === "/api/sources") return { ok: true, status: 200, json: async () => ({ playbackMapVersion: 1, sourceKey: "torrent:abc" }) };
      if (path === "/api/playback-plan") return { ok: true, status: 200, json: async () => ({ mode: "hls" }) };
      if (path.endsWith("/seek") || path.endsWith("/viewer")) {
        return { ok: seekStatus >= 200 && seekStatus < 300, status: seekStatus, json: async () => ({}), text: async () => "" };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    }
  };
}

const controller = { id: "player__controller" };

/** The page over the production session; every line it logs or writes to the console is in `said()`. */
function newPage(t, session) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.map(String).join(" ")); });
  }
  const clock = fakeClock();
  const env = { video: { currentTime: 0 }, aheadSeconds: 0, session, logged: [], failures: [] };
  const waitTrace = { enabled: false, current: null, open: () => () => {}, run: (_name, action) => action(), finish() {},
    event() {}, begin() {}, attempt() {} };
  const page = new (Page(pausedSeekDone, SeekPosition, () => {}, waitTrace, () => ({}), { search: "" },
    { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }, clock.clearTimeout,
    { getElementById: id => (id === controller.id ? controller : null) }, SEEK_REPORT_DEBOUNCE_MS,
    () => env.aheadSeconds, seekFramePrerequisites, PictureHolds, { now: clock.now }, env, coversFrame, sameFrameScope))();
  return { page, env, clock, said: () => [...env.logged, ...lines] };
}

/** Lets every pending answer and continuation of the fakes run. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
}

// --- AC-33: the announcement says how many proxy sessions the `/seek` reached ------------------------------------

test("a seek with no proxy session says the generation is stated at the next session start, not that a /seek was sent",
  { timeout: BOUND }, async t => {
    const session = new TorrentSession(() => {});
    const { page, said } = newPage(t, session);

    await page.move(42);
    await settle();

    assert.equal(said().filter(line => line.includes("no proxy session to tell; generation 1 is stated at the next session start")).length, 1);
    assert.equal(said().some(line => line.includes("sent with the /seek")), false);
    assert.equal(said().some(line => line.includes("/seek sent to")), false);
  });

test("a seek with two proxy sessions says the /seek reached both, with the new generation", { timeout: BOUND },
  async t => {
    const sent = [];
    const session = new TorrentSession(() => {});
    session.activeTranscodeSessions.set("on-screen", fakeTransport("proxy", sent));
    session.activeTranscodeSessions.set("previous-episode", fakeTransport("proxy", sent));
    session.currentTranscodeSession = { sessionId: "on-screen", transport: session.activeTranscodeSessions.get("on-screen") };
    const { page, said } = newPage(t, session);

    await page.move(42);
    await settle();

    assert.equal(sent.filter(path => path.endsWith("/seek")).length, 2);
    assert.equal(said().filter(line => line.includes("/seek sent to 2 proxy session(s), generation 1")).length, 1);
    assert.equal(said().some(line => line.includes("no proxy session to tell")), false);
    assert.equal(said().some(line => line.includes("sent with the /seek")), false);
  });

test("a seek of a source playback counts the playback as the one proxy told", { timeout: BOUND }, async t => {
  const sent = [];
  const session = new TorrentSession(() => {});
  session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
    files: [{ index: 3, isVideo: true }] };
  await session.prepareProxyPlaybackPlan(3, fakeTransport("proxy", sent));
  const { page, said } = newPage(t, session);

  await page.move(42);
  await settle();

  assert.ok(sent.some(path => path.endsWith("/viewer")), "the seek went to the playback's report path");
  assert.equal(said().filter(line => line.includes("/seek sent to 1 proxy session(s), generation 1")).length, 1);
  assert.equal(said().some(line => line.includes("no proxy session to tell")), false);
});

test("a seek whose two sessions both refuse the /seek says it reached none of them and the proxy does not hold the generation",
  { timeout: BOUND }, async t => {
    const sent = [];
    const session = new TorrentSession(() => {});
    session.activeTranscodeSessions.set("previous-episode", fakeTransport("proxy", sent, 500));
    session.activeTranscodeSessions.set("other-episode", fakeTransport("proxy", sent, 500));
    const { page, said } = newPage(t, session);

    await page.move(42);
    await settle();

    assert.equal(sent.filter(path => path.endsWith("/seek")).length, 2);
    assert.equal(said().filter(line =>
      line.includes("/seek reached none of 2 proxy session(s); generation 1 not yet held by the proxy")).length, 1);
    assert.equal(said().some(line => line.includes("no proxy session to tell")), false);
    assert.equal(said().some(line => line.includes("/seek sent to")), false);
  });

test("a seek whose one of two sessions refuses the /seek counts only the session that answered with success",
  { timeout: BOUND }, async t => {
    const sent = [];
    const session = new TorrentSession(() => {});
    session.activeTranscodeSessions.set("on-screen", fakeTransport("proxy", sent));
    session.activeTranscodeSessions.set("previous-episode", fakeTransport("proxy", sent, 500));
    session.currentTranscodeSession = { sessionId: "on-screen", transport: session.activeTranscodeSessions.get("on-screen") };
    const { page, said } = newPage(t, session);

    await page.move(42);
    await settle();

    assert.equal(said().filter(line => line.includes("/seek sent to 1 proxy session(s), generation 1")).length, 1);
    assert.equal(said().some(line => line.includes("/seek reached none of")), false);
  });

test("a seek of a source playback whose report is refused does not count the playback as told", { timeout: BOUND },
  async t => {
    const sent = [];
    const session = new TorrentSession(() => {});
    session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
      files: [{ index: 3, isVideo: true }] };
    await session.prepareProxyPlaybackPlan(3, fakeTransport("proxy", sent, 500));
    const { page, said } = newPage(t, session);

    await page.move(42);
    await settle();

    assert.ok(sent.some(path => path.endsWith("/viewer")), "the seek went to the playback's report path");
    assert.equal(said().some(line => line.includes("/seek sent to")), false);
    assert.equal(said().filter(line => line.includes("/seek reached none of 1 proxy session(s); generation 1 not yet held by the proxy") ||
      line.includes("no proxy session to tell; generation 1 is stated at the next session start")).length, 1);
  });

// --- AC-34: the `seek intent` line names its input ---------------------------------------------------------------

const intentLines = said => said().filter(line => line.includes("seek intent"));

test("a time bar request's seek intent line names player-seek-request and the element it came from",
  { timeout: BOUND }, async t => {
    const { page, said } = newPage(t, new TorrentSession(() => {}));
    const origin = { localName: "media-time-range", tagName: "MEDIA-TIME-RANGE", nodeName: "MEDIA-TIME-RANGE", id: "" };

    page.request({ type: "mediaseekrequest", detail: 120, target: origin, composedPath: () => [origin, controller] });
    await settle();

    assert.equal(intentLines(said).length, 1);
    assert.match(intentLines(said)[0], /player-seek-request media-time-range\b/i);
    assert.doesNotMatch(intentLines(said)[0], /native-seeking-event/);
  });

test("a time bar request from inside the controls' shadow tree names the inner element, not the host the event is retargeted to",
  { timeout: BOUND }, async t => {
    const { page, said } = newPage(t, new TorrentSession(() => {}));
    const inner = { localName: "media-time-range", tagName: "MEDIA-TIME-RANGE", nodeName: "MEDIA-TIME-RANGE", id: "" };
    const host = { localName: "media-control-bar", tagName: "MEDIA-CONTROL-BAR", nodeName: "MEDIA-CONTROL-BAR", id: "" };

    page.request({ type: "mediaseekrequest", detail: 120, target: host, composedPath: () => [inner, host, controller] });
    await settle();

    assert.equal(intentLines(said).length, 1);
    assert.match(intentLines(said)[0], /player-seek-request media-time-range\b/i);
    assert.doesNotMatch(intentLines(said)[0], /media-control-bar/);
  });

test("the element's own seeking gives a seek intent line that names native-seeking-event", { timeout: BOUND },
  async t => {
    const { page, env, clock, said } = newPage(t, new TorrentSession(() => {}));
    env.video.currentTime = 250;

    page.seeking(env.video);
    clock.advance(SEEK_REPORT_DEBOUNCE_MS);
    await settle();

    assert.equal(intentLines(said).length, 1);
    assert.match(intentLines(said)[0], /native-seeking-event/);
    assert.doesNotMatch(intentLines(said)[0], /player-seek-request/);
  });

test("a request from outside the player's controller gives no seek intent line", { timeout: BOUND }, async t => {
  const { page, said } = newPage(t, new TorrentSession(() => {}));
  const origin = { localName: "media-time-range", tagName: "MEDIA-TIME-RANGE", nodeName: "MEDIA-TIME-RANGE", id: "" };

  page.request({ type: "mediaseekrequest", detail: 120, target: origin, composedPath: () => [origin] });
  await settle();

  assert.equal(intentLines(said).length, 0);
});

// --- what the frame of a native seek waits for (torrent-tv/meta#261) ----------------------------------------------

const frameLines = said => said().filter(line => /\b(?:nothing|seek-report|seek-hold)\b/.test(line));

test("a native seek to a buffered position says its frame waits for nothing, with the 300 ms left to the seek report",
  { timeout: BOUND }, async t => {
    const { page, env, said } = newPage(t, new TorrentSession(() => {}));
    env.video.currentTime = 250;
    env.aheadSeconds = 4;

    page.seeking(env.video);

    assert.equal(frameLines(said).length, 1);
    assert.match(frameLines(said)[0], /waits for nothing: remaining 0ms, report in 300ms/);
  });

test("a native seek to a position that is not buffered says its frame waits for the seek report", { timeout: BOUND },
  async t => {
    const { page, env, said } = newPage(t, new TorrentSession(() => {}));
    env.video.currentTime = 250;

    page.seeking(env.video);

    assert.equal(frameLines(said).length, 1);
    assert.match(frameLines(said)[0], /\bseek-report\b/);
  });

test("a drag says what its frame waits for once, and again only when that changes", { timeout: BOUND },
  async t => {
    const { page, env, clock, said } = newPage(t, new TorrentSession(() => {}));
    for (const [position, aheadSeconds] of [[250, 4], [251, 3], [252, 2], [300, 0], [301, 0]]) {
      env.video.currentTime = position;
      env.aheadSeconds = aheadSeconds;
      page.seeking(env.video);
      clock.advance(50);
    }

    assert.deepEqual(frameLines(said).map(line => /\b(nothing|seek-report)\b/.exec(line)[1]), ["nothing", "seek-report"]);
  });

test("a native seek while the picture is held says its frame waits for the hold, whose time the line does not know",
  { timeout: BOUND }, async t => {
    const { page, env, said } = newPage(t, new TorrentSession(() => {}));
    page.hold();
    env.video.currentTime = 250;
    env.aheadSeconds = 4;
    page.seeking(env.video);

    assert.equal(frameLines(said).length, 1);
    assert.match(frameLines(said)[0], /waits for seek-hold: remaining unknown/);
  });

test("a drag sends one seek, 300 ms after its last position", { timeout: BOUND }, async t => {
  const { page, env, clock, said } = newPage(t, new TorrentSession(() => {}));
  for (const position of [250, 251, 252]) {
    env.video.currentTime = position;
    page.seeking(env.video);
    clock.advance(200);
  }
  assert.equal(intentLines(said).length, 0);
  clock.advance(1000);
  await settle();

  assert.equal(intentLines(said).length, 1);
});

test("a seek from the player's control takes the place of a native seek that is still to be reported", { timeout: BOUND },
  async t => {
    const { page, env, clock, said } = newPage(t, new TorrentSession(() => {}));
    env.video.currentTime = 250;
    page.seeking(env.video);
    clock.advance(100);
    await page.move(42);
    clock.advance(1000);
    await settle();

    assert.equal(intentLines(said).length, 1);
    assert.match(intentLines(said)[0], /42/);
  });
