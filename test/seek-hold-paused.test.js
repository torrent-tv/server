import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { acceptsPlaybackInput, acceptsPlaybackIntent, APP_EVENT, APP_STATE, APP_VIEW, isWaiting, MEDIA_INTENT,
  mediaIntentForState, nextState, viewForState } from "../public/domain/app-state.js";
import * as intent from "../public/domain/playback-intent.js";
import { nextSeekHoldAsk, PictureHolds } from "../public/domain/picture-holds.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { sourceFileIndexesForOperations } from "../public/domain/waiting-text.js";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { APP_EVENTS, PLAYER_EVENTS, signalApp } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { StateDerivedView } from "../public/shared/state-derived-view.js";
import { viewerNotWaiting } from "./fixtures/forecast-stub.js";
import { observeReadiness } from "./fixtures/readiness-observation.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

// A seek while the viewer has paused (torrent-tv/meta#247, item 9). The proxy gives no forecast to a paused viewer, so a
// seek hold that ends only on `ready: true` held the page in SWITCHING for ever. The page owns "a seek of a stopped
// picture is done": the hold ends on its frame and the page goes to PAUSED; a play after it passes the seek gate and
// waits for `ready: true`.
//
// Three parts of the page run here over fakes, cut out of their sources as test/seek-hold-progress-reader.test.js does:
// the page's seek hold and its `APP_EVENTS.SIGNAL` listeners (loading.js), the state machine's entry (`#onSignal` and
// `#send`, torrent-tv.js) and the player's play request (`#onPlaybackRequest`, player.js). They talk through one
// `document` that dispatches synchronously, as the browser's does, with the production `signalApp` and `PictureHolds`.
// The proxy, its transport, the clock and the timers are fakes the test drives; no torrent, proxy or network is reached.
const read = path => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const loadingSource = read("../public/components/loading/loading.js");
const appSource = read("../public/components/torrent-tv/torrent-tv.js");
const playerSource = read("../public/components/player/player.js");

/** Where a method of a component's class begins: `#name(` or an arrow field `#name = (...) =>`. */
function methodStart(source, name) {
  return new RegExp(`^  (?:async )?${name}\\(|^  ${name} = (?:async )?(?:\\([^)]*\\)|\\w+) =>`, "m").exec(source);
}

function cut(source, file, name) {
  const at = methodStart(source, name);
  assert.ok(at, `${file} has no method ${name}`);
  const end = at[0].includes(" = ") ? "\n  };\n" : "\n  }\n";
  return source.slice(at.index, source.indexOf(end, at.index) + end.length);
}

