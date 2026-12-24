import { appendCues, parseVttCues, removeCues } from "../../domain/vtt-cues.js";
import { ProviderSubtitles } from "./ProviderSubtitles.js";
import { providerSubtitleLabel } from "../../domain/provider-subtitles.js";
import { subtitleMenuItems, subtitleToggleKey } from "../../domain/subtitle-menu.js";
import { readCoverage, describeCoverage } from "../../domain/subtitle-coverage.js";
import { buildSubtitleLabel } from "../../domain/subtitle-utils.js";
import { trackIdentity } from "../../domain/track-memory.js";
import {
  embeddedStartTrackIndex,
  embeddedSubtitleIdentity,
  offeredSubtitleTracks,
  subtitleStartChoice
} from "../../domain/subtitle-start.js";
import {
  trackLanguageTag,
  trackLanguageCode,
  languageName,
  subtitleLanguageInfo
} from "../../domain/track-language.js";

import { MEDIA_INFO_EVENTS, PLAYER_EVENTS } from "../../shared/events.js";

const SUBTITLE_POLL_INTERVAL_MS = 5_000;
const TRACK_READY_STATE_LOADED = 2;
const TRACK_READY_STATE_ERROR = 3;
const TRACK_ARM_TIMEOUT_MS = 5_000;

/**
 * Where a file beside the picture lies, for a log line.
 *
 * The proxy states the folders relative to the torrent root and the file's own
 * name; a path is those joined, and there is no second place that joins them.
 *
 * @param {{ folders?: string[], name?: string }} sidecar
 * @returns {string}
 */
function subtitlePath(sidecar) {
  const folders = Array.isArray(sidecar?.folders) ? sidecar.folders : [];
  const name = typeof sidecar?.name === "string" ? sidecar.name : "";
  return [...folders, name].filter((part) => part.length > 0).join("/");
}

