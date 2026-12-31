import { APP_EVENTS, LOADING_EVENTS, MEDIA_INFO_EVENTS } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";
import { containerExternalIds } from "../../domain/container-ids.js";
import { containerWorkYear } from "../../domain/container-work-year.js";
import { isMetadataDuration } from "../../domain/metadata-duration.js";
import { subtitleEvidenceOf } from "../../domain/subtitle-evidence.js";
import { requestHeaders } from "../../shared/request-headers.js";
import {
  METADATA_LANGUAGE,
  boundedNames,
  catalogueRecordOf,
  containerEpisode,
  containerEvidence,
  episodeNumbersOf,
  isSelfTitledPlaceholder,
  measuredEpisodeOf,
  pictureIdentification,
  releaseIdentification,
  seasonFilesBySeason,
  seasonResolver,
  seasonsAgree,
  shapeOf,
  workIdentityFor
} from "../../domain/media-info.js";

/**
 * WHAT A RELEASE IS, asked of the metadata service and written to the page's
 * facts (`mediaInfo`) for whoever shows it.
 *
 * Owns the requests and nothing else: the playlist, the player and the media
 * session read the fact and decide what to show. Three rules make
 * it safe to run beside playback:
 *
 *  - **an answer belongs to the choice it was asked for.** Every choice of a
 *    release gets its own number and its own `AbortController`; choosing again
 *    cancels what the last choice asked, and an answer that arrives for an
 *    older choice is dropped. A new choice publishes `null` at once, so no view
 *    keeps showing the last release's poster over the next one;
 *  - **nothing waits for it.** Every request is fire-and-forget from the
 *    pipeline's side; a failure or no answer leaves the release's own names;
 *  - **what a file states about its work only adds** (meta#139). The proxy
 *    reads it from the opened file's edges, typically a minute after the name
 *    was shown. It fills what is empty — an episode title, a year, a
 *    description, a cover where there is no poster — and every changed source
 *    fact triggers identification again with accumulated evidence;
 *  - **the work shown may change as evidence arrives** (torrent-tv/meta#172):
 *    each answer and its database searches are retained with what the files
 *    state and their durations, and a later answer replaces the card when it
 *    identifies a different work. The card is shown as early as possible rather than held back;
 *  - **a work the address names is looked up, not searched for**: a refresh
 *    or a shared link carries `id` and `type`, and they are sent as `record`;
 *  - **the first answer is a retained preparation.** What is known when a release
 *    is chosen — the `.torrent` file's name, a magnet's `dn` — is sent at once,
 *    so the service has searched by the time the proxy says what is in the
 *    release. It is not shown: the release is identified from everything known
 *    once the contents arrive, and whether the pictures are one work at all is
 *    the proxy's statement, which does not exist before then.
 */
export class MediaInfoController {
  #facts = pageFacts();
  #writeFacts = this.#facts.writer("mediaInfo");

  #releaseRequest = null;
  #subtitleEvidence = null;
  #selection = 0;
  #releaseSequence = 0;
  #workEpoch = 0;
  #durations = new Map();
  #identificationAttempts = [];
  #databaseSearches = new Map();

  /** The audio languages of each file the proxy has probed. @type {Map<number, string[]>} */
  #audioLanguages = new Map();

  /** When the torrent was made, in seconds since 1970, if its `.torrent` file said. */
  #createdAt = null;

  /** The work the address named for this release, and for which file. */
  #record = null;
  #recordFileIndex = -1;

  /** What the torrent says it is (`"adult"`), or `null`. */
  #category = null;

  /** The OpenSubtitles hash of each file the proxy has answered for. @type {Map<number, { hash: string, size: number }>} */
  #fingerprints = new Map();
  #hashIdentityRequests = new Set();
  #hashIdentityAccepted = false;

  /** What each file states about its work, from the proxy or kept by the server. @type {Map<number, object>} */
  #containers = new Map();

  /** The `blob:` address of each file's own cover, revoked with the choice. @type {Map<number, { url: string, type: string }>} */
  #covers = new Map();

  /** @type {AbortController | null} */
  #abort = null;

  /** @type {string[]} */
  #selectionNames = [];

  /** @type {{ items?: object[], shape?: string, name?: string } | null} */
  #contents = null;

  /** @type {Map<number, object>} */
  #itemsByIndex = new Map();

  /** @type {object | null} */
  #work = null;

  /** @type {Record<string, string>} */
  #seasons = {};

  /** @type {Record<string, object>} */
  #episodes = {};