/** The named methods and every page method they call or pass on, except those the harness gives its own behaviour. */
function methodsOf(source, file, names, faked) {
  const texts = new Map();
  const queue = [...names];
  while (queue.length > 0) {
    const name = queue.pop();
    if (texts.has(name)) continue;
    const text = cut(source, file, name);
    texts.set(name, text);
    for (const [, used] of text.matchAll(/this\.(#\w+)/g)) {
      if (!faked.has(used) && !texts.has(used) && methodStart(source, used)) queue.push(used);
    }
  }
  return [...texts.values()].join("\n");
}

/** Where the call whose `(` is the first one at or after `at` closes, past its `)`. */
function callEnd(source, at) {
  let depth = 0;
  let quote = null;
  for (let index = source.indexOf("(", at); index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && --depth === 0) return index + 1;
  }
  return at;
}

/** Each `document.addEventListener(APP_EVENTS.SIGNAL, ...)` statement of the page, whole. */
function signalListeners(source) {
  const statements = [];
  const opening = "document.addEventListener(APP_EVENTS.SIGNAL,";
  for (let at = source.indexOf(opening); at >= 0; at = source.indexOf(opening, at + 1)) {
    statements.push(`${source.slice(at, callEnd(source, at))};`);
  }
  assert.ok(statements.length > 0, "loading.js has no APP_EVENTS.SIGNAL listener");
  return statements.join("\n");
}

/** The page's own `#holds` field, whole: how its holds tell the machine they are taken and released. */
function holdsField(source) {
  const at = source.indexOf("  #holds = new PictureHolds(");
  assert.ok(at >= 0, "loading.js has no #holds = new PictureHolds(...) field");
  return `${source.slice(at, callEnd(source, at)).trim()};`;
}

/** Every private field the cut text reads that the harness does not declare, declared empty. */
function undeclaredFields(text, declared) {
  const names = new Set();
  for (const [, name] of text.matchAll(/this\.(#\w+)/g)) {
    if (!declared.includes(name) && !new RegExp(`^  (?:async |get |set )?${name}\\b`, "m").test(text)) names.add(name);
  }
  return [...names].map(name => `${name};`).join(" ");
}

/**
 * The fields the page fills when it is built, or with the viewer's store, except the `own` ones of this harness. No part under
 * test depends on what they hold, so here each answers everything with nothing.
 */
function heldFields(own) {
  const from = loadingSource.indexOf("\n  constructor(");
  const built = loadingSource.slice(from, loadingSource.indexOf("\n  }\n", from));
  const names = [...built.matchAll(/this\.(#\w+) = /g), ...loadingSource.matchAll(/^ {2}(#\w+) = createViewingStore\(/gm)].map(([, name]) => name);
  return [...new Set(names)].filter((name) => !own.includes(name));
}
const nothing = new Proxy(() => {}, { get: () => undefined, apply: () => undefined });
const PAGE_HELD = heldFields(["#session", "#subtitlePlayback"]);

const PAGE_FAKED = new Set(["#dispatchBuffering", "#noteEffectiveQuality", "#logEvt", "#failWith", "#moveToAnotherProxy",
  "#rebuildAtPosition", "#writeHistory", "#armRetryableStall"]);
const pageListeners = signalListeners(loadingSource);
const pageMethods = methodsOf(loadingSource, "loading.js", ["#holdSeekUntilReady", "#untilMediaArrivesOr",
  "#readProgressInTurn", ...[...pageListeners.matchAll(/this\.(#\w+)/g)].map(([, name]) => name)
    .filter(name => !PAGE_FAKED.has(name) && methodStart(loadingSource, name))], PAGE_FAKED);
const PAGE_FIELDS = ["#playbackEpoch", "#playbackLive", "#holds", "#anotherProxyMayServe", "#progressPollFailing",
  "#videoElement", "#activeFileIndex", "#lastDownloadStats", "#bufferingEpoch", "#bufferingPoll", "#bufferingPollTimer",
  "#bufferingShown", "#stallStartedAt", "#bufferingResumeAnchorByteStart", "#statsUnreadable", "#seekHoldLoops",
  "#waitProgressRead", "#waitingModel", "#transport", "#session", "#subtitlePlayback", ...PAGE_HELD];
const pageHolds = holdsField(loadingSource);
const machineMethods = methodsOf(appSource, "torrent-tv.js", ["#onSignal", "#send"], new Set(["#logEvt"]));
// The player's play request and how it applies a state to the element (`applyAppState`, `#applyMediaIntent`), with the
// parts that draw the controls and measure the buffer given empty behaviour.
const PLAYER_FAKED = new Set(["#logEvt", "#closePlaylist", "#hideBuffering", "#measureWhileWaiting"]);
const playerMethods = methodsOf(playerSource, "player.js", ["#onPlaybackRequest", "applyAppState"], PLAYER_FAKED);

// Node has no media element. These stand in for the two classes the page reads, with the constants a browser defines.
class HTMLMediaElement extends EventTarget {
  static HAVE_NOTHING = 0;
  static HAVE_METADATA = 1;
  static HAVE_CURRENT_DATA = 2;
  static HAVE_FUTURE_DATA = 3;
  static HAVE_ENOUGH_DATA = 4;
}
for (const name of ["HAVE_NOTHING", "HAVE_METADATA", "HAVE_CURRENT_DATA", "HAVE_FUTURE_DATA", "HAVE_ENOUGH_DATA"]) {
  Object.defineProperty(HTMLMediaElement.prototype, name, { value: HTMLMediaElement[name] });
}
class HTMLVideoElement extends HTMLMediaElement {
  paused = true;
  seeking = false;
  readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
  currentTime = 8389;
  /** How many times the page started the element. */
  plays = 0;
  play() {
    this.plays += 1;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  /** The browser starts a seek: no frame at the new position yet. */
  startSeek() {
    this.seeking = true;
    this.readyState = HTMLMediaElement.HAVE_METADATA;
  }
  /** The browser shows the frame at the seek's target. */
  showFrame() {
    this.seeking = false;
    this.readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
    this.dispatchEvent(new Event("seeked"));
    this.dispatchEvent(new Event("canplay"));
  }
}
globalThis.HTMLMediaElement = HTMLMediaElement;
globalThis.HTMLVideoElement = HTMLVideoElement;

// A backstop for a regression that never ends a read or a loop; no test waits for it.
const BOUND = 10_000;
const TRANSITION = /^(\w+) -> (\w+) on (\w+)$/;
const RELEASED_ON_FRAME = "seek hold released: viewer paused, frame shown at 8389.0s";
const PLAY_HELD = "play after a paused seek: picture held until the forecast at 8389.0s";

const waiting = reason => ({ state: "running",
  playbackReadiness: { version: 1, ready: false, reason, delaySeconds: 30, reserveSeconds: 0 } });
const releasing = () => ({ state: "running",
  playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0, reserveSeconds: 6 } });
const notWaiting = () => ({ state: "running", playbackReadiness: viewerNotWaiting() });

/** Lets every promise chain that can run without a timer run to its end. */
async function settle() {
  for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
}

/** Follows a promise without waiting for it, so a loop that does not end fails an assertion instead of hanging. */
function track(promise) {
  const state = { ended: false, error: null };
  promise.then(() => { state.ended = true; }, error => { state.ended = true; state.error = error; });
  return state;
}

/**
 * The page, the state machine and the player over one synchronous `document`.
 *
 * @param {object} options
 * @param {boolean} options.viewerStopped - Whether the viewer has stopped the element (PAUSED) or watches it (ADVANCING).
 * @param {"machine-first" | "page-first" | "machine-only"} [options.order] - Which `SIGNAL` listener is added first. The page adds its own
 *   when playback attaches, after the application's constructor added the machine's: "machine-first" is the page's order.
 *   "machine-only": the page has not added its listener yet (no playback attached), so nothing answers the machine.
 */
function environment(t, { viewerStopped, order = "machine-first" }) {
  const document = new EventTarget();
  globalThis.document = document;
  t.after(() => { delete globalThis.document; });
  const video = new HTMLVideoElement();
  intent.noteViewerStopped(video, viewerStopped);
  const env = {
    document, video, clock: { now: 1000 }, progressReads: 0, answer: notWaiting, logged: [], machineLog: [], signals: [],
    stateAtPlayerRead: [], reports: 0, failures: [], timers: []
  };
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, text => { env.logged.push(String(text)); });
  document.addEventListener(APP_EVENTS.SIGNAL, event => { env.signals.push(event.detail.event); });
  env.count = name => env.signals.filter(signal => signal === name).length;
  env.transitions = () => env.machineLog.filter(line => TRANSITION.test(line));
  env.said = text => env.logged.filter(line => line.startsWith(text));

  const Machine = new Function("nextState", "document", "CustomEvent", "APP_EVENTS", "APP_EVENT", "env", `
    return class {
      #facts = env.facts; #writeFacts = env.facts.writer("state"); get #state() { return this.#facts.get("state"); }
      constructor() { this.#writeFacts({ state: env.initialState }); }
      #viewerWantsPlayback = env.initialWants;
      #logEvt(line) { env.machineLog.push(line); }
      ${undeclaredFields(machineMethods, ["#state", "#facts", "#writeFacts", "#viewerWantsPlayback", "#logEvt"])}
      ${machineMethods}
      get state() { return this.#state; }
      attach() { document.addEventListener(APP_EVENTS.SIGNAL, this.#onSignal); }
    };
  `)(nextState, document, CustomEvent, APP_EVENTS, APP_EVENT,
    Object.assign(env, { facts: pageFacts(document), initialState: viewerStopped ? APP_STATE.PAUSED : APP_STATE.ADVANCING, initialWants: !viewerStopped }));
  const machine = new Machine();

  const pageText = `${pageHolds}\n${pageMethods}\n${pageListeners}`;
  const Page = new Function("HTMLVideoElement", "bufferedAheadSeconds", "readinessVerdict", "subtitleStartHold", "observeReadiness",
    "nextSeekHoldAsk", "sourceFileIndexesForOperations", "pausedSeekDone", "viewerHasStopped", "PROXY_EVENTS", "APP_EVENT", "APP_EVENTS",
    "APP_STATE", "signalApp", "document", "CustomEvent", "waitTrace", "setTimeout", "clearTimeout", "performance",
    "reportNow", "readUrlState", "location", "PictureHolds", "env", "sameFrameScope", "forecastFirstAdvancingFrame",
    "observeFirstAdvancingFrame", "coversFrame", "PLAYER_EVENTS", "nothing", `
    return class {
      #playbackEpoch = 0; #playbackLive = true; #anotherProxyMayServe = true;
      ${pageHolds}
      get holds() { return this.#holds; }
      #progressPollFailing = false; #videoElement = env.video; #activeFileIndex = 3;
      #lastDownloadStats = { numPeers: 1, downloadSpeed: 50 }; #bufferingEpoch = 0; #bufferingPoll = null;
      #bufferingPollTimer = null; #bufferingShown = false; #stallStartedAt = null;
      #bufferingResumeAnchorByteStart = null; #statsUnreadable = false; #seekHoldLoops = 0;
      #waitProgressRead = Promise.resolve();
      #waitingModel = { update: () => ({}), reset() {} };
      #transport = { fetch: async () => ({ ok: true, json: async () => ({ numPeers: 4, downloadSpeed: 1_700_000 }) }) };
      #session = { fetchActiveTranscodeProgress: () => env.readProgress(), registerSourceOnProxy: async () => "torrent:abc" };
      ${PAGE_HELD.map(name => `${name} = nothing;`).join(" ")}
      #subtitlePlayback = { startSelection: () => ({ state: "none" }) };
      ${undeclaredFields(pageText, [...PAGE_FIELDS, ...PAGE_FAKED])}
      #dispatchBuffering() {}
      #noteEffectiveQuality() {}
      #logEvt(line) { env.logged.push(String(line)); }
      #failWith(_epoch, error) { env.failures.push(error); }
      #moveToAnotherProxy() {}
      #rebuildAtPosition() {}
      #writeHistory() {}
      #armRetryableStall() {}
      ${pageMethods}
      /** What the page does for a seek of live playback once the proxy has answered it. */
      seek() {
        const seq = this.#holds.beginSeek();
        return { seq, loop: this.#holdSeekUntilReady(seq, this.#playbackEpoch, performance.now()) };
      }
      /** Playback is no longer live in the same playback (a new build is shown, or the player cannot continue). */
      notLive() { this.#playbackLive = false; }
      /** The page starts another playback (a rebuild, a new file) while the machine stays where it is. */
      newPlayback() { this.#playbackEpoch += 1; }
      listen(reportNow, videoElement) {
        ${pageListeners}
      }
    };
  `)(HTMLVideoElement, () => 0, readinessVerdict, subtitleStartHold, observeReadiness, nextSeekHoldAsk,
    sourceFileIndexesForOperations, intent.pausedSeekDone,
    intent.viewerHasStopped, { MEASURED: "measured" }, APP_EVENT, APP_EVENTS, APP_STATE, signalApp, document, CustomEvent,
    { enabled: false, event() {}, open() { return () => {}; }, finish() {}, run: (_name, action) => action() },
    // The clock is a fake that never moves on its own: a timer is recorded and never fires, so a wait that only a timer
    // ends (S2.6's poll cadence) stays waiting.
    (_callback, ms) => { env.timers.push(ms); return env.timers.length; }, () => {}, { now: () => env.clock.now },
    () => { env.reports += 1; }, () => ({}), { search: "" }, PictureHolds, env,
    sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame, PLAYER_EVENTS, nothing);
  const page = new Page();
  env.holds = page.holds;

  // The player as the page builds it: a view of the state (StateDerivedView), which applies each state the machine
  // comes to to the element (`applyAppState`, `#applyMediaIntent`) and reads it at a play request.
  const Player = new Function("StateDerivedView", "acceptsPlaybackIntent", "acceptsPlaybackInput", "noteViewerStopped",
    "pauseWithoutIntent", "signalApp", "APP_EVENT", "APP_STATE", "APP_VIEW", "MEDIA_INTENT", "isWaiting",
    "mediaIntentForState", "viewForState", "waitTrace", "performance", "env", `
    return class extends StateDerivedView {
      #facts = env.facts; get #state() { return this.#facts.get("state"); }
      #video = env.video;
      #buffering = { hidden: true };
      #playButton = { toggleAttribute() {} };
      #controller = { toggleAttribute() {} };
      #waitSequence = 0; #waitStartedAt = null; #awaitingFirstPresentedFrame = false;
      constructor() { super(state => viewForState(state) === APP_VIEW.PLAYER); }
      #logEvt(line) { env.logged.push(String(line)); }
      #closePlaylist() {}
      #hideBuffering() {}
      #measureWhileWaiting() {}
      ${undeclaredFields(playerMethods, ["#state", "#facts", "#video", "#buffering", "#playButton", "#controller", "#waitSequence",
    "#waitStartedAt", "#awaitingFirstPresentedFrame", ...PLAYER_FAKED])}
      ${playerMethods}
      request(type) {
        const event = { type, detail: { source: "media-play-button" }, prevented: false, composedPath: () => [],
          preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} };
        this.#onPlaybackRequest(event);
        return event;
      }
    };
  `)(StateDerivedView, acceptsPlaybackIntent,
    state => { env.stateAtPlayerRead.push(state); return acceptsPlaybackInput(state); },
    intent.noteViewerStopped, intent.pauseWithoutIntent, signalApp, APP_EVENT, APP_STATE, APP_VIEW, MEDIA_INTENT,
    isWaiting, mediaIntentForState, viewForState, { run: (_name, action) => action() }, { now: () => env.clock.now },
    env);
  const { paused, plays } = video;
  const player = new Player();
  // The scene begins with the element as it stands, whatever the player did when it was told the state it found.
  Object.assign(video, { paused, plays });

  env.readProgress = async () => {
    env.progressReads += 1;
    return env.answer();
  };
  const reportNow = () => { env.reports += 1; };
  if (order === "machine-first") {
    machine.attach();
    page.listen(reportNow, video);
  } else if (order === "machine-only") {
    machine.attach();
  } else {
    page.listen(reportNow, video);
    machine.attach();
  }
  return Object.assign(env, { machine, page, player });
}

/** The viewer seeks; the browser starts the seek and the hold reads the proxy's answer once. */
async function seekWhilePaused(env) {
  env.video.startSeek();
  const { seq, loop } = env.page.seek();
  const hold = track(loop);
  await settle();
  return { seq, hold };
}

/** A seek of the stopped picture, ended by its frame. */
async function pausedSeekEndedOnFrame(env) {
  const seek = await seekWhilePaused(env);
  env.video.showFrame();
  await settle();
  assert.equal(seek.hold.ended, true, "the paused seek ended on its frame");
  return seek;
}

/** A seek of the stopped picture, ended by a `ready: true` forecast before its frame. */
async function pausedSeekEndedOnRelease(env) {
  env.answer = releasing;
  const seek = await seekWhilePaused(env);
  env.answer = notWaiting;
  env.video.showFrame();
  await settle();
  return seek;
}

/** The viewer presses play; returns the player's request event and what the machine did from that moment. */
function viewerPlays(env) {
  const transitionsBefore = env.transitions().length;
  const signalsBefore = env.signals.length;
  const readsBefore = env.progressReads;
  const event = env.player.request("mediaplayrequest");
  return {
    event,
    transitions: () => env.transitions().slice(transitionsBefore),
    signals: () => env.signals.slice(signalsBefore),
    reads: () => env.progressReads - readsBefore
  };
}

// AC-24: the seek hold of a stopped viewer ends on its frame.

test("a seek of a stopped picture is released once on its frame, before the next progress read, and lands in PAUSED",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const { seq, hold } = await seekWhilePaused(env);
    assert.equal(env.progressReads, 1, "the hold read the proxy's answer once while the element was seeking");
    assert.equal(env.holds.holdsSeek(seq), true, "a viewer-not-waiting answer keeps the hold");
    env.video.showFrame();
    await settle();

    assert.equal(hold.ended, true, "the hold loop ended");
    assert.equal(env.holds.held, false, "the hold is released");
    assert.equal(env.progressReads, 1, "released before the next progress read");
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 1);
    assert.equal(env.said(RELEASED_ON_FRAME).length, 1);
    assert.deepEqual(env.transitions(), [
      `${APP_STATE.PAUSED} -> ${APP_STATE.SWITCHING} on ${APP_EVENT.SWITCH_REQUESTED}`,
      `${APP_STATE.SWITCHING} -> ${APP_STATE.PAUSED} on ${APP_EVENT.SWITCH_FINISHED}`
    ]);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
  });

test("a seek of a picture the viewer did not stop keeps the hold when its frame is shown", { timeout: BOUND }, async t => {
  const env = environment(t, { viewerStopped: false });
  const { seq, hold } = await seekWhilePaused(env);
  env.video.showFrame();
  await settle();

  assert.equal(hold.ended, false, "the hold loop still waits for a forecast");
  assert.equal(env.holds.holdsSeek(seq), true);
  assert.equal(env.progressReads, 2, "the frame asks the forecast again");
  assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 0);
  assert.equal(env.said("seek hold released").length, 0);
  assert.equal(env.machine.state, APP_STATE.SWITCHING);
});

test("a second seek while paused takes the hold over, the first seek's wake releases nothing, and the second's frame releases it once",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const first = await seekWhilePaused(env);
    const second = await seekWhilePaused(env);
    // The browser drops the first seek for the second one; the first hold's wait wakes on an event of the element while
    // it still seeks the second target.
    env.video.dispatchEvent(new Event("seeked"));
    await settle();

    assert.equal(first.hold.ended, true, "the first hold loop ended");
    assert.equal(env.holds.holdsSeek(second.seq), true, "the second seek still holds the picture");
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 0);
    assert.equal(env.machine.state, APP_STATE.SWITCHING);

    env.video.showFrame();
    await settle();

    assert.equal(second.hold.ended, true);
    assert.equal(env.holds.held, false);
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 1);
    assert.equal(env.said(RELEASED_ON_FRAME).length, 1);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
  });

// AC-25: a play after a paused seek passes the seek gate.

for (const order of ["machine-first", "page-first"]) {
  test(`a play after a paused seek finds SWITCHING when the player reads it and the element's play is prevented (${order})`,
    { timeout: BOUND }, async t => {
      const env = environment(t, { viewerStopped: true, order });
      await pausedSeekEndedOnFrame(env);
      env.answer = () => waiting("minimum-safe-delay");
      const play = viewerPlays(env);

      assert.deepEqual(env.stateAtPlayerRead, [APP_STATE.SWITCHING]);
      assert.equal(play.event.prevented, true, "the element's play is prevented");
      assert.equal(env.holds.held, true);
      assert.equal(env.said(PLAY_HELD).length, 1);
    });
}

for (const reason of ["encoder-run-stopped", "minimum-safe-delay"]) {
  test(`a play after a paused seek stays held on a ready:false answer (${reason})`, { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    await pausedSeekEndedOnFrame(env);
    env.answer = () => waiting(reason);
    const play = viewerPlays(env);
    await settle();

    assert.equal(play.reads() > 0, true, "the hold asked the forecast");
    assert.equal(env.holds.held, true);
    assert.equal(env.machine.state, APP_STATE.SWITCHING);
    assert.equal(play.signals().includes(APP_EVENT.SWITCH_FINISHED), false);
  });
}

test("a play after a paused seek is released by a ready:true answer and goes SWITCHING -> ADVANCING",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    await pausedSeekEndedOnFrame(env);
    env.answer = () => waiting("minimum-safe-delay");
    const play = viewerPlays(env);
    await settle();
    assert.equal(env.machine.state, APP_STATE.SWITCHING);
    env.answer = releasing;
    env.video.dispatchEvent(new Event("canplay"));
    await settle();

    assert.equal(env.holds.held, false);
    assert.equal(play.signals().filter(signal => signal === APP_EVENT.SWITCH_FINISHED).length, 1);
    assert.equal(play.transitions().at(-1), `${APP_STATE.SWITCHING} -> ${APP_STATE.ADVANCING} on ${APP_EVENT.SWITCH_FINISHED}`);
    assert.equal(env.machine.state, APP_STATE.ADVANCING);
  });

/** What a play with no hold does: PAUSED -> ADVANCING on the viewer's request alone, the element's play let through. */
function assertPlainPlay(env, play) {
  assert.deepEqual(play.transitions(), [`${APP_STATE.PAUSED} -> ${APP_STATE.ADVANCING} on ${APP_EVENT.RESUMED}`]);
  assert.equal(play.signals().includes(APP_EVENT.SWITCH_REQUESTED), false, "no hold is taken");
  assert.equal(env.holds.held, false);
  assert.equal(play.event.prevented, false);
  assert.equal(play.reads(), 0, "no forecast is asked for");
  assert.equal(env.said(PLAY_HELD).length, 0);
}

test("a play from PAUSED without a seek goes PAUSED -> ADVANCING with no hold", { timeout: BOUND }, async t => {
  const env = environment(t, { viewerStopped: true });
  const play = viewerPlays(env);
  await settle();

  assertPlainPlay(env, play);
});

test("a play after a paused seek that a ready:true answer released goes PAUSED -> ADVANCING with no hold",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const { hold } = await pausedSeekEndedOnRelease(env);
    assert.equal(hold.ended, true);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
    const play = viewerPlays(env);
    await settle();

    assertPlainPlay(env, play);
  });

