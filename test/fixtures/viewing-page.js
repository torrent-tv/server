/**
 * @file The whole page of a viewer for the tests of its intents (torrent-tv/meta#574, stage 3): the production `Loading` and
 * `TorrentTV` with everything below them, in a browser made of fakes: a document without a layout, a `<video>` that plays what its
 * buffer holds, an hls.js that loads through the page's own loader, a clock the test moves and the network of
 * `viewing-network.js`. A test acts as the viewer or as the proxy and reads what reached the proxy, what the viewer is shown and
 * the lines of the console. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import Hls from "hls.js";
import { APP_EVENT } from "../../public/domain/app-state.js";
import { stopNetReporter } from "../../public/domain/net-report.js";
import { noteViewerStopped, pauseWithoutIntent } from "../../public/domain/playback-intent.js";
import { ChapterTimeline } from "../../public/components/player/chapter-timeline.js";
import { APP_EVENTS, ERROR_EVENTS, LOADING_EVENTS, MEDIA_INFO_EVENTS, PLAYER_EVENTS, TORRENT_EVENTS, WAITING_EVENTS, signalApp } from "../../public/shared/events.js";
import { clickChapter, PanelElement, panelTexts } from "./chapter-panel.js";
import { delivered } from "./turns.js";
import { Network, PROXY_ID } from "./viewing-network.js";
import { FakeTrackElement, FakeVideo } from "./subtitle-playback.js";
import { onFact } from "./page-facts.js";

const SEGMENT_SECONDS = 4;
const STEP_MS = 250;
const FILM_SECONDS = 7_200;
/** The server holds the question for a proxy until one connects, and nginx ends that request after 60 s. */
const CHOICE_HELD_MS = 60_000;
const MAGNET = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Film`;
let pages = 0;

/** Lets every delivery that needs no timer arrive. */
export async function settled(turns = 24) {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
  await delivered();
}

/** A request to the server ends at once when its caller aborts it, as `fetch` does. */
async function untilAborted(answer, signal) {
  if (!signal) return answer;
  signal.throwIfAborted();
  const aborted = Promise.withResolvers();
  const abort = () => { aborted.reject(signal.reason); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([answer, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/* test-double: {"collaborator":"browser DOM elements","reason":"unavailable-dependency","evidence":"The Node test runner has EventTarget but no document, HTMLElement or custom element tree. The test plan uses Chrome Canary separately for native control behavior.","preserves":"Stable element identities, click listeners, attributes and track-menu child insertion and removal for the production Player."} */
class FakeElement extends EventTarget {
  style = {};
  dataset = {};
  hidden = false;
  textContent = "";
  children = [];
  attributes = new Map();
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  /* test-double: {"collaborator":"DOM Element.toggleAttribute","reason":"unavailable-dependency","evidence":"Node EventTarget has no Element or layout. WaitingOverlay and Player change native attributes in addition to visibility and input state.","preserves":"The overlay trace and Player controls run against the same attribute values that their other DOM operations read."} */
  toggleAttribute(name, enabled = !this.hasAttribute(name)) {
    if (enabled) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return this.hasAttribute(name);
  }
  append(...children) { for (const child of children) this.appendChild(child); }
  appendChild(child) { this.insertBefore(child, null); }
  insertBefore(child, before) {
    child.remove();
    child.parent = this;
    const position = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(position, 0, child);
  }
  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  focus() {}
  contains() { return true; }
  querySelector(selector) {
    if (selector === "[data-track-menu-label]") return this.children.find(child => "trackMenuLabel" in child.dataset);
    return new FakeElement();
  }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 1280, height: 720 }; }
  canPlayType() { return "probably"; }
}

/** A `<video>`: it has a picture where its buffer has media, and it moves only when the test's clock does. */
/* test-double: {"collaborator":"HTMLVideoElement and native text tracks","reason":"unavailable-dependency","evidence":"Node has no HTMLVideoElement, decoder or native text tracks. See the Chrome Canary measurements in the test plan for the real element's close and first advancing frame.","preserves":"The media store reads the clock, metadata and seekable bounds from the element. Queued notifications, native track attachment and mode changes cross the production Player and Loading boundaries."} */
class PageVideo extends FakeVideo {
  static HAVE_CURRENT_DATA = 2; static HAVE_FUTURE_DATA = 3;
  paused = true;
  ended = false;
  seeking = false;
  error = null;
  networkState = 1;
  duration = Number.NaN;
  volume = 0;
  muted = true;
  ranges = [];
  #src = "";
  #position = 0;
  #hadPicture = false;
  #hasLoaded = false;
  /** Set by a test: a seek stays open and shows no picture although its media is there. */
  holdsPicture = false;
  /** Set by a test: the element cannot play a file from an address of its own. */
  refusesAddresses = false;
  /** Set by a test: a file at an address of its own gives nothing until `giveFile`. */
  withholdsFile = false;

  constructor() {
    super();
    Object.defineProperty(this, "currentTime", { get: () => this.#position, set: (seconds) => { this.#seek(seconds); } });
    // Another source ends the error of the one before it.
    Object.defineProperty(this, "src", { get: () => this.#src, set: (address) => { this.#src = address; this.error = null; } });
  }
  get buffered() {
    return { length: this.ranges.length, start: (at) => this.ranges[at][0], end: (at) => this.ranges[at][1] };
  }
  get seekable() {
    return { length: Number.isFinite(this.duration) ? 1 : 0, start: () => 0, end: () => this.duration };
  }
  querySelector() { return null; }
  hasAttribute() { return false; }
  get videoWidth() { return Number.isFinite(this.duration) ? 1280 : 0; }
  get videoHeight() { return Number.isFinite(this.duration) ? 720 : 0; }
  get readyState() {
    if (!Number.isFinite(this.duration)) return 0;
    if (this.seeking || !this.#held()) return 1;
    return this.#held() - this.#position > 0.3 ? 4 : 2;
  }
  #held() { return this.ranges.find(([from, to]) => from <= this.#position + 0.01 && this.#position < to)?.[1] ?? null; }
  #emit(name) { queueMicrotask(() => { this.dispatchEvent(new Event(name)); }); }
  /**
   * As a browser seeks, by the steps of the HTML standard: the element can no longer play, though the media of the new place is
   * there, until it has shown the picture of that place (`look`).
   */
  #seek(seconds) {
    const played = !this.paused && !this.ended && this.readyState > 2;
    this.#position = seconds;
    // An empty element keeps the place for its media and seeks nowhere.
    if (this.readyState === 0) return;
    this.seeking = true;
    this.#hadPicture = false;
    this.#emit("seeking");
    if (played) this.#emit("waiting");
    setImmediate(() => { this.look(); });
  }
  /** What the element does after its buffer or its position has changed. */
  look() {
    if (this.holdsPicture || !this.#held()) return;
    if (this.seeking) {
      this.seeking = false;
      this.#emit("timeupdate");
      this.#emit("seeked");
    }
    if (this.#hadPicture) return;
    this.#hadPicture = true;
    if (!this.#hasLoaded) this.#emit("loadeddata");
    this.#hasLoaded = true;
    this.#emit("canplay");
    if (!this.paused) this.#emit("playing");
    this.#emit("canplaythrough");
  }
  hold(from, to) {
    this.ranges = [...this.ranges, [from, to]].sort(([a], [b]) => a - b).reduce((joined, [start, end]) => {
      const last = joined.at(-1);
      if (last && start <= last[1] + 0.01) last[1] = Math.max(last[1], end);
      else joined.push([start, end]);
      return joined;
    }, []);
    this.#emit("progress");
    this.look();
  }
  setDuration(seconds) {
    this.duration = seconds;
    this.#emit("loadedmetadata");
  }
  pass(ms) {
    if (this.paused || this.seeking || !Number.isFinite(this.duration)) return;
    const end = this.#held();
    if (end === null || this.#position >= end - 0.05) {
      if (this.#hadPicture) {
        this.#hadPicture = false;
        this.#emit("waiting");
      }
      return;
    }
    this.#position = Math.min(end, this.#position + ms / 1000);
    this.#emit("timeupdate");
  }
  async play() {
    if (!this.paused) return;
    this.paused = false;
    this.#emit("play");
    this.#emit(this.readyState > 2 ? "playing" : "waiting");
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.#emit("pause");
  }
  removeAttribute(name) { if (name === "src") this.src = ""; }
  load() {
    this.ranges = [];
    this.duration = Number.NaN;
    this.#position = 0;
    this.#hadPicture = false;
    this.#hasLoaded = false;
    this.seeking = false;
    this.#emit("emptied");
    // A file with an address of its own is there from its beginning to its end; a media source is filled by hls.js.
    if (/^https?:/.test(this.src)) {
      setImmediate(() => {
        if (this.refusesAddresses) {
          this.error = { code: 4, message: "fake unsupported source" };
          this.#emit("error");
          return;
        }
        if (!this.withholdsFile) this.giveFile();
      });
    }
  }
  giveFile() {
    this.setDuration(FILM_SECONDS);
    this.hold(0, FILM_SECONDS);
  }
  /** The browser drops all the element holds, as it may for want of memory. The element stays where it is. */
  evict() {
    this.ranges = [];
    this.#hadPicture = false;
  }
  /** The media source is taken off and made anew: nothing is held and the element reads the beginning of the film. */
  empty() { this.load(); }
  clientWidth = 1280;
  clientHeight = 720;
  getBoundingClientRect() { return { x: 0, y: 0, width: 1280, height: 720 }; }
  canPlayType() { return "probably"; }
  setAttribute() {}
  contains() { return true; }
}

/** The address hls.js gives the element of its media source. As in a browser, it names the page's own address. */
const MEDIA_SOURCE = "blob:https://player.invalid/film";

/** The part of hls.js the page holds to one output. */
class LevelController {
  #level = 0;
  get level() { return this.#level; }
  set level(index) { this.#level = index; }
  get manualLevel() { return this.#level; }
  set manualLevel(index) { this.#level = index; }
  get nextLoadLevel() { return this.#level; }
  set nextLoadLevel(index) { this.#level = index; }
  removeLevel() {}
}

/** An hls.js that loads a playlist and then segments of 4 s through the page's loader, from where `startLoad` says. */
/* test-double: {"collaborator":"hls.js playback","reason":"unavailable-dependency","evidence":"Node has no browser MediaSource or SourceBuffer for hls.js to attach. Chrome Canary validates native media separately in the test plan.","preserves":"The production media loader receives playlist and segment requests and reports readiness and buffering to Loading."} */
function hlsClass(page) {
  return class FakeHls extends EventTarget {
    static Events = Hls.Events;
    static ErrorTypes = Hls.ErrorTypes;
    static ErrorDetails = Hls.ErrorDetails;
    static DefaultConfig = Hls.DefaultConfig;
    static isSupported() { return true; }
    levels = [];
    currentLevel = -1;
    media = null;
    url = null;
    inFlightFragments = {};
    levelController = new LevelController();
    audioTracks = page.audioTracks;
    aheadSeconds = 60;
    #track = 0;
    #loads = false;
    #loader = null;
    #soundLoader = null;
    #position = 0;
    /** The place hls.js keeps for `startLoad(-1)`. A seek forwards changes it, and one backwards only when its media is held. */
    #lastCurrentTime = 0;
    #hasStarted = false;
    #handlers = new Map();
    constructor(config) {
      super();
      this.config = { maxBufferSize: 1e8, maxBufferLength: 30, maxMaxBufferLength: 600, ...config };
      page.players.push(this);
    }
    on(name, handler) { this.#handlers.set(name, [...(this.#handlers.get(name) ?? []), handler]); }
    once(name, handler) { this.on(name, handler); }
    off(name, handler) { this.#handlers.set(name, (this.#handlers.get(name) ?? []).filter((known) => known !== handler)); }
    emit(name, data = {}) { for (const handler of this.#handlers.get(name) ?? []) handler(name, data); }
    attachMedia(media) {
      this.media = media;
      media.src = MEDIA_SOURCE;
      media.addEventListener("seeking", this.#follow);
      media.addEventListener("timeupdate", this.#topUp);
      setImmediate(() => {
        this.emit(Hls.Events.MEDIA_ATTACHED, { media, mediaSource: Object.assign(new EventTarget(), { readyState: "open" }) });
      });
    }
    detachMedia() {
      this.media?.removeEventListener("seeking", this.#follow);
      this.media?.removeEventListener("timeupdate", this.#topUp);
      this.media = null;
    }
    /** While it loads, it goes with the playhead by itself. */
    #follow = () => {
      const { currentTime, ranges } = this.media;
      if (currentTime > this.#lastCurrentTime || ranges.some(([from, to]) => from <= currentTime && currentTime < to)) this.#lastCurrentTime = currentTime;
      if (!this.#loads || !this.#hasStarted) return;
      this.#dropLoads();
      this.#position = this.media.currentTime;
      this.#next();
    };
    /**
     * As hls.js 1.7.5 does (`loadSource`, `onManifestLoading`): a film asked for again is unknown until its playlist is there. Its
     * levels and its place are dropped, and a media source that held media is made anew, which empties the element.
     */
    loadSource(url) {
      this.stopLoad();
      if (this.media.ranges.length > 0) this.recoverMediaError();
      this.levels = [];
      this.currentLevel = -1;
      this.#hasStarted = false;
      this.#lastCurrentTime = 0;
      this.url = url;
      this.#ask({ url, type: "manifest", responseType: "text" }, () => {
        this.levels = page.heights.map((height) => ({ height, bitrate: 1e6, details: { fragments: [], totalduration: page.durationSeconds } }));
        this.currentLevel = 0;
        this.media.setDuration(page.durationSeconds);
        this.emit(Hls.Events.MANIFEST_PARSED, { levels: this.levels });
      });
    }
    /**
     * As hls.js 1.7.5 does, measured with the library itself: while it has media of this film it loads where the element is, and
     * when it has none from the place it is given, which for -1 is the one it kept.
     */
    startLoad(position = -1) {
      page.starts.push(position);
      this.#loads = true;
      const from = position >= 0 ? position : this.#lastCurrentTime;
      this.#lastCurrentTime = from;
      if (!this.media?.ranges.length) this.#hasStarted = false;
      this.#position = this.#hasStarted ? this.media.currentTime : from;
      this.#next();
    }
    stopLoad() {
      this.#loads = false;
      this.#dropLoads();
    }
    #dropLoads() {
      this.#loader?.abort();
      this.#loader = null;
      this.#soundLoader?.abort();
      this.#soundLoader = null;
    }
    get audioTrack() { return this.#track; }
    set audioTrack(asked) {
      const index = page.settlesOnTrack ?? asked;
      this.#track = index;
      this.emit(Hls.Events.AUDIO_TRACK_SWITCHING, { id: index });
      this.emit(Hls.Events.AUDIO_TRACK_SWITCHED, { id: index });
    }
    /** The media source is made anew: the element is empty until the first fragment is there. */
    recoverMediaError() {
      this.#dropLoads();
      this.#hasStarted = false;
      this.media.empty();
      setImmediate(() => { this.emit(Hls.Events.MEDIA_ATTACHED, { media: this.media, mediaSource: Object.assign(new EventTarget(), { readyState: "open" }) }); });
    }
    destroy() {
      const { media } = this;
      this.isDestroyed = true;
      this.stopLoad();
      this.detachMedia();
      // The media source goes with its player, and what it held with it.
      if (media?.src === MEDIA_SOURCE) media.empty();
    }
    #topUp = () => {
      if (!this.#hasStarted || this.media.seeking) return;
      this.#position = this.media.currentTime;
      if (this.#loads) this.#lastCurrentTime = this.#position;
      this.#next();
    };
    /** A fatal error of a request, after which the page either starts the loading again or offers Retry. */
    fail(details, { canRetry = false } = {}) {
      this.stopLoad();
      this.emit(Hls.Events.ERROR, { type: Hls.ErrorTypes.NETWORK_ERROR, details, fatal: true, networkDetails: { canRetry } });
    }
    #next() {
      if (!this.#loads || this.#loader || !this.levels.length || !this.media) return;
      const end = this.media.ranges.find(([from, to]) => from <= this.#position && this.#position < to)?.[1] ?? this.#position;
      if (end - this.#position >= this.aheadSeconds || end >= page.durationSeconds || page.isBufferFull) return;
      const sn = Math.floor((end + 0.01) / SEGMENT_SECONDS);
      const frag = { sn, start: sn * SEGMENT_SECONDS, duration: SEGMENT_SECONDS, type: "main", relurl: `segment-${sn}.m4s` };
      if (page.loadsSound) this.#askSound(frag);
      this.#ask({ url: new URL(frag.relurl, this.url.replace("master.m3u8", "v/720/")).href, responseType: "arraybuffer", frag }, () => {
        if (!Number.isFinite(this.media.duration)) this.media.setDuration(page.durationSeconds);
        const from = this.#hasStarted ? frag.start : Math.max(frag.start, this.#position) + page.firstFrameAfterSeconds;
        this.media.hold(from, frag.start + SEGMENT_SECONDS);
        if (!this.#hasStarted) {
          // The start position is set once the first fragment is there, on its first frame when that is later, but not under a seek.
          if (!this.media.seeking && this.media.currentTime < from) this.media.currentTime = from;
          this.emit(Hls.Events.LEVEL_SWITCHED, { level: 0 });
          this.#hasStarted = true;
          this.#position = this.media.currentTime;
        }
        this.#next();
      });
    }
    /** The sound of a segment has a load of its own; the element's buffer here is the picture's alone. */
    #askSound(frag) {
      this.#soundLoader?.abort();
      const loader = this.#soundLoader = new this.config.loader(this.config);
      const url = new URL(frag.relurl, this.url.replace("master.m3u8", `a/${this.#track}/`)).href;
      const ignore = () => {};
      loader.load({ url, responseType: "arraybuffer", frag: { ...frag, type: "audio" } }, {}, { onSuccess: ignore, onError: ignore, onTimeout: ignore });
    }
    #ask(context, onSuccess) {
      const loader = new this.config.loader(this.config);
      if (context.frag) this.#loader = loader;
      const end = () => {
        const isCurrent = this.#loader === loader || !context.frag;
        if (isCurrent && context.frag) this.#loader = null;
        return isCurrent && !this.isDestroyed;
      };
      loader.load(context, {}, {
        onSuccess: () => { if (end()) onSuccess(); },
        onError: (_error, _context, networkDetails) => { if (end() && (networkDetails?.waitingTransport || context.type === "manifest")) this.#failFor(context, networkDetails); },
        onTimeout: () => { end(); }
      });
    }
    /**
     * A request without a connection, or a refused first playlist: the page's own error controller decides before anyone hears of the
     * error, as in hls.js. The first playlist is not asked for again by hls.js 1.7.5: its error is fatal at once and has no action.
     */
    #failFor({ type, frag }, networkDetails) {
      const data = { type: Hls.ErrorTypes.NETWORK_ERROR, details: frag ? "fragLoadError" : `${type}LoadError`, frag, networkDetails,
        ...(type === "manifest" ? { fatal: true } : { fatal: false, errorAction: { action: 2 } }) };
      this.config.errorController.prototype.onErrorOut.call({ hls: this }, Hls.Events.ERROR, data);
      this.emit(Hls.Events.ERROR, data);
    }
  };
}

