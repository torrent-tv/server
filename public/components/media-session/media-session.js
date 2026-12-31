import { APP_EVENTS, PLAYER_EVENTS } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";
import { episodeLabel, systemArtwork, workFor, workIdentityFor, workLine } from "../../domain/media-info.js";

/**
 * MediaSession integration.
 *
 * Bridges the OS-level media controls (lock screen, notification shade,
 * hardware/headset keys, Picture-in-Picture) to the app's event-driven model:
 * - metadata reflects the currently active video file;
 * - play / pause use the same explicit requests as the page controls;
 * - seek acts on the shared `<video>` element;
 * - previous / next track dispatch `PLAYER:SELECT_MEDIA_FILE` for the adjacent
 *   video file (mirroring the playlist), and are disabled at the list edges;
 * - stop dispatches `APP:RESET_TO_PICKER` (closing the player) — the action the
 *   native in-page controls cannot offer.
 *
 * No-op on browsers without the MediaSession API.
 */
export class MediaSessionBridge {
  static SEEK_OFFSET_SECONDS = 10;
  static APP_NAME = "Torrent TV";

  /** @type {HTMLVideoElement | null} */
  #video = null;
  #facts = pageFacts();
  /**
   * The poster chosen for the file being played. `systemArtwork` picks one of
   * several equally suitable posters at random, so it is asked once per file
   * and work: a later answer from the metadata service does not swap it.
   */
  #artwork = null;
  /** The file and the work the poster was chosen for. */
  #artworkKey = "";