test("a play after a seek ended on its frame and a later seek ended on a ready:true answer goes PAUSED -> ADVANCING with no hold",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    await pausedSeekEndedOnFrame(env);
    const second = await pausedSeekEndedOnRelease(env);
    assert.equal(second.hold.ended, true);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
    const play = viewerPlays(env);
    await settle();

    assertPlainPlay(env, play);
  });

// The edges of the release on the frame and of the play after it, one case for each condition the page checks.

test("a seek whose frame is shown before the hold's first pass is released with no progress read (AC-24)",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const { seq, loop } = env.page.seek();
    const hold = track(loop);
    await settle();

    assert.equal(hold.ended, true);
    assert.equal(env.holds.holdsSeek(seq), false);
    assert.equal(env.progressReads, 0, "the frame was there before the first read");
    assert.equal(env.said(RELEASED_ON_FRAME).length, 1);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
  });

test("the frame that wakes the waits of a replaced seek and of the seek that replaced it is logged as a release once (AC-24)",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const first = await seekWhilePaused(env);
    const second = await seekWhilePaused(env);
    assert.equal(first.hold.ended, false, "the first hold's wait still runs");
    env.video.showFrame();
    await settle();

    assert.equal(first.hold.ended && second.hold.ended, true);
    assert.equal(env.said("seek hold released: viewer paused").length, 1);
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 1);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
  });

