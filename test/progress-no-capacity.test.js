import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import * as playbackIntent from "../public/domain/playback-intent.js";
import { NoCapacityError } from "../public/domain/proxy-outcome.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { nextSeekHoldAsk, PictureHolds } from "../public/domain/picture-holds.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";

// A proxy that cannot take a wait the page is in refuses it with `409` and
// `outcome: "no-capacity"` on the progress request (torrent-tv/meta#539). The
// page raises it as the opening's own refusal, and the start wait, the seek
// hold and the stall wait move the viewer to another proxy. Every other `409`
// is dropped.

const REFUSAL_BODY = { outcome: "no-capacity", reason: "start-needs-more-room", figures: null };
const refusal = () => new NoCapacityError(REFUSAL_BODY);

// --- the answer, through the real TorrentSession ---------------------------

function answered(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => {
    if (body === undefined) throw new SyntaxError("no JSON body");
    return body;
  } };
}

function sessionAnswering(response) {
  const asked = [];
  const session = new TorrentSession(() => {});
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer",
    fetchFn: url => { asked.push(url); return Promise.resolve(response); }
  };
  return { session, asked };
}

test("a 409 progress answer that says no-capacity is raised as the opening's NoCapacityError", async () => {
  const { session, asked } = sessionAnswering(answered(409, REFUSAL_BODY));
  await assert.rejects(session.fetchActiveTranscodeProgress(), error =>
    error instanceof NoCapacityError && error.outcome === "no-capacity" && error.reason === "start-needs-more-room");
  assert.equal(asked.length, 1, "the refusal is read from the one answer, with no further request");
});

test("a no-capacity answer to a request for a session since replaced is dropped", async () => {
  const { session } = sessionAnswering(null);
  let answer;
  session.activeProgressPoll.fetchFn = () => new Promise(resolve => { answer = resolve; });
  const read = session.fetchActiveTranscodeProgress().then(progress => ({ progress }), error => ({ error: error.name }));
  session.activeProgressPoll = { ...session.activeProgressPoll };
  answer(answered(409, REFUSAL_BODY));
  assert.deepEqual(await read, { progress: null });
});

test("a 409 progress answer on a second connection that says no-capacity is raised the same way", async () => {
  const { session } = sessionAnswering(null);
  const requested = [];
  const via = { fetch: async path => { requested.push(path); return answered(409, REFUSAL_BODY); } };
  await assert.rejects(session.fetchActiveTranscodeProgressVia(via), error => error instanceof NoCapacityError);
  assert.equal(requested.length, 1);
});

test("every other 409 progress answer is dropped and raises nothing", async () => {
  for (const body of [undefined, {}, { outcome: "output-unavailable" }, { outcome: "no-capacity-yet" }, null, "no-capacity"]) {
    const { session } = sessionAnswering(answered(409, body));
    assert.equal(await session.fetchActiveTranscodeProgress(), null, `409 with body ${JSON.stringify(body)}`);
  }
});

// --- the page's waits, cut out of loading.js and run with fakes -------------

const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

function cut(name) {
  const at = new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);
  assert.ok(at, `public/components/loading/loading.js has no method ${name}`);
  return source.slice(at.index, source.indexOf("\n  }\n", at.index) + 4);
}
const pageHelpers = [...source.matchAll(/^function \w*[wW]aitEstimate\w*\(.*?^}$/gms)].map(match => match[0]).join("\n");

/** An object that answers every property and every call with itself. */
function anything() {
  const stub = new Proxy(function stub() {}, {
    get: (_target, key) => (key === "then" || typeof key === "symbol" ? undefined : stub),
    apply: () => stub
  });
  return stub;
}

/**
 * A class holding the cut methods and, for every other page member they name,
 * a recorder (a method) or a stand-in (a field). `members` declares what a test
 * gives behaviour to.
 */