const GLOBALS = ["document", "window", "location", "history", "localStorage", "customElements", "HTMLVideoElement", "HTMLMediaElement", "Hls",
  "RTCPeerConnection", "WebSocket", "fetch", "ResizeObserver", "VTTCue"];

/** The page and its viewer. */
export class ViewingPage {
  network = new Network();
  video = new PageVideo();
  durationSeconds = FILM_SECONDS;
  audioTracks = [{ id: 0, name: "English" }, { id: 1, name: "Russian" }];
  /** The qualities the film is offered in. */
  heights = [720];
  /** Whether the player loads the sound of each segment beside its picture. */
  loadsSound = false;
  /** Set by a test: the soundtrack the player settles on, whichever it is asked for. */
  settlesOnTrack = null;
  /** Every line of the console. */
  lines = [];
  /** What the viewer was told, in order: `{ kind: "notice" | "overlay" | "failure" | "error screen", … }`. */
  shown = [];
  /** Each hls.js that was made and each `startLoad`. */
  players = [];
  starts = [];
  states = [];
  isBufferFull = false;
  /**
   * The proxies of the server's pool, the preferred one first. Null: whichever process is on the network is the only one.
   * @type {import("./viewing-network.js").ProxyProcess[] | null}
   */
  pool = null;
  /** The bodies of the questions which proxies can serve a file. */
  canServeAsked = [];
  /** The ids of proxies of the pool that have gone: named as able to serve a file, and no longer there to be chosen. */
  gone = new Set();
  /** The server's answer to which proxies can serve a file waits for this. */
  #canServeHeld = null;
  /** By how much the first frame of the film's first fragment comes after the position asked for. */
  firstFrameAfterSeconds = 0;
  /** Each snapshot of the chapters the page gave its components, and the chapters on the timeline after each. */
  chapterSnapshots = [];
  timelines = [];
  /** The entries of the browser's history up to the one shown, and those Back has left, the nearest last. */
  addresses = [];
  #left = [];
  /** The rows of the subtitle menu, "Off" left out. */
  menu = [];
  #range = { mediaChaptersCues: [] };
  #panel = new PanelElement("ul");
  #controller = new FakeElement();
  #nodes = new Map();
  #hasPlayer = false;
  #frameEndpoint = null;
  #t;