test("a play during the hold of a later seek takes no second hold: the page's seek clears the mark (AC-25)",
  { timeout: BOUND }, async t => {
    // The whole page: the mark is cleared by the page's own seek, which waits for the proxy's answer.
    const proxy = new ProxyProcess();
    const whole = await ViewingPage.load(t, proxy);
    const signals = [];
    document.addEventListener(APP_EVENTS.SIGNAL, event => { signals.push(event.detail.event); });
    await whole.play({ currentTime: 100 });
    await whole.pauseByViewer();
    proxy.progress = { playbackReadiness: viewerNotWaiting() };
    await whole.seek(900);
    await whole.until(() => whole.state === APP_STATE.PAUSED && whole.linesOf(/seek hold released: viewer paused/).length === 1,
      "the seek of the stopped picture ends on its frame");
    whole.video.holdsPicture = true;
    await whole.seek(4_200);
    assert.equal(whole.state, APP_STATE.SWITCHING, "the later seek holds the picture");
    signals.length = 0;
    await whole.resumeByViewer();

    assert.deepEqual(whole.linesOf(/play after a paused seek/), []);
    assert.equal(signals.includes(APP_EVENT.SWITCH_REQUESTED), false, "no second hold is taken");
    assert.equal(whole.state, APP_STATE.SWITCHING);
  });