function pageClass(names, members, scope, { recorded = null } = {}) {
  const texts = new Map(names.map(name => [name, cut(name)]));
  const declared = new Set([...names, ...members.names]);
  // With `recorded`, a method the cut ones call is linked as it is in loading.js
  // unless it is one of those, so a helper the page adds is run, not recorded.
  while (recorded) {
    const found = [...texts.values(), members.text].flatMap(text => [...text.matchAll(/this\.(#\w+)\(/g)].map(match => match[1]))
      .filter(name => !declared.has(name) && !recorded.has(name) && new RegExp(`^  (?:async )?${name}\\(`, "m").test(source));
    if (found.length === 0) break;
    for (const name of found) { texts.set(name, cut(name)); declared.add(name); }
  }
  const cutMethods = [...texts.values()];
  const used = new Map();
  for (const text of [...cutMethods, members.text]) {
    for (const [, name, call] of text.matchAll(/this\.(#\w+)(\()?/g)) {
      used.set(name, used.get(name) === "call" || call ? "call" : "field");
    }
  }
  const stubs = [...used].filter(([name]) => !declared.has(name)).map(([name, kind]) => kind === "call"
    ? `${name}(...args) { harness.calls.push({ name: "${name}", args }); const r = harness.returns["${name}"]; return typeof r === "function" ? r(...args) : r; }`
    : new RegExp(`^  ${name} = null;$`, "m").test(source) ? `${name} = null;` : `${name} = harness.anything();`);
  const body = `${pageHelpers}\nreturn class {\n${members.text}\n${stubs.join("\n")}\n${cutMethods.join("\n")}\n${members.api}\n};`;
  return new Function(...Object.keys(scope), body)(...Object.values(scope));
}

// The page's two loops read the progress through one method once the page has it (`#readProgressInTurn`), and the
// poll reads nothing while a seek hold loop runs (`#seekHoldLoops`).
const READ_IN_TURN = /^  (?:async )?#readProgressInTurn\(/m.test(source) ? ["#readProgressInTurn"] : [];
const READ_IN_TURN_MEMBERS = ["#seekHoldLoops", "#waitProgressRead"];
const READ_IN_TURN_FIELDS = "#seekHoldLoops = 0; #waitProgressRead = Promise.resolve();";

class HTMLVideoElement { constructor() { this.paused = true; this.error = null; } }
// The seek hold and the seek ask whether a seek of a picture the viewer stopped is done (torrent-tv/meta#247, item 9):
// the export, read at run time, or a stand-in that answers false while the module has none. It reads
// `HTMLVideoElement` from the global scope, which Node lacks: the harness's own class stands in there.
globalThis.HTMLVideoElement ??= HTMLVideoElement;
const pausedSeekDone = playbackIntent.pausedSeekDone ?? (() => false);
class FakeEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }

function newHarness(extra = {}) {
  return { clock: 10_000, asks: 0, calls: [], returns: {}, published: [], anything, ...extra };
}

function scopeOf(harness) {
  return { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame,
    NoCapacityError, HTMLVideoElement, pausedSeekDone, FakeEvent, CustomEvent: FakeEvent, harness, nextSeekHoldAsk, subtitleStartHold, readinessVerdict, observeReadiness,
    reportNow: () => {}, bufferedAheadSeconds: () => 0, bufferedEndSeconds: () => 0, pauseWithoutIntent: () => {},
    PROXY_EVENTS: { MEASURED: "measured" }, PREBUFFER_NUDGE_AFTER_MS: 60_000,
    RECONNECT_BACKOFF_MS: 0, RECONNECT_CONNECT_TIMEOUT_MS: 0, ProxyTransport: { fromWebRtc: proxy => ({ via: proxy }) },
    document: { dispatchEvent: event => harness.published.push(event.detail) },
    window: { setInterval: callback => { harness.interval = callback; return 1; }, clearInterval: () => {} },
    waitTrace: { event() {}, open() { return () => {}; }, run: (_name, action) => action() },
    setTimeout: (callback, ms) => { harness.clock += ms; queueMicrotask(callback); return 0; },
    Date: { now: () => harness.clock }, performance: { now: () => harness.clock }
  };
}

function calledNames(harness, name) {
  return harness.calls.filter(call => call.name === name);
}

async function startPollRead(error, t) {
  t.mock.method(console, "warn", () => {});
  const harness = newHarness({ error });
  const failures = [];
  let stop;
  const Page = pageClass(["#startTranscodeProgressPoll"], {
    names: ["#session", "#progressPollFailing", "#renderTranscodeProgress"],
    text: `#progressPollFailing = false;
      #session = { fetchActiveTranscodeProgress: async () => {
        harness.asks += 1;
        if (harness.asks >= 4) harness.stop();
        throw harness.error;
      } };
      #renderTranscodeProgress() {}`,
    api: "start(onFailure) { return this.#startTranscodeProgressPoll(onFailure); }"
  }, scopeOf(harness));
  harness.stop = () => stop();
  stop = new Page().start(failure => failures.push(failure));
  await new Promise(resolve => setImmediate(resolve));
  stop();
  return { harness, failures };
}

test("the start's progress poll hands a no-capacity refusal to its failure callback and asks no more", async t => {
  const { harness, failures } = await startPollRead(refusal(), t);
  assert.equal(failures.length, 1);
  assert.ok(failures[0] instanceof NoCapacityError);
  assert.equal(harness.asks, 1, "no further request goes to the refusing proxy");
});

test("the start's progress poll keeps asking after any other failed read", async t => {
  const { harness, failures } = await startPollRead(new Error("unreadable"), t);
  assert.deepEqual(failures, []);
  assert.ok(harness.asks > 1);
});

async function prebufferRead(error, t) {
  t.mock.method(console, "warn", () => {});
  const harness = newHarness({ error });
  const Page = pageClass(["#waitForPrebuffer"], {
    names: ["#session", "#subtitlePlayback", "#waitingModel", "#hlsPlayer", "#fetchBufferingStats", "#throwIfCancelled",
      "#playbackEpoch", "#coldStart", "#lastBufferedAhead", "#lastDownloadStats", "#browserBufferLimitSeconds", "#progressPollFailing"],
    text: `#playbackEpoch = 0; #coldStart = null; #lastBufferedAhead = 0; #lastDownloadStats = null;
      #browserBufferLimitSeconds = null; #progressPollFailing = false;
      #waitingModel = { update: () => ({ cushionPercent: 0 }) };
      #hlsPlayer = { resumeLoadAt() { return false; } };
      #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
      #session = { fetchActiveTranscodeProgress: async () => {
        harness.asks += 1;
        throw harness.error;
      } };
      async #fetchBufferingStats() { return { downloadSpeed: 600_000 }; }
      #throwIfCancelled() {
        if (harness.asks >= 3) throw Object.assign(new Error("cancelled"), { name: "AbortError" });
      }`,
    api: "wait(video) { return this.#waitForPrebuffer(video); }"
  }, scopeOf(harness));
  const outcome = await new Page().wait(new HTMLVideoElement()).then(() => null, caught => caught);
  return { harness, outcome };
}

test("the start's pre-buffer wait rethrows a no-capacity refusal and asks no more", async t => {
  const { harness, outcome } = await prebufferRead(refusal(), t);
  assert.ok(outcome instanceof NoCapacityError, String(outcome));
  assert.equal(harness.asks, 1);
});

test("the start's pre-buffer wait asks again after any other failed read", async t => {
  const { harness, outcome } = await prebufferRead(new Error("unreadable"), t);
  assert.equal(outcome?.name, "AbortError", "it went on until the playback was cancelled");
  assert.ok(harness.asks > 1);
});

/** A seek hold whose first progress answer is the refusal; later answers end the playback. */
async function seekHoldRead(error) {
  const holds = new PictureHolds({ held: () => {}, released: () => {} });
  const seq = holds.beginSeek();
  const harness = newHarness({ holds, seq, clock: 100, error });
  harness.returns["#moveToAnotherProxy"] = () => {};
  const Page = pageClass(["#holdSeekUntilReady", ...READ_IN_TURN], {
    names: ["#session", "#holds", "#subtitlePlayback", "#playbackEpoch", "#progressPollFailing", "#videoElement", "#waitingModel", "#untilMediaArrivesOr",
      "#publishTranscodeMeasurements", "#logEvt", "#failWith", ...READ_IN_TURN_MEMBERS],
    text: `${READ_IN_TURN_FIELDS} #playbackEpoch = 0; #progressPollFailing = false; #videoElement = null; #holds = harness.holds;
      #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
      #waitingModel = { update: () => ({}) };
      #session = { fetchActiveTranscodeProgress: async () => {
        harness.asks += 1;
        if (harness.asks > 1) { this.#playbackEpoch += 1; return null; }
        throw harness.error;
      } };
      #publishTranscodeMeasurements() {} #logEvt() {} #untilMediaArrivesOr() { return Promise.resolve(); } #failWith() {}`,
    api: "hold(seq) { return this.#holdSeekUntilReady(seq, 0, 100); }"
  }, scopeOf(harness));
  await new Page().hold(seq);
  return harness;
}


async function stallRead(error, t) {
  t.mock.method(console, "warn", () => {});
  const harness = newHarness({ error });
  harness.returns["#moveToAnotherProxy"] = () => {};
  const Page = pageClass(["#showBuffering", ...READ_IN_TURN], {
    names: ["#session", "#bufferingEpoch", "#stallStartedAt", "#bufferingShown", "#bufferingResumeAnchorByteStart", "#bufferingPollTimer",
      "#progressPollFailing", "#lastDownloadStats", "#dispatchBuffering", "#fetchBufferingStats", "#noteEffectiveQuality",
      ...READ_IN_TURN_MEMBERS],
    text: `${READ_IN_TURN_FIELDS} #bufferingEpoch = 0; #stallStartedAt = null; #bufferingShown = false; #bufferingResumeAnchorByteStart = null;
      #bufferingPollTimer = null; #progressPollFailing = false; #lastDownloadStats = null;
      #session = { fetchActiveTranscodeProgress: async () => {
        harness.asks += 1;
        throw harness.error;
      } };
      #dispatchBuffering() {} async #fetchBufferingStats() { return null; } #noteEffectiveQuality() {}`,
    api: "show() { return this.#showBuffering(); }"
  }, scopeOf(harness));
  await new Page().show();
  return harness;
}

test("a seek hold keeps asking after any other failed read and moves nobody", async t => {
  t.mock.method(console, "warn", () => {});
  const harness = await seekHoldRead(new Error("unreadable"));
  assert.deepEqual(calledNames(harness, "#moveToAnotherProxy"), []);
  assert.ok(harness.asks > 1);
});

test("a stall wait that fails to read for another reason moves nobody", async t => {
  const harness = await stallRead(new Error("unreadable"), t);
  assert.deepEqual(calledNames(harness, "#moveToAnotherProxy"), []);
});


/** `#moveToAnotherProxy` with the server naming `candidates` and the pool restricted by a recorder. */
async function moveTo(candidates, { current = "proxy-a", refused = [] } = {}) {
  const harness = newHarness();
  harness.returns["#proxiesThatCanServe"] = () => candidates;
  const Page = pageClass(["#moveToAnotherProxy"], {
    names: ["#proxy", "#refusedProxiesForThisOpen", "#mediaInfoForOffer"],
    text: `#proxy = { proxyId: harness.current, close() {} };
      #refusedProxiesForThisOpen = new Set(harness.refused);
      #mediaInfoForOffer = {};
      get refused() { return [...this.#refusedProxiesForThisOpen]; }`,
    api: "move(refusal) { return this.#moveToAnotherProxy(refusal); }"
  }, scopeOf(Object.assign(harness, { current, refused })));
  const page = new Page();
  await page.move(refusal());
  return { harness, page };
}

test("the move notes the refusing proxy and restricts the pool to the proxies that can serve", async () => {
  const { harness, page } = await moveTo(["proxy-b"]);
  assert.deepEqual(page.refused, ["proxy-a"]);
  assert.deepEqual(calledNames(harness, "#restrictProxiesToPool").map(call => call.args[0]), [["proxy-b"]]);
});

test("the move leaves out a proxy that already refused in this viewing", async () => {
  const { harness } = await moveTo(["proxy-a", "proxy-c"], { current: "proxy-b", refused: ["proxy-a"] });
  assert.deepEqual(calledNames(harness, "#restrictProxiesToPool").map(call => call.args[0]), [["proxy-c"]]);
});

test("with no proxy left that has not refused, the move restricts nothing", async () => {
  const { harness } = await moveTo(["proxy-a", "proxy-b"], { current: "proxy-b", refused: ["proxy-a"] });
  assert.deepEqual(calledNames(harness, "#restrictProxiesToPool"), []);
});

/** A connection of the page: `own` is what the test looks at, and whatever else the page asks of it does nothing. */
const connectionWith = (own) => new Proxy(own, { get: (fake, name) => (name === "then" ? undefined : fake[name] ?? (() => {})) });

async function rotateRead(error) {
  const harness = newHarness({ error });
  const trial = connectionWith({ close() { harness.closed = (harness.closed ?? 0) + 1; } });
  const from = {};
  const Page = pageClass(["#rotationLive", "#rotateTransport"], {
    names: ["#rotation", "#proxy", "#cancelRequested", "#session", "#proxySelector", "#lastProxyDescriptor", "#videoElement", "#sleep",
      "#adoptProxy", "#subtitlePlayback", "#logEvt", "#isAbortError"],
    text: `#rotation = null; #cancelRequested = false; #lastProxyDescriptor = {}; #videoElement = null; #proxy = harness.from;
      #logEvt() {} #isAbortError() { return false; } #sleep() { return Promise.resolve(); }
      // Whatever else the page asks of its subtitles or its session after the move is answered with nothing.
      #subtitlePlayback = new Proxy({ onTransportReconnected() {} }, { get: (fake, name) => fake[name] ?? (async () => {}) });
      #adoptProxy(proxy) { harness.adopted = (harness.adopted ?? 0) + 1; harness.adoptedProxy = proxy; }
      #proxySelector = { reconnectTo: async () => {
        harness.attempts = (harness.attempts ?? 0) + 1;
        if (harness.attempts >= 3) this.#cancelRequested = true;
        return harness.trial;
      } };
      #session = new Proxy({ consumerId: "viewer",
        // As the real read answers: a refusal for want of capacity is raised, any other failure is null and nothing is told.
        fetchActiveTranscodeProgressVia: async () => {
          if (harness.error instanceof NoCapacityError) throw harness.error;
          return null;
        } }, { get: (fake, name) => fake[name] ?? (async () => {}) });`,
    api: "rotate(from) { return this.#rotateTransport(from); }"
  }, scopeOf(Object.assign(harness, { trial, from })), { recorded: new Set(["#onViewingAdvice", "#onSessionGone"]) });
  await new Page().rotate(from);
  return harness;
}

test("a refusal of the progress probe on a second connection counts as an answer and the connection is adopted", async () => {
  const harness = await rotateRead(refusal());
  assert.equal(harness.adopted, 1, "the second connection is adopted");
  assert.equal(harness.closed ?? 0, 0, "the connection is not thrown away");
  assert.equal(harness.attempts, 1);
});

test("any other failed probe on a second connection does not adopt it", async () => {
  const harness = await rotateRead(new Error("unreadable"));
  assert.equal(harness.adopted ?? 0, 0);
});

// --- the second connection hears the proxy's pushes from the moment it is open ---

const adviceMessage = { type: "viewing-advice", sessionId: "session-1", requestedHeight: 720, requestedUrgent: false,
  minimumBufferSeconds: 0, servingVerdict: { verdict: "carrying" } };
const goneMessage = { type: "session-gone", sessionId: "session-1" };

/** A second connection whose proxy pushes a message to it while the page proves it, before it is adopted. */
async function rotateWithPush() {
  const harness = newHarness();
  const trial = connectionWith({});
  const from = {};
  const Page = pageClass(["#rotationLive", "#rotateTransport"], {
    names: ["#rotation", "#proxy", "#cancelRequested", "#session", "#proxySelector", "#lastProxyDescriptor", "#videoElement", "#sleep",
      "#subtitlePlayback", "#logEvt", "#isAbortError"],
    text: `#rotation = null; #cancelRequested = false; #lastProxyDescriptor = {}; #videoElement = null; #proxy = harness.from;
      #logEvt() {} #isAbortError() { return false; } #sleep() { return Promise.resolve(); }
      // Whatever else the page asks of its subtitles or its session after the move is answered with nothing.
      #subtitlePlayback = new Proxy({ onTransportReconnected() {} }, { get: (fake, name) => fake[name] ?? (async () => {}) });
      #proxySelector = { reconnectTo: async () => harness.trial };
      #session = new Proxy({ consumerId: "viewer",
        fetchActiveTranscodeProgressVia: async (_via, { onEnded } = {}) => {
          harness.trial.onViewingAdvice?.(harness.advice);
          harness.trial.onSessionGone?.(harness.gone);
          onEnded?.("done");
          return {};
        } }, { get: (fake, name) => fake[name] ?? (async () => {}) });`,
    api: "rotate(from) { return this.#rotateTransport(from); }"
  }, scopeOf(Object.assign(harness, { trial, from, advice: adviceMessage, gone: goneMessage })),
  { recorded: new Set(["#onViewingAdvice", "#onSessionGone", "#adoptProxy"]) });
  await new Page().rotate(from);
  return harness;
}

test("advice the proxy sends to a second connection reaches the page before the connection is adopted", async () => {
  const harness = await rotateWithPush();
  assert.deepEqual(calledNames(harness, "#onViewingAdvice").map(call => call.args[0]), [adviceMessage]);
});

test("a session-gone the proxy sends to a second connection reaches the page before the connection is adopted", async () => {
  const harness = await rotateWithPush();
  assert.deepEqual(calledNames(harness, "#onSessionGone").map(call => call.args[0]), [goneMessage]);
});

// --- the move to another proxy, from a stall wait and from a seek hold ---

const flushAll = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };

/**
 * A page that holds the proxy "proxy-a", cut out with the move, the re-open and the
 * stall wait or the seek hold, and the collaborators the move reaches as recorders:
 * what was released, what the pool was restricted to, what the server was asked, and
 * what was opened again.
 */
function movingPage(entry, { reads, ask }) {
  const holds = new PictureHolds({ held: () => {}, released: () => {} });
  const seq = holds.beginSeek();
  const harness = newHarness({ holds, seq, clock: 100, released: [], restricted: [], asked: 0, switched: [], reads, ask, answers: 0 });
  // The timers the wait installs, kept apart so a test fires the ones that are live: every one not cleared.
  harness.timers = new Map();
  let timerIds = 0;
  harness.tick = () => { for (const callback of [...harness.timers.values()]) void callback(); };
  const scope = Object.assign(scopeOf(harness), {
    LOADING_EVENTS: { SHOW: "show" }, Loading: { MESSAGES: { switchingToSelectedFile: "switching", proxyCannotKeepUp: "cannot keep up" } },
    window: {
      setInterval: callback => { harness.interval = callback; timerIds += 1; harness.timers.set(timerIds, callback); return timerIds; },
      clearInterval: id => { harness.timers.delete(id); }
    }
  });
  const Page = pageClass([...entry.names, ...READ_IN_TURN], {
    names: [...READ_IN_TURN_MEMBERS, "#session", "#proxy", "#playbackEpoch", "#bufferingEpoch", "#refusedProxiesForThisOpen", "#mediaInfoForOffer", "#isProcessing",
      "#rebuildingSession", "#activeFileIndex", "#videoElement", "#pendingCurrentTime", "#anotherProxyMayServe", "#holds", "#subtitlePlayback", "#progressPollFailing",
      "#stallStartedAt", "#bufferingShown", "#bufferingResumeAnchorByteStart", "#bufferingPollTimer", "#lastDownloadStats", "#waitingModel",
      "#proxiesThatCanServe", "#restrictProxiesToPool", "#runPlaybackTask", "#switchToVideoFile", "#debug", "#logEvt", "#dispatchBuffering",
      "#fetchBufferingStats", "#noteEffectiveQuality", "#untilMediaArrivesOr", "#publishTranscodeMeasurements", "#failWith"],
    text: `${READ_IN_TURN_FIELDS} #playbackEpoch = 0; #bufferingEpoch = 0; #refusedProxiesForThisOpen = new Set(); #mediaInfoForOffer = {};
      #isProcessing = false; #rebuildingSession = false; #activeFileIndex = 0; #videoElement = null; #pendingCurrentTime = null;
      #anotherProxyMayServe = true; #holds = harness.holds; #progressPollFailing = false; #stallStartedAt = null; #bufferingShown = false;
      #bufferingResumeAnchorByteStart = null; #bufferingPollTimer = null; #lastDownloadStats = null;
      #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
      #proxy = { proxyId: "proxy-a", close() {}, retire() {} };
      #waitingModel = { update: () => ({}) };
      #session = {
        fetchActiveTranscodeProgress: async () => { harness.answers += 1; return harness.reads(harness.answers, this); },
        releaseActiveTranscodeSessions: options => harness.released.push(options)
      };
      async #proxiesThatCanServe() { harness.asked += 1; return harness.ask(this); }
      #restrictProxiesToPool(ids) { harness.restricted.push(ids); this.#proxy = null; }
      async #runPlaybackTask(action) { await action(); }
      #switchToVideoFile(index) { harness.switched.push(index); }
      #debug() {} #logEvt() {} #dispatchBuffering() {} async #fetchBufferingStats() { return null; } #noteEffectiveQuality() {}
      #untilMediaArrivesOr() { return Promise.resolve(); } #publishTranscodeMeasurements() {} #failWith() {}
      bump() { this.#playbackEpoch += 1; }
      moveProxyTo(id) { this.#proxy = { proxyId: id, close() {}, retire() {} }; }
      block(kind) {
        if (kind === "processing") this.#isProcessing = true;
        if (kind === "rebuilding") this.#rebuildingSession = true;
        if (kind === "no file") this.#activeFileIndex = -1;
      }
      unblock() { this.#isProcessing = false; this.#rebuildingSession = false; this.#activeFileIndex = 0; }`,
    api: entry.api
  }, scope, { recorded: new Set(["#proxiesThatCanServe", "#restrictProxiesToPool", "#runPlaybackTask", "#switchToVideoFile", "#debug", "#logEvt",
    "#dispatchBuffering", "#fetchBufferingStats", "#noteEffectiveQuality", "#untilMediaArrivesOr", "#publishTranscodeMeasurements", "#failWith",
    "#armRetryableStall"]) });
  const page = new Page();
  harness.page = page;
  return { page, harness };
}

const STALL = { names: ["#showBuffering", "#moveToAnotherProxy", "#rebuildAtPosition"], api: "show() { return this.#showBuffering(); }" };
const HOLD = { names: ["#holdSeekUntilReady", "#moveToAnotherProxy", "#rebuildAtPosition"],
  api: "hold(seq) { return this.#holdSeekUntilReady(seq, 0, 100); }" };

/** The first read of a stall wait is good, every later one is the refusal. */
const goodThenRefused = answers => (answers === 1 ? {} : (() => { throw refusal(); })());

/** A server's answer the test releases when it likes. */
function slowAnswer() {
  let release;
  const answer = new Promise(resolve => { release = resolve; });
  return { answer, release };
}

/** The refusal is every read, so the stall wait meets it at once. */
const alwaysRefused = () => { throw refusal(); };

test("a seek hold the proxy refuses moves the viewer once, asks the refusing proxy no more and shows no Retry", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(HOLD, { reads: refusedThenEnd, ask: () => ["proxy-b"] });
  await page.hold(harness.seq);
  assert.equal(harness.answers, 1, "the refusing proxy is asked no more");
  assert.equal(harness.asked, 1);
  assert.deepEqual(harness.restricted, [["proxy-b"]]);
  assert.deepEqual(harness.switched, [0], "the file is opened again once");
  assert.equal(harness.released.length, 1, "the session on the refusing proxy is let go");
  assert.deepEqual(calledNames(harness, "#armRetryableStall"), [], "no Retry is shown");
});

test("a stall wait the proxy refuses moves the viewer once and publishes no reading", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: alwaysRefused, ask: () => ["proxy-b"] });
  await page.show();
  await flushAll();
  assert.deepEqual(harness.restricted, [["proxy-b"]]);
  assert.deepEqual(harness.switched, [0]);
  assert.deepEqual(calledNames(harness, "#armRetryableStall"), []);
  assert.deepEqual(harness.published.filter(detail => "transcodeProgress" in detail), [], "a refusal is not a reading to publish");
});