  /**
   * Opens the page with a process already on the network.
   *
   * @param {import("node:test").TestContext} t
   * @param {import("./viewing-network.js").ProxyProcess} process
   * @param {{ search?: string, pool?: object[] | null, isServerFull?: boolean, readers?: () => Promise<void>, player?: boolean }} [options]
   *   `pool`: the processes the server chooses from; `isServerFull`: it has no place for the page; `readers`: begins more components.
   *   `player`: use the production Player for controls and playback intent.
   */
  static async load(t, process, { search = "", pool = null, isServerFull = false, readers, player = false } = {}) {
    const page = new ViewingPage();
    page.pool = pool;
    page.network.isServerFull = isServerFull;
    page.#t = t;
    page.#hasPlayer = player;
    page.network.process = process;
    page.#install(t, search);
    pages += 1;
    // In the order of the scripts of `index.html`, where the machine is the last: of two that hear an event, the first may lead to
    // a state the other one reads. `#listen` stands for the player unless the test installs the production Player.
    const { Loading } = await import(`../../public/components/loading/loading.js?page=${pages}`);
    page.messages = Loading.MESSAGES;
    page.#listen(player);
    if (player) await import(`../../public/components/player/player.js?page=${pages}`);
    await readers?.();
    await import(`../../public/components/chapters/chapters.js?page=${pages}`);
    await import(`../../public/components/torrent-tv/torrent-tv.js?page=${pages}`);
    if (!player) page.#dispatch(PLAYER_EVENTS.READY, { videoElement: page.video });
    await page.pass(STEP_MS);
    return page;
  }