test("a second play during the hold of a play after a paused seek takes no second hold (AC-25)",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    await pausedSeekEndedOnFrame(env);
    env.answer = () => waiting("minimum-safe-delay");
    viewerPlays(env);
    await settle();
    env.player.request("mediapauserequest");
    const again = viewerPlays(env);
    await settle();

    assert.equal(env.said(PLAY_HELD).length, 1);
    assert.equal(again.signals().includes(APP_EVENT.SWITCH_REQUESTED), false, "no second hold is taken");
    assert.equal(env.holds.held, true);
  });

test("a play after a paused seek takes no hold once playback is no longer live (AC-25)", { timeout: BOUND }, async t => {
  const env = environment(t, { viewerStopped: true });
  await pausedSeekEndedOnFrame(env);
  env.page.notLive();
  const play = viewerPlays(env);
  await settle();

  assert.equal(env.said(PLAY_HELD).length, 0);
  assert.equal(play.signals().includes(APP_EVENT.SWITCH_REQUESTED), false);
  assert.equal(env.holds.held, false);
});

test("a play after a paused seek reports the viewer's state to the proxy once (AC-25)", { timeout: BOUND }, async t => {
  const env = environment(t, { viewerStopped: true });
  await pausedSeekEndedOnFrame(env);
  env.answer = () => waiting("minimum-safe-delay");
  const before = env.reports;
  viewerPlays(env);

  assert.equal(env.reports - before, 1);
});