test("a stall wait whose server ask is slower than the poll interval moves the viewer once and asks the server once", async t => {
  t.mock.method(console, "warn", () => {});
  const slow = slowAnswer();
  const { page, harness } = movingPage(STALL, { reads: goodThenRefused, ask: () => slow.answer });
  await page.show();
  harness.interval();
  harness.interval();
  harness.interval();
  await flushAll();
  slow.release(["proxy-b"]);
  await flushAll();
  assert.equal(harness.asked, 1, "the server is asked once for the wait");
  assert.deepEqual(harness.restricted, [["proxy-b"]]);
  assert.deepEqual(harness.switched, [0], "the file is opened again once");
});

test("a stall wait whose viewer moved on while the server was asked opens nothing and releases nothing", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: goodThenRefused, ask: self => { self.bump(); return ["proxy-b"]; } });
  await page.show();
  harness.interval();
  await flushAll();
  assert.deepEqual(harness.switched, []);
  assert.deepEqual(harness.released, []);
  assert.deepEqual(harness.restricted, []);
});

test("a stall wait whose connection was replaced while the server was asked opens nothing and releases nothing", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: goodThenRefused, ask: self => { self.moveProxyTo("proxy-c"); return ["proxy-b"]; } });
  await page.show();
  harness.interval();
  await flushAll();
  assert.deepEqual(harness.switched, []);
  assert.deepEqual(harness.released, []);
  assert.deepEqual(harness.restricted, []);
});