function isAbortError(error) {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

/** Owns subtitle tracks, fetched files, cue delivery, and the viewer's choice. */
export class SubtitlePlayback {
  #getVideoElement;
  #getTransport;
  #getFiles;
  #registerSourceOnProxy;
  #getAbortSignal;
  #getConsumerId;
  #logEvent;
  /**
   * Called when a wait for the current choice may be over: the choice is now off
   * or a file, or its report, whatever the choice, settled: accepted or refused.
   */
  #subtitleWaitMayEnd;
  #subtitleFiles = [];
  #planTracks = { subtitles: [], sidecarSubtitles: [] };
  /**
   * Every track the subtitle menu offers, by the key its item carries — for
   * the life of the track, whatever its label becomes. A provider's offer keeps
   * its key while its track is replaced (`#loadProvider`). `planIndex` is the
   * index among the plan's subtitle tracks, null for a subtitle FILE or an offer.
   *
   * @type {Map<string, { textTrack: TextTrack, planIndex: number | null }>}
   */
  #menuEntries = new Map();
  /**
   * The key of the track the viewer chose last in this file, in the menu or in
   * the browser's own controls. Turning subtitles off keeps it.
   *
   * @type {string | null}
   */
  #lastChosenKey = null;
  /**
   * The key of the track this file opened with, null while none has been shown.
   * Kept because the rule cannot name it again once the viewer has turned it
   * off: off is then the choice the rule starts from.
   *
   * @type {string | null}
   */
  #openedWithKey = null;
  /**
   * What the viewer has chosen in THIS file: the track itself, null for off,
   * undefined while nothing has been chosen here. The language and title of
   * `#rememberedSubtitle` cannot stand for it: two tracks may share them, and a
   * track may have no language.
   *
   * @type {TextTrack | null | undefined}
   */
  #chosenHere = undefined;
  /**
   * The cues each track holds, by the found-order number the proxy gave them,
   * so a cue it takes back can be removed while the track is disabled.
   *
   * @type {Map<TextTrack, Map<string, VTTCue>>}
   */
  #cuesById = new Map();
  /** @type {string[]} Blob URLs created for active subtitle tracks; revoked on cleanup. */
  #subtitleBlobUrls = [];
  /**
   * The `TextTrack` each embedded subtitle track owns, by its index in the
   * source. A `<track>` element created here has no `src`, so it cannot be
   * found again by URL, and the element order is not the source's track order
   * once external subtitle files are attached alongside.
   *
   * @type {Map<number, TextTrack>}
   */
  #embeddedTextTracks = new Map();
  /**
   * The `<track>` ELEMENT each embedded subtitle track owns, by the same index.
   * Kept beside the `TextTrack` above because a label can only be changed on the
   * element — `TextTrack.label` is read-only — and the label does change: a
   * track whose language nothing states is labelled Unknown until enough of it
   * has downloaded for the reading to mean anything (`#refineSubtitleLabel`).
   *
   * @type {Map<number, HTMLTrackElement>}
   */
  #embeddedTrackElements = new Map();
  /**
   * The tracks whose language the CONTAINER states. Their labels are never
   * moved by anything read off the text: what the file says about itself was
   * written by the person who made it, and a reading of the cues is a guess.
   *
   * @type {Set<number>}
   */
  #namedSubtitleTracks = new Set();
  /**
   * Which set of subtitle tracks is the current one. Incremented whenever the
   * tracks are cleared — a new file, a new torrent — so that a seed fetch
   * still in flight from the previous set can tell that everything it holds is
   * stale and leave the shared state alone.
   *
   * The `<video>` element survives a file switch, and so do its listeners and
   * any pending timer; without this a seed for the previous episode wrote its
   * read position over the current one's, under the same track index.
   *
   * @type {number}
   */
  #subtitleEpoch = 0;
  #subtitleCancellation = new AbortController();
  /**
   * What the text-track listener needs to follow a track the viewer turns on:
   * the transport, the source and the file being watched RIGHT NOW.
   *
   * Held as a field rather than captured by the listener, because the listener
   * outlives any one file — it belongs to the `<video>` element — and a
   * captured `fileIndex` would have it asking for the previous episode's
   * subtitles.
   *
   * @type {{ transport: object, sourceKey: string, fileIndex: number } | null}
   */
  #subtitleContext = null;
  #subtitleSelectionPending = Promise.resolve();
  /**
   * The same for subtitles, with one more state: `{ off: true }`, the viewer
   * having turned them off. Off has to be remembered as a choice of its own,
   * or the next episode's container default would put subtitles back on
   * somebody who has just said they do not want them.
   *
   * @type {{ code: string, releaser: string | null } | { off: true } | null}
   */
  #rememberedSubtitle = null;
  /**
   * What each text track IS, kept beside the track itself because the change
   * event names the tracks and nothing else. Weak, so a track element removed
   * with its episode takes its entry with it.
   *
   * @type {WeakMap<TextTrack, { code: string, releaser: string | null } | null>}
   */
  #subtitleIdentities = new WeakMap();
  /**
   * Which track this component last put at `showing`, so that a change to
   * anything else is known to be the VIEWER's and not the echo of our own
   * write. `null` means we last left every track off.
   *
   * @type {TextTrack | null}
   */
  #subtitleShowingWeApplied = null;
  /** @type {boolean} Whether the text-track `change` listener is registered. */
  #subtitleModesWatched = false;
  /**
   * How far each embedded track has been read, in the proxy's found-order
   * count, by the track's index in the source. Sent back as `?since=` when the
   * page has to ask again — after a reconnect, which loses the subscription the
   * pushes ride on — so the answer carries only what this page does not have.
   *
   * @type {Map<number, number>}
   */
  #subtitleCursors = new Map();
  /**
   * When each track RAN OUT — the moment it was first seen holding nothing at
   * or after the position being played. That is the wait the viewer feels, and
   * it is not the same as how long the track has been switched on: a track
   * turned on twenty minutes ago and starved two seconds ago has waited two
   * seconds.
   *
   * @type {Map<TextTrack, number>}
   */
  #subtitleStarvedAt = new Map();
  /**
   * The cues each track already holds, by what they are — see `appendCues`.
   * `track.cues` cannot serve: it reads null while the mode is `disabled`,
   * which is most of the time for most tracks.
   *
   * @type {Map<TextTrack, Set<string>>}
   */
  #subtitleCueKeys = new Map();
  /** @type {boolean} Whether a re-subscription is already in flight. */
  #subtitleResubscribing = false;
  /**
   * The plan indices whose track element has finished its own load and can be
   * given cues without losing them — see `#armThenFeed`.
   *
   * @type {Set<number>}
   */
  #subtitleArmed = new Set();
  /**
   * Cues pushed for a track that is still being armed, by plan index. A push
   * carries what the proxy has just READ and never repeats it, so dropping one
   * would lose those lines for the session.
   *
   * @type {Map<number, object[][]>}
   */
  #pendingCues = new Map();
  /**
   * The last coverage signature printed for each track, so a reading that says
   * nothing new is not printed again.
   *
   * @type {Map<TextTrack, string>}
   */
  #subtitleReported = new Map();
  /**
   * The once-a-second coverage reading, running only while a showing track has
   * no cue for the position being played.
   *
   * @type {ReturnType<typeof setInterval> | null}
   */
  #subtitleCoverageTimer = null;
  /**
   * Where the report of the current choice stands while it is an EMBEDDED
   * track: the one this file opens with, then whatever the viewer chooses.
   * `none` for a subtitle file and for subtitles turned off. `settledAt` is
   * when the report settled, whatever the choice; absent until then. Neither the start
   * nor a seek is released on a forecast that could not have weighed the
   * choice (`subtitleStartHold`, torrent-tv/meta#8, torrent-tv/meta#261).
   *
   * @type {{ state: "none" | "reporting" | "reported" | "refused", epoch?: number,
   *   fileIndex?: number, trackIndex?: number, reportedAt?: number, settledAt?: number }}
   */
  #start = { state: "none" };
  /**
   * The choice last reported to the proxy, in the words it was told, with the
   * subtitle context it was told for; null before the first. `refused` once
   * the proxy did not take it.
   *
   * @type {{ context: object, fileIndex: number, trackIndex: number | null, off: boolean, refused: boolean } | null}
   */
  #lastReport = null;
  /**
   * The last reconnect's restatement (`restateChoice`), null once another file
   * is opened. `fileNamed` settles with the proxy's answer to the file, and
   * rejects when it was not taken; null once it is answered.
   *
   * @type {{ fileNamed: Promise<void> | null } | null}
   */
  #restatement = null;
  #providers;
  #providerEntries = new Map();
  #providerStatuses = [];
  #providerAbort = null;
  #providerSelection = 0;
  #providerLoadingKey = null;
  constructor({ getVideoElement, getTransport, getFiles, registerSourceOnProxy, getAbortSignal, getConsumerId, logEvent,
    subtitleWaitMayEnd = () => {} }) {
    this.#getVideoElement = getVideoElement;
    this.#getTransport = getTransport;
    this.#getFiles = getFiles;
    this.#registerSourceOnProxy = registerSourceOnProxy;
    this.#getAbortSignal = getAbortSignal;
    this.#getConsumerId = getConsumerId;
    this.#logEvent = logEvent;
    this.#subtitleWaitMayEnd = subtitleWaitMayEnd;
    this.#providers = new ProviderSubtitles((items, statuses) => this.#offerProviders(items, statuses));
  }

  setTorrentSubtitleFiles(files) {
    this.#subtitleFiles = Array.isArray(files) ? files : [];
  }

  setPlan({ subtitleTracks = [], sidecarSubtitles = [] } = {}) {
    this.#planTracks = { subtitles: subtitleTracks, sidecarSubtitles };
  }

  /** Clear the previous source, including its remembered subtitle preference. */
  reset() {
    this.clear();
    this.#rememberedSubtitle = null;
    this.setPlan({});
  }

  /** Remove active tracks and URLs while keeping the same source's preference. */
  clear() {
    this.#providers.clear();
    this.#providerEntries.clear();
    this.#providerStatuses = [];
    this.#subtitleCancellation.abort(new DOMException("Subtitle file changed.", "AbortError"));
    this.#subtitleCancellation = new AbortController();
    for (const url of this.#subtitleBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.#subtitleBlobUrls = [];
    // The tracks are going, so what was read of them goes with them. A seed
    // fetch still in flight belongs to the epoch being left behind: it checks
    // the epoch on its next step and leaves, touching none of the state the
    // next set of tracks is already using. A push arriving late for it is
    // dropped the same way, by `onCues`'s own fileIndex check.
    //
    // The listener on the text tracks is deliberately NOT removed: it belongs
    // to the `<video>` element, which survives a file switch, and it reads the
    // current file from `#subtitleContext` rather than from a closure.
    this.#subtitleEpoch += 1;
    this.#start = { state: "none" };
    // The next file's choice does not wait for what was said of this one.
    this.#restatement = null;
    this.#subtitleSelectionPending = Promise.resolve();
    this.#menuEntries.clear();
    this.#lastChosenKey = null;
    this.#openedWithKey = null;
    this.#chosenHere = undefined;
    // Only now: a load ended while its track is the choice records off, and a
    // file being left is no choice of the viewer.
    this.#endProviderLoad();
    this.#cuesById.clear();
    this.#embeddedTextTracks.clear();
    this.#embeddedTrackElements.clear();
    this.#namedSubtitleTracks.clear();
    // What WE last showed belonged to the file being left. Carrying it into the
    // next one would make the first change event there — where nothing is
    // showing yet — read as the viewer turning subtitles off, and wipe the very
    // choice this is meant to carry. The remembered choice itself is NOT reset:
    // that is the point of it.
    this.#subtitleShowingWeApplied = null;
    this.#subtitleContext = null;
    this.#subtitleCursors.clear();
    this.#subtitleStarvedAt.clear();
    this.#subtitleCueKeys.clear();
    this.#subtitleArmed.clear();
    this.#pendingCues.clear();
    this.#subtitleReported.clear();
    this.#subtitleResubscribing = false;
    this.#stopSubtitleCoverageWatch();
    if (this.#getVideoElement() instanceof HTMLVideoElement) {
      for (const track of Array.from(this.#getVideoElement().querySelectorAll("track"))) {
        track.remove();
      }
    }
    this.#publishMenu();
  }

  /**
   * Turn on the track a menu item names, and every other one off; "" turns
   * them all off.
   *
   * The choice is recorded here, not by the `change` this causes: a track may
   * finish loading before that event, and is shown by the choice already made.
   * A provider's file becomes the choice once it has loaded (`#loadProvider`).
   *
   * @param {string} key
   * @returns {void}
   */
  select(key) {
    if (typeof key === "string" && key.includes(":status:")) { this.#providers.retry(); return; }
    if (key !== "" && !this.#menuEntries.has(key)) return;
    const provider = this.#providerEntries.get(key);
    if (provider && !provider.loaded) {
      this.#endProviderLoad();
      const selection = this.#providerSelection;
      const abort = new AbortController();
      this.#providerAbort = abort;
      this.#providerLoadingKey = key;
      void this.#loadProvider(key, provider, selection, abort);
      return;
    }
    const chosen = typeof key === "string" && this.#menuEntries.has(key) ? key : "";
    this.#recordChoice(chosen ? this.#menuEntries.get(chosen).textTrack : null);
    this.#endProviderLoad();
    for (const [entryKey, entry] of this.#menuEntries) {
      const wanted = entryKey === chosen ? "showing" : "disabled";
      if (entry.textTrack.mode !== wanted) {
        entry.textTrack.mode = wanted;
      }
    }
    this.#logEvent(chosen ? `subtitles: the viewer chose ${chosen}` : "subtitles: the viewer turned them off");
    this.#reportSubtitleSelection(chosen ? this.#menuEntries.get(chosen) : null);
    this.#publishMenu();
    this.#reportSubtitleCoverage("menu choice");
  }

  /**
   * End the load of an offer, if one is going on: its text is not shown when it
   * arrives. A choice that replaces the offer is recorded first, else a track of
   * the offer that is on is recorded as turned off (`#loadProvider`).
   *
   * @returns {void}
   */
  #endProviderLoad() {
    this.#providerSelection += 1;
    this.#providerLoadingKey = null;
    this.#providerAbort?.abort();
  }

  /**
   * The subtitles key: off if anything is showing, otherwise on — the track
   * chosen last in this file, else the one this file opened with or would open
   * with, else the first.
   *
   * @returns {void}
   */
  toggle() {
    const preferredKey = this.#openedWithKey ??
      this.#menuKeyWhere((entry) => this.#subtitleShouldShow(entry.textTrack, entry));
    this.select(subtitleToggleKey({
      entries: this.#menuEntriesNow(),
      lastChosenKey: this.#lastChosenKey,
      preferredKey
    }));
  }

  /**
   * Offer one more track in the menu.
   *
   * @param {string} key
   * @param {TextTrack} textTrack
   * @param {number | null} planIndex
   * @returns {void}
   */
  #addMenuEntry(key, textTrack, planIndex, fileIndex = this.#subtitleContext?.fileIndex, menu = {}) {
    this.#menuEntries.set(key, { textTrack, planIndex, fileIndex, menu });
    this.#publishMenu();
  }

  /**
   * Tell the proxy the current choice, and keep where that report stands
   * (`#start`). The proxy's answer settles it unless the choice or the file
   * has changed since.
   *
   * A choice equal to the last one told is not sent again, unless the proxy
   * refused it or the subtitle context is another one; after a reconnect
   * `restateChoice` sends it again.
   *
   * A downloaded file is no subtitle of the torrent. It is told as `off`, so
   * that the proxy drops the embedded track chosen before it.
   *
   * @param {{ planIndex: number | null, fileIndex?: number } | null} entry
   */
  #reportSubtitleSelection(entry) {
    const context = this.#subtitleContext;
    const trackIndex = entry?.planIndex ?? null;
    const fileIndex = entry?.fileIndex ?? context?.fileIndex;
    // Off, or a downloaded file: its entry has no track and the video's own file index.
    const off = trackIndex === null && fileIndex === context?.fileIndex;
    const last = this.#lastReport;
    if (context && last?.context === context && !last.refused && last.fileIndex === fileIndex &&
        last.trackIndex === trackIndex && last.off === off) return;
    void this.#sendSelection(context, { fileIndex, trackIndex, off });
  }

  /**
   * Send one choice to the proxy, after the reports made before it and after
   * the file named again by a reconnect, if that is still unanswered: the
   * proxy refuses a choice of a viewer or for a file it does not know (409).
   *
   * @param {object | null} context - The subtitle context the choice belongs to.
   * @param {{ fileIndex: number, trackIndex: number | null, off: boolean }} choice
   * @returns {Promise<"recorded" | "refused" | "replaced" | "aborted">} What
   *   became of it; `replaced` when another choice was made before its answer.
   */
  #sendSelection(context, { fileIndex, trackIndex, off }) {
    const epoch = this.#subtitleEpoch;
    const start = trackIndex === null ? { state: "none" } : { state: "reporting", epoch, fileIndex, trackIndex };
    this.#start = start;
    if (!context) {
      this.#settleStart(start, false);
      return Promise.resolve("refused");
    }
    const report = { context, fileIndex, trackIndex, off, refused: false };
    this.#lastReport = report;
    const fileNamed = this.#restatement?.fileNamed;
    const sent = this.#subtitleSelectionPending.then(async () => {
      if (fileNamed) await fileNamed;
      // Only the current choice is told: one replaced while it waited would be
      // recorded for as long as the next one takes.
      if (epoch !== this.#subtitleEpoch || context !== this.#subtitleContext || report !== this.#lastReport) return "replaced";
      const response = await context.transport.fetch("/api/subtitles", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ consumerId: this.#getConsumerId(), sourceKey: context.sourceKey,
          fileIndex, trackIndex, off }),
        signal: this.#subtitleSignal(), timeoutMs: 0
      });
      if (response?.ok === false) throw new Error(`Subtitle selection was refused (${response.status}).`);
      if (epoch === this.#subtitleEpoch) this.#settleStart(start, true);
      return report === this.#lastReport ? "recorded" : "replaced";
    }).catch(error => {
      report.refused = true;
      if (epoch === this.#subtitleEpoch) this.#settleStart(start, false);
      if (isAbortError(error)) return "aborted";
      console.warn("[torrent-tv][subtitles] selection report failed:", error);
      return report === this.#lastReport ? "refused" : "replaced";
    });
    this.#subtitleSelectionPending = sent;
    if (start.state === "none") this.#subtitleWaitMayEnd();
    return sent;
  }

  /**
   * Tell the proxy the choice last told in this file again, once it has
   * answered the file the page named on a new connection.
   *
   * The proxy forgets a viewer's choice with the viewer's last connection, so
   * the choice is sent although it equals the last one told, and that of an
   * embedded track counts as unanswered from here on (torrent-tv/meta#261).
   * Off, as which a downloaded file is told too, is sent as well: the page
   * cannot tell what the proxy holds. On the move to a second connection the
   * viewer was never forgotten, and an off lost with the first one would leave
   * the embedded track chosen, for which later seeks wait.
   *
   * @param {Promise<"restated" | "refused">} fileStated - Rejects only with an abort.
   * @returns {Promise<{ file: "restated" | "refused", choice: "recorded" | "refused" | "replaced" | "none" } | null>}
   *   `none` when no choice was told in this file. Null when a statement was aborted, or another file or a further
   *   reconnect took its place.
   */
  async restateChoice(fileStated) {
    const fileNamed = fileStated.then(file => {
      if (file !== "restated") throw new Error("The proxy did not take the file the choice is for.");
    });
    const restatement = { fileNamed };
    this.#restatement = restatement;
    // A choice made after the file is answered has nothing to wait for.
    const answered = () => { restatement.fileNamed = null; };
    fileNamed.then(answered, answered);
    // What was sent over the connection before this one is not waited for.
    this.#subtitleSelectionPending = Promise.resolve();

    const context = this.#subtitleContext;
    const last = this.#lastReport;
    const sent = context && last?.context === context ? this.#sendSelection(context, last) : null;
    try {
      const file = await fileStated;
      const choice = sent === null ? "none" : await sent;
      return choice === "aborted" || this.#restatement !== restatement ? null : { file, choice };
    } catch (error) {
      if (isAbortError(error)) return null;
      throw error;
    }
  }

  /**
   * Where the report of the current choice stands — read by the start of
   * playback and by a seek's hold, which wait for the report of an embedded
   * track (torrent-tv/meta#8, torrent-tv/meta#261). `settledAt` is when the
   * report settled, accepted or refused, that of a file or of off included.
   *
   * @returns {{ state: "none" | "reporting" | "reported" | "refused", fileIndex?: number,
   *   trackIndex?: number, reportedAt?: number, settledAt?: number }}
   */
  startSelection() {
    return { ...this.#start };
  }

  /** @returns {Array<{ key: string, language: string, provider: string, source: string, team: string | null, forced: boolean, hearingImpaired: boolean, showing: boolean }>} */
  #menuEntriesNow() {
    return [...this.#menuEntries].map(([key, entry]) => ({
      key,
      language: entry.menu?.language ?? entry.textTrack.language ?? "und",
      provider: entry.menu?.provider ?? "",
      source: entry.menu?.source ?? "Subtitles",
      team: entry.menu?.team ?? null,
      forced: entry.menu?.forced === true,
      hearingImpaired: entry.menu?.hearingImpaired === true,
      trackTitle: entry.menu?.trackTitle ?? "",
      release: entry.menu?.release ?? "",
      uploaderName: entry.menu?.uploaderName ?? "",
      uploadDate: entry.menu?.uploadDate ?? "",
      cueCount: Number.isSafeInteger(entry.menu?.cueCount) ? entry.menu.cueCount : null,
      downloads: Number.isSafeInteger(entry.menu?.downloads) ? entry.menu.downloads : null,
      aiTranslated: entry.menu?.aiTranslated === true,
      machineTranslated: entry.menu?.machineTranslated === true,
      showing: entry.textTrack.mode === "showing"
    }));
  }

  /**
   * Tell the player what the menu holds now. Said whenever a track is added
   * or removed, a label changes, or a mode does — the menu is drawn from this
   * and from nothing else.
   *
   * @returns {void}
   */
  #publishMenu() {
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, {
      detail: { items: subtitleMenuItems(this.#menuEntriesNow(), this.#providerStatuses) }
    }));
  }

  /**
   * @param {TextTrack} track
   * @returns {Map<string, VTTCue>}
   */
  #cueIdsOf(track) {
    let ids = this.#cuesById.get(track);
    if (!ids) {
      ids = new Map();
      this.#cuesById.set(track, ids);
    }
    return ids;
  }

  /**
   * Find subtitle files that match `fileIndex`, download each one through the
   * proxy transport, convert to WebVTT, and attach as `<track>` elements on the
   * video element.
   *
   * Fire-and-forget — call with `void … .catch(…)`.  Silently skips individual
   * subtitle files that fail to load; throws only on AbortError.
   *
   * No-op when:
   * - No proxy transport is available (webseed-only playback).
   * - No subtitle files were parsed for this torrent.
   * - No subtitle files match the selected video.
   *
   * @param {number} fileIndex
   * @returns {Promise<void>}
   */
  async loadForVideo(fileIndex) {
    this.clear();
    this.#providers.start(fileIndex);
    const epoch = this.#subtitleEpoch;

    const transport = this.#getTransport();
    if (!transport) {
      return; // webseed-only — no proxy to fetch subtitles from
    }
    if (!(this.#getVideoElement() instanceof HTMLVideoElement)) {
      return;
    }
    // Known from the plan alone, so it is stated BEFORE anything is awaited:
    // the start of playback must not read "nothing to wait for" in the moment
    // between this call and the track's own report.
    const startIndex = embeddedStartTrackIndex({
      tracks: this.#planTracks?.subtitles,
      sidecars: this.#planTracks?.sidecarSubtitles,
      remembered: this.#rememberedSubtitle
    });
    if (startIndex !== null) {
      this.#start = { state: "reporting", epoch, fileIndex, trackIndex: startIndex };
      this.#logEvent(`subtitles: the file opens with embedded track ${startIndex}; the start waits for it`);
    }

    let sourceKey;
    try {
      sourceKey = await this.#registerSourceOnProxy(transport);
    } catch (e) {
      if (epoch === this.#subtitleEpoch) this.#start = { state: "none" };
      console.warn("[torrent-tv][subtitles] could not obtain sourceKey:", e);
      return;
    }

    if (epoch !== this.#subtitleEpoch) return;
    this.#subtitleContext = { transport, sourceKey, fileIndex };
    this.#loadEmbeddedSubtitles(fileIndex, transport, sourceKey);
    await this.#loadExternalSubtitles(fileIndex, transport, sourceKey);
  }

  #offerProviders(items, statuses) {
    const video = this.#getVideoElement();
    if (!(video instanceof HTMLVideoElement)) return;
    for (const entry of this.#providerEntries.values()) {
      // A metadata refinement may start a new query. Keep a selected provider
      // track until the viewer changes it, but remove unselected old offers.
      if (entry.element.track.mode === "showing" || entry.key === this.#providerLoadingKey) continue;
      entry.element.remove();
      this.#menuEntries.delete(entry.key);
      this.#providerEntries.delete(entry.key);
    }
    const epoch = this.#subtitleEpoch;
    for (const item of items) {
      const key = `${epoch}:provider:${item.provider}:${item.id}`;
      if (this.#providerEntries.has(key)) continue;
      const element = this.#createProviderTrack(item, providerSubtitleLabel(item));
      // Not added to the `video` until its text is loaded (`#loadProvider`):
      // while another track is shown, Chrome turns on an added track whose mode
      // has never changed. An offer has no text to load, so its mode cannot go
      // through `hidden` as the other tracks' do: the load would fail (measured
      // 2026-12-24, torrent-tv/meta#261).
      this.#providerEntries.set(key, { key, item, element, loaded: false });
      // Not `#addMenuEntry`: that publishes the menu, and the player rebuilds
      // every item on each publication. One per offer made the work grow with
      // the square of the offers: a rebuild measured 0.7 ms per item, so 112
      // offers one at a time are about four seconds of rebuilding — the page
      // stood still for seven while a film was opening (field 2026-10-07).
      // The menu is published once, below.
      this.#menuEntries.set(key, {
        textTrack: element.track,
        planIndex: null,
        fileIndex: this.#subtitleContext?.fileIndex,
        menu: {
          language: item.language,
          provider: item.provider,
          source: item.provider === "opensubtitles" ? "OpenSubtitles" : item.provider === "jimaku" ? "Jimaku" : item.provider,
          team: null,
          forced: item.forced === true,
          hearingImpaired: item.hearingImpaired === true,
          aiTranslated: item.aiTranslated === true,
          machineTranslated: item.machineTranslated === true,
          release: item.release,
          downloads: Number.isSafeInteger(item.downloads) ? item.downloads : null,
          uploaderName: item.uploaderName,
          uploadDate: item.uploadDate,
          cueCount: null
        }
      });
    }
    this.#providerStatuses = statuses.filter(p => ["unavailable", "partial", "ambiguous", "no-suitable"].includes(p.status)).map(p => ({
      key: `${epoch}:status:${p.provider}:${p.status}`, text: p.status === "no-suitable"
        ? `No suitable subtitles for ${p.languages
          .map(language => subtitleLanguageInfo(language, p.provider).name)
          .join(", ")}`
        : `${p.provider}: ${p.status === "partial" ? "showing partial results" : "search unavailable — retry"}`,
      checked: false, disabled: p.status === "partial" || p.status === "no-suitable"
    }));
    this.#watchSubtitleModes();
    this.#publishMenu();
  }

  /**
   * @param {object} item - The provider's offer.
   * @param {string} label
   * @returns {HTMLTrackElement} A track for it, not in the `video`.
   */
  #createProviderTrack(item, label) {
    const element = document.createElement("track");
    element.kind = "subtitles";
    element.label = label;
    element.srclang = item.language;
    // Provider variants without a confirmed translation identity must not
    // impersonate an embedded track of the same language on the next episode.
    this.#subtitleIdentities.set(element.track, null);
    return element;
  }

  /**
   * Download the text of an offer the viewer chose, load it into a track and
   * choose that track. The track is in the `video` from the load of its text
   * on, and is turned off and taken out again when that load fails or is
   * cancelled.
   *
   * Each attempt has a track of its own, which takes the place of the last one
   * in the offer's menu entry: a `<track>` whose load failed or was stopped, and
   * which was then `disabled`, never loads again in Chrome and raises neither
   * `load` nor `error` (measured 2026-12-24, torrent-tv/meta#261). A stopped
   * attempt may end after the next one of the same offer began, so it changes
   * only its own track.
   *
   * @param {string} key
   * @param {{ item: object, element: HTMLTrackElement, loaded: boolean }} entry
   * @param {number} selection - The choice this load belongs to.
   * @param {AbortController} abort
   * @returns {Promise<void>}
   */
  async #loadProvider(key, entry, selection, abort) {
    const epoch = this.#subtitleEpoch;
    const label = providerSubtitleLabel(entry.item);
    const element = this.#createProviderTrack(entry.item, `${label} (loading)`);
    entry.element = element;
    const menuEntry = this.#menuEntries.get(key);
    menuEntry.textTrack = element.track;
    const takeOut = () => {
      // The viewer may have turned it on in the browser's own controls while its
      // text was loading. Out of the `video` it would stay `showing`, and the
      // menu would keep the offer checked.
      element.track.mode = "disabled";
      element.remove();
      // Recorded here and not from the `change` this raises, which would be
      // taken for a choice of the viewer and end the next load of the offer.
      if (this.#chosenHere === element.track) {
        this.#recordChoice(null);
        this.#reportSubtitleSelection(null);
      }
    };
    this.#publishMenu();
    try {
      const vtt = await this.#providers.load(entry.item, abort.signal);
      if (epoch !== this.#subtitleEpoch || selection !== this.#providerSelection || abort.signal.aborted || this.#providerEntries.get(key) !== entry) return;
      const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
      this.#subtitleBlobUrls.push(url);
      await new Promise((resolve, reject) => {
        const finish = error => {
          clearTimeout(timer);
          element.removeEventListener("load", onLoad);
          element.removeEventListener("error", onError);
          abort.signal.removeEventListener("abort", onAbort);
          if (error) {
            takeOut();
            reject(error);
          } else {
            resolve();
          }
        };
        const onLoad = () => finish();
        const onError = () => finish(new Error("subtitle track could not load"));
        const onAbort = () => finish(new Error("subtitle selection cancelled"));
        const timer = setTimeout(onError, 5000);
        element.addEventListener("load", onLoad, { once: true });
        element.addEventListener("error", onError, { once: true });
        abort.signal.addEventListener("abort", onAbort, { once: true });
        element.src = url;
        this.#getVideoElement().appendChild(element);
        element.track.mode = "hidden";
      });
      if (epoch !== this.#subtitleEpoch || selection !== this.#providerSelection || abort.signal.aborted || this.#providerEntries.get(key) !== entry) {
        takeOut();
        return;
      }
      entry.loaded = true;
      menuEntry.menu.cueCount = parseVttCues(vtt).length;
      this.#providerLoadingKey = null;
      element.label = label;
      this.select(key);
    } catch (error) {
      if (epoch !== this.#subtitleEpoch) return;
      // The key of a stopped attempt may by now be the next attempt's.
      if (!abort.signal.aborted) this.#providerLoadingKey = null;
      if (!abort.signal.aborted) console.warn("[subtitles] selected provider file unavailable", error);
      this.#publishMenu();
    }
  }

  #subtitleSignal() {
    return AbortSignal.any([this.#getAbortSignal(), this.#subtitleCancellation.signal]);
  }

  /**
   * Read the proxy's detected language from a subtitle response's
   * `X-Subtitle-Language` / `X-Subtitle-Language-Name` headers.
   *
   * @param {{ headers: { get: (name: string) => string | null } }} response
   * @returns {{ code: string, name: string } | null}
   */
  #languageFromHeader(response) {
    const code = response.headers.get("x-subtitle-language");
    if (!code) {
      return null;
    }
    const rawName = response.headers.get("x-subtitle-language-name");
    let name = "";
    if (rawName) {
      try {
        name = decodeURIComponent(rawName);
      } catch {
        // silent-ok: a name that is not valid percent-encoding is used as it
        // stands — which is what the tracker or the viewer actually supplied.
        name = rawName;
      }
    }
    return { code, name: name || languageName(code) || code };
  }

  /** English display name for a language code, or "" when unavailable. */

  /**
   * External subtitle FILES from the torrent (matched to the video by name).
   *
   * @returns {Promise<boolean>} Whether at least one track was attached.
   */
  async #loadExternalSubtitles(fileIndex, transport, sourceKey) {
    if (this.#subtitleFiles.length === 0) {
      return false;
    }
    const files = this.#getFiles();
    if (!Array.isArray(files)) {
      return false;
    }
    const videoFile = files[fileIndex];
    if (!videoFile) {
      return false;
    }

    // Paired by the proxy, in the torrent layer, where "the file next to this
    // one" is a notion that exists at all. This side reads none of it: it used
    // to pair again with a rule of its own, and the two answers differed.
    const matched = this.#planTracks.sidecarSubtitles ?? [];
    if (matched.length === 0) {
      return false;
    }

    let added = false;
    // The set of tracks these belong to — see `#loadEmbeddedSubtitles`, which
    // carries the reason. Each file here costs a fetch, so this loop is
    // suspended across a file switch just as that one is.
    const epoch = this.#subtitleEpoch;
    for (const sub of matched) {
      if (epoch !== this.#subtitleEpoch) {
        return added;
      }
      try {
        // The proxy converts (.srt/.ass → WebVTT), decodes the file's encoding
        // (UTF-8/Windows-1251) and detects the language from the full text,
        // returning it in X-Subtitle-Language. The browser no longer converts.
        const response = await transport.fetch(
          `/api/subtitles?sourceKey=${encodeURIComponent(sourceKey)}&fileIndex=${sub.fileIndex}`,
          { signal: this.#subtitleSignal(), timeoutMs: 0 }
        );
        if (!response.ok) {
          console.warn(
            `[torrent-tv][subtitles] fetch failed (${response.status}) for`,
            subtitlePath(sub)
          );
          continue;
        }

        const vtt = await response.text();
        if (epoch !== this.#subtitleEpoch) {
          return added;
        }
        if (!vtt || !vtt.startsWith("WEBVTT")) {
          continue;
        }

        document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.SUBTITLE_EVIDENCE, { detail: { fileIndex, vtt: vtt.slice(0, 16384) } }));
        const blob = new Blob([vtt], { type: "text/vtt" });
        const blobUrl = URL.createObjectURL(blob);
        this.#subtitleBlobUrls.push(blobUrl);

        // Language priority: explicit code in the filename (author intent) →
        // proxy content detection (franc) → und. The film's audio language is
        // NOT a source: subtitles are usually a translation of the sound, so
        // its language is the least likely one for them, and a label taken
        // from it was a guess shown as a fact ("Japanese" on an English track,
        // field 2026-10-01).
        //
        // The first of the three is read by the proxy now, by the same grammar
        // that decided this file belongs to this picture. Nothing is re-read
        // here: a label built from a second reading of the same name is how the
        // two sides came to disagree.
        const info = {
          code: sub.naming?.code ?? "und",
          name: sub.naming?.name ?? null,
          group: sub.naming?.releaser ?? null,
          isForced: sub.naming?.isForced === true,
          isHearingImpaired: sub.naming?.isHearingImpaired === true
        };
        if (info.code === "und") {
          const detected = this.#languageFromHeader(response);
          if (detected) {
            info.code = detected.code;
            info.name = detected.name;
          }
        }
        const label = buildSubtitleLabel(info);

        const track = document.createElement("track");
        track.kind = "subtitles";
        track.label = label;
        track.srclang = info.code;
        track.src = blobUrl;
        // No `default`. A subtitle FILE lying beside the video says nothing
        // about whether the viewer wants subtitles — only the container can say
        // that, and it is read in `#subtitleShouldShow`.
        this.#getVideoElement().appendChild(track);
        // While another track is shown, Chrome turns on an added track whose
        // mode has never changed, and `disabled` on a new track changes nothing.
        // `hidden` draws nothing and is a change, so the mode decided below
        // stays (measured 2026-12-24, torrent-tv/meta#261).
        track.track.mode = "hidden";
        // What this track IS, for carrying a choice of it to the next episode.
        this.#subtitleIdentities.set(track.track, trackIdentity({ code: info.code, releaser: info.group }));
        this.#addMenuEntry(`${epoch}:sidecar:${sub.fileIndex}`, track.track, null, sub.fileIndex, {
          language: info.code,
          source: "In torrent",
          team: sub.naming?.team ?? null,
          forced: info.isForced,
          hearingImpaired: info.isHearingImpaired,
          machineTranslated: false,
          release: "",
          uploaderName: "",
          uploadDate: "",
          cueCount: parseVttCues(vtt).length
        });
        // A subtitle FILE has no index among the plan's tracks, so `null` — and the
        // mode reading is registered here too, because a video with only
        // external files never reaches the embedded loader at all.
        this.#watchSubtitleModes();
        this.#applySubtitleMode(track.track, { planIndex: null, fileIndex: sub.fileIndex }, epoch);
        added = true;
        console.debug(
          `[torrent-tv][subtitles] loaded "${label}" (${info.code}) from`,
          subtitlePath(sub)
        );
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          throw e;
        }
        console.warn(
          "[torrent-tv][subtitles] error loading",
          subtitlePath(sub),
          e
        );
      }
    }
    return added;
  }

  /**
   * Embedded TEXT subtitle tracks (inside the MKV/MP4). Every declared track
   * gets its `<track>` element and its place in `#embeddedTextTracks`
   * immediately, in one pass — the container already says how many there are
   * and what language each claims, so none of that needs a round trip.
   *
   * Cues come later and by three routes, all of them through `#deliverCues`
   * and none of them before the element has been ARMED (`#armThenFeed`, which
   * carries the reason): a one-off seed per track for whatever the proxy has
   * already read; pushes as the proxy reads more (`onCues`),
   * never polled for; and a re-subscription after a reconnect, which asks only
   * for what this page missed.
   */
  #loadEmbeddedSubtitles(fileIndex, transport, sourceKey) {
    // `isEnabled` is FlagEnabled read from the container: "Set to 1 if the track
    // is usable." ffmpeg keeps such a track and numbers it, so it still holds
    // its place in `0:s:N` — it is simply never offered.
    const tracks = offeredSubtitleTracks(this.#planTracks?.subtitles);
    if (tracks.length === 0) {
      return;
    }
    // The set of tracks this loader belongs to. A seed fetch below may still
    // be in flight when a viewer picks another episode; without this it would
    // resolve into the new file's `#embeddedTextTracks` under the old track
    // index, or set `#subtitleContext` back to the file just left.
    const epoch = this.#subtitleEpoch;
    this.#subtitleContext = { transport, sourceKey, fileIndex };
    this.#watchSubtitleModes();

    for (const track of tracks) {
      const el = document.createElement("track");
      el.kind = "subtitles";
      const fallbackLang = trackLanguageCode(trackLanguageTag(track));
      el.label = buildSubtitleLabel({
        code: fallbackLang || "und",
        name: languageName(fallbackLang) || "Unknown",
        group: typeof track.title === "string" && track.title.trim() ? track.title.trim() : null,
        isForced: track.isForced === true,
        isHearingImpaired: track.isHearingImpaired === true
      });
      el.srclang = fallbackLang || "und";
      this.#getVideoElement().appendChild(el);
      this.#embeddedTextTracks.set(track.index, el.track);
      this.#embeddedTrackElements.set(track.index, el);
      this.#addMenuEntry(`${epoch}:embedded:${track.index}`, el.track, track.index, undefined, {
        language: trackLanguageTag(track),
        source: "In container",
        team: null,
        trackTitle: track.title,
        forced: track.isForced === true,
        hearingImpaired: track.isHearingImpaired === true,
        machineTranslated: false,
        cueCount: null
      });
      // What this track IS, for carrying a choice of it to the next episode.
      // Corrected in `#refineSubtitleLabel` if the container said nothing and
      // the cues answer later.
      this.#subtitleIdentities.set(el.track, embeddedSubtitleIdentity(track));
      if (fallbackLang && fallbackLang !== "und") {
        this.#namedSubtitleTracks.add(track.index);
      }

      void this.#armThenFeed({ track, el, fileIndex, transport, sourceKey, epoch });
    }
  }

  /**
   * Make a track element safe to add cues to, then start feeding it.
   *
   * **This is what made subtitles appear "some time later"**, measured
   * 2026-08-27 (`research/subtitle-delay-2026-08-26.md`). A `<track>` element
   * runs its own load algorithm the first time its mode leaves `disabled` —
   * which is the exact moment the viewer switches the track on. The element had
   * no `src`, so that load FAILED, and a failed load empties the cue list: the
   * field session held 90 cues spanning the playhead at the instant of the
   * switch and 3 cues four seconds later, all of them from pushes that arrived
   * afterwards. From then on the track only ever holds what the walk finds
   * ahead of the viewer, so nothing is ever drawn where they are.
   * Reproduced in Chrome, five cues added to each of two tracks: an element
   * with no `src` read `cues=5` before the switch and `cues=0` one task after
   * it (`readyState=3`), while a track carrying an empty but valid WebVTT
   * document kept all five across that switch and a second one.
   *
   * So the element is given a document: `WEBVTT` and nothing else. The load
   * succeeds once, the readiness state settles at loaded, the algorithm never
   * runs again, and cues added afterwards stay. It is started here rather than
   * on the viewer's click, by putting the mode at `hidden` — which draws
   * nothing — so the one load happens while the file is being opened.
   *
   * Why not `video.addTextTrack`, which owns no element and has no load
   * algorithm at all: a track made that way cannot be taken OUT of
   * `video.textTracks` — there is no removal API — so every episode switch
   * would leave its tracks in the captions menu for as long as the page lives.
   * A `<track>` element is removable, and its label can still be corrected once
   * the language is detected; both matter here.
   *
   * @param {{ track: object, el: HTMLTrackElement, fileIndex: number, transport: object, sourceKey: string, epoch: number }} params
   * @returns {Promise<void>}
   */
  async #armThenFeed({ track, el, fileIndex, transport, sourceKey, epoch }) {
    await this.#armTrackElement(el);
    if (epoch !== this.#subtitleEpoch) {
      return;
    }
    this.#subtitleArmed.add(track.index);
    // Only now: `#applySubtitleMode` may put this track at `showing`, and until
    // the load has settled that is the very thing that empties it.
    this.#applySubtitleMode(el.track, { planIndex: track.index, fileIndex }, epoch);
    this.#flushPendingCues(track.index, el.track);
    await this.#seedEmbeddedTrack({ track, el, fileIndex, transport, sourceKey, epoch });
  }

  /**
   * Give one track element an empty WebVTT document and wait for it to load.
   *
   * @param {HTMLTrackElement} el
   * @returns {Promise<void>} Resolves when the load has settled either way.
   */
  #armTrackElement(el) {
    const blobUrl = URL.createObjectURL(new Blob(["WEBVTT\n\n"], { type: "text/vtt" }));
    this.#subtitleBlobUrls.push(blobUrl);
    el.src = blobUrl;
    // The load algorithm does not start while the mode is `disabled`, and
    // `hidden` renders nothing — so this arms the element without putting
    // anything on screen.
    el.track.mode = "hidden";
    return new Promise((resolve) => {
      if (el.readyState === TRACK_READY_STATE_LOADED || el.readyState === TRACK_READY_STATE_ERROR) {
        resolve();
        return;
      }
      const settle = () => {
        el.removeEventListener("load", settle);
        el.removeEventListener("error", settle);
        window.clearTimeout(timer);
        resolve();
      };
      // A watchdog, not a measurement: the document is a few bytes already in
      // memory, so this cannot legitimately take any time at all. If the event
      // never comes, feeding the track is a better failure than never showing
      // a subtitle again.
      const timer = window.setTimeout(settle, TRACK_ARM_TIMEOUT_MS);
      el.addEventListener("load", settle);
      el.addEventListener("error", settle);
    });
  }

  /**
   * Add the cues that arrived while a track was still being armed.
   *
   * @param {number} planIndex
   * @param {TextTrack} textTrack
   * @returns {void}
   */
  #flushPendingCues(planIndex, textTrack) {
    const waiting = this.#pendingCues.get(planIndex);
    if (!waiting || waiting.length === 0) {
      return;
    }
    this.#pendingCues.delete(planIndex);
    let added = 0;
    for (const cues of waiting) {
      added += appendCues(textTrack, cues, this.#cueKeysOf(textTrack), this.#cueIdsOf(textTrack)).added;
    }
    console.debug(
      `[torrent-tv][subtitles] track ${planIndex}: +${added} cue(s) held while the track was being armed`
    );
    // This can be the largest batch of the session, and it lands at the moment
    // the track becomes usable — which is exactly when the reading is worth
    // taking.
    this.#reportSubtitleCoverage(`armed track ${planIndex}`);
  }

  /**
   * Put cues into a track — or hold them if its element has not finished its
   * own load, which would empty the list from under them.
   *
   * Every route in goes through here: the seed, the push, and the
   * re-subscription after a reconnect. The last one is why it exists as one
   * function rather than a check inside the push handler — a reconnect landing
   * inside the arm window would otherwise write straight into a track whose
   * load is still in flight, and cues lost that way cannot be recovered: their
   * keys stay in the record of what the track holds, so nothing would ever
   * deliver them again.
   *
   * @param {number} planIndex
   * @param {TextTrack} textTrack
   * @param {object[]} cues
   * @returns {{ added: number, held: boolean }}
   */
  #deliverCues(planIndex, textTrack, cues) {
    if (!Array.isArray(cues) || cues.length === 0) {
      return { added: 0, held: false };
    }
    if (!this.#subtitleArmed.has(planIndex)) {
      const waiting = this.#pendingCues.get(planIndex) ?? [];
      waiting.push(cues);
      this.#pendingCues.set(planIndex, waiting);
      return { added: 0, held: true };
    }
    return { ...appendCues(textTrack, cues, this.#cueKeysOf(textTrack), this.#cueIdsOf(textTrack)), held: false };
  }

  /**
   * Keep the furthest found-order position this page has been told about. A
   * seed's answer and a push can arrive in either order, and a cursor that went
   * backwards would have the next re-subscription ask for cues already held.
   *
   * @param {number} planIndex
   * @param {number} cursor
   * @returns {void}
   */
  #rememberCursor(planIndex, cursor) {
    const known = this.#subtitleCursors.get(planIndex);
    if (!Number.isInteger(known) || cursor > known) {
      this.#subtitleCursors.set(planIndex, cursor);
    }
  }

  /**
   * Fetch whatever cues the proxy has already read for one track, once. Not
   * followed up on: everything after this comes from `onCues`.
   * Kept separate from `#loadEmbeddedSubtitles` so every track's element
   * exists before any of these resolve, in whatever order they do.
   *
   * @param {{ track: object, el: HTMLElement, fileIndex: number, transport: object, sourceKey: string, epoch: number }} params
   * @returns {Promise<void>}
   */
  async #seedEmbeddedTrack({ track, el, fileIndex, transport, sourceKey, epoch, since = null }) {
    try {
      // Map-driven proxies publish new cues to the registered viewer. Older
      // proxies without that declaration still require a pull after 202.
      // Everything this page does not already hold. `since` is HANDED IN, never
      // read here: a push landing between the element being created and its
      // load settling would otherwise move the cursor forward before the first
      // seed had asked anything, and the seed would then skip every cue the
      // proxy read before that push — the whole opening stretch of the track,
      // silently. On a first seed it is null; on a re-subscription after a
      // reconnect it is where this page left off, so only what arrived while
      // the channel was gone comes back.
      // The consumer id is what subscribes this VIEWER to pushed cues for this
      // file. The proxy used to infer the subscriber from the channel the
      // request arrived on, which meant a reconnect silently lost subtitles for
      // the rest of the session; named here, the subscription outlives the
      // channel.
      const url = `/api/subtitles?sourceKey=${encodeURIComponent(sourceKey)}` +
        `&fileIndex=${fileIndex}&trackIndex=${track.index}` +
        `&consumerId=${encodeURIComponent(this.#getConsumerId())}` +
        (Number.isInteger(since) ? `&since=${since}` : "");
      let response = await transport.fetch(url, {
        signal: this.#subtitleSignal(),
        timeoutMs: 0
      });
      while (response.status === 202) {
        if (response.headers.get("x-subtitle-delivery") === "push") return;
        await new Promise((resolve) => { window.setTimeout(resolve, SUBTITLE_POLL_INTERVAL_MS); });
        if (this.#getAbortSignal().aborted || epoch !== this.#subtitleEpoch) {
          return;
        }
        response = await transport.fetch(url, {
          signal: this.#subtitleSignal(),
          timeoutMs: 0
        });
      }
      if (epoch !== this.#subtitleEpoch) {
        return;
      }
      if (!response.ok) {
        console.warn(`[torrent-tv][subtitles] embedded track ${track.index} seed fetch failed (${response.status})`);
        return;
      }
      const vtt = await response.text();
      if (epoch !== this.#subtitleEpoch || !vtt || !vtt.startsWith("WEBVTT")) {
        return;
      }

      // Refine the label if the container said nothing and the proxy's measured
      // detector named the text's language. Nothing else is a source: see
      // `#loadExternalSubtitles`. The same path as a push, so the identity the
      // next episode is matched by moves with the label.
      const detected = this.#languageFromHeader(response);
      if (detected?.code && detected.code !== "und") {
        this.#refineSubtitleLabel(track.index, detected);
      }

      const cursor = Number.parseInt(response.headers.get("x-subtitle-cursor") ?? "", 10);
      if (Number.isInteger(cursor)) {
        this.#rememberCursor(track.index, cursor);
      }
      const added = this.#deliverCues(track.index, el.track, parseVttCues(vtt));
      console.debug(
        `[torrent-tv][subtitles] embedded track seeded "${el.label}" with ${added.added} cue(s) ` +
        `(track ${track.index}, cursor ${Number.isInteger(cursor) ? cursor : "none"}, ` +
        `clusters ${response.headers.get("x-subtitle-covered-clusters") ?? "?"}/` +
        `${response.headers.get("x-subtitle-indexed-clusters") ?? "?"})`
      );
      this.#reportSubtitleCoverage(`seed of track ${track.index}`);
    } catch (e) {
      if (isAbortError(e)) {
        return;
      }
      console.warn(`[torrent-tv][subtitles] embedded track ${track.index} seed failed:`, e);
    }
  }

  /**
   * Move a track's label onto the language its CUES turn out to be in.
   *
   * Why this exists at all: a track whose container states no language cannot be
   * read at the start of a session. The proxy delivers whatever cues have been
   * downloaded, and a handful of lines is not a sample of a language — measured
   * 2026-09-02, franc needs 650 characters of Russian before its answer stops
   * walking between Bulgarian, Serbian and Russian, and the proxy's detector now
   * refuses to answer below the figure measured for whichever language it is
   * about to name. So at the start the honest label is Unknown, and the answer
   * arrives later, as the film downloads
   * (`research/franc-boundary-2026-09-02.md`).
   *
   * Only a label that came from a GUESS is moved. A language the container
   * itself stated is a statement by the person who made the file and outranks
   * anything read off the text; `#namedSubtitleTracks` is what remembers which
   * is which.
   *
   * @param {number} trackIndex
   * @param {{ code: string, name: string } | null | undefined} detected
   * @returns {void}
   */
  #refineSubtitleLabel(trackIndex, detected) {
    if (!detected?.code || this.#namedSubtitleTracks.has(trackIndex)) {
      return;
    }
    const element = this.#embeddedTrackElements.get(trackIndex);
    if (!element) {
      return;
    }
    const track = (this.#planTracks?.subtitles ?? []).find((entry) => entry.index === trackIndex);
    const label = buildSubtitleLabel({
      code: detected.code,
      name: detected.name || languageName(detected.code) || "Unknown",
      group: typeof track?.title === "string" && track.title.trim() ? track.title.trim() : null,
      isForced: track?.isForced === true,
      isHearingImpaired: track?.isHearingImpaired === true
    });
    if (element.label === label) {
      return;
    }
    console.debug(
      `[torrent-tv][subtitles] track ${trackIndex} reads as ${detected.code}; ` +
      `"${element.label}" becomes "${label}"`
    );
    element.label = label;
    element.srclang = detected.code;
    const menuEntry = [...this.#menuEntries.values()].find((entry) => entry.textTrack === element.track);
    if (menuEntry?.menu) menuEntry.menu.language = detected.code;
    // The menu names this track by its key, so its item keeps working; only
    // the words on it change.
    this.#publishMenu();
    // The identity follows the label. A track that opened as Unknown and is now
    // known to be Russian must be findable as Russian in the next episode —
    // otherwise a viewer who chose it while it was still Unknown carries a
    // choice that can never match anything.
    this.#subtitleIdentities.set(element.track, trackIdentity({
      code: detected.code,
      releaser: typeof track?.title === "string" && track.title.trim() ? track.title.trim() : null
    }));
  }

  /**
   * A track's new cues, pushed by the proxy the moment it read them off its
   * own download — the sole ongoing delivery path; nothing on this side asks
   * again. Applies to whichever track is named, `mode` included: a track the
   * viewer has not turned on yet still gets its cues, so turning it on later
   * shows them at once instead of waiting for a fetch.
   *
   * @param {{ fileIndex: number, trackIndex: number, cues: object[], language: string,
   *   detectedLanguage?: { code: string, name: string } | null, cursor?: number }} event
   * @returns {void}
   */
  onCues(event) {
    console.debug(
      `[torrent-tv][subtitles] push received: file=${event.fileIndex} track=${event.trackIndex} ` +
      `${Array.isArray(event.cues) ? event.cues.length : "?"} cue(s) ` +
      `(context file=${this.#subtitleContext?.fileIndex ?? "none"}, ` +
      `knownTrack=${this.#embeddedTextTracks.has(event.trackIndex)})`
    );
    if (!this.#subtitleContext || this.#subtitleContext.fileIndex !== event.fileIndex) {
      return; // a push for a file that is no longer the one open
    }
    this.#refineSubtitleLabel(event.trackIndex, event.detectedLanguage);
    // Cues the proxy has taken back: read from a stretch that turned out not to
    // be a cluster. Named by the found-order number each cue was sent with.
    if (Array.isArray(event.withdrawn) && event.withdrawn.length > 0) {
      const withdrawnFrom = this.#embeddedTextTracks.get(event.trackIndex);
      if (withdrawnFrom) {
        const removed = removeCues(withdrawnFrom, event.withdrawn, this.#cueKeysOf(withdrawnFrom), this.#cueIdsOf(withdrawnFrom));
        console.debug(`[torrent-tv][subtitles] track ${event.trackIndex}: ${removed} cue(s) taken back by the proxy`);
      }
    }
    // Before anything else: a batch whose cues all fell away as empty still
    // moves the proxy's count forward, and a cursor left behind would have this
    // page ask for those same seqs again after every reconnect.
    if (Number.isFinite(event.cursor)) {
      this.#rememberCursor(event.trackIndex, event.cursor);
    }
    const textTrack = this.#embeddedTextTracks.get(event.trackIndex);
    if (!textTrack || !Array.isArray(event.cues) || event.cues.length === 0) {
      return;
    }
    const added = this.#deliverCues(event.trackIndex, textTrack, event.cues);
    if (added.held) {
      return; // still being armed; these are added the moment it is
    }
    if (added.added > 0) {
      // Against the position being played, because that is the only thing that
      // decides whether these cues are of any use yet: a batch covering the
      // stretch the viewer passed two minutes ago and a batch covering the next
      // line of dialogue are the same event without this comparison.
      const now = this.#getVideoElement() instanceof HTMLVideoElement ? this.#getVideoElement().currentTime : 0;
      const first = event.cues[0]?.startSeconds ?? 0;
      const last = event.cues[event.cues.length - 1]?.endSeconds ?? first;
      console.debug(
        `[torrent-tv][subtitles] track ${event.trackIndex}: +${added.added} cue(s) pushed, ` +
        `covering ${first.toFixed(1)}-${last.toFixed(1)}s, playhead ${now.toFixed(1)}s ` +
        `(${(first - now).toFixed(1)}s ahead of it)`
      );
      this.#reportSubtitleCoverage(`push for track ${event.trackIndex}`);
    }
  }

  /**
   * What each track the viewer has turned ON can actually draw at the position
   * being played, and — when it can draw nothing — how far away its nearest cue
   * is and how long the viewer has been waiting.
   *
   * This is the reading the 2026-08-26 report had no answer from. The chain has
   * three places a cue can be late in — the download that has not reached the
   * cluster, the push that did not arrive or landed on another track, and the
   * player that holds the cue and draws nothing — and every log line so far
   * belonged to one of them alone. Comparing what the track HOLDS against
   * `currentTime` separates all three from one occurrence: a cue that covers
   * the playhead and nothing on screen is the player's; no cue and no push is
   * the download's; a push whose cues sit behind the playhead is its own answer.
   *
   * @param {string} cause - What prompted the reading, for the log.
   * @returns {void}
   */
  #reportSubtitleCoverage(cause) {
    const tracks = this.#getVideoElement()?.textTracks;
    if (!tracks || !(this.#getVideoElement() instanceof HTMLVideoElement)) {
      return;
    }
    const now = this.#getVideoElement().currentTime;
    let starved = false;
    for (const track of tracks) {
      if (track.mode !== "showing") {
        this.#subtitleStarvedAt.delete(track);
        this.#subtitleReported.delete(track);
        continue;
      }
      const coverage = readCoverage(track.cues, now);
      if (coverage.unsupplied && !this.#subtitleStarvedAt.has(track)) {
        this.#subtitleStarvedAt.set(track, performance.now());
      }
      const startedAt = this.#subtitleStarvedAt.get(track);
      const waited = startedAt === undefined ? null : (performance.now() - startedAt) / 1000;
      // Print when what the track HOLDS or the verdict has changed, not on
      // every tick of the clock. A film's opening minutes hold no dialogue at
      // all, so a line per second there would say the same thing a hundred
      // times and bury the occurrence it exists to record; every arrival of
      // cues reports itself anyway, through its own cause.
      const said = this.#subtitleReported.get(track);
      if (said !== coverage.signature) {
        this.#subtitleReported.set(track, coverage.signature);
        console.debug(
          describeCoverage(cause, track.label || track.language || "?", coverage, now, waited)
        );
      }
      if (!coverage.unsupplied) {
        this.#subtitleStarvedAt.delete(track);
      }
      if (coverage.unsupplied) {
        starved = true;
      }
    }
    if (starved) {
      this.#startSubtitleCoverageWatch();
    } else {
      this.#stopSubtitleCoverageWatch();
    }
  }

  /**
   * The record of what one track already holds, made on first use.
   *
   * @param {TextTrack} track
   * @returns {Set<string>}
   */
  #cueKeysOf(track) {
    let keys = this.#subtitleCueKeys.get(track);
    if (!keys) {
      keys = new Set();
      this.#subtitleCueKeys.set(track, keys);
    }
    return keys;
  }

  /**
   * Repeat the coverage reading every second while a showing track has nothing
   * to draw, so the moment its first usable cue arrives is timed rather than
   * inferred. Stops itself as soon as every showing track covers the playhead.
   *
   * @returns {void}
   */
  #startSubtitleCoverageWatch() {
    if (this.#subtitleCoverageTimer !== null) {
      return;
    }
    this.#subtitleCoverageTimer = window.setInterval(() => {
      this.#reportSubtitleCoverage("nothing where the viewer is");
    }, 1000);
  }

  /** @returns {void} */
  #stopSubtitleCoverageWatch() {
    if (this.#subtitleCoverageTimer === null) {
      return;
    }
    window.clearInterval(this.#subtitleCoverageTimer);
    this.#subtitleCoverageTimer = null;
  }

  /**
   * Ask for each embedded track again, from where this page left off.
   *
   * The proxy pushes cues to the CHANNELS subscribed to a file, and it drops a
   * channel from that list the moment it closes. The only thing that subscribes
   * is a request for that file's subtitles, which is made once when the file is
   * opened — so a reconnect that swaps the connection under a live player left
   * the page permanently unsubscribed: cues already delivered kept showing,
   * nothing further ever arrived, and no line said so. Each request here both
   * carries the cues missed while the channel was gone and puts the new channel
   * back on the list.
   *
   * @returns {void}
   */
  onTransportReconnected() {
    const context = this.#subtitleContext;
    if (!context || this.#embeddedTextTracks.size === 0 || this.#subtitleResubscribing) {
      return;
    }
    const tracks = offeredSubtitleTracks(this.#planTracks?.subtitles);
    if (tracks.length === 0) {
      return;
    }
    console.debug(
      `[torrent-tv][subtitles] re-subscribing ${tracks.length} embedded track(s) after a reconnect`
    );
    // One at a time: two reconnects close together would otherwise ask twice
    // from the same cursor. What comes back cannot double a cue in any case —
    // every append is judged against what the track already holds — but two
    // answers to the same question are bytes and a walk for nothing.
    this.#subtitleResubscribing = true;
    const epoch = this.#subtitleEpoch;
    const asked = [];
    for (const track of tracks) {
      const element = this.#trackElementFor(track.index);
      // A track still being armed has its own first seed coming, and that one
      // asks from the beginning; a second request now would ask from a cursor
      // this page has not yet caught up to.
      if (!element || !this.#subtitleArmed.has(track.index)) {
        continue;
      }
      asked.push(this.#seedEmbeddedTrack({
        track,
        el: element,
        fileIndex: context.fileIndex,
        // The transport OBJECT survives a seamless reconnect — the connection
        // inside it is replaced — so either reads the new channel; the current
        // one is named first all the same.
        transport: this.#getTransport() ?? context.transport,
        sourceKey: context.sourceKey,
        epoch,
        // Where this page left off. Absent for a track that has never been told
        // one — then the request asks for everything, which is what a page
        // holding nothing wants.
        since: this.#subtitleCursors.get(track.index) ?? null
      }));
    }
    void Promise.allSettled(asked).then(() => {
      this.#subtitleResubscribing = false;
    });
  }

  /**
   * The `<track>` element carrying one source track index, found through the
   * `TextTrack` it owns. Every element's `src` is the same empty document, and
   * none carries an attribute naming the index, so the map built when they were
   * created is the only link between the two.
   *
   * @param {number} trackIndex
   * @returns {HTMLTrackElement | null}
   */
  #trackElementFor(trackIndex) {
    const textTrack = this.#embeddedTextTracks.get(trackIndex);
    if (!textTrack || !(this.#getVideoElement() instanceof HTMLVideoElement)) {
      return null;
    }
    for (const element of this.#getVideoElement().querySelectorAll("track")) {
      if (element.track === textTrack) {
        return element;
      }
    }
    return null;
  }

  /**
   * Watch what the viewer has turned on, and say so.
   *
   * Four jobs, and they belong together because all of them answer a change of
   * the same quantity — the `mode` of each text track:
   *
   * 1. It prints every track's mode whenever any of them changes. Field
   *    2026-08-20: several languages were on screen at once while the captions
   *    menu said off, and neither log could say which tracks the browser
   *    thought were showing.
   * 2. It publishes the menu, which checks the tracks that are showing.
   * 3. It records and reports a choice the viewer made in the browser's own
   *    controls, which ends the load of another offer
   *    (`#rememberSubtitleChoice`).
   * 4. It reads what the tracks showing can draw at this position
   *    (`#reportSubtitleCoverage`).
   *
   * Cues arrive by push (`onCues`) regardless of `mode`, so none are started or
   * stopped here.
   *
   * Registered ONCE for the life of the `<video>` element, not once per file:
   * the element survives an episode switch, and a listener per file would both
   * accumulate and — worse — answer with the file it was created for. Which
   * file is current is read from `#subtitleContext` at the moment the listener
   * runs. `change` fires on the list, not per track.
   *
   * @returns {void}
   */
  /**
   * Say which subtitle track is on, instead of leaving it to be decided by
   * whatever the browser makes of four tracks appearing one after another.
   *
   * The rule, stated by the user 2026-08-20: **the container decides, and if
   * the container says nothing, nothing is shown.** A Matroska track carries
   * `FlagDefault`, which is what "this is the one to show" means for a film;
   * an external subtitle FILE sitting beside the video carries no such thing,
   * so it is never turned on by itself. A viewer who wants subtitles asks for
   * them in the menu, and from then on a track is shown only if it is the one
   * the viewer chose (`#subtitleShouldShow`).
   *
   * **Only ever the track just inserted, and never any other.** This is the
   * whole of what keeps a viewer's choice from being undone, and the first
   * version of this got it wrong by sweeping every track on each insertion:
   * tracks do not arrive together, they arrive as the proxy finishes extracting
   * each one, which was measured at 55, 193 and 752 seconds apart on one film.
   * A viewer who turns subtitles on at 70 s would have had them turned off
   * again at 193 s, and again at 752 s. So each track's mode is decided when it
   * appears, and nothing here reads or writes any other track.
   *
   * The track's mode must have changed before this is called. While a track is
   * shown, Chrome turns on the first added track whose mode has never changed,
   * in a task after the one that added it, and `disabled` on a new track changes
   * nothing (measured 2026-12-24, torrent-tv/meta#261). Both callers put the
   * track at `hidden` first.
   *
   * Why this is needed at all: with four tracks the field showed three of them
   * drawn at once over the picture while the menu said "off" (2026-08-20,
   * screenshot).
   *
   * @param {TextTrack} textTrack - The track that has just been appended.
   * @param {{ planIndex: number | null, fileIndex: number }} source - Where it
   *   comes from; see `#subtitleShouldShow`.
   * @param {number} epoch - The set of tracks this one belongs to, the current
   *   one: the callers leave a track of a previous file alone.
   * @returns {void}
   */
  #applySubtitleMode(textTrack, source, epoch) {
    const shown = this.#subtitleShouldShow(textTrack, source);
    if (shown) {
      this.#subtitleShowingWeApplied = textTrack;
      // A choice made in this file was reported when it was made.
      if (this.#chosenHere === undefined) {
        this.#openedWithKey = this.#menuKeyWhere((entry) => entry.textTrack === textTrack);
        this.#reportSubtitleSelection(this.#menuEntryOf(textTrack));
      }
    } else if (this.#start.state === "reporting" && this.#start.epoch === epoch && source.planIndex === this.#start.trackIndex) {
      // The plan said the file opens with this track, and by now it is not the
      // one to show. Nothing will report it, so nothing may wait for it.
      this.#settleStart(this.#start, false);
    }
    textTrack.mode = shown ? "showing" : "disabled";
  }

  /**
   * Whether THIS track is the one to draw for this file.
   *
   * Once the viewer has chosen in this file: the chosen track and no other.
   * Until then two rules, in order, and the second is the one that has always
   * been here:
   *
   * 1. **What the viewer chose in the previous episode**, where this file
   *    carries its exact counterpart — the same language from the same team,
   *    and one of them where several share both: the first embedded track, else
   *    the first subtitle file that has loaded (`subtitleStartChoice`).
   *    Turning subtitles OFF is such a choice too, and outranks any default.
   * 2. **What the container says**, where the viewer has chosen nothing yet or
   *    where nothing in this file answers what they chose. That second case is
   *    deliberate and was settled with the user: no near matches, no ranked
   *    alternatives — the file's own default plays, exactly as it does when the
   *    first episode is opened.
   *
   * @param {TextTrack} textTrack
   * @param {{ planIndex: number | null, fileIndex?: number }} source - Its index
   *   among the plan's subtitle tracks, null for a subtitle FILE, and the file
   *   that holds it: the subtitle file itself, or the video.
   * @returns {boolean}
   */
  #subtitleShouldShow(textTrack, { planIndex, fileIndex }) {
    if (this.#chosenHere !== undefined) {
      return textTrack === this.#chosenHere;
    }
    const choice = subtitleStartChoice({
      tracks: this.#planTracks?.subtitles,
      sidecars: this.#planTracks?.sidecarSubtitles,
      remembered: this.#rememberedSubtitle
    });
    if (choice !== null && "fileIndexes" in choice) {
      // The files are fetched one after another in this order, so the first one
      // attached stays the first when a later one loads.
      const attached = new Set([...this.#menuEntries.values()].map((entry) => entry.fileIndex));
      return fileIndex === choice.fileIndexes.find((index) => attached.has(index));
    }
    return choice !== null && "planIndex" in choice && planIndex === choice.planIndex;
  }

  /**
   * The report of a choice was answered, or will not be made. It changes
   * nothing once another choice has taken its place; otherwise the owner is
   * told (`subtitleWaitMayEnd`), whatever the choice.
   *
   * @param {object} start - The state the report was made under.
   * @param {boolean} accepted
   * @returns {void}
   */
  #settleStart(start, accepted) {
    if (this.#start !== start) {
      return;
    }
    const settledAt = performance.now();
    if (start.state === "none") {
      this.#start = { state: "none", settledAt };
    } else {
      this.#start = accepted
        ? { ...start, state: "reported", reportedAt: settledAt, settledAt }
        : { ...start, state: "refused", settledAt };
      this.#logEvent(accepted
        ? `subtitles: the proxy recorded the choice of embedded track ${start.trackIndex}`
        : `subtitles: the proxy did not record the choice of embedded track ${start.trackIndex}; playback does not wait for it`);
    }
    this.#subtitleWaitMayEnd();
  }

  /**
   * @param {TextTrack | null} textTrack
   * @returns {{ planIndex: number | null, fileIndex?: number } | null} Its menu entry, or null when it has none.
   */
  #menuEntryOf(textTrack) {
    return [...this.#menuEntries.values()].find(entry => entry.textTrack === textTrack) ?? null;
  }

  /**
   * @param {(entry: { textTrack: TextTrack, planIndex: number | null, fileIndex?: number }) => boolean} wanted
   * @returns {string | null} The key of the first menu entry that is wanted.
   */
  #menuKeyWhere(wanted) {
    return [...this.#menuEntries].find(([, entry]) => wanted(entry))?.[0] ?? null;
  }

  /**
   * Record what the viewer has just chosen: the track itself for this file, its
   * key for the subtitles key to turn it on again, and its language and title,
   * or off, for the next episode to open with.
   *
   * @param {TextTrack | null} textTrack - null for off.
   * @returns {void}
   */
  #recordChoice(textTrack) {
    this.#chosenHere = textTrack;
    if (textTrack !== null) {
      this.#lastChosenKey = this.#menuKeyWhere((entry) => entry.textTrack === textTrack);
    }
    // The `change` this choice raises is then not taken for another one.
    this.#subtitleShowingWeApplied = textTrack;
    this.#rememberedSubtitle = textTrack === null
      ? { off: true }
      : this.#subtitleIdentities.get(textTrack) ?? null;
    this.#logEvent(
      this.#rememberedSubtitle?.off === true
        ? "subtitles turned off — the next episode will open without them"
        : `subtitles ${JSON.stringify(this.#rememberedSubtitle)} remembered for the next episode`
    );
  }

  /**
   * Record and report a choice the viewer made in the browser's own controls.
   *
   * Called from the text-track change listener, which cannot tell WHO made the
   * change — so our own last write is compared against, and only a difference
   * counts as the viewer's. Without that the default this component applies on
   * every new file would immediately overwrite the very choice it is meant to
   * honour.
   *
   * Such a choice ends the load of an offer, as one made in the menu does
   * (`select`), unless it is the track of that offer.
   *
   * @param {TextTrackList} tracks
   * @returns {void}
   */
  #rememberSubtitleChoice(tracks) {
    let showing = null;
    for (const track of tracks) {
      if (track.mode === "showing") {
        showing = track;
        break;
      }
    }
    if (showing === this.#subtitleShowingWeApplied) {
      return;
    }
    this.#recordChoice(showing);
    const loading = this.#providerEntries.get(this.#providerLoadingKey);
    if (loading && loading.element.track !== showing) {
      this.#endProviderLoad();
    }
    this.#reportSubtitleSelection(this.#menuEntryOf(showing));
  }

  #watchSubtitleModes() {
    const tracks = this.#getVideoElement()?.textTracks;
    if (!tracks || this.#subtitleModesWatched === true) {
      return;
    }
    this.#subtitleModesWatched = true;
    const onChange = () => {
      const described = [];
      for (const track of tracks) {
        described.push(`"${track.label || track.language || "?"}"=${track.mode}`);
      }
      console.debug(`[torrent-tv][subtitles] modes ${described.join(" ")}`);
      this.#publishMenu();
      // A change this component did not make is the viewer's, and it is what
      // the next episode opens with.
      this.#rememberSubtitleChoice(tracks);
      // What a track just switched on can draw at this position — see
      // `#reportSubtitleCoverage`.
      this.#reportSubtitleCoverage("mode change");
    };
    tracks.addEventListener("change", onChange);
  }


}