  #install(t, search) {
    const saved = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    const { network } = this;
    const location = new URL(`https://player.invalid/${search}`);
    const storage = new Map();
    this.addresses = [location.href];
    const writes = (put) => (_state, _title, url) => {
      if (url) location.href = new URL(url, location.href).href;
      put(this.addresses);
    };
    const pushState = writes((addresses) => { addresses.push(location.href); this.#left = []; });
    const replaceState = writes((addresses) => { addresses.splice(-1, 1, location.href); });
    /* test-double: {"collaborator":"document and browser node creation","reason":"unavailable-dependency","evidence":"Node does not supply a DOM. Running the real DOM requires the browser validated separately in the test plan.","preserves":"Production components share an event target and persistent named nodes when the real Player is installed. Chapter and text-track fixtures still own their respective elements."} */
    const document = Object.assign(new EventTarget(), {
      readyState: "complete", visibilityState: "visible", hidden: false, title: "", pictureInPictureElement: null, fullscreenElement: null,
      documentElement: new FakeElement(), body: new FakeElement(), head: new FakeElement(), cookie: "",
      querySelector: (selector) => {
        if (selector === "#player__video") return this.video;
        if (selector === "#chapters") return this.#panel;
        if (!this.#hasPlayer) return new FakeElement();
        if (selector === "#player__controller") return this.#controller;
        if (!this.#nodes.has(selector)) this.#nodes.set(selector, new FakeElement());
        return this.#nodes.get(selector);
      },
      querySelectorAll: () => [],
      getElementById: () => this.#controller,
      createElement: (name) => {
        if (name === "track") return new FakeTrackElement();
        if (this.#hasPlayer && ["div", "media-chrome-menu-item", "span"].includes(name)) return new FakeElement();
        return ["audio", "video"].includes(name) ? new FakeElement() : new PanelElement(name);
      },
      createElementNS: (_namespace, name) => new PanelElement(name),
      contains: () => true
    });
    const window = Object.assign(new EventTarget(), {
      setTimeout: (...args) => setTimeout(...args), clearTimeout: (id) => { clearTimeout(id); },
      setInterval: (...args) => setInterval(...args), clearInterval: (id) => { clearInterval(id); },
      devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720, getComputedStyle: () => ({ display: "block", visibility: "visible" })
    });
    const localStorage = {
      getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); }, removeItem: (key) => { storage.delete(key); }
    };
    const values = {
      document, window, location, localStorage,
      /* test-double: {"collaborator":"CustomElementRegistry.whenDefined","reason":"unavailable-dependency","evidence":"Node has no CustomElementRegistry and the test's media-controller receiver is ready as soon as the fixture installs it.","preserves":"The Player waits for a microtask before assigning its fullscreen element."} */
      ...(this.#hasPlayer ? { customElements: { whenDefined: () => Promise.resolve() } } : {}),
      history: { state: null, pushState, replaceState },
      HTMLVideoElement: PageVideo, HTMLMediaElement: PageVideo, Hls: hlsClass(this),
      /* test-double: {"collaborator":"browser WebRTC, WebSocket signalling and proxy selection fetch","reason":"unsafe-external","evidence":"A real proxy can register a torrent on receipt of POST /api/sources. The project forbids this operation on the Mac. The in-memory Network and ProxyProcess have no actual peer or server connection.","preserves":"Production signalling, proxy transport and source registration process their normal events, messages and abort signals, including real response byte decoding."} */
      RTCPeerConnection: network.RTCPeerConnection, WebSocket: network.WebSocket,
      fetch: (url, options) => untilAborted(this.#serverAnswer(String(url), options), options?.signal),
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      VTTCue: class { constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); } }
    };
    Object.assign(window, { localStorage, location, document });
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 11, 25) });
    const openedAt = Date.now();
    t.mock.method(performance, "now", () => 1_000 + Date.now() - openedAt);
    for (const level of ["debug", "log", "info", "warn", "error"]) {
      t.mock.method(console, level, (...values) => { this.lines.push(values.map(String).join(" ")); });
    }
    t.after(async () => {
      this.network.process = null;
      window.dispatchEvent(new Event("pagehide"));
      this.network.lose();
      await settled();
      // The reporter is one for the module; its timer belongs to the clock of this test.
      stopNetReporter();
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    });
  }

  /** Holds the answers to which proxies can serve a file, until what this returns is called. */
  holdCanServe() {
    let release;
    this.#canServeHeld = new Promise((resolve) => { release = resolve; });
    return async () => {
      release();
      await settled();
    };
  }

  async #serverAnswer(url, options) {
    if (this.pool !== null && url.includes("/api/proxy-clients/")) return this.#poolAnswer(url, JSON.parse(options.body));
    if (url.includes("/api/proxy-clients/choose")) {
      const until = Date.now() + CHOICE_HELD_MS;
      while (this.network.process === null) {
        if (Date.now() >= until) return new Response("", { status: 504 });
        await new Promise((resolve) => { setTimeout(resolve, STEP_MS); });
      }
      return Response.json({ chosen: { id: PROXY_ID, baseUrl: "http://192.0.2.1:8080" } });
    }
    if (url.includes("/api/proxy-clients/can-serve")) return Response.json({ clients: [{ id: PROXY_ID }] });
    return Response.json({});
  }

  /** As the server of a pool: it chooses none that was tried or is outside `onlyIds`, and the one chosen is on the network. */
  async #poolAnswer(url, body) {
    const { tried = [], onlyIds = null, exclude } = body;
    if (url.includes("/can-serve")) {
      this.canServeAsked.push(body);
      await this.#canServeHeld;
      return Response.json({ clients: this.pool.filter(({ id }) => id !== exclude).map(({ id }) => ({ id })) });
    }
    const process = this.pool.find(({ id }) => !this.gone.has(id) && !tried.some((one) => one.id === id) && (onlyIds === null || onlyIds.includes(id)));
    if (process === undefined) return Response.json({ chosen: null });
    this.network.process = process;
    return Response.json({ chosen: { id: process.id, baseUrl: "http://192.0.2.1:8080", sameNetwork: process.sameNetwork } });
  }

  #listen(player) {
    const { video } = this;
    document.addEventListener(PLAYER_EVENTS.FRAME_ENDPOINT, ({ detail }) => { this.#frameEndpoint = detail; });
    // The notice over the picture stands from the frame that is missing to the one that is there; the step says what is waited for.
    document.addEventListener(APP_EVENTS.SIGNAL, ({ detail }) => {
      if (detail.event === APP_EVENT.FRAME_BLOCKED) this.shown.push({ kind: "notice", active: true, text: "" });
      if (detail.event === APP_EVENT.FRAME_AVAILABLE) this.shown.push({ kind: "notice", active: false, text: "" });
    });
    document.addEventListener(WAITING_EVENTS.STEP, ({ detail }) => {
      if (this.notice !== null && this.notice !== detail.value) this.shown.push({ kind: "notice", active: true, text: detail.value });
    });
    document.addEventListener(LOADING_EVENTS.SHOW, ({ detail }) => { this.shown.push({ kind: "overlay", text: detail?.status }); });
    document.addEventListener(LOADING_EVENTS.PLAYBACK_FAILED, ({ detail }) => { this.shown.push({ kind: "failure", ...detail }); });
    document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, ({ detail }) => { this.menu = detail.items; });
    document.addEventListener(ERROR_EVENTS.SHOW, ({ detail }) => { this.shown.push({ kind: "error screen", ...detail }); });
    onFact("state", (state) => {
      this.states.push(state);
      if (this.notice !== null && state !== "STALLED" && state !== "SWITCHING") this.shown.push({ kind: "notice", active: false, text: "" });
      if (player) return;
      if (state === "ADVANCING") void video.play();
      else if (state !== "STALLED") pauseWithoutIntent(video);
    });
    if (player) return;
    // The part of the player component that draws the chapters.
    const timeline = new ChapterTimeline(video, this.#range, new FakeElement());
    video.addEventListener("loadedmetadata", () => { timeline.setDuration(video.duration); });
    document.addEventListener(MEDIA_INFO_EVENTS.CHAPTERS, ({ detail }) => {
      this.chapterSnapshots.push(detail);
      timeline.setSnapshot(detail);
      this.timelines.push(this.timeline);
    });
    // The part of the player component that takes a chapter's seek to the control.
    document.addEventListener(PLAYER_EVENTS.REQUEST_SEEK, ({ detail }) => { void this.seek(detail.positionSeconds); });
  }

  #dispatch(name, detail) { document.dispatchEvent(new CustomEvent(name, { detail })); }

  get proxy() { return this.network.process; }
  /** The chapters on the timeline now, and what the chapter panel says: titles, or its message. */
  get timeline() { return this.#range.mediaChaptersCues.map(({ text }) => text); }
  get panel() { return panelTexts(this.#panel); }
  get state() { return this.states.at(-1); }
  /** The viewer clicks the chapter of this title in the panel. False when the panel has none. */
  async clickChapter(title) {
    const isThere = clickChapter(this.#panel, title);
    await settled();
    return isThere;
  }
  /** What the subtitle track at this place holds: each line as `[start, end, text]`, in the order of the film. */
  subtitles(at = 0) {
    return this.video.textTracks[at].cues.map(({ startTime, endTime, text }) => [startTime, endTime, text])
      .sort(([a, , one], [b, , other]) => a - b || one.localeCompare(other));
  }
  /** Whether the error screen with Retry is what the viewer sees: nothing has covered it since. */
  get isRetryOffered() {
    const last = this.shown.findLast(({ kind }) => kind === "error screen" || kind === "overlay");
    return last?.kind === "error screen" && last.canRetry === true;
  }
  /** The error screens, as their texts. */
  get errors() { return this.shown.filter(({ kind }) => kind === "error screen").map(({ description }) => description); }
  /** The notice on screen now, or null. */
  get notice() {
    const last = this.shown.findLast(({ kind }) => kind === "notice");
    return last?.active ? last.text : null;
  }
  linesOf(pattern) { return this.lines.filter((line) => pattern.test(line)); }

  /** Moves the clock, in steps in which every message arrives. */
  async pass(ms) {
    await settled();
    for (let left = ms; left > 0; left -= STEP_MS) {
      const step = Math.min(STEP_MS, left);
      this.#t.mock.timers.tick(step);
      this.video.loadTracks();
      this.video.pass(step);
      await settled(8);
    }
    await settled();
  }

  /** Moves the clock until something is so, and fails with what was waited for. */
  async until(isSo, what, withinMs = 30_000) {
    for (let waited = 0; waited <= withinMs; waited += STEP_MS) {
      if (isSo()) return;
      await this.pass(STEP_MS);
    }
    assert.fail(`expected within ${withinMs / 1000} s: ${what}`);
  }

  /** The viewer opens the film. */
  async open({ fileIndex = 2, currentTime = 0, magnetUri = MAGNET } = {}) {
    this.#dispatch(TORRENT_EVENTS.MAGNET_READY, { magnetUri, currentTime, fileIndex, startedAt: performance.now() });
    await settled();
  }

  /** Opens already-parsed torrent details. The fake network answers every request. */
  async openParsed({ infoHash, currentTime = 0, files }) {
    this.#dispatch(TORRENT_EVENTS.FILE_DETAILS_READY, {
      file: new File(["torrent"], "film.torrent"), torrentBytes: new TextEncoder().encode(infoHash), fileIndex: files[0].index,
      currentTime, meta: { name: "Film", infoHash, files, webSeeds: [], isMultiFile: files.length > 1 }
    });
    await settled();
  }

  /** The viewer opens the first of these files, whose torrent names an address to play them from, without the proxy. */
  async openFromAddress({ currentTime = 0, fileIndexes = [2], address = "https://seed.invalid/film.mp4" } = {}) {
    this.#dispatch(TORRENT_EVENTS.FILE_DETAILS_READY, {
      file: new File(["torrent"], "film.torrent"), torrentBytes: new Uint8Array(8), fileIndex: fileIndexes[0], currentTime,
      meta: { name: "Film", infoHash: "a".repeat(40), isMultiFile: fileIndexes.length > 1, webSeeds: [address],
        files: fileIndexes.map((index) => ({ index, name: `Film${index}.mp4`, relativePath: `Film${index}.mp4`, length: 1e9, isVideo: true })) }
    });
    await settled();
  }

  async play(options) {
    await this.open(options);
    await this.until(() => this.state === "ADVANCING" && !this.video.paused && this.video.readyState >= 2, "the film plays");
    await this.pass(500);
  }

  /** The player component sees the picture move, which ends the page's wait for the first frame. */
  async seesPictureMove() {
    /* test-double: {"collaborator":"hls.js MediaSource buffers and decoded frame samples","reason":"unavailable-dependency","evidence":"Node has no browser MediaSource or decoded video and audio counters. The test plan checks real advancing frames separately in Chrome Canary.","preserves":"The production observation receives buffered ranges and increasing frame and audio samples from the same advancing video clock and seek identity."} */
    this.players.at(-1).bufferController = { sourceBuffers: [["audiovideo", this.video]] };
    for (let frame = 1; this.#frameEndpoint.state !== "observed"; frame += 1) {
      assert.ok(frame <= 4, "the page takes no frame for the first one");
      const { id, revision } = this.#frameEndpoint.action;
      this.#dispatch(PLAYER_EVENTS.FRAME_SAMPLE, { scope: { id, revision }, at: performance.now(), mediaTime: this.video.currentTime,
        presentedFrames: frame, paused: false, seeking: false, audioDecodedBytes: 100 * frame });
      await this.pass(STEP_MS);
    }
  }

  /** The viewer moves the playhead: the control asks, then sets the element, as media-chrome does. */
  async seek(seconds) {
    const request = new CustomEvent("mediaseekrequest", { detail: seconds });
    request.composedPath = () => [this.#controller, document];
    document.dispatchEvent(request);
    this.video.currentTime = seconds;
    await settled();
  }

  /** The viewer moves the playhead with the browser's own control, which sets the element and asks nobody. */
  async seekByBrowser(seconds) {
    this.video.currentTime = seconds;
    await settled();
  }

  async pauseByViewer() {
    noteViewerStopped(this.video, true);
    signalApp(APP_EVENT.PAUSED_BY_VIEWER, { viewerWantsPlayback: false });
    await settled();
  }
  async resumeByViewer() {
    noteViewerStopped(this.video, false);
    signalApp(APP_EVENT.RESUMED, { viewerWantsPlayback: true });
    await settled();
  }
  /** The player stops with an error nothing here can mend. */
  async failPlayer() {
    this.players.at(-1).fail("fragLoadError");
    await settled();
  }

  /** The element fails to decode what it holds, which the page answers with a new media source at the same place. */
  async failMedia() {
    this.video.error = { code: 3, message: "fake decode error" };
    this.video.dispatchEvent(new Event("error"));
    this.video.error = null;
    await settled();
  }

  async retry() {
    this.#dispatch(APP_EVENTS.RETRY_PLAYBACK);
    await settled();
  }
  async leave() {
    this.#dispatch(APP_EVENTS.RESET_TO_PICKER);
    await settled();
  }
  clickClose() { document.querySelector("#player__close").dispatchEvent(new Event("click")); }
  /** The browser's Back; over more than one entry at once, as by its menu, the page is told of the last one only. */
  async back(entries = 1) {
    for (let entry = 0; entry < entries; entry += 1) this.#left.push(this.addresses.pop());
    location.href = this.addresses.at(-1);
    window.dispatchEvent(new Event("popstate"));
    await settled();
  }
  /** The browser's Forward. */
  async forward() {
    location.href = this.#left.at(-1);
    this.addresses.push(this.#left.pop());
    window.dispatchEvent(new Event("popstate"));
    await settled();
  }
  async selectFile(fileIndex) {
    this.#dispatch(PLAYER_EVENTS.SELECT_MEDIA_FILE, { fileIndex });
    await settled();
  }
  async selectAudioTrack(trackIndex) {
    this.#dispatch(PLAYER_EVENTS.SELECT_AUDIO_TRACK, { trackIndex });
    await settled();
  }
  async end() {
    window.dispatchEvent(new Event("pagehide"));
    await settled();
  }

  /** The connections end and another process, or none, is there from now on. */
  async lose(process = null) {
    this.network.process = process;
    this.network.lose();
    await settled();
  }
}