test("a stall wait that finds no other proxy opens nothing and asks the server once however often it is refused", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: goodThenRefused, ask: () => ["proxy-a"] });
  await page.show();
  for (let tick = 0; tick < 3; tick += 1) {
    harness.interval();
    await flushAll();
  }
  assert.equal(harness.asked, 1);
  assert.deepEqual(harness.switched, []);
  assert.deepEqual(harness.restricted, []);
});

for (const blocker of ["processing", "rebuilding", "no file"]) {
  test(`a stall wait refused while the file cannot be opened again (${blocker}) releases nothing, and moves the viewer at the next refusal`, async t => {
    t.mock.method(console, "warn", () => {});
    const { page, harness } = movingPage(STALL, { reads: goodThenRefused, ask: () => ["proxy-b"] });
    await page.show();
    page.block(blocker);
    harness.interval();
    await flushAll();
    assert.deepEqual(harness.released, [], "the session on the refusing proxy is kept");
    assert.deepEqual(harness.restricted, [], "the connection is kept");
    assert.deepEqual(harness.switched, []);
    page.unblock();
    harness.interval();
    await flushAll();
    assert.deepEqual(harness.switched, [0], "the poll was not stopped for good");
    assert.deepEqual(harness.restricted, [["proxy-b"]]);
  });
}