test("a play from PAUSED without a seek reports the viewer's state to the proxy once (AC-25)", { timeout: BOUND }, async t => {
  const env = environment(t, { viewerStopped: true });
  const before = env.reports;
  viewerPlays(env);

  assert.equal(env.reports - before, 1);
});

// Amended after review round 1 of server#74: the player applies each state to the element as the machine enters it, so
// a play after a paused seek must never pass through ADVANCING before the forecast clears the position, whichever
// `SIGNAL` listener runs first; and a frame that arrives while a progress read is in flight ends the hold on that read.

const PLAYER_STARTS = "player.play reason=state";
/** The transitions without the event that caused each: the edge, whichever listener's signal took it. */
const edges = lines => lines.map(line => line.replace(/ on \w+$/, ""));

for (const order of ["machine-first", "page-first"]) {
  test(`a play after a paused seek goes PAUSED -> SWITCHING and the player starts no element while ready:false answers hold it (${order})`,
    { timeout: BOUND }, async t => {
      const env = environment(t, { viewerStopped: true, order });
      await pausedSeekEndedOnFrame(env);
      env.answer = () => waiting("encoder-run-stopped");
      const startsBefore = env.said(PLAYER_STARTS).length;
      const playsBefore = env.video.plays;
      const play = viewerPlays(env);
      await settle();

      assert.equal(env.said(PLAYER_STARTS).length, startsBefore, "the player logs no play of the element");
      assert.equal(env.video.plays, playsBefore, "the element is not started");
      assert.deepEqual(edges(play.transitions()), [`${APP_STATE.PAUSED} -> ${APP_STATE.SWITCHING}`]);
      assert.equal(play.reads() > 0, true, "the hold asked the forecast");
      assert.equal(env.holds.held, true);
      assert.equal(env.machine.state, APP_STATE.SWITCHING);
      assert.equal(env.said(PLAY_HELD).length, 1);
    });

  test(`a play after a paused seek released by a ready:true answer goes SWITCHING -> ADVANCING and starts the element then (${order})`,
    { timeout: BOUND }, async t => {
      const env = environment(t, { viewerStopped: true, order });
      await pausedSeekEndedOnFrame(env);
      env.answer = () => waiting("minimum-safe-delay");
      const play = viewerPlays(env);
      await settle();
      const playsHeld = env.video.plays;
      env.answer = releasing;
      env.video.dispatchEvent(new Event("canplay"));
      await settle();

      assert.equal(env.holds.held, false);
      assert.equal(play.transitions().at(-1), `${APP_STATE.SWITCHING} -> ${APP_STATE.ADVANCING} on ${APP_EVENT.SWITCH_FINISHED}`);
      assert.equal(env.machine.state, APP_STATE.ADVANCING);
      assert.equal(env.video.plays, playsHeld + 1, "the release starts the element once");
    });
}

