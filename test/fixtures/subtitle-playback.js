/**
 * @file The page `SubtitlePlayback` runs in, for the tests that import it: the `<video>` with its tracks, a transport whose
 * answers the test gives, and the browser's globals. No browser, no proxy and no torrent.
 */

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { setFacts } from "./page-facts.js";

const GLOBALS = ["document", "CustomEvent", "HTMLVideoElement", "VTTCue", "window", "fetch"];

/** `video.textTracks`: an array the code iterates, and the `change` events. */
class TrackList extends Array {
  events = new EventTarget();
  changeListeners = 0;
  addEventListener(type, ...rest) {
    if (type === "change") this.changeListeners += 1;
    this.events.addEventListener(type, ...rest);
  }
  fireChange() { this.events.dispatchEvent(new Event("change")); }
}

class FakeTextTrack {
  #mode = "disabled";
  /** Whether the mode has changed since the track was added; setting the mode it already has changes nothing. */
  modeChanged = false;
  cues = [];
  get mode() { return this.#mode; }
  set mode(mode) {
    if (mode === this.#mode) return;
    this.#mode = mode;
    if (mode === "disabled") this.element.turnedOff();
    if (!this.element.video) return;
    this.modeChanged = true;
    this.element.video.trackModeChanged();
  }
  constructor(element) { this.element = element; }
  get label() { return this.element.label; }
  get language() { return this.element.srclang; }
  addCue(cue) { this.cues.push(cue); }
  removeCue(cue) { this.cues = this.cues.filter((held) => held !== cue); }
}

/**
 * A `<track>` element. Its load is released by the check (`load()`), because
 * the moment between creating a track and its load settling is one of the
 * windows these checks are about. As in Chrome, one whose load failed or was
 * stopped, and which was then `disabled`, never loads again and raises neither
 * event (measured, torrent-tv/meta#261).
 */
export class FakeTrackElement extends EventTarget {
  label = "";
  srclang = "";
  kind = "";
  src = "";
  loaded = false;
  video = null;
  /** The mode when the element last left its video. */
  modeAtRemoval;
  #loadEnded = false;
  #neverLoads = false;
  track = new FakeTextTrack(this);
  load() {
    if (this.loaded || this.#neverLoads || !this.src) return;
    this.loaded = true;
    this.dispatchEvent(new Event("load"));
  }
  /** The load ends with an error. */
  fail() {
    if (this.loaded || this.#neverLoads || !this.src) return;
    this.#loadEnded = true;
    this.dispatchEvent(new Event("error"));
  }
  turnedOff() { if (this.#loadEnded) this.#neverLoads = true; }
  remove() {
    if (!this.video) return;
    this.modeAtRemoval = this.track.mode;
    if (this.src && !this.loaded) this.#loadEnded = true;
    // Taken out, it counts as a track whose mode has never changed.
    this.track.modeChanged = false;
    this.video.elements = this.video.elements.filter((element) => element !== this);
    const at = this.video.textTracks.indexOf(this.track);
    if (at >= 0) this.video.textTracks.splice(at, 1);
    this.video = null;
  }
}

/**
 * The `<video>`. With `ownTasks` it does by itself what Chrome does in tasks of its own: after a track was added, while
 * another one is `showing`, it turns on the first track whose mode has not changed since it was added, a `hidden` one too
 * (measured, torrent-tv/meta#261), and after a mode changed it raises `change`. Each task is a timer of the page's `window`, so a test that mocks the timers
 * decides when it runs. An option, because `readiness-observation-gates` counts the timers left in the page's `window`.
 */
export class FakeVideo extends EventTarget {
  textTracks = new TrackList();
  elements = [];
  currentTime = 0;
  #ownTasks;
  #queued = new Set();
  constructor({ ownTasks = false } = {}) {
    super();
    this.#ownTasks = ownTasks;
  }
  appendChild(element) {
    element.remove();
    element.video = this;
    this.elements.push(element);
    this.textTracks.push(element.track);
    this.#queueTask(this.#turnOnOneTrack);
  }
  trackModeChanged() { this.#queueTask(this.#raiseChange); }
  /** One task however often it is asked for before it runs. */
  #queueTask(task) {
    if (!this.#ownTasks || this.#queued.has(task)) return;
    this.#queued.add(task);
    window.setTimeout(() => {
      this.#queued.delete(task);
      task();
    }, 0);
  }
  #turnOnOneTrack = () => {
    if (!this.textTracks.some((track) => track.mode === "showing")) return;
    const untouched = this.textTracks.find((track) => !track.modeChanged);
    if (untouched) untouched.mode = "showing";
  };
  #raiseChange = () => { this.textTracks.fireChange(); };
  querySelectorAll() { return [...this.elements]; }
  loadTracks() { for (const element of this.elements) element.load(); }
  failTracks() { for (const element of this.elements) element.fail(); }
}

/**
 * A transport whose every answer is given by the check, in the order it
 * chooses. With `honoursAbort` off, an answer already on its way when the page
 * cancels still arrives — the case the page's own epoch check exists for.
 */
export function fakeTransport({ honoursAbort = true } = {}) {
  const requests = [];
  return {
    requests,
    fetch(url, options = {}) {
      return new Promise((resolve, reject) => {
        const request = { url, options, resolve, reject, settled: false };
        if (honoursAbort) {
          options.signal?.addEventListener("abort", () => {
            if (!request.settled) reject(options.signal.reason);
          });
        }
        requests.push(request);
      });
    },
    /** The requests for the lines of a track inside the film. */
    get trackRequests() { return requests.filter(({ url }) => /^\/api\/subtitles\?.*trackIndex=/.test(url)); },
    selections() {
      return requests.filter((request) => request.options.method === "POST").map((request) => JSON.parse(request.options.body));
    }
  };
}

/**
 * The viewer's store as `SubtitlePlayback` uses it. It keeps the last value, as the real one does: an equal value is no
 * change. `changes` are the choices written, in order; `choice` is the present one. It reads the stores of the open file as well.
 */
export function fakeViewing() {
  const changes = [];
  const tracks = new Map();
  let choice;
  return {
    changes,
    /** The stores of the open file: what the present one of each track has. */
    tracks,
    linesOf: (trackIndex) => tracks.get(trackIndex) ?? { lines: [], isCut: false, detectedLanguage: null },
    get choice() { return choice; },
    set(fact, value) {
      assert.equal(fact, "subtitles", "the subtitle choice writes no other fact");
      if (isDeepStrictEqual(value, choice)) return true;
      choice = structuredClone(value);
      changes.push(choice);
      return true;
    },
    /** The page opens another file: its store is a new one, with no choice yet. */
    openFile() {
      choice = undefined;
      tracks.clear();
    }
  };
}

export function answer(request, { status = 200, body = "", headers = {} } = {}) {
  request.settled = true;
  request.resolve(new Response(status === 202 ? null : body, { status, headers }));
}

/** The request ends without an answer, as one does whose connection is lost. */
export function fail(request) {
  request.settled = true;
  request.reject(new Error("Data channel request timed out."));
}

export function vtt(...lines) {
  return `WEBVTT\n\n${lines.map((text, at) => `00:00:0${at}.000 --> 00:00:0${at}.900\n${text}\n`).join("\n")}`;
}

/**
 * Puts the browser's globals in place.
 *
 * @param {{ window: object, fetch: typeof fetch }} page - `window` has the timers.
 * @returns {() => void} Gives the globals back.
 */
export function installSubtitlePage({ window, fetch }) {
  const saved = Object.fromEntries(GLOBALS.map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, {
    HTMLVideoElement: FakeVideo,
    document: Object.assign(new EventTarget(), { createElement: () => new FakeTrackElement() }),
    CustomEvent: class extends Event {
      constructor(type, options) { super(type); this.detail = options?.detail; }
    },
    VTTCue: class {
      constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); }
    },
    window, fetch
  });
  return () => { Object.assign(globalThis, saved); };
}

/** The server's answers for one subtitle file `provider` offers. */
export const offering = (provider) => async (path) => new Response(path.endsWith("/search")
  ? JSON.stringify({ providers: [{ provider, status: "complete",
    items: [{ provider, id: "1", language: "en", release: "Film", token: "fake" }] }] })
  : vtt("downloaded"));

/** Announces the film, for which the page then searches the providers; another `tmdbId` makes it search again. */
export function announceFilm(tmdbId = 1) {
  setFacts({ mediaInfo: { work: { normalized: { kind: "movie" }, sources: { tmdb: { tmdbId } } } } });
}