/** A seek hold whose first read is the refusal; it ends the playback at the next read. */
const refusedThenEnd = (answers, self) => {
  if (answers > 1) { self.bump(); return null; }
  throw refusal();
};

test("a seek hold whose viewer moved on while the server was asked opens nothing and releases nothing", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(HOLD, { reads: refusedThenEnd, ask: self => { self.bump(); return ["proxy-b"]; } });
  await page.hold(harness.seq);
  assert.deepEqual(harness.switched, []);
  assert.deepEqual(harness.released, []);
  assert.deepEqual(harness.restricted, []);
});

test("a seek hold refused while the file cannot be opened again releases nothing", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(HOLD, { reads: refusedThenEnd, ask: () => ["proxy-b"] });
  page.block("processing");
  await page.hold(harness.seq);
  assert.deepEqual(harness.released, []);
  assert.deepEqual(harness.restricted, []);
  assert.deepEqual(harness.switched, []);
});

// --- a stall wait entered twice, and a start wait whose move finds the viewer moved on ---

/** The first two reads (one per `#showBuffering()` call) are good, every later one is the refusal. */
const refusedFromThirdRead = answers => (answers < 3 ? {} : (() => { throw refusal(); })());

test("a stall wait entered twice moves the viewer at a refusal on a later tick, once, with one ask of the server", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: refusedFromThirdRead, ask: () => ["proxy-b"] });
  await page.show();
  await page.show();
  harness.tick();
  await flushAll();
  assert.equal(harness.asked, 1, "the server is asked once");
  assert.deepEqual(harness.restricted, [["proxy-b"]]);
  assert.deepEqual(harness.switched, [0], "the file is opened again once");
  assert.equal(harness.released.length, 1, "the session on the refusing proxy is let go");
});