test("a frame shown while a progress read is in flight releases the hold when that read returns, with no S2.6 wait",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const inFlight = [];
    env.readProgress = () => {
      env.progressReads += 1;
      return new Promise(resolve => { inFlight.push(() => resolve(env.answer())); });
    };
    env.video.startSeek();
    const { seq, loop } = env.page.seek();
    const hold = track(loop);
    await settle();
    assert.equal(inFlight.length, 1, "the hold's first progress read is in flight");
    env.video.showFrame();
    await settle();
    assert.equal(hold.ended, false, "the hold waits for the read in flight");
    const timersBefore = env.timers.length;
    inFlight[0]();
    await settle();

    assert.equal(hold.ended, true, "the hold ended when the read returned, with the fake clock not moved");
    assert.equal(env.timers.length, timersBefore, "no S2.6 wait was armed");
    assert.equal(env.holds.holdsSeek(seq), false);
    assert.equal(env.progressReads, 1);
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 1);
    assert.equal(env.said(RELEASED_ON_FRAME).length, 1);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
  });

test("a frame shown while a progress read is in flight releases the hold when that read fails, with no S2.6 wait (AC-24)",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true });
    const inFlight = [];
    env.readProgress = () => {
      env.progressReads += 1;
      return new Promise((_resolve, reject) => { inFlight.push(() => reject(new Error("progress read failed"))); });
    };
    env.video.startSeek();
    const { seq, loop } = env.page.seek();
    const hold = track(loop);
    await settle();
    assert.equal(inFlight.length, 1, "the hold's first progress read is in flight");
    env.video.showFrame();
    await settle();
    assert.equal(hold.ended, false, "the hold waits for the read in flight");
    const timersBefore = env.timers.length;
    inFlight[0]();
    await settle();

    assert.equal(hold.ended, true, "the hold ended when the read failed, with the fake clock not moved");
    assert.equal(env.timers.length, timersBefore, "no S2.6 retry wait was armed");
    assert.equal(env.holds.holdsSeek(seq), false);
    assert.equal(env.progressReads, 1);
    assert.equal(env.count(APP_EVENT.SWITCH_FINISHED), 1);
    assert.equal(env.said(RELEASED_ON_FRAME).length, 1);
    assert.equal(env.machine.state, APP_STATE.PAUSED);
    assert.deepEqual(env.failures, []);
  });