  constructor() {
    if (typeof navigator !== "object" || !("mediaSession" in navigator)) {
      return;
    }
    this.#setupEventHandlers();
    this.#registerStaticActionHandlers();
    // Ask the player to (re)announce its <video> element in case it was created
    // before this component subscribed to PLAYER:READY.
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.REQUEST_READY));
  }

  #setupEventHandlers() {
    document.addEventListener(PLAYER_EVENTS.READY, this.#onPlayerReady);
    this.#facts.listen(["files", "activeFile"], () => this.#updateTrackHandlers());
    this.#facts.listen(["files", "activeFile", "mediaInfo"], () => this.#updateMetadata());
    document.addEventListener(APP_EVENTS.RESET_TO_PICKER, this.#onReset);
  }

  /** @returns {Array<{ index?: number, name?: string, relativePath?: string }>} */
  get #videoFiles() {
    return this.#facts.get("files").video;
  }

  get #currentFileIndex() {
    return this.#facts.get("activeFile");
  }

  /** @param {Event} event */
  #onPlayerReady = (event) => {
    const videoElement = event instanceof CustomEvent ? event.detail?.videoElement : null;
    if (!(videoElement instanceof HTMLVideoElement) || videoElement === this.#video) {
      return;
    }
    this.#video = videoElement;
    this.#video.addEventListener("play", this.#syncPlaybackState);
    this.#video.addEventListener("pause", this.#syncPlaybackState);
    this.#video.addEventListener("durationchange", this.#syncPositionState);
    this.#video.addEventListener("timeupdate", this.#syncPositionState);
    this.#video.addEventListener("ratechange", this.#syncPositionState);
  };

  #onReset = () => {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = "none";
  };

  /**
   * Register the action handlers that do not depend on playlist position.
   * Track navigation handlers are (un)set dynamically in #updateTrackHandlers.
   */
  #registerStaticActionHandlers() {
    this.#setActionHandler("play", () => {
      this.#requestPlayback("mediaplayrequest");
    });
    this.#setActionHandler("pause", () => {
      this.#requestPlayback("mediapauserequest");
    });
    this.#setActionHandler("seekbackward", (details) => {
      this.#seekBy(-(details?.seekOffset || MediaSessionBridge.SEEK_OFFSET_SECONDS));
    });
    this.#setActionHandler("seekforward", (details) => {
      this.#seekBy(details?.seekOffset || MediaSessionBridge.SEEK_OFFSET_SECONDS);
    });
    this.#setActionHandler("seekto", (details) => {
      if (this.#video && typeof details?.seekTime === "number") {
        this.#video.currentTime = details.seekTime;
      }
    });
    this.#setActionHandler("stop", () => {
      document.dispatchEvent(new CustomEvent(APP_EVENTS.RESET_TO_PICKER));
    });
  }

  /**
   * The request names its origin: from the player's side it is otherwise
   * indistinguishable from a click on the page's own controls.
   */
  #requestPlayback(type) {
    this.#video?.dispatchEvent(new CustomEvent(type, {
      bubbles: true, composed: true, cancelable: true,
      detail: { source: "media-session" }
    }));
  }

  /**
   * @param {MediaSessionAction} action
   * @param {MediaSessionActionHandler | null} handler
   */
  #setActionHandler(action, handler) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // silent-ok: the browser refusing an action it does not implement is the
      // ANSWER to whether it implements it. Playback is unaffected; only the
      // system's own media controls offer one button fewer.
    }
  }

  /** @param {number} deltaSeconds */
  #seekBy(deltaSeconds) {
    if (!this.#video || !Number.isFinite(this.#video.duration)) {
      return;
    }
    const target = this.#video.currentTime + deltaSeconds;
    this.#video.currentTime = Math.max(0, Math.min(this.#video.duration, target));
  }

  /**
   * A list whose file does not play: none has yet, or a failure ended it. What
   * the controls show and offer then stays as it was, so after a failure the
   * file that played last keeps its name and its neighbours a press away.
   */
  get #isNothingPlaying() {
    return this.#currentFileIndex < 0 && this.#videoFiles.length > 0;
  }

  #updateTrackHandlers() {
    if (this.#isNothingPlaying) return;
    const videoFiles = this.#videoFiles;
    const position = this.#positionIn(videoFiles);
    const neighbour = (offset) => (position < 0 ? undefined : videoFiles[position + offset]);
    this.#setActionHandler("previoustrack", this.#selectionOf(neighbour(-1)));
    this.#setActionHandler("nexttrack", this.#selectionOf(neighbour(1)));
  }

  /**
   * @param {{ index?: number } | undefined} file
   * @returns {(() => void) | null} Asks for the file, or `null` when there is none to ask for.
   */
  #selectionOf(file) {
    const fileIndex = Number(file?.index);
    if (!Number.isInteger(fileIndex)) return null;
    return () => {
      document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SELECT_MEDIA_FILE, { detail: { fileIndex } }));
    };
  }

  /** @returns {number} Position of the active file among these, or -1. */
  #positionIn(videoFiles) {
    const activeFile = this.#currentFileIndex;
    return videoFiles.findIndex((file) => Number(file?.index) === activeFile);
  }

  #updateMetadata() {
    if (this.#isNothingPlaying) return;
    const media = this.#facts.get("mediaInfo");
    const activeFile = this.#currentFileIndex;
    const videoFiles = this.#videoFiles;
    const file = videoFiles[this.#positionIn(videoFiles)];
    const fileName =
      (typeof file?.relativePath === "string" && file.relativePath.length > 0 && file.relativePath) ||
      (typeof file?.name === "string" && file.name.length > 0 && file.name) ||
      MediaSessionBridge.APP_NAME;
    // The episode's name when it was matched, the work's when only that is
    // known, the file's own name otherwise.
    const work = workFor(media, activeFile);
    const match = media?.episodes?.[String(activeFile)] ?? null;
    const title = match ? episodeLabel(match, { withSeason: match.season }) : (workLine(work) ?? fileName);
    const artworkKey = media === null ? "" : `${activeFile} ${workIdentityFor(media, activeFile)}`;
    if (artworkKey !== this.#artworkKey) this.#artwork = null;
    this.#artworkKey = artworkKey;
    if (!this.#artwork?.length) this.#artwork = systemArtwork(media, activeFile);
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist: match ? (workLine(work) ?? MediaSessionBridge.APP_NAME) : MediaSessionBridge.APP_NAME,
        artwork: this.#artwork.map(({ src, sizes, type }) => ({ src, sizes, type: type ?? (src.endsWith(".png") ? "image/png" : "image/jpeg") }))
      });
    } catch {
      // silent-ok: as above — the title shown by the operating system's media
      // controls is decoration over playback that continues either way.
    }
  }

  #syncPlaybackState = () => {
    if (!this.#video) {
      return;
    }
    navigator.mediaSession.playbackState = this.#video.paused ? "paused" : "playing";
  };

  #syncPositionState = () => {
    if (!this.#video || typeof navigator.mediaSession.setPositionState !== "function") {
      return;
    }
    const duration = this.#video.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      return;
    }
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(Math.max(0, this.#video.currentTime), duration),
        playbackRate: this.#video.playbackRate || 1
      });
    } catch {
      // silent-ok: the position is rejected exactly when it is momentarily
      // inconsistent — past the duration mid-seek — and the next update, a
      // moment later, carries a valid one.
    }
  };
}

function bootstrapMediaSession() {
  new MediaSessionBridge();
}

if (document.readyState !== "loading") {
  bootstrapMediaSession();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapMediaSession, { once: true });
}