test("a stall wait entered twice and refused on later ticks while the server is slow to answer moves the viewer once", async t => {
  t.mock.method(console, "warn", () => {});
  const slow = slowAnswer();
  const { page, harness } = movingPage(STALL, { reads: refusedFromThirdRead, ask: () => slow.answer });
  await page.show();
  await page.show();
  for (let tick = 0; tick < 3; tick += 1) {
    harness.tick();
    await flushAll();
  }
  slow.release(["proxy-b"]);
  await flushAll();
  harness.tick();
  await flushAll();
  assert.equal(harness.asked, 1, "the server is asked once for the wait, by whichever poll runs");
  assert.deepEqual(harness.restricted, [["proxy-b"]]);
  assert.deepEqual(harness.switched, [0], "the file is opened again once");
});

test("a stall wait entered twice that finds no other proxy opens nothing", async t => {
  t.mock.method(console, "warn", () => {});
  const { page, harness } = movingPage(STALL, { reads: refusedFromThirdRead, ask: () => ["proxy-a"] });
  await page.show();
  await page.show();
  harness.tick();
  await flushAll();
  assert.deepEqual(harness.switched, []);
  assert.deepEqual(harness.restricted, []);
});

/**
 * The opening of the output cut out of `#playWithProxyTranscode`: the output opens, the start wait
 * is refused once (`#waitForStart` is a recorder that throws the refusal at its first call), and
 * `#moveToAnotherProxy` answers `move`. The outcome is what the opening ends with.
 */