// Amended after review round 2 of server#74: whether a forecast has cleared the paused position is the page's fact
// alone (its mark naming the current, live playback). When the mark no longer names a live playback, a play is a plain
// play, so the machine never enters SWITCHING with no owner of the hold.

const STALE_MARKS = [
  ["playback is no longer live", env => env.page.notLive()],
  ["the playback changed without a state change", env => env.page.newPlayback()]
];

for (const order of ["machine-first", "page-first"]) {
  for (const [stale, makeStale] of STALE_MARKS) {
    test(`a play after a paused seek once ${stale} goes PAUSED -> ADVANCING with no hold (${order})`,
      { timeout: BOUND }, async t => {
        const env = environment(t, { viewerStopped: true, order });
        await pausedSeekEndedOnFrame(env);
        makeStale(env);
        const playsBefore = env.video.plays;
        const play = viewerPlays(env);
        await settle();

        assert.equal(env.machine.state, APP_STATE.ADVANCING, "the machine does not stay in SWITCHING with no owner");
        assertPlainPlay(env, play);
        assert.equal(env.video.plays, playsBefore + 1, "the element is started");
      });
  }
}

test("a play in PAUSED that no page answers the machine's question for goes PAUSED -> ADVANCING (AC-25)",
  { timeout: BOUND }, async t => {
    const env = environment(t, { viewerStopped: true, order: "machine-only" });
    await settle();
    const play = viewerPlays(env);
    await settle();

    assert.deepEqual(play.transitions(), [`${APP_STATE.PAUSED} -> ${APP_STATE.ADVANCING} on ${APP_EVENT.RESUMED}`]);
    assert.equal(env.machine.state, APP_STATE.ADVANCING);
    assert.equal(play.event.prevented, false);
    assert.equal(env.video.plays, 1, "the element is started");
  });