  /** @type {Record<string, object>} */
  #pictures = {};

  /** Seasons asked for in this choice. @type {Set<number>} */
  #askedSeasons = new Set();

  /** Pictures asked for one by one in this choice. @type {Set<number>} */
  #askedPictures = new Set();

  /** Files wanted before the work was known. @type {Set<number>} */
  #wanted = new Set();

  constructor() {
    document.addEventListener(MEDIA_INFO_EVENTS.SUBTITLE_EVIDENCE, this.#onSubtitleEvidence);
    document.addEventListener(MEDIA_INFO_EVENTS.PROBED, this.#onProbed);
    document.addEventListener(MEDIA_INFO_EVENTS.FINGERPRINT, this.#onFingerprint);
    document.addEventListener(MEDIA_INFO_EVENTS.HASH_IDENTITY, this.#onHashIdentity);
    document.addEventListener(MEDIA_INFO_EVENTS.CONTAINER, this.#onContainer);
    document.addEventListener(MEDIA_INFO_EVENTS.CONTAINER_COVER, this.#onContainerCover);
    document.addEventListener(MEDIA_INFO_EVENTS.SELECTED, this.#onSelected);
    document.addEventListener(MEDIA_INFO_EVENTS.CONTENTS, this.#onContents);
    document.addEventListener(MEDIA_INFO_EVENTS.WANT_FILES, this.#onWantFiles);
    this.#facts.listen(["chosenFile"], this.#onChosenFile);
    document.addEventListener(LOADING_EVENTS.FILE_CHOSEN, this.#onActiveFile);
    document.addEventListener(APP_EVENTS.RESET_TO_PICKER, this.#onReset);
  }

  /** @param {number} fileIndex - Whether this release, once its contents are known, has such a file. */
  #isListed(fileIndex) {
    return this.#contents !== null && this.#facts.get("files").all.some((file) => file.index === fileIndex);
  }

  /** @param {object | null} mediaInfo - `MediaInfoState` of `domain/media-info.js`. */
  #writeMediaInfo(mediaInfo) {
    this.#writeFacts({ mediaInfo });
  }

  /** @param {Event} event */
  #onSelected = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    this.#begin(Number(detail?.selection));
    this.#category = detail?.category === "adult" ? "adult" : null;
    this.#createdAt = Number.isInteger(detail?.createdAt) && detail.createdAt > 0 ? detail.createdAt : null;
    this.#record = detail?.record && typeof detail.record === "object" ? detail.record : null;
    this.#recordFileIndex = Number.isInteger(detail?.recordFileIndex) ? detail.recordFileIndex : -1;
    const names = boundedNames(Array.isArray(detail?.names) ? detail.names : []);
    if (names.length > 0) {
      // Preparation only; see the class comment.
      void this.#identifyPreparation(this.#selection, { names, kindHint: null, language: METADATA_LANGUAGE, ...this.#evidence() });
    }
    this.#selectionNames = names;
  };

  /** @param {Event} event */
  #onSubtitleEvidence = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    if (!this.#releaseRequest || !this.#isListed(detail?.fileIndex) || this.#hashIdentityAccepted) return;
    const evidence = subtitleEvidenceOf(detail?.vtt, this.#releaseRequest.kindHint);
    if (!evidence) return;
    const previous = this.#subtitleEvidence ?? { titles: [], years: [] };
    const merged = {
      titles: [...new Set([...previous.titles, ...evidence.titles])].slice(0, 4),
      years: [...new Set([...previous.years, ...evidence.years])].slice(0, 4)
    };
    if (JSON.stringify(merged) === JSON.stringify(previous)) return;
    this.#subtitleEvidence = merged;
    void this.#identifyRelease(this.#selection, this.#releaseRequest);
  }

  #onProbed = event => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    if (detail?.selection !== this.#selection || !this.#isListed(detail?.fileIndex) ||
        !isMetadataDuration(detail?.durationSeconds)) return;
    const oldDuration = this.#durations.get(detail.fileIndex);
    const oldLanguages = this.#audioLanguages.get(detail.fileIndex) ?? [];
    this.#durations.set(detail.fileIndex, detail.durationSeconds);
    if (Array.isArray(detail.audioLanguages)) {
      this.#audioLanguages.set(detail.fileIndex, detail.audioLanguages.filter((code) => typeof code === "string").slice(0, 16));
    }
    const nextLanguages = this.#audioLanguages.get(detail.fileIndex) ?? [];
    if (oldDuration !== detail.durationSeconds || JSON.stringify(oldLanguages) !== JSON.stringify(nextLanguages)) this.#retryWithDuration();
  };

  /**
   * What identification is told besides names: the category the torrent states
   * and, for one file, its hash, what it states about its work, and which file
   * it is — by which the server keeps what the file states for the next viewer.
   * All are optional and absent unless known.
   *
   * @param {number} [fileIndex]
   */
  #evidence(fileIndex) {
    const fingerprint = fileIndex === undefined ? undefined : this.#fingerprints.get(fileIndex);
    const durationSeconds = this.#durations.get(fileIndex);
    const measuredEpisode = isMetadataDuration(durationSeconds) ? measuredEpisodeOf(this.#itemsByIndex.get(fileIndex)?.episode) : null;
    const container = fileIndex === undefined ? null : containerEvidence(this.#containers.get(fileIndex));
    const infoHash = typeof this.#contents?.infoHash === "string" ? this.#contents.infoHash.toLowerCase() : "";
    const source = fileIndex !== undefined && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(infoHash) ? { infoHash, fileIndex } : null;
    const episodeNumbers = shapeOf(this.#contents) === "series" ? episodeNumbersOf(this.#contents?.items) : [];
    // A series is one work: the audio of any episode probed speaks for it.
    const audioLanguages = shapeOf(this.#contents) === "series"
      ? [...new Set([...this.#audioLanguages.values()].flat())].slice(0, 16)
      : fileIndex === undefined ? [] : this.#audioLanguages.get(fileIndex) ?? [];
    // The address names the work of one file; a series is one work, so any
    // of its files may carry it.
    const record = this.#record && (fileIndex === undefined || this.#recordFileIndex < 0 || fileIndex === this.#recordFileIndex ||
      shapeOf(this.#contents) === "series") ? this.#record : null;
    return {
      ...(this.#category ? { category: this.#category } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(container ? { container } : {}),
      ...(source ? { source } : {}),
      ...(this.#createdAt ? { torrentCreatedAt: this.#createdAt } : {}),
      ...(episodeNumbers.length > 0 ? { episodeNumbers } : {}),
      ...(audioLanguages.length > 0 ? { audioLanguages } : {}),
      ...(isMetadataDuration(durationSeconds) ? { durationSeconds } : {}),
      ...(measuredEpisode ? { measuredEpisode } : {}),
      ...(this.#subtitleEvidence ? { subtitleEvidence: this.#subtitleEvidence } : {}),
      ...(record ? { record: { type: record.type, id: record.id, ...(record.kind ? { kind: record.kind } : {}) } } : {})
    };
  }

  /** What the opened file states about its work arrived from the proxy. */
  #onContainer = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = detail?.fileIndex;
    if (detail?.selection !== this.#selection || !Number.isInteger(fileIndex) || !this.#isListed(fileIndex) ||
        !detail.container || typeof detail.container !== "object") return;
    const changed = this.#keepContainer(fileIndex, detail.container);
    if (!changed) return;
    if (shapeOf(this.#contents) === "undetermined") {
      this.#askedPictures.delete(fileIndex);
      void this.#identifyPicture(this.#selection, fileIndex);
      return;
    } else if (this.#releaseRequest && !this.#hashIdentityAccepted && this.#itemsByIndex.has(fileIndex)) {
      void this.#identifyRelease(this.#selection, this.#releaseRequest);
      return;
    }
    // The work is established without it: the server is only told to keep it.
    const { container, source } = this.#evidence(fileIndex);
    if (container && source) void this.#post("/api/metadata/container", { source, container });
  };

  /** The cover a file carries arrived: it is shown only where no poster is. */
  #onContainerCover = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = detail?.fileIndex;
    if (detail?.selection !== this.#selection || !Number.isInteger(fileIndex) || !(detail.cover instanceof Blob) || this.#covers.has(fileIndex)) return;
    this.#covers.set(fileIndex, { url: URL.createObjectURL(detail.cover), type: detail.cover.type || "image/jpeg" });
    this.#publish();
  };

  /**
   * Keep what a file states about its work, fill its episode title where no
   * provider named the episode, and log where it contradicts what is shown.
   *
   * @param {number} fileIndex
   * @param {object} container
   */
  #keepContainer(fileIndex, container) {
    const changed = JSON.stringify(this.#containers.get(fileIndex)) !== JSON.stringify(container);
    this.#containers.set(fileIndex, container);
    const key = String(fileIndex);
    const stated = containerEpisode(container, this.#itemsByIndex.get(fileIndex)?.episode);
    const shown = this.#episodes[key];
    if (stated && !shown) this.#episodes[key] = stated;
    else if (stated && shown) this.#noteContradiction(fileIndex, shown, stated);
    const work = this.#work?.normalized ?? this.#work;
    const year = containerWorkYear(container, work?.kind);
    if (Number.isInteger(work?.year) && year !== undefined && work.year !== year) {
      console.info(`[media-info] file ${fileIndex} states the year ${year}, the work shown has ${work.year}`);
    }
    this.#publish();
    return changed;
  }

  /**
   * Two statements of one file's episode that disagree: the one shown stays.
   *
   * @param {number} fileIndex
   * @param {{ source?: string, episodes: Array<{ number: number, name: string }> }} shown
   * @param {{ source?: string, episodes: Array<{ number: number, name: string }> }} other
   */
  #noteContradiction(fileIndex, shown, other) {
    const number = (match) => match.episodes.map((episode) => episode.number).join("-");
    const name = (match) => match.episodes.map((episode) => episode.name).join(" / ").trim().toLowerCase();
    const fields = [number(shown) !== number(other) ? "number" : null, name(shown) !== name(other) ? "title" : null].filter(Boolean);
    if (fields.length > 0) {
      console.info(`[media-info] file ${fileIndex}: ${other.source ?? "provider"} states another episode ${fields.join(" and ")} than the ${shown.source ?? "provider"}'s shown`);
    }
  }

  /** The hash of a file arrived: ask again for a release or picture that is still not identified. */
  #onFingerprint = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = detail?.fileIndex;
    if (detail?.selection !== this.#selection || !Number.isInteger(fileIndex) || !this.#isListed(fileIndex)) return;
    const previous = this.#fingerprints.get(fileIndex);
    if (previous?.hash === detail.fingerprint?.hash && previous?.size === detail.fingerprint?.size) return;
    this.#fingerprints.set(fileIndex, detail.fingerprint);
    this.#publish();
    if (this.#hashIdentityAccepted) return;
    if (shapeOf(this.#contents) === "undetermined") {
      this.#askedPictures.delete(fileIndex);
      void this.#identifyPicture(this.#selection, fileIndex);
      return;
    }
    const [item] = this.#contents?.items ?? [];
    if (!this.#releaseRequest || item?.fileIndex !== fileIndex) return;
    void this.#identifyRelease(this.#selection, this.#releaseRequest);
  };

  /** A confirmed OpenSubtitles hash match supplies a direct catalogue lookup, independently of name search. */
  #onHashIdentity = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = detail?.fileIndex;
    const identity = detail?.identity;
    const chosen = this.#facts.get("chosenFile");
    if (detail?.selection !== this.#selection || !Number.isInteger(fileIndex) || !this.#isListed(fileIndex) ||
        !this.#itemsByIndex.has(fileIndex) || (chosen >= 0 && chosen !== fileIndex) ||
        !this.#releaseRequest || this.#hashIdentityAccepted) return;
    const record = Number.isSafeInteger(identity?.tmdbId) && identity.tmdbId > 0 && identity.tmdbId <= 9_999_999_999 && ["movie", "series"].includes(identity.kind)
      ? { type: "tmdb", id: String(identity.tmdbId), kind: identity.kind === "movie" ? "movie" : "tv" }
      : typeof identity?.imdbId === "string" && /^tt\d{1,10}$/u.test(identity.imdbId)
        ? { type: "imdb", id: identity.imdbId }
        : null;
    if (!record) return;
    const key = `${fileIndex}|${record.type}|${record.id}|${record.kind ?? ""}`;
    if (this.#hashIdentityRequests.has(key)) return;
    this.#hashIdentityRequests.add(key);
    void this.#identifyHashIdentity(this.#selection, fileIndex, record, key);
  };

  async #identifyHashIdentity(selection, fileIndex, record, key) {
    const signal = this.#abort?.signal;
    const body = {
      ...this.#releaseRequest,
      ...this.#evidence(fileIndex),
      record,
      hashIdentity: true,
      language: METADATA_LANGUAGE
    };
    const answer = await this.#post("/api/metadata/identify", body);
    if (selection === this.#selection && !signal?.aborted) this.#rememberIdentification("hash-identity", fileIndex, body, answer);
    if (selection !== this.#selection || signal?.aborted) return;
    const chosen = this.#facts.get("chosenFile");
    if (chosen >= 0 && chosen !== fileIndex) {
      this.#hashIdentityRequests.delete(key);
      return;
    }
    if (!this.#itemsByIndex.has(fileIndex) || this.#hashIdentityAccepted || !resolvedHashIdentity(record, answer)) return;
    if (conflictsWithContainer(this.#containers.get(fileIndex), record, answer.work) ||
        conflictsWithContainer(this.#containers.get(this.#releaseEvidenceFile()), record, answer.work)) return;
    const prior = this.#work?.sources;
    const current = catalogueRecordOf(this.#work);
    const next = catalogueRecordOf(answer.work);
    if (prior?.tmdb?.identification === "external-id" && Object.keys(prior.container?.externalIds ?? {}).length &&
        (current?.type !== next?.type || current?.kind !== next?.kind || current?.id !== next?.id)) return;
    const work = answer.work?.normalized ?? answer.work;
    if (shapeOf(this.#contents) === "series" && !["series", "tv"].includes(work?.kind)) return;
    if (["series", "tv"].includes(work?.kind) && (answer.work?.sources?.tmdb || work?.tmdbId) &&
        !seasonsAgree([...this.#itemsByIndex.values()], work)) return;
    this.#releaseSequence += 1;
    this.#hashIdentityAccepted = true;
    this.#acceptWork(answer.work, "hash-identity", body, answer);
    this.#askSeasonsOf(this.#itemsByIndex.keys());
  }

  /**
   * Ask once more when one file's duration is known and the service either
   * found nothing or chose among several works of one title: a film's runtime,
   * or an episode's, tells such works apart. The answer may change the card.
   */
  #retryWithDuration() {
    if (!this.#releaseRequest || this.#hashIdentityAccepted || !["single", "series"].includes(shapeOf(this.#contents))) return;
    void this.#identifyRelease(this.#selection, this.#releaseRequest);
  }

  #onContents = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    if (Number(detail?.selection) !== this.#selection) {
      return;
    }
    this.#contents = withoutFiles(detail?.contents);
    const items = Array.isArray(this.#contents?.items) ? this.#contents.items : [];
    this.#itemsByIndex = new Map(items.map((item) => [item.fileIndex, item]));
    const request = releaseIdentification({
      selectionNames: this.#selectionNames,
      contents: this.#contents ?? {},
      filesByIndex: new Map(this.#facts.get("files").all.map((file) => [file.index, file]))
    });
    this.#publish();
    if (request) {
      this.#releaseRequest = request;
      void this.#identifyRelease(this.#selection, request);
    }
  };

  /** @param {Event} event */
  #onWantFiles = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndexes = Array.isArray(detail?.fileIndexes) ? detail.fileIndexes : [];
    this.#want(fileIndexes.map(Number));
  };

  #onChosenFile = () => {
    const fileIndex = this.#facts.get("chosenFile");
    if (this.#itemsByIndex.has(fileIndex) && this.#durations.has(fileIndex) && shapeOf(this.#contents) === "series") {
      this.#retryWithDuration();
    }
  };

  /** @param {Event} event */
  #onActiveFile = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = Number(detail?.fileIndex);
    if (!Number.isInteger(fileIndex) || fileIndex < 0 || !this.#contents) {
      return;
    }
    if (shapeOf(this.#contents) === "undetermined") {
      void this.#identifyPicture(this.#selection, fileIndex);
      return;
    }
    this.#want([fileIndex]);
  };

  #onReset = () => {
    this.#begin(this.#selection + 1);
  };

  /**
   * Start a new choice: cancel the last one's requests and forget its answers.
   *
   * @param {number} selection
   */
  #begin(selection) {
    this.#abort?.abort();
    this.#abort = new AbortController();
    this.#selection = Number.isInteger(selection) ? selection : this.#selection + 1;
    this.#selectionNames = [];
    this.#releaseRequest = null;
    this.#subtitleEvidence = null;
    this.#releaseSequence += 1;
    this.#workEpoch += 1;
    this.#durations = new Map();
    this.#identificationAttempts = [];
    this.#databaseSearches = new Map();
    this.#audioLanguages = new Map();
    this.#createdAt = null;
    this.#record = null;
    this.#recordFileIndex = -1;
    this.#category = null;
    this.#fingerprints = new Map();
    this.#hashIdentityRequests = new Set();
    this.#hashIdentityAccepted = false;
    this.#containers = new Map();
    for (const { url } of this.#covers.values()) URL.revokeObjectURL(url);
    this.#covers = new Map();
    this.#contents = null;
    this.#itemsByIndex = new Map();
    this.#work = null;
    this.#seasons = {};
    this.#episodes = {};
    this.#pictures = {};
    this.#askedSeasons = new Set();
    this.#askedPictures = new Set();
    this.#wanted = new Set();
    this.#writeMediaInfo(null);
  }

  /** The file which supplies the normal release request's evidence. */
  #releaseEvidenceFile() {
    const [firstItem] = this.#contents?.items ?? [];
    const single = shapeOf(this.#contents) === "single" ? firstItem?.fileIndex : undefined;
    // A series is one work: what any of its episodes states (the series' own
    // title, its season) is evidence for all of them.
    const chosen = this.#facts.get("chosenFile");
    const measured = this.#itemsByIndex.has(chosen) && this.#durations.has(chosen) ? chosen : null;
    return single ?? measured ?? [...this.#containers.keys()].find((index) => this.#itemsByIndex.has(index)) ?? firstItem?.fileIndex;
  }

  /**
   * @param {number} selection
   * @param {{ names: string[], kindHint: "tv" | "movie" | null }} request
   */
  async #identifyRelease(selection, request) {
    const sequence = ++this.#releaseSequence;
    const stating = this.#releaseEvidenceFile();
    const container = this.#containers.get(stating);
    const identifiedRequest = isSelfTitledPlaceholder(container) ? { ...request, kindHint: null } : request;
    const body = { ...identifiedRequest, language: METADATA_LANGUAGE, ...this.#evidence(stating) };
    const answer = await this.#post("/api/metadata/identify", body);
    if (selection === this.#selection) this.#rememberIdentification("release", stating, body, answer);
    if (selection !== this.#selection || sequence !== this.#releaseSequence || this.#hashIdentityAccepted) return;
    if (this.#takeKept(stating, answer)) {
      void this.#identifyRelease(selection, request);
      return;
    }
    if (answer?.status !== "identified") {
      if (answer?.status === "not-found" && answer.ranked?.length > 0 && answer.ranked.every(candidate => candidate.contradiction)) {
        this.#acceptWork(null, "release", body, answer);
      }
      return;
    }
    // A series that the service identifies as a film is a contradiction, not
    // an answer: the proxy has already stated the pictures are episodes.
    const work = answer.work?.normalized ?? answer.work;
    if (shapeOf(this.#contents) === "series" && !["series", "tv"].includes(work?.kind)) {
      return;
    }
    // Nor is a series that lacks the seasons the files name.
    if (["series", "tv"].includes(work?.kind) && (answer.work?.sources?.tmdb || work?.tmdbId) && !seasonsAgree([...this.#itemsByIndex.values()], work)) {
      return;
    }
    this.#acceptWork(answer.work, "release", body, answer);
    this.#askSeasonsOf(this.#wanted);
  }

  #acceptWork(work, phase, request, answer) {
    const before = this.#work;
    this.#work = work;
    if (workIdentityFor({ work: before }, 0) !== workIdentityFor({ work }, 0)) {
      this.#workEpoch += 1;
      const asked = this.#askedSeasons;
      this.#askedSeasons = new Set();
      this.#seasons = {};
      for (const [key, episode] of Object.entries(this.#episodes)) {
        if (episode?.source === "tmdb") delete this.#episodes[key];
      }
      const seasonBefore = seasonResolver(before?.normalized ?? before);
      for (const [fileIndex, item] of this.#itemsByIndex) {
        if (asked.has(seasonBefore(item.episode))) this.#wanted.add(fileIndex);
      }
      logWorkSwitch(before, work, phase, request, answer);
    }
    this.#publish();
  }

  /**
   * What the server kept from an earlier reading of a file, when this page has
   * none of its own yet: a pack's file is identified with what an earlier
   * viewer's proxy read from it, and its episode title fills in the same way.
   *
   * @param {number | undefined} fileIndex
   * @param {{ container?: object | null } | null} answer
   */
  #takeKept(fileIndex, answer) {
    if (!Number.isInteger(fileIndex) || !answer?.container || this.#containers.has(fileIndex)) return false;
    return this.#keepContainer(fileIndex, answer.container);
  }

  /**
   * @param {number} selection
   * @param {number} fileIndex
   */
  async #identifyPicture(selection, fileIndex) {
    if (this.#askedPictures.has(fileIndex)) {
      return;
    }
    this.#askedPictures.add(fileIndex);
    const file = this.#facts.get("files").all.find((one) => one.index === fileIndex);
    const request = pictureIdentification(file, this.#itemsByIndex.get(fileIndex));
    if (request.names.length === 0) {
      return;
    }
    const body = { ...request, language: METADATA_LANGUAGE, ...this.#evidence(fileIndex) };
    const answer = await this.#post("/api/metadata/identify", body);
    if (selection === this.#selection) this.#rememberIdentification("picture", fileIndex, body, answer);
    if (selection !== this.#selection) return;
    if (this.#takeKept(fileIndex, answer)) {
      this.#askedPictures.delete(fileIndex);
      void this.#identifyPicture(selection, fileIndex);
      return;
    }
    if (answer?.status !== "identified") {
      return;
    }
    const before = this.#pictures[String(fileIndex)];
    this.#pictures[String(fileIndex)] = answer.work;
    logWorkSwitch(before, answer.work, "picture", body, answer);
    this.#publish();
  }

  /**
   * @param {number[]} fileIndexes - Anything but an integer is passed over.
   */
  #want(fileIndexes) {
    const wanted = fileIndexes.filter((fileIndex) => Number.isInteger(fileIndex));
    if (!this.#work) {
      for (const fileIndex of wanted) this.#wanted.add(fileIndex);
      return;
    }
    this.#askSeasonsOf(wanted);
  }

  /**
   * Ask for the season each file is in — once per season, with every file of it.
   *
   * @param {Iterable<number>} fileIndexes
   */
  #askSeasonsOf(fileIndexes) {
    const work = this.#work?.normalized ?? this.#work;
    const tmdbId = this.#work?.sources?.tmdb?.tmdbId ?? work?.tmdbId;
    if (!["series", "tv"].includes(work?.kind) || !Number.isInteger(tmdbId)) {
      return;
    }
    const seasonFor = seasonResolver(work);
    let bySeason = null;
    for (const fileIndex of fileIndexes) {
      const season = seasonFor(this.#itemsByIndex.get(fileIndex)?.episode);
      if (season === null || this.#askedSeasons.has(season)) {
        continue;
      }
      this.#askedSeasons.add(season);
      bySeason ??= seasonFilesBySeason([...this.#itemsByIndex.values()], work);
      const files = bySeason.get(season);
      if (files) {
        void this.#matchSeason(this.#selection, this.#workEpoch, tmdbId, season, files);
      }
    }
  }

  /**
   * @param {number} selection
   * @param {number} epoch
   * @param {number} tmdbId
   * @param {number} season
   * @param {object[]} files
   */
  async #matchSeason(selection, epoch, tmdbId, season, files) {
    const answer = await this.#post("/api/metadata/episodes", {
      tmdbId,
      season,
      language: METADATA_LANGUAGE,
      files
    });
    if (selection !== this.#selection || epoch !== this.#workEpoch || answer?.status !== "matched-season") {
      return;
    }
    this.#seasons[String(season)] = answer.season?.name ?? "";
    for (const match of answer.files ?? []) {
      if (match.status === "matched") {
        const found = { source: "tmdb", season, episodes: match.episodes, part: match.part ?? null };
        // An episode title the file stated and the page already shows stays.
        if (this.#episodes[match.key]?.source === "container") this.#noteContradiction(Number(match.key), this.#episodes[match.key], found);
        else this.#episodes[match.key] = found;
      }
    }
    this.#publish();
  }

  #publish() {
    this.#writeMediaInfo({
      selection: this.#selection,
      work: this.#work,
      identification: {
        sources: {
          containers: Object.fromEntries(this.#containers),
          durations: Object.fromEntries(this.#durations)
        },
        normalized: this.#work?.normalized ?? this.#work ?? null,
        databaseSearches: [...this.#databaseSearches.values()],
        attempts: [...this.#identificationAttempts]
      },
      seasons: { ...this.#seasons },
      episodes: { ...this.#episodes },
      pictures: { ...this.#pictures },
      fingerprints: Object.fromEntries(this.#fingerprints),
      containers: Object.fromEntries([...new Set([...this.#containers.keys(), ...this.#covers.keys()])].map((index) => [index, {
        ...(this.#containers.get(index) ?? {}),
        ...(this.#covers.has(index) ? { coverUrl: this.#covers.get(index).url, coverType: this.#covers.get(index).type } : {})
      }])),
      markers: Object.fromEntries([...this.#itemsByIndex].map(([index, item]) => [index, item.episode])),
      releaseName: this.#contents?.name ?? this.#selectionNames[0] ?? ""
    });
  }

  async #identifyPreparation(selection, body) {
    const answer = await this.#post("/api/metadata/identify", body);
    if (selection !== this.#selection) return;
    this.#rememberIdentification("preparation", undefined, body, answer);
  }

  #rememberIdentification(phase, fileIndex, request, answer) {
    const searchKeys = [];
    for (const search of answer?.searches ?? []) {
      const key = `${search.provider ?? "unknown"}|${search.kind ?? ""}|${search.query ?? ""}`;
      this.#databaseSearches.set(key, search);
      searchKeys.push(key);
    }
    this.#identificationAttempts.push({
      phase,
      fileIndex: Number.isInteger(fileIndex) ? fileIndex : null,
      request: JSON.parse(JSON.stringify(request)),
      status: answer?.status ?? "unavailable",
      normalized: answer?.work?.normalized ?? answer?.work ?? null,
      databaseRecords: answer?.work?.sources ?? {},
      ranked: answer?.ranked ?? [],
      searchKeys,
      searches: answer?.searches ?? []
    });
    if (this.#identificationAttempts.length > 16) this.#identificationAttempts.shift();
    if (this.#databaseSearches.size > 128) this.#databaseSearches.delete(this.#databaseSearches.keys().next().value);
    this.#publish();
  }

  /**
   * One request to the metadata service. Any failure is an absent answer.
   *
   * @param {string} path
   * @param {object} body
   * @returns {Promise<any>}
   */
  async #post(path, body) {
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify(body),
        signal: this.#abort?.signal
      });
      return response.ok && response.status !== 204 ? await response.json() : null;
    } catch {
      // silent-ok: film metadata is decoration over playback. A failed or
      // cancelled request leaves the release's own names on screen, which is
      // exactly what the page showed before this existed.
      return null;
    }
  }
}

/** An identified result from the name fallback is not the independent hash lookup. */
function resolvedHashIdentity(record, answer) {
  const selection = answer?.diagnostics?.selection;
  if (answer?.status !== "identified" || selection?.identification !== "external-id" || selection.hashIdentityMatched === false) return false;
  const found = catalogueRecordOf(answer.work);
  if (!found) return false;
  return record.type === "tmdb" ? found.type === "tmdb" && found.kind === record.kind && found.id === record.id
    : selection.hashIdentityMatched === true;
}

/** New explicit container evidence has authority even before its own answer arrives. */
function conflictsWithContainer(container, record, work) {
  const ids = containerExternalIds(container?.externalIds);
  if (ids.tmdb) {
    const found = catalogueRecordOf(work);
    return found?.type !== "tmdb" || found.kind !== ids.tmdb.kind || found.id !== String(ids.tmdb.id);
  }
  if (ids.imdb) return ids.imdb !== (record.type === "imdb" ? record.id : work.sources?.tmdb?.imdbId);
  // The returned TMDB record carries no TVDB ID to prove that it agrees.
  return ids.tvdb !== undefined;
}

const IDENTIFICATION_REASONS = ["external-id", "exact", "prefix", "alternative", "episodes", "scored", "anilist"];
const RUNTIME_SCOPES = ["film", "numbered-episode", "series-aggregate", "unknown"];

/** Log only a committed catalogue change, never names, URLs or evidence values. */
function logWorkSwitch(before, after, phase, request, answer) {
  const label = work => {
    const record = catalogueRecordOf(work);
    return record && /^(?:tt)?\d{1,10}$/u.test(record.id) ? `${record.type}:${record.kind ?? "unknown"}:${record.id}` : null;
  };
  const old = label(before);
  const next = label(after);
  if (!old || !next || old === next) return;
  const { identification, runtimeScope } = answer.diagnostics?.selection ?? {};
  console.info(`[media-info] work-switch ${JSON.stringify({
    phase, old, next,
    evidence: { duration: isMetadataDuration(request.durationSeconds), numbered: Boolean(request.measuredEpisode),
      container: Boolean(request.container), fingerprint: Boolean(request.fingerprint), record: Boolean(request.record) },
    ...(IDENTIFICATION_REASONS.includes(identification) ? { identification } : {}),
    ...(RUNTIME_SCOPES.includes(runtimeScope) ? { runtimeScope } : {})
  })}`);
}

/**
 * The proxy's answer about a release without its file list, which is the
 * page's fact `files` and is held there alone.
 *
 * @param {object | null | undefined} contents
 * @returns {object | null}
 */
function withoutFiles(contents) {
  if (!contents) return null;
  const { files: _files, ...rest } = contents;
  return rest;
}

function bootstrapMediaInfo() {
  new MediaInfoController();
}

if (document.readyState !== "loading") {
  bootstrapMediaInfo();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapMediaInfo, { once: true });
}
