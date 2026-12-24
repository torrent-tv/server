/**
 * @file The page `SubtitlePlayback` runs in, for the tests that import it: the `<video>` with its tracks, a transport whose
 * answers the test gives, and the browser's globals. No browser, no proxy and no torrent.
 */

import { MEDIA_INFO_EVENTS } from "../../public/shared/events.js";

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
  mode = "disabled";
  cues = [];
  constructor(element) { this.element = element; }
  get label() { return this.element.label; }
  get language() { return this.element.srclang; }
  addCue(cue) { this.cues.push(cue); }
  removeCue(cue) { this.cues = this.cues.filter((held) => held !== cue); }
}

/**
 * A `<track>` element. Its load is released by the check (`load()`), because
 * the moment between creating a track and its load settling is one of the
 * windows these checks are about.
 */
export class FakeTrackElement extends EventTarget {
  label = "";
  srclang = "";
  kind = "";
  src = "";
  loaded = false;
  track = new FakeTextTrack(this);
  load() {
    if (this.loaded || !this.src) return;
    this.loaded = true;
    this.dispatchEvent(new Event("load"));
  }
  remove() {
    this.video.elements = this.video.elements.filter((element) => element !== this);
    const at = this.video.textTracks.indexOf(this.track);
    if (at >= 0) this.video.textTracks.splice(at, 1);
  }
}

export class FakeVideo extends EventTarget {
  textTracks = new TrackList();
  elements = [];
  currentTime = 0;
  appendChild(element) {
    element.video = this;
    this.elements.push(element);
    this.textTracks.push(element.track);
  }
  querySelectorAll() { return [...this.elements]; }
  loadTracks() { for (const element of this.elements) element.load(); }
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
    /** The cue requests for one file, in the order they were made. */
    seeds(fileIndex) {
      return requests.filter((request) => request.url.startsWith("/api/subtitles?") &&
        request.url.includes(`&fileIndex=${fileIndex}&trackIndex=`));
    },
    selections() {
      return requests.filter((request) => request.options.method === "POST").map((request) => JSON.parse(request.options.body));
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

/** Announces the film, for which the page then searches the providers. */
export function announceFilm() {
  document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHANGED,
    { detail: { work: { normalized: { kind: "movie" }, sources: { tmdb: { tmdbId: 1 } } } } }));
}