async function startWaitRefused(move) {
  const harness = newHarness({ waits: 0 });
  harness.returns["#resumePositionFor"] = () => ({ fromField: null, fromUrl: 0, position: null });
  harness.returns["#moveToAnotherProxy"] = () => move;
  harness.returns["#waitForStart"] = () => {
    harness.waits += 1;
    if (harness.waits === 1) throw refusal();
  };
  const Page = pageClass(["#playWithProxyTranscode"], {
    names: ["#session", "#encodingTracks", "#transport", "#resumeAskedFor", "#pendingCurrentTime", "#playbackEpoch", "#stopOutcomes", "#videoElement"],
    text: `#encodingTracks = null; #transport = { isHttp: true }; #resumeAskedFor = null; #pendingCurrentTime = null; #playbackEpoch = 0;
      #stopOutcomes = null; #videoElement = {};
      #session = { streamFileToVideoWithAudioTranscode: async () => {}, consumerId: "viewer" };
      setStatus() {}`,
    api: "open(fileIndex) { return this.#playWithProxyTranscode(fileIndex, { transcodeAudio: false }); }"
  }, Object.assign(scopeOf(harness), {
    Loading: { MESSAGES: { preparingHls: "preparing", proxyCannotKeepUp: "cannot keep up" } },
    viewerError: (message, options) => Object.assign(new Error(message), options), readUrlState: () => ({}), location: { search: "" },
    createWebRtcHlsLoader: () => {}, onProxyOutcome: () => () => {}
  }));
  const outcome = await new Page().open(0).then(() => null, caught => caught);
  return { harness, outcome };
}

test("a start wait the proxy refuses when the viewer has moved on in the meantime shows no error and no Retry", async () => {
  const { harness, outcome } = await startWaitRefused("moved on");
  assert.ok(outcome === null || outcome.name === "AbortError", `the opening ends with ${outcome}`);
  assert.deepEqual(calledNames(harness, "#armRetryableStall"), [], "no Retry is armed");
  assert.deepEqual(calledNames(harness, "#failWith"), []);
});

test("a start wait the proxy refuses with no other proxy to go to waits for the start again", async () => {
  const { harness, outcome } = await startWaitRefused("no other proxy");
  assert.equal(outcome, null);
  assert.equal(harness.waits, 2);
  assert.deepEqual(calledNames(harness, "#armRetryableStall"), []);
});

test("a start wait the proxy refuses when the viewer is moved to another proxy opens the file again, once", async () => {
  const { harness, outcome } = await startWaitRefused("moved");
  assert.equal(outcome, null);
  assert.deepEqual(calledNames(harness, "#playVideoFile").map(call => call.args), [[0]]);
  assert.equal(harness.waits, 1);
});
