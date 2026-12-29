/** @import { ProxyTransport } from './proxy-transport.js' */

import { PLAYER_EVENTS } from "../shared/events.js";
import { browserCaptureAgeRange, progressSnapshotAgeRange, proxyInputAgeRange, hasCaptureClock } from "./progress-snapshot-age.js";
import { pauseWithoutIntent, viewerHasStopped } from "./playback-intent.js";
import { pickWebSeedUrl, probeWebSeed } from "./webseed.js";
import { bufferedAheadSeconds as measureBufferedAheadSeconds } from "./buffer-metrics.js";
import { getEstimatedLinkMbps, getLatestLinkReading, startNetReporter, stopNetReporter } from "./net-report.js";
import { NoCapacityError, OutputUnavailableError } from "./proxy-outcome.js";
import { pictureSizeOf } from "./visible-picture.js";
import { FrameForecastEvidence } from "./frame-forecast-evidence.js";
import { VIEWER_ID } from "./viewer-id.js";
import { waitTrace } from "./wait-trace.js";

/** The longest the page waits, in ms, before it asks again for what the proxy is still making. A chosen number. */
const LONGEST_ASK_WAIT_MS = 3000;

function fileAtIndex(files, fileIndex) {
  return Array.isArray(files)
    ? files.find((file) => file?.index === fileIndex) ?? null
    : null;
}

/** @returns {string} What this browser calls itself; empty outside a browser. */
function pageUserAgent() {
  return typeof navigator === "object" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
}

export class TorrentSession {
  #sourcePlayback = null;
  /**
   * Stops the last `restateFile`: another one, or a file being opened, names
   * the viewer's file after it, and the proxy keeps the file named last.
   * @type {AbortController | null}
   */
  #fileRestatement = null;
  /** @type {(() => void) | null} */
  #seekCleanup = null;

  /**
   * How many times this viewer has left a position, raised when THEY seek.
   *
   * IT IS THE PAGE'S, and that is the whole point of it being here. A seek
   * begins on this side — it is `video.currentTime` after a scrub — and every
   * request that follows is issued from this side too. So the number that says
   * "which viewing this request belongs to" can only be stamped where the
   * request is built; a proxy that assigned its own current value at the moment
   * a request ARRIVED would put a request made just before a seek into the
   * generation that came after it, and answer it as though it were current.
   *
   * The proxy is TOLD this number rather than counting its own, so there is one
   * of it. Monotonic: the proxy never takes a lower one.
   *
   * @type {number}
   */
  #viewGeneration = 0;

  /** Which viewing a request issued now belongs to. @returns {number} */
  get viewGeneration() {
    return this.#viewGeneration;
  }

  /**
   * The last generation whose refusal by the proxy was logged: one line per
   * generation, however often the progress poll is refused in it.
   * @type {number | null}
   */
  #refusalLoggedFor = null;

  /** @param {number} generation */
  #noteGenerationRefused = generation => {
    if (this.#refusalLoggedFor === generation) return;
    this.#refusalLoggedFor = generation;
    console.warn(`[progress] proxy refused generation ${generation} of the current viewing (409)`);
  };

  #frameEvidence;

  constructor(onLog, getFrameScope = () => null, frameEvidence = new FrameForecastEvidence(getFrameScope)) {
    this.#frameEvidence = frameEvidence;
    this.onLog = onLog;
    this.current = null;
    /**
     * The source keys the page registered, per connection: the proxy keeps a registration in its process memory, so it
     * holds for the connection it was made over and for no other.
     * @type {Map<import("./webrtc-proxy.js").WebRtcProxy | string, Map<string, string>>}
     */
    this.registeredSourceKeys = new Map();
    this.consumerId = VIEWER_ID;
    this.abortController = new AbortController();
    /**
     * Maps transcode sessionId → ProxyTransport that owns the session.
     * @type {Map<string, import("./proxy-transport.js").ProxyTransport>}
     */
    this.activeTranscodeSessions = new Map();
    /**
     * How to poll the most recently created transcode session's progress.
     * @type {{ progressUrl: string, fetchFn: (url: string, options?: object) => Promise<Response> } | null}
     */
    this.activeProgressPoll = null;
    /**
     * The transcode session the viewer is watching, as opposed to any that have
     * not been released yet, and the start that made it (`startAgain`).
     * @type {{ sessionId: string, transport: import("./proxy-transport.js").ProxyTransport, start?: { fileIndex: number, transcodeVideo: boolean, options: object } } | null}
     */
    this.currentTranscodeSession = null;
    /**
     * The soundtrack this page has told the proxy it is listening to, and
     * whether its browser needs it re-encoded — as stated, not as the proxy
     * then decided. Restated after a reconnect; see `restateSoundtrack`.
     * @type {{ trackIndex: number, transcode: boolean } | null}
     */
    this.statedSoundtrack = null;
  }

  /**
   * The page has switched to another soundtrack in place.
   *
   * @param {number} trackIndex
   * @param {boolean | null} transcode - What it told the proxy for that track;
   *   null when it said nothing, and then the proxy kept what it needed for the
   *   track before, which is what is kept here too.
   * @returns {void}
   */
  noteSoundtrackStated(trackIndex, transcode) {
    if (!Number.isInteger(trackIndex) || trackIndex < 0) {
      return;
    }
    this.statedSoundtrack = {
      trackIndex,
      transcode: typeof transcode === "boolean" ? transcode : this.statedSoundtrack?.transcode === true
    };
  }

  /**
   * Tell the proxy again which soundtrack this viewer is listening to, through
   * the given connection, and say whether it was recorded.
   *
   * The proxy forgets a viewer when their last connection closes, and a viewer
   * it does not know is sent the sound as it is: on 2026-09-28 a reconnect
   * turned a soundtrack re-encoded to AAC into a copy under the same address,
   * and the player ended its audio stream. This is said before the player loads
   * anything on the new connection.
   *
   * @param {number} positionSeconds - Where the viewer is.
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @returns {Promise<"recorded" | "nothing-to-restate" | "failed">}
   *   `recorded`: the proxy answered that it keeps the track and its mode —
   *   ready (204) or still being made (503 with `warming: true`).
   *   `nothing-to-restate`: no separate soundtrack on this session (404), or
   *   no session. Anything else — another 503, a 500, no answer — is `failed`:
   *   nothing says the choice was kept.
   */
  async restateSoundtrack(positionSeconds, transport) {
    const current = this.currentTranscodeSession;
    const stated = this.statedSoundtrack;
    if (!current || !stated || !transport) {
      return "nothing-to-restate";
    }
    const position = Number.isFinite(positionSeconds) && positionSeconds > 0 ? positionSeconds : 0;
    const path =
      `/transcode/${encodeURIComponent(current.sessionId)}/a/${stated.trackIndex}/warm` +
      `?position=${position.toFixed(3)}&consumer=${encodeURIComponent(this.consumerId)}` +
      `&transcode=${stated.transcode ? 1 : 0}`;
    try {
      const response = await transport.fetch(path, { signal: this.abortController.signal });
      if (response.status === 204) {
        return "recorded";
      }
      if (response.status === 404) {
        return "nothing-to-restate";
      }
      if (response.status === 503) {
        const body = await response.json().catch(() => null);
        return body?.warming === true ? "recorded" : "failed";
      }
      return "failed";
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      console.debug(
        `[torrent-tv] restating soundtrack ${stated.trackIndex} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return "failed";
    }
  }

  /**
   * Tell the proxy again which file this viewer watches and where they are,
   * through the given connection, and say whether it took it.
   *
   * The proxy forgets a viewer when their last connection closes, and the
   * playback plan is the only request by which it records a viewer's file; it
   * refuses a subtitle choice for a file it does not hold as selected
   * (torrent-tv/meta#261). The plan it answers is not used. Neither
   * `wantsToPlay` nor `waitForReady` is sent: the first would mark a playing
   * viewer as waiting, the second would hold the answer.
   *
   * @param {number} fileIndex
   * @param {() => number} positionNow - Reads where the viewer is, in seconds.
   *   Called once the source is registered: that is a request of its own on a
   *   new connection, and a position read before it would undo on the proxy a
   *   seek made meanwhile.
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @returns {Promise<"restated" | "refused">} `refused` also when the request
   *   failed. Rejects only with an abort.
   */
  async restateFile(fileIndex, positionNow, transport) {
    this.#fileRestatement?.abort();
    this.#fileRestatement = new AbortController();
    // Taken before the registration, so that an abort during it also stops the statement.
    const signal = AbortSignal.any([this.abortController.signal, this.#fileRestatement.signal]);
    try {
      const sourceKey = await this.registerSourceOnProxy(transport);
      const positionSeconds = positionNow();
      const response = await transport.fetch("/api/playback-plan", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        signal,
        body: JSON.stringify({
          sourceKey,
          fileIndex,
          userAgent: pageUserAgent(),
          consumerId: this.consumerId,
          positionSeconds: Number.isFinite(positionSeconds) && positionSeconds > 0 ? positionSeconds : 0
        })
      });
      if (!response.ok) {
        throw new Error(`the proxy answered ${response.status}`);
      }
      return "restated";
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      // The message may be the proxy's, untrusted: escaped for a log line.
      console.debug(
        `[torrent-tv] restating file ${fileIndex} failed: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`
      );
      return "refused";
    }
  }

  /**
   * The progress of the session on screen, read through the given connection
   * rather than the one the page is using — how a connection raised beside a
   * silent one proves the session is still there before it is adopted.
   * Rejects with `NoCapacityError` when the proxy refuses the wait.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @returns {Promise<object | null>}
   */
  async fetchActiveTranscodeProgressVia(transport) {
    const poll = this.activeProgressPoll;
    if (!poll || typeof poll.progressUrl !== "string" || poll.progressUrl.length === 0 || !transport) {
      return null;
    }
    const fetchVia = (url, fetchOptions) => {
      const parsed = new URL(url);
      return transport.fetch(parsed.pathname + parsed.search, fetchOptions);
    };
    return fetchTranscodeProgress(this.#progressUrlForGeneration(poll.progressUrl), this.abortController.signal,
      fetchVia, () => this.#viewGeneration, this.#noteGenerationRefused);
  }

  clear(options = {}) {
    const preferBeacon = options?.preferBeacon === true;
    const reason = typeof options?.reason === "string" ? options.reason : "";
    // Tear down the active stream but keep `current` (the parsed torrent
    // details) when the caller wants the playlist to stay usable — e.g. after a
    // failed episode, so re-picking another episode re-enters the loading flow
    // instead of hitting a null `current` and silently doing nothing.
    const keepSource = options?.keepSource === true;
    if (this.#seekCleanup) {
      this.#seekCleanup();
      this.#seekCleanup = null;
    }
    this.abortPendingRequests();
    this.releaseActiveTranscodeSessions({ preferBeacon, reason });
    this.#sourcePlayback = null;
    if (!keepSource) {
      this.current = null;
    }
    // The registrations of every connection are dropped — a re-pick reconnects a fresh proxy and re-registers.
    this.registeredSourceKeys.clear();
    this.activeProgressPoll = null;
    this.currentTranscodeSession = null;
    this.statedSoundtrack = null;
  }

  /**
   * Fetch the latest progress snapshot for the most recently created transcode
   * session. Lets callers keep updating the UI while the first segment is being
   * produced/buffered, after `waitForHlsPlaylist` has already returned.
   * Rejects with `NoCapacityError` when the proxy refuses the wait.
   *
   * @returns {Promise<object | null>}
   */
  async fetchActiveTranscodeProgress() {
    const poll = this.activeProgressPoll;
    if (!poll || typeof poll.progressUrl !== "string" || poll.progressUrl.length === 0) {
      return null;
    }
    return this.#readFrameProgress(poll.progressUrl, this.abortController.signal, poll.fetchFn, poll);
  }

  #readFrameProgress(url, signal, fetchFn, poll) {
    const parsed = new URL(this.#progressUrlForGeneration(url));
    const generation = this.#viewGeneration;
    const valid = () => poll === this.activeProgressPoll && this.#viewGeneration === generation && !signal?.aborted;
    const request = this.#frameEvidence.begin(parsed.searchParams, { phase: "active", generation, sourceKey: poll?.sourceKey, fileIndex: poll?.fileIndex, current: valid });
    return fetchTranscodeProgress(parsed.toString(), signal, fetchFn, () => this.#viewGeneration,
      this.#noteGenerationRefused, this.#frameEvidence, request);
  }

  #progressUrlForGeneration(url) {
    const parsed = new URL(url);
    if (parsed.pathname.includes("/api/transcode-sessions/") && parsed.pathname.endsWith("/progress")) {
      parsed.searchParams.set("generation", String(this.#viewGeneration));
    }
    return parsed.toString();
  }

  /**
   * Ask the proxy to prepare a quality rung before the player is told to
   * switch to it.
   *
   * A rung is an encoder that does not exist until it is asked for, so
   * switching first and waiting second shows a spinner for as long as its first
   * segment takes to make. Asking first moves that wait behind the picture that
   * is still playing.
   *
   * Best effort by design: a rung that is not ready in time is not a reason to
   * refuse the viewer their switch — it only means they wait where they would
   * have waited anyway.
   *
   * @param {number} height
   * @param {number} positionSeconds
   * @returns {Promise<{ ready: boolean, unavailable: OutputUnavailableError | null }>}
   *   Whether the rung reported itself ready, and — when the proxy answered
   *   that nothing at that height suits this viewer's link — why.
   */
  async prepareQualityVariant(height, positionSeconds, signal = null) {
    const current = this.currentTranscodeSession;
    if (!current || !this.activeTranscodeSessions.has(current.sessionId) || !Number.isFinite(positionSeconds)) {
      return { ready: false, unavailable: null };
    }
    const { sessionId, transport } = current;
    const path =
      `/transcode/${encodeURIComponent(sessionId)}/v/${height}/warm` +
      `?position=${positionSeconds.toFixed(3)}&consumer=${encodeURIComponent(this.consumerId)}`;
    const response = await transport.fetch(path, {
      signal: signal ? AbortSignal.any([signal, this.abortController.signal]) : this.abortController.signal
    });
    if (response.status === 204) return { ready: true, unavailable: null };
    let body;
    try { body = await response.json(); }
    catch { /* silent-ok: an invalid body still produces the explicit HTTP error below. */ }
    if (response.status === 409 && body?.outcome === "output-unavailable") {
      return { ready: false, unavailable: new OutputUnavailableError(body) };
    }
    const error = new Error(body?.error || `Quality preparation failed (${response.status}).`);
    error.code = body?.reason ?? "quality-preparation-failed";
    error.canRetry = body?.canRetry === true;
    throw error;
  }

  /**
   * Ask the proxy to have an audio track ready at a position before the player
   * is told to change to it.
   *
   * The player discards the audio it holds the moment it changes track, and it
   * cannot show a frame until the new track covers the playhead — so switching
   * first and producing second shows the track's cold start as a spinner over a
   * stopped picture. The same reason the quality rung above is prepared.
   *
   * @param {number} trackIndex
   * @param {number} positionSeconds
   * @param {boolean | null} [browserNeedsTranscode] - Whether this browser
   *   cannot play THAT track's codec as it stands; null leaves it unsaid.
   * @returns {Promise<"ready" | "unsupported" | false>} "ready" once the piece at
   *   the position exists — the proxy holds the answer until then; "unsupported"
   *   when the session has no such track; false when there is no live session
   *   to prepare it on.
   */
  async prepareAudioTrack(trackIndex, positionSeconds, browserNeedsTranscode = null, signal = null) {
    const current = this.currentTranscodeSession;
    if (!current || !this.activeTranscodeSessions.has(current.sessionId) || !Number.isFinite(positionSeconds)) {
      return false;
    }
    const { sessionId, transport } = current;
    const path =
      `/transcode/${encodeURIComponent(sessionId)}/a/${trackIndex}/warm` +
      `?position=${positionSeconds.toFixed(3)}&consumer=${encodeURIComponent(this.consumerId)}` +
      // What this browser needs for THAT track — the one it is moving to, not
      // the one it is on. The proxy decides how the track is produced from it.
      (browserNeedsTranscode === null ? "" : `&transcode=${browserNeedsTranscode ? 1 : 0}`);
    const response = await transport.fetch(path, { signal: signal ? AbortSignal.any([signal, this.abortController.signal]) : this.abortController.signal });
    if (response.status === 204) return "ready";
    if (response.status === 404) return "unsupported";
    let details;
    try { details = await response.json(); } catch { /* silent-ok: the HTTP status below still produces an explicit preparation error. */ }
    const error = new Error(details?.error || `Audio preparation failed (${response.status}).`);
    error.canRetry = details?.canRetry === true;
    throw error;
  }

  /**
   * Tell the proxy where the viewer seeked to.
   *
   * The proxy cannot work this out for itself. A single seek leaves ~25
   * concurrent segment requests outstanding across a wide span (measured
   * 2026-08-02), so "the segment the player asked for last" is noise — acting
   * on it caused nine encoder restarts in one minute and a ~70 s seek. The
   * position exists only here, in `video.currentTime` once the scrub ends.
   *
   * Same split as Jellyfin (`startTimeTicks`) and webtor (`?t=`): requests
   * fetch data, this states intent. Best-effort — a lost report only means the
   * encoder keeps producing where it already is.
   *
   * @param {number} positionSeconds - Absolute position on the source timeline.
   * @returns {Promise<{ told: number, addressed: number }>} `addressed`: the
   *   sessions held when the seek was made, or one for a source playback.
   *   `told`: those of them that answered with success; only they hold the
   *   seek's generation. With none addressed, the proxy learns the generation
   *   from the next session start.
   */
  async reportSeek(positionSeconds) {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
      return { told: 0, addressed: 0 };
    }
    // A NEW VIEWING BEGINS HERE, before anything is sent, because every request
    // this page issues from now on belongs to it — including the ones that race
    // this notification out. Raised once for the seek, not once per session:
    // the viewer moved, and the several sessions they hold are one viewing.
    this.#viewGeneration += 1;
    const generation = this.#viewGeneration;
    const sessions = Array.from(this.activeTranscodeSessions.entries());
    let told = 0;
    if (sessions.length === 0 && this.#sourcePlayback) {
      const { transport, reportPath } = this.#sourcePlayback;
      const response = await transport.fetch(reportPath, {
        method: "POST", signal: this.abortController.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consumerId: this.consumerId, positionSeconds, seek: true, generation,
          playing: pictureIsMoving(), waiting: viewerIsWaiting(), bufferedAheadSec: bufferedAheadSecondsForReporter() })
      });
      // Counted only when taken: a refused report leaves the proxy on the old generation.
      if (response.ok) {
        told += 1;
      } else {
        console.warn(`[torrent-tv][seek] the proxy was not told about the seek to ${positionSeconds.toFixed(1)}s ` +
          `(source playback): report refused (${response.status})`);
      }
      return { told, addressed: 1 };
    }
    for (const [sessionId, transport] of sessions) {
      if (await this.#sendSeek(sessionId, transport, positionSeconds, generation)) told += 1;
    }
    return { told, addressed: sessions.length };
  }

  /**
   * Send one session the `/seek` of a viewing: its position and generation.
   *
   * @param {string} sessionId
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {number} positionSeconds
   * @param {number} generation
   * @returns {Promise<boolean>} Whether the session answered with success.
   * @throws When the session on screen was not told.
   */
  async #sendSeek(sessionId, transport, positionSeconds, generation) {
    const path = `/api/transcode-sessions/${encodeURIComponent(sessionId)}/seek`;
    const init = {
      method: "POST",
      signal: this.abortController.signal,
      headers: { "Content-Type": "application/json" },
      // Who moved. A session can serve several viewers, and the seeking
      // viewer's own position has to move with them or the proxy judges
      // their next request against where they were before the jump.
      body: JSON.stringify({ positionSeconds, consumerId: this.consumerId, generation })
    };
    try {
      const response = !transport.isHttp
        ? await transport.fetch(path, init)
        : await fetch(new URL(path.slice(1), ensureTrailingSlash(transport.baseUrl)), init);
      if (!response.ok) throw new Error(`Seek request failed (${response.status}): ${await response.text()}`);
      return true;
    } catch (error) {
      // Best-effort in the sense that nothing is retried — but not silent.
      // This is the ONE message that repositions the encoder (every other
      // request only fetches data), so a seek that never arrives leaves the
      // viewer waiting on segments nobody is producing, and the proxy's log
      // shows a perfectly healthy run at the old position. The two sides then
      // disagree about where the viewer is, with nothing to say why.
      // Which session, and whether it is the one on screen: the loop covers
      // every session still held, and a previous episode's session can be
      // among them until it is released.
      const onScreen = this.currentTranscodeSession?.sessionId === sessionId;
      console.warn(
        `[torrent-tv][seek] the proxy was not told about the seek to ${positionSeconds.toFixed(1)}s ` +
        `(session ${sessionId.slice(0, 8)}${onScreen ? ", on screen" : ", not on screen"}): ` +
        `${error instanceof Error ? error.message : String(error)}`
      );
      if (onScreen) throw error;
      return false;
    }
  }

  /**
   * Tell the proxy that a delivered fragment sits far from the edge of what is
   * buffered — the earliest evidence that a stream is coming apart.
   *
   * The player already detects this and has only ever written it to the
   * console. It is worth sending because only the PROXY can say what it means:
   * it knows which boundary the segment it produced actually holds, and whether
   * that is the one its number claims. Measured 2026-08-21, this fired four
   * times across half a minute — naming the gap in seconds — while the buffer
   * stood still, before hls.js gave up and jumped the picture forward.
   *
   * Best-effort and quiet: a report about a stall must not add to one. Sent
   * only for the session on screen, because a fragment of an episode nobody is
   * watching says nothing about anybody's playback.
   *
   * @param {{ sn: number, track?: string, fragStartSec: number, bufferEndSec: number, currentTimeSec: number }} report
   * @returns {Promise<void>}
   */
  async reportFragmentFar(report) {
    const sessionId = this.currentTranscodeSession?.sessionId;
    const transport = sessionId ? this.activeTranscodeSessions.get(sessionId) : null;
    if (!sessionId || !transport) {
      return;
    }
    const path = `/api/transcode-sessions/${encodeURIComponent(sessionId)}/fragment-far`;
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report)
    };
    try {
      if (!transport.isHttp) {
        await transport.fetch(path, init);
      } else {
        await fetch(new URL(path.slice(1), ensureTrailingSlash(transport.baseUrl)), init);
      }
    } catch {
      // silent-ok: this is a diagnostic about a stream already in trouble, and
      // nothing downstream depends on it arriving.
    }
  }

  abortPendingRequests() {
    this.abortController.abort();
    this.abortController = new AbortController();
  }

  releaseActiveTranscodeSessions(options = {}) {
    const preferBeacon = options?.preferBeacon === true;
    const reason = typeof options?.reason === "string" ? options.reason : "";
    // The viewer net reporter lives exactly as long as the session it feeds.
    stopNetReporter();
    if (this.activeTranscodeSessions.size === 0) {
      return;
    }
    const sessions = Array.from(this.activeTranscodeSessions.entries());
    this.activeTranscodeSessions.clear();
    for (const [sessionId, transport] of sessions) {
      // [evt] TEMPORARY: timestamped session lifecycle for log correlation.
      // The id is the proxy's answer, untrusted: escaped for a log line.
      console.debug(
        `[evt] ${nowHms()} transcode-session release id=${JSON.stringify(sessionId.slice(0, 8))} reason=${reason || "(none)"}`
      );
      // WebRTC transport: fire-and-forget is unreliable on unload events,
      // and the proxy session expires when the data channel closes anyway.
      if (!transport.isHttp) {
        void transport.fetch(
          `/api/transcode-sessions/${encodeURIComponent(sessionId)}/release`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ consumerId: this.consumerId, reason })
          }
        ).catch(() => undefined);
        continue;
      }

      const endpoint = new URL(
        `api/transcode-sessions/${encodeURIComponent(sessionId)}/release`,
        ensureTrailingSlash(transport.baseUrl)
      );
      const payload = JSON.stringify({
        consumerId: this.consumerId,
        reason
      });
      if (preferBeacon && canUseSendBeacon()) {
        const body = new Blob([payload], { type: "application/json" });
        const sent = navigator.sendBeacon(endpoint.toString(), body);
        if (sent) {
          continue;
        }
      }
      void fetch(endpoint, {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json"
        },
        body: payload
      }).catch(() => undefined);
    }
  }

  openParsedTorrentDetails({ fileName, torrentBytes, meta }) {
    if (!(torrentBytes instanceof Uint8Array)) {
      throw new Error("torrentBytes must be Uint8Array.");
    }
    if (!meta || typeof meta !== "object" || !Array.isArray(meta.files)) {
      throw new Error("meta must contain parsed torrent details.");
    }
    const sourceName = typeof fileName === "string" && fileName.length > 0 ? fileName : meta.name;
    this.onLog(`Using pre-parsed torrent: ${sourceName}`);
    const torrentSourceBase64 = bytesToBase64(torrentBytes);
    this.current = {
      type: "torrent",
      sourceType: "torrent",
      sourceValue: torrentSourceBase64,
      ...meta
    };
    return this.current;
  }

  /** What a proxy must take of the torrent in hand; null for a magnet link, whose description is not known yet. */
  torrentSize() {
    const { sourceType, sourceValue, values } = this.current ?? {};
    return sourceType === "torrent" ? { bodyBytes: sourceValue.length, values } : null;
  }

  /**
   * Open a magnet link as the current source. The file list is unknown until
   * the proxy fetches the metadata from the swarm — the caller enriches
   * `current.name` / `current.files` / `current.isMultiFile` afterwards.
   *
   * @param {{ magnetUri: string }} params
   * @returns {object} The minimal `current` record.
   */
  openMagnetDetails({ magnetUri }) {
    if (typeof magnetUri !== "string" || !/^magnet:\?/i.test(magnetUri.trim())) {
      throw new Error("Not a magnet URI.");
    }
    this.onLog("Using magnet link source.");
    this.current = {
      type: "torrent",
      sourceType: "magnet",
      sourceValue: magnetUri.trim(),
      name: "",
      files: [],
      isMultiFile: false,
      webSeeds: []
    };
    return this.current;
  }

  /**
   * Start playback of a torrent file.
   *
   * Prefers direct webseed playback when a webseed URL is available.
   * Falls back to proxy direct streaming when a transport is supplied.
   *
   * @param {number} fileIndex
   * @param {HTMLVideoElement} videoElement
   * @param {{ transport?: ProxyTransport }} [options]
   * @returns {Promise<{ mode: "webseed" } | { mode: "proxy-direct", sourceKey: string }>}
   */
  async streamFileToVideo(fileIndex, videoElement, options = {}) {
    if (!this.current || this.current.type !== "torrent") {
      throw new Error("Only parsed .torrent file can be streamed in this mode.");
    }

    const file = fileAtIndex(this.current.files, fileIndex);
    if (!file) {
      throw new Error("File not found in torrent metadata.");
    }
    if (!file.isVideo) {
      throw new Error("Selected file is not a video.");
    }

    const fileUrl = pickWebSeedUrl(file, this.current.webSeeds, this.current.isMultiFile);
    const transport = options.transport ?? null;

    if (fileUrl) {
      const probe = await probeWebSeed(fileUrl, { signal: this.abortController.signal });
      if (!probe.supportsRange) {
        this.onLog("Webseed does not report Accept-Ranges: bytes.");
      }

      this.onLog(`Streaming from webseed: ${new URL(fileUrl).origin}`);
      videoElement.pause();
      videoElement.src = fileUrl;
      videoElement.load();
      await videoElement.play().catch(() => undefined);
      return { mode: "webseed" };
    }

    if (!transport) {
      throw new Error("No webseed and no selected proxy client.");
    }

    const sourceKey = await this.registerSourceOnProxy(transport);
    const directProxyUrl = this.buildDirectProxyUrl(transport, sourceKey, fileIndex);
    this.onLog(`Streaming from proxy client: ${new URL(directProxyUrl).origin}`);
    await this.playFromUrl(videoElement, directProxyUrl);
    return { mode: "proxy-direct", sourceKey };
  }

  /**
   * Start HLS transcode playback.
   *
   * Registers the torrent source on the proxy, creates a transcode session,
   * waits for the HLS playlist to be ready, then delegates to `playHls`.
   *
   * @param {number} fileIndex
   * @param {HTMLVideoElement} videoElement
   * @param {{
   *   transport: ProxyTransport,
   *   sourceKey?: string,
   *   playHls: (videoElement: HTMLVideoElement, manifestUrl: string) => Promise<void>,
   *   onTranscodeProgress?: (progress: object) => void | Promise<void>,
   *   transcodeVideo?: boolean,
   *   transcodeAudio?: boolean,
   *   visiblePicture?: { width: number, height: number } | null,
   *   getVisiblePicture?: () => { width: number, height: number } | null,
   *   getPlayingHeight?: () => number,
   *   getBufferLimitSeconds?: () => number | null,
   *   getRequestStreams?: (now: number) => object | null
   * }} options
   * @returns {Promise<{ mode: "proxy-hls", offeredHeights: number[] | null }>}
   */
  async streamFileToVideoWithAudioTranscode(fileIndex, videoElement, options = {}) {
    if (!this.current || this.current.type !== "torrent") {
      throw new Error("Only parsed .torrent file can be streamed in this mode.");
    }
    const file = fileAtIndex(this.current.files, fileIndex);
    if (!file || !file.isVideo) {
      throw new Error("Selected file is not a video.");
    }

    const transport = options.transport ?? null;
    if (!transport) {
      throw new Error("Proxy transport is required for audio transcode.");
    }
    const playHls = typeof options.playHls === "function" ? options.playHls : null;
    if (!playHls) {
      throw new Error("HLS player function is required.");
    }
    const onTranscodeProgress =
      typeof options.onTranscodeProgress === "function" ? options.onTranscodeProgress : null;
    const transcodeVideo = options.transcodeVideo === true;
    const transcodeAudio = options.transcodeAudio === true;
    const visiblePicture = pictureSizeOf(options.visiblePicture);
    const audioTrackIndex =
      Number.isInteger(options.audioTrackIndex) && options.audioTrackIndex > 0
        ? options.audioTrackIndex
        : 0;

    const sourceKey =
      typeof options.sourceKey === "string" && options.sourceKey.length > 0
        ? options.sourceKey
        : await this.registerSourceOnProxy(transport);
    const allocationPosition = options.getStartPositionSeconds?.() ?? options.startPositionSeconds ?? 0;
    const { playlistUrl, variantHeight, offeredHeights, lookaheadSeconds, mediaPlaylistUrl, sessionId, statedGeneration } =
      await this.tryCreateTranscodeSession(
      transport,
      sourceKey,
      fileIndex,
      onTranscodeProgress,
      transcodeVideo,
      {
        transcodeAudio,
        visiblePicture,
        audioTrackIndex,
        // Where the proxy must start encoding. Without it a resume told only
        // hls.js, which then asked for a segment the encoder had never been
        // told to make.
        startPositionSeconds: allocationPosition,
        getStartPositionSeconds: options.getStartPositionSeconds,
        segmentFormat: typeof options.segmentFormat === "string" ? options.segmentFormat : "",
        getPlayingHeight: typeof options.getPlayingHeight === "function" ? options.getPlayingHeight : undefined,
        getVisiblePicture: typeof options.getVisiblePicture === "function" ? options.getVisiblePicture : undefined,
        getBufferLimitSeconds: typeof options.getBufferLimitSeconds === "function"
          ? options.getBufferLimitSeconds
          : undefined,
        getBufferedRanges: options.getBufferedRanges,
        getRequestStreams: options.getRequestStreams
      }
    );
    if (!playlistUrl) {
      throw new Error("Proxy audio transcode is unavailable.");
    }

    // A control can choose a new position while allocation is in flight.
    // Reconcile that choice before any manifest or segment is loaded. A seek
    // made then raised the generation past the one the start stated, and no
    // session existed yet to take its `/seek` (even one to the same position),
    // so the new session is told the viewing it is now in. A new position
    // without a new generation is a seek of its own.
    let startPosition = options.getStartPositionSeconds?.() ?? options.startPositionSeconds ?? 0;
    let acknowledgedPosition = allocationPosition;
    let acknowledgedGeneration = statedGeneration;
    while (startPosition !== acknowledgedPosition || this.#viewGeneration !== acknowledgedGeneration) {
      if (this.#viewGeneration !== acknowledgedGeneration && sessionId) {
        acknowledgedGeneration = this.#viewGeneration;
        await this.#sendSeek(sessionId, transport, startPosition, acknowledgedGeneration);
      } else {
        await this.reportSeek(startPosition);
        acknowledgedGeneration = this.#viewGeneration;
      }
      acknowledgedPosition = startPosition;
      startPosition = options.getStartPositionSeconds?.() ?? options.startPositionSeconds ?? 0;
    }
    this.onLog(`Streaming via HLS audio transcode from proxy: ${new URL(transport.baseUrl).origin}`);
    console.debug("[torrent-tv] HLS transcode playback", {
      fileIndex,
      transcodeVideo,
      transcodeAudio,
      playlistUrl,
      variantHeight
    });
    // The variant to start on — the one the proxy is already encoding. Zero
    // when this stream has no variants, and then the player has one level and
    // nothing to pin.
    await playHls(videoElement, playlistUrl, {
      preferredHeight: variantHeight,
      // What the proxy holds ahead of the viewer. The player takes its forward
      // buffer ceiling from it rather than from a figure of its own.
      lookaheadSeconds,
      nativeManifestUrl: mediaPlaylistUrl,
      startPosition
    });

    // Seeking is handled entirely server-side: the proxy serves a complete VOD
    // playlist (full duration, #EXT-X-ENDLIST) and produces segments on demand,
    // restarting ffmpeg at the requested position when the player seeks past
    // the encoded range.  No client-side session restart is required, which
    // also avoids playlist-swap glitches during scrubbing.

    return { mode: "proxy-hls", offeredHeights };
  }

  /**
   * Register the torrent source on the proxy and query the playback plan.
   *
   * Returns the source key, the proxy's recommended playback mode (`"direct"` or
   * `"hls"`), the detected codec names, and a direct stream URL.
   *
   * @param {number} fileIndex
   * @param {ProxyTransport} transport
   * @returns {Promise<{ sourceKey: string, directUrl: string, mode: "direct" | "hls", audioCodec: string, videoCodec: string, container: string, durationSeconds: number, videoWidth: number, videoHeight: number, audioTracksPending: boolean, pending: boolean }>}
   */
  async prepareProxyPlaybackPlan(fileIndex, transport, selection = {}) {
    if (!this.current || this.current.type !== "torrent") {
      throw new Error("Only parsed .torrent file can be streamed in this mode.");
    }
    const file = fileAtIndex(this.current.files, fileIndex);
    if (!file || !file.isVideo) {
      throw new Error("Selected file is not a video.");
    }
    if (!transport) {
      throw new Error("No selected proxy client.");
    }

    this.#fileRestatement?.abort();
    const sourceKey = await this.registerSourceOnProxy(transport);
    const directProxyUrl = this.buildDirectProxyUrl(transport, sourceKey, fileIndex);
    const response = await transport.fetch("/api/playback-plan", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      signal: this.abortController.signal,
      body: JSON.stringify({
        sourceKey,
        fileIndex,
        userAgent: pageUserAgent(),
        consumerId: this.consumerId,
        positionSeconds: selection.positionSeconds ?? 0,
        wantsToPlay: selection.wantsToPlay !== false,
        waitForReady: true
      })
    });

    if (!response.ok) {
      let details = "";
      let canRetry = true;
      let code;
      try {
        const payload = await response.json();
        details = typeof payload?.error === "string" ? payload.error : "";
        canRetry = payload?.canRetry !== false;
        code = payload?.code;
      } catch (_error) {
        // silent-ok: the body is optional detail on top of a status the caller
        // already acts on and already reports. A proxy that answers without
        // JSON has still answered.
      }
      const suffix = details ? `: ${details}` : "";
      const error = new Error(`Proxy playback plan request failed (${response.status})${suffix}`);
      error.canRetry = canRetry;
      error.code = code;
      throw error;
    }

    const payload = await response.json();
    const mode = payload?.mode === "hls" ? "hls" : "direct";
    const directUrl =
      typeof payload?.directUrl === "string" && payload.directUrl.trim().length > 0
        ? payload.directUrl.trim()
        : directProxyUrl;
    const audioCodec = typeof payload?.audioCodec === "string" ? payload.audioCodec.trim().toLowerCase() : "";
    const videoCodec = typeof payload?.videoCodec === "string" ? payload.videoCodec.trim().toLowerCase() : "";
    const container = typeof payload?.container === "string" ? payload.container.trim().toLowerCase() : "";
    const durationSeconds =
      typeof payload?.durationSeconds === "number" && Number.isFinite(payload.durationSeconds)
        ? payload.durationSeconds
        : 0;
    // Source coded resolution (proxy 2.9.32+; 0 on older proxies) — drives the
    // manual quality menu.
    const videoWidth =
      typeof payload?.videoWidth === "number" && Number.isFinite(payload.videoWidth) ? payload.videoWidth : 0;
    const videoHeight =
      typeof payload?.videoHeight === "number" && Number.isFinite(payload.videoHeight) ? payload.videoHeight : 0;

    if (payload?.pending === true) {
      const error = new Error("This proxy requires an update to support source preparation events.");
      error.canRetry = false;
      throw error;
    }
    const pending = payload?.pending === true;

    this.#sourcePlayback = { transport, directUrl,
      reportPath: `/api/sources/${encodeURIComponent(sourceKey)}/files/${fileIndex}/viewer` };

    return {
      sourceKey,
      directUrl,
      mode,
      audioCodec,
      videoCodec,
      container,
      durationSeconds,
      videoWidth,
      videoHeight,
      // Full track inventory (proxy 2.9.26+; empty on older proxies).
      audioTracks: Array.isArray(payload?.audioTracks) ? payload.audioTracks : [],
      audioTracksPending: payload?.audioTracksPending === true,
      subtitleTracks: Array.isArray(payload?.subtitleTracks) ? payload.subtitleTracks : [],
      // Sidecar files paired with this video by the proxy; absent on older proxies.
      sidecarSubtitles: Array.isArray(payload?.sidecarSubtitles) ? payload.sidecarSubtitles : [],
      // The heights this proxy could serve this file at, per playback branch
      // (proxy 2.13.0+; null on older proxies, and then the browser keeps its
      // own ladder). Which branch applies is decided here, from the codecs in
      // this very plan, so the menu can be right from the moment the file is
      // opened rather than from the moment an encoder exists.
      offeredHeights: readOfferedHeights(payload?.offeredHeights),
      pending
    };
  }

  async refreshProxyAudioTracks(fileIndex, sourceKey, transport) {
    if (!transport || typeof sourceKey !== "string" || sourceKey.length === 0) {
      throw new Error("Proxy audio track refresh requires an active source and transport.");
    }
    const response = await transport.fetch("/api/playback-plan/audio-tracks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: this.abortController.signal,
      body: JSON.stringify({ sourceKey, fileIndex })
    });
    if (!response.ok) {
      throw new Error(`Proxy audio track refresh failed (${response.status})`);
    }
    const payload = await response.json();
    return {
      audioTracks: Array.isArray(payload?.audioTracks) ? payload.audioTracks : [],
      pending: payload?.pending === true
    };
  }

  async playFromUrl(videoElement, url) {
    pauseWithoutIntent(videoElement);
    videoElement.src = url;
    videoElement.load();
    if (this.#sourcePlayback?.directUrl === url && this.activeTranscodeSessions.size === 0) {
      startNetReporter({
        ...this.#sourcePlayback,
        consumerId: this.consumerId,
        getBufferedAheadSec: () => measureBufferedAheadSeconds(videoElement),
        getPositionSeconds: () => videoElement.currentTime,
        getGeneration: () => this.#viewGeneration,
        getPlaying: () => !videoElement.paused && !videoElement.ended && videoElement.readyState >= 3,
        getWaiting: () => !videoElement.ended && !viewerHasStopped(videoElement) &&
          (videoElement.paused || videoElement.readyState < 3)
      });
    }
  }

  /**
   * Build a direct stream URL string for this transport.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey
   * @param {number} fileIndex
   * @returns {string}
   */
  buildDirectProxyUrl(transport, sourceKey, fileIndex) {
    const base = transport.url("/stream");
    const url = new URL(base);
    url.searchParams.set("sourceKey", sourceKey);
    url.searchParams.set("fileIndex", String(fileIndex));
    return url.toString();
  }

  /**
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey
   * @param {number} fileIndex
   * @param {((progress: object) => void | Promise<void>) | null} onTranscodeProgress
   * @param {boolean} transcodeVideo
   * @param {{ transcodeAudio?: boolean, visiblePicture?: { width: number, height: number } | null, startPositionSeconds?: number, getBufferLimitSeconds?: () => number | null, getRequestStreams?: (now: number) => object | null }} options
   * @returns {Promise<{ playlistUrl: string, variantHeight: number, offeredHeights: number[] | null, lookaheadSeconds: number, mediaPlaylistUrl: string, sessionId: string, statedGeneration: number }>}
   *   The manifest to load — a master playlist when the session offers quality
   *   variants, its media playlist otherwise — the height of the variant the
   *   proxy is already encoding (0 when there are no variants), the media
   *   playlist on its own, for a player that adapts by itself, the session's
   *   id, and the generation the start that was taken stated.
   */
  async tryCreateTranscodeSession(
    transport,
    sourceKey,
    fileIndex,
    onTranscodeProgress,
    transcodeVideo = false,
    options = {}
  ) {
    const startPositionSeconds =
      Number.isFinite(options.startPositionSeconds) && options.startPositionSeconds > 0
        ? options.startPositionSeconds
        : 0;
    const initialLinkReading = getLatestLinkReading();
    const initialLinkMbps = getEstimatedLinkMbps() ?? initialLinkReading?.mbps ?? null;
    const initialBufferLimit = Number(options.getBufferLimitSeconds?.());
    let attempt = 0;
    let response = null;
    let statedGeneration = this.#viewGeneration;
    while (true) {
      this.abortController.signal.throwIfAborted();
      statedGeneration = this.#viewGeneration;
      response = await transport.fetch("/api/transcode-sessions", {
        method: "POST",
        timeoutMs: 0,
        headers: {
          "Content-Type": "application/json"
        },
        signal: this.abortController.signal,
        body: JSON.stringify({
          sourceKey,
          fileIndex,
          transcodeVideo,
          transcodeAudio: options.transcodeAudio !== false,
          // The picture as the viewer sees it, in physical pixels. The proxy
          // bounds a re-encoded output's height by it: the smallest rung whose
          // frame is not smaller than this (roadmap item 98).
          visiblePicture: pictureSizeOf(options.visiblePicture) ?? undefined,
          // This browser takes its audio from the master playlist's rendition
          // group, so the picture is encoded without it and each track is
          // encoded once for the file rather than once per quality rung. The
          // proxy has to be told: publishing renditions AND muxing the same
          // audio would play it twice, and a browser that did not know about
          // them would get no sound at all.
          audioRenditions: true,
          consumerId: this.consumerId,
          // The viewing this session starts in, read as the request is sent. A
          // proxy raises its copy only on a `/seek`, so one that has not seen
          // this viewer's seeks (the first session after them, a restarted
          // proxy, another proxy of the pool) learns it here; without it every
          // progress request of the viewing would be refused.
          generation: statedGeneration,
          fileName: this.#getFileLogName(fileIndex),
          startPositionSeconds: startPositionSeconds > 0 ? startPositionSeconds : undefined,
          bufferedAheadSec: 0,
          ...(Number.isFinite(initialLinkMbps) && initialLinkMbps > 0
            ? { viewerLinkMbps: initialLinkMbps }
            : {}),
          ...(initialLinkReading
            ? {
                linkSampleMbps: initialLinkReading.mbps,
                linkSampleAt: initialLinkReading.at,
                linkSampleAgeMs: Math.max(0, Date.now() - initialLinkReading.at)
              }
            : {}),
          ...(Number.isFinite(initialBufferLimit) && initialBufferLimit > 0
            ? { bufferLimitSeconds: initialBufferLimit }
            : {}),
          audioTrackIndex:
            Number.isInteger(options.audioTrackIndex) && options.audioTrackIndex > 0
              ? options.audioTrackIndex
              : undefined,
          // Only sent when this browser needs a specific container to decode
          // what it asked to be copied; otherwise the proxy's own setting
          // decides. See #requiredSegmentFormat in loading.js.
          segmentFormat:
            typeof options.segmentFormat === "string" && options.segmentFormat.length > 0
              ? options.segmentFormat
              : undefined
        })
      });

      if (response.ok) {
        break;
      }

      let details = "";
      let unavailable = null;
      let terminal = false;
      try {
        const payload = await response.json();
        details = typeof payload?.error === "string" ? payload.error : "";
        terminal = payload?.retryable === false || payload?.terminal === true;
        // Nothing this proxy holds or could make suits this viewer's link. Not
        // a failure to retry against the same link: the loading flow explains
        // it in terms of their connection.
        if (response.status === 409 && payload?.outcome === "output-unavailable") {
          unavailable = new OutputUnavailableError(payload);
        }
        // This proxy has no place for this video right now, or has not shown
        // it can encode it at all. Not about the viewer's link: another proxy
        // may serve it, and the loading flow asks the pool before anything
        // plays (roadmap item 97, step 14).
        if (response.status === 409 && payload?.outcome === "no-capacity") {
          unavailable = new NoCapacityError(payload);
        }
      } catch (_error) {
        // silent-ok: the body is optional detail on top of a status the caller
        // already acts on and already reports. A proxy that answers without
        // JSON has still answered.
      }
      if (unavailable) {
        throw unavailable;
      }

      const isWarmupError =
        response.status === 500 && /HLS playlist is still warming up/i.test(details);
      if (isWarmupError && !terminal) {
        attempt += 1;
        await delay(nextAskMs(null, attempt), this.abortController.signal);
        continue;
      }

      const suffix = details ? `: ${details}` : "";
      const refusal = new Error(`Transcode session request failed (${response.status})${suffix}`);
      refusal.canRetry = !terminal && response.status === 503;
      throw refusal;
    }

    const payload = await response.json();
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
    const playlistPath = typeof payload?.playlistPath === "string" ? payload.playlistPath.trim() : "";
    if (!playlistPath) {
      throw new Error("Proxy did not return transcode playlist path.");
    }
    // A master playlist when this session has quality variants to offer. Given
    // one, the player changes quality by fetching another variant and appending
    // it after what is already buffered — where a media playlist can only be
    // changed by building a new session, which is a cold start with the picture
    // gone. The proxy publishes a master only where the variants can be joined,
    // so its absence is the answer for this file and not a fallback.
    const masterPath = typeof payload?.masterPath === "string" ? payload.masterPath.trim() : "";
    const variantHeight = Number(payload?.variantHeight) || 0;
    // The heights this proxy will actually serve the file at. Sent whether or
    // not there is a master, because a stream without variants still changes
    // quality — by re-opening the session — and the browser used to compose
    // that list itself from the source height, which is a statement about the
    // FILE where the question is about the HOST.
    // Null, not empty, when the field is absent: that is an older proxy which
    // has not been asked what it can serve, and the browser must then fall back
    // to offering what it always did rather than to offering nothing.
    const offeredHeights = Array.isArray(payload?.offeredHeights)
      ? payload.offeredHeights
          .map((height) => Number(height))
          .filter((height) => Number.isFinite(height) && height > 0)
      : null;
    // How far ahead of the viewer the proxy lets its encoder run, in seconds of
    // playback. The player's forward buffer is sized from it, so the two sides
    // agree by construction. Zero from a proxy that does not state it, and the
    // player then keeps its own ceiling.
    const lookaheadSeconds = Number(payload?.lookaheadSeconds) || 0;
    const mediaPlaylistUrl = transport.url(playlistPath);
    const playlistUrl = masterPath ? transport.url(masterPath) : mediaPlaylistUrl;
    // Whose progress. One picture serves everyone watching it, and after a
    // quality change the stream on screen is a session of its own — a different
    // one for each viewer who changed — so a poll that does not say who is
    // asking can be answered from somebody else's step.
    const progressPath = sessionId
      ? `/api/transcode-sessions/${encodeURIComponent(sessionId)}/progress` +
        `?consumer=${encodeURIComponent(this.consumerId)}&generation=${this.#viewGeneration}`
      : "";
    const progressUrl = progressPath ? transport.url(progressPath) : "";

    // What the proxy says this session's output will carry. Announced so the
    // player can check what it ACTUALLY received against it: a track that never
    // arrives is otherwise noticed only by its absence, minutes later, as a
    // black picture with working sound (measured 2026-08-10 — sixty-five
    // seconds of audio with videoWidth=0 and not one frame decoded).
    const declaredTracks = payload?.tracks && typeof payload.tracks === "object"
      ? { video: payload.tracks.video === true, audio: payload.tracks.audio === true }
      : null;
    if (declaredTracks) {
      document.dispatchEvent(
        new CustomEvent(PLAYER_EVENTS.DECLARED_TRACKS, { detail: declaredTracks })
      );
    }
    // How the proxy decided to send the soundtrack, which can differ from what
    // was asked: a track nothing states a rate for is re-encoded even where
    // this browser would play it as it is. Logged, so a field session says
    // which of the two happened.
    if (payload?.soundtrack && typeof payload.soundtrack === "object") {
      console.debug(
        `[torrent-tv] soundtrack ${payload.soundtrack.trackIndex} is sent ` +
          `${payload.soundtrack.transcode === true ? "re-encoded to AAC" : "as it is"}` +
          (payload.soundtrack.transcode === true && options.transcodeAudio === false
            ? " — the proxy chose this, the page asked for a copy"
            : "")
      );
    }

    if (sessionId) {
      this.activeTranscodeSessions.set(sessionId, transport);
      // The one on screen. The map can hold more than one — a previous file's
      // session lingers until it is released or its progress poll 404s — and
      // anything addressed to "the first entry" would then reach the episode
      // the viewer has just left.
      this.currentTranscodeSession = { sessionId, transport, start: { fileIndex, transcodeVideo, options } };
      // What this page told the proxy about the sound when it opened the file.
      // The proxy keeps it on the viewer's record, and that record goes when
      // the viewer's last connection closes — so a page that reconnects has to
      // say it again, and this is what it says.
      this.statedSoundtrack = {
        trackIndex:
          Number.isInteger(options.audioTrackIndex) && options.audioTrackIndex > 0 ? options.audioTrackIndex : 0,
        transcode: options.transcodeAudio !== false
      };
      // [evt] TEMPORARY: timestamped session lifecycle for log correlation.
      // The id is the proxy's answer, untrusted: escaped for a log line.
      console.debug(
        `[evt] ${nowHms()} transcode-session create id=${JSON.stringify(sessionId.slice(0, 8))} fileIndex=${fileIndex}`
      );
      // Viewer net reporter (adaptive bitrate): feed the proxy's link-deficit
      // downshift trigger with measured throughput + buffer while this
      // session is active. Stopped in releaseActiveTranscodeSessions.
      startNetReporter({
        transport,
        sessionId,
        // Who is reporting, and where they are. A copied picture is one session
        // shared by everyone watching it, so without these the proxy can only
        // act on whichever viewer reported last.
        consumerId: this.consumerId,
        getBufferedAheadSec: bufferedAheadSecondsForReporter,
        // Which viewing the report belongs to: one made before a seek and
        // answered after it must not put the viewer back where they were
        // (torrent-tv/meta#178).
        getGeneration: () => this.#viewGeneration,
        getBufferLimitSeconds: options.getBufferLimitSeconds,
        getBufferedRanges: options.getBufferedRanges,
        getRequestStreams: options.getRequestStreams,
        getPositionSeconds: () => {
          if (typeof options.getPositionSeconds === "function") return options.getPositionSeconds();
          const video = document.querySelector("#player__video");
          return video?.readyState === 0
            ? (options.getStartPositionSeconds?.() ?? startPositionSeconds)
            : playbackPositionSeconds();
        },
        getPlaying: pictureIsMoving,
        getWaiting: viewerIsWaiting,
        getPlayingHeight: options.getPlayingHeight,
        getVisiblePicture: options.getVisiblePicture
      });
    }

    // Build a fetchFn that routes through this transport (required for WebRTC,
    // harmless for HTTP where it just normalises the URL construction).
    const fetchFn = (url, fetchOptions) => {
      const parsed = new URL(this.#progressUrlForGeneration(url));
      return transport.fetch(parsed.pathname + parsed.search, fetchOptions);
    };

    // Remember how to poll this session's progress so callers can keep showing
    // live status AFTER the playlist is ready, while the first segment is being
    // produced and buffered (waitForHlsPlaylist returns immediately for the
    // synthetic VOD playlist, so it cannot drive that part of the UI).
    this.activeProgressPoll = progressUrl ? { progressUrl, fetchFn, sourceKey, fileIndex } : null;

    // The MEDIA playlist, never the master. What is being waited for is a
    // playable segment list, and a master carries none — only pointers to the
    // variants. Waiting on one never finishes.
    const activePoll = this.activeProgressPoll;
    await waitForHlsPlaylist(mediaPlaylistUrl, {
      progressUrl,
      readProgress: (url, signal, fetchFn) => this.#readFrameProgress(url, signal, fetchFn, activePoll),
      progressUrlForGeneration: url => this.#progressUrlForGeneration(url),
      getGeneration: () => this.#viewGeneration,
      fetchFn,
      onProgress: onTranscodeProgress,
      signal: this.abortController.signal
    });
    return {
      playlistUrl,
      variantHeight: masterPath ? variantHeight : 0,
      offeredHeights,
      lookaheadSeconds,
      // The one-variant manifest, for a player that would adapt on its own.
      mediaPlaylistUrl,
      sessionId,
      // The viewing the proxy holds for this viewer once the start is taken; a seek made
      // while the start was out is newer and is still to be told.
      statedGeneration
    };
  }

  /**
   * Start the session on screen again, as it was started, over `transport`
   * and from `startPositionSeconds`: a proxy that restarted no longer holds
   * it. The soundtrack is the one this page stated last, which an in-place
   * switch may have changed since the start. The proxy names a session by its
   * output, so the same output comes back under the same id.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey - The source's key on the connection `transport` carries now.
   * @param {number} startPositionSeconds
   * @returns {ReturnType<TorrentSession["tryCreateTranscodeSession"]>}
   */
  async startAgain(transport, sourceKey, startPositionSeconds) {
    const start = this.currentTranscodeSession?.start;
    if (!start) {
      throw new Error("No transcode session on screen to start again.");
    }
    const stated = this.statedSoundtrack;
    return this.tryCreateTranscodeSession(transport, sourceKey, start.fileIndex, null, start.transcodeVideo, {
      ...start.options,
      ...(stated ? { audioTrackIndex: stated.trackIndex, transcodeAudio: stated.transcode } : {}),
      startPositionSeconds
    });
  }

  /**
   * Rejects with `NoCapacityError` when the proxy refuses the torrent for want of memory.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @returns {Promise<string>} sourceKey
   */
  async registerSourceOnProxy(transport) {
    if (!this.current) {
      throw new Error("Torrent source is not loaded.");
    }

    // The connection is read once, before the request: a registration that finishes after the transport swapped its
    // connection is the old connection's, and does not count for the new one.
    const connection = transport.connection;
    const sourceId = `${this.current.sourceType}|${this.current.sourceValue}`;
    const existing = this.registeredSourceKeys.get(connection)?.get(sourceId);
    if (existing) {
      return existing;
    }

    const response = await transport.fetch("/api/sources", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      signal: this.abortController.signal,
      body: JSON.stringify({
        sourceType: this.current.sourceType,
        source: this.current.sourceValue,
        consumerId: this.consumerId
      })
    });
    if (!response.ok) {
      const refusal = response.status === 409 ? await response.json().catch(() => null) : null;
      if (refusal?.outcome === "no-capacity") throw new NoCapacityError(refusal);
      throw new Error(`Proxy source registration failed (${response.status}).`);
    }

    const payload = await response.json();
    if (payload?.playbackMapVersion !== 1) {
      throw new Error("The assigned proxy needs an update before this page can prepare playback.");
    }
    const sourceKey = typeof payload?.sourceKey === "string" ? payload.sourceKey : "";
    if (!sourceKey) {
      throw new Error("Proxy did not return sourceKey.");
    }
    const onConnection = this.registeredSourceKeys.get(connection) ?? new Map();
    onConnection.set(sourceId, sourceKey);
    this.registeredSourceKeys.set(connection, onConnection);
    this.onLog(`source ${sourceKey} registered on connection ${connection?.signalSessionId ?? transport.baseUrl}`);
    return sourceKey;
  }

  /**
   * @param {number} fileIndex
   * @returns {string}
   */
  #getFileLogName(fileIndex) {
    const file = fileAtIndex(this.current?.files, fileIndex);
    if (!file || typeof file !== "object") {
      return "";
    }
    const relativePath = typeof file.relativePath === "string" ? file.relativePath.trim() : "";
    if (relativePath.length > 0) {
      return relativePath;
    }
    return typeof file.name === "string" ? file.name.trim() : "";
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}

/**
 * The two rung lists a plan carries — one for a copied video, one for a
 * re-encoded one. Null when the proxy did not answer (older than 2.13.0), which
 * is a different thing from answering with nothing: the first leaves the
 * browser's own ladder in place, the second means there is nothing to offer.
 *
 * @param {unknown} value
 * @returns {{ copy: number[], transcode: number[] } | null}
 */
function readOfferedHeights(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const heights = (list) =>
    Array.isArray(list)
      ? list.map((height) => Number(height)).filter((height) => Number.isFinite(height) && height > 0)
      : [];
  return { copy: heights(value.copy), transcode: heights(value.transcode) };
}

/**
 * How long to wait before asking the proxy again for what it is still making.
 *
 * @param {string | null} retryAfter - The answer's `Retry-After`. Only a number of seconds counts; a date and an answer
 *   without the header take the wait that grows with the attempts.
 * @param {number} attempt
 * @returns {number} Milliseconds, at most {@link LONGEST_ASK_WAIT_MS} whatever the answer states.
 */
function nextAskMs(retryAfter, attempt) {
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const wait = seconds >= 0 ? Math.max(250, seconds * 1000) : 500 + attempt * 250;
  return Math.min(LONGEST_ASK_WAIT_MS, wait);
}

/**
 * @param {string} playlistUrl
 * @param {{
 *   progressUrl?: string,
 *   fetchFn?: (url: string, options?: object) => Promise<Response>,
 *   onProgress?: ((progress: object) => void | Promise<void>) | null,
 *   signal?: AbortSignal | null
 * }} telemetry
 */
export async function waitForHlsPlaylist(playlistUrl, telemetry = {}) {
  let attempt = 0;
  let lastProgressPollMs = 0;
  const progressUrl =
    typeof telemetry.progressUrl === "string" ? telemetry.progressUrl.trim() : "";
  const progressUrlForGeneration = typeof telemetry.progressUrlForGeneration === "function"
    ? telemetry.progressUrlForGeneration : url => url;
  const getGeneration = typeof telemetry.getGeneration === "function" ? telemetry.getGeneration : null;
  const onProgress = typeof telemetry.onProgress === "function" ? telemetry.onProgress : null;
  const signal = telemetry.signal instanceof AbortSignal ? telemetry.signal : null;
  // Allow callers to supply a custom fetch (e.g. WebRTC transport).
  const fetchFn =
    typeof telemetry.fetchFn === "function"
      ? telemetry.fetchFn
      : (url, options) => fetch(url, options);

  while (true) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const now = Date.now();
    if (progressUrl && onProgress && now - lastProgressPollMs >= 1000) {
      const progress = typeof telemetry.readProgress === "function"
        ? await telemetry.readProgress(progressUrl, signal, fetchFn)
        : await fetchTranscodeProgress(progressUrlForGeneration(progressUrl), signal, fetchFn, getGeneration);
      if (progress) {
        await onProgress(progress);
      }
      lastProgressPollMs = now;
    }

    try {
      const response = await fetchFn(playlistUrl, { cache: "no-store", signal: signal ?? undefined });
      if (response.status === 202) {
        const backoffMs = nextAskMs(response.headers.get("Retry-After"), attempt);
        attempt += 1;
        await delay(backoffMs, signal);
        continue;
      }
      if (response.ok) {
        const body = await response.text();
        // With HLS event-type playlists, #EXT-X-ENDLIST is only written when the
        // entire transcode is complete. Start playback as soon as the first
        // segment is present (#EXTINF:), which means buffering can begin immediately.
        if (body.includes("#EXTM3U") && (body.includes("#EXTINF:") || body.includes("#EXT-X-ENDLIST"))) {
          return;
        }
        // A master playlist has neither of those and never will: it lists
        // variants, not segments. Waiting on one runs to the fifteen-minute
        // timeout behind a loading screen that never ends — which is exactly
        // what shipping the master did on 2026-08-11, on every session that
        // re-encodes video. Say so rather than wait: whoever passed it here
        // meant the media playlist.
        if (body.includes("#EXT-X-STREAM-INF")) {
          console.warn("[torrent-tv] waited on a master playlist; it lists variants, not segments");
          return;
        }
        attempt += 1;
        await delay(nextAskMs(null, attempt), signal);
        continue;
      } else if (response.status >= 400) {
        let details = "";
        // Older proxies used 404 while a playlist was not produced yet.
        let retryable = response.status === 503 || response.status === 404;
        try {
          const payload = await response.json();
          details = typeof payload?.error === "string" ? payload.error : "";
          if (payload?.retryable === false || payload?.terminal === true) retryable = false;
        } catch (_error) {
          // silent-ok: the body is optional detail on top of a status that is
          // reported and raised immediately below.
        }
        if (retryable) {
          attempt += 1;
          await delay(nextAskMs(response.headers.get("Retry-After"), attempt), signal);
          continue;
        }
        const suffix = details ? `: ${details}` : "";
        // The wait ENDS here, so the line says that rather than "still
        // waiting": a 500 on this route means the session is in its failed
        // state, and nothing a further poll does moves it out — the way back is
        // a new session, which is the caller's to make.
        console.warn(
          `[torrent-tv] the proxy refused the playlist (${response.status})${suffix}; giving up the wait`
        );
        // Thrown for the caller, and marked so the catch below can tell it from
        // the transport failures that catch is for. Unmarked, it was caught by
        // its own handler and the wait simply continued: measured by reading,
        // a session stuck in "failed" answered 500 every three seconds for
        // fifteen minutes without a word, and ended as "timed out waiting for
        // generated HLS playlist" — a message that names none of it.
        const refusal = new Error(`Transcode playlist request failed (${response.status})${suffix}`);
        refusal.isProxyRefusal = true;
        // A terminal output refusal must not restart the same failed output.
        refusal.canRetry = false;
        throw refusal;
      }
    } catch (error) {
      if (isAbortError(error) || error?.isProxyRefusal === true) {
        throw error;
      }
      // Playlist can be temporarily unavailable while ffmpeg is warming up.
    }
    attempt += 1;
    await delay(nextAskMs(null, attempt), signal);
  }
}

/**
 * @param {string} progressUrl
 * @param {AbortSignal | null} signal
 * @param {(url: string, options?: object) => Promise<Response>} fetchFn
 * @param {(() => number) | null} [getGeneration]
 * @param {((generation: number) => void) | null} [onGenerationRefused] - Told when
 *   the proxy refuses the generation that is still the page's current one.
 */
async function fetchTranscodeProgress(progressUrl, signal, fetchFn = fetch, getGeneration = null,
  onGenerationRefused = null, frameEvidence = null, frameRequest = null) {
  try {
    const generationParam = new URL(progressUrl, globalThis.location?.href ?? "http://localhost")
      .searchParams.get("generation");
    const statedGeneration = generationParam === null ? Number.NaN : Number(generationParam);
    const hasStatedGeneration = Number.isSafeInteger(statedGeneration) && statedGeneration >= 0;
    if (hasStatedGeneration && typeof getGeneration === "function" && getGeneration() !== statedGeneration) return null;
    const requestStartedAt = performance.now();
    const requestStartedAtBrowser = performance.timeOrigin + requestStartedAt;
    const response = await fetchFn(progressUrl, { cache: "no-store", signal: signal ?? undefined });
    if (response.status === 409) {
      // This proxy cannot take the wait the page is in: the same answer the
      // opening raises, so the page can move the viewer. Any other 409 means the
      // proxy holds another generation than this request's: dropped either way,
      // and said when the request's is still the page's current one, because
      // then no later request of this viewing is answered either.
      const body = await response.json().catch(() => null);
      if (frameRequest && !frameEvidence.current(frameRequest)) return null;
      if (frameRequest) frameEvidence.receive(frameRequest, null, null);
      if (body?.outcome === "no-capacity") throw new NoCapacityError(body);
      if (hasStatedGeneration && typeof getGeneration === "function" && getGeneration() === statedGeneration) {
        onGenerationRefused?.(statedGeneration);
      }
      return null;
    }
    if (!response.ok) {
      if (frameRequest) frameEvidence.receive(frameRequest, null, null);
      noteProgressUnreadable(progressUrl, `the proxy answered ${response.status}`);
      return null;
    }
    const payload = await response.json();
    const responseReceivedAt = performance.now();
    const responseReceivedAtBrowser = performance.timeOrigin + responseReceivedAt;
    const sameGeneration = !hasStatedGeneration || (typeof getGeneration !== "function" || getGeneration() === statedGeneration) &&
      (!Number.isSafeInteger(payload?.snapshotTransport?.generation) || payload.snapshotTransport.generation === statedGeneration);
    waitTrace.actual.clock(response, payload?.snapshotTransport, frameRequest, payload?.frameForecast,
      { current: sameGeneration && (!frameRequest || frameEvidence.current(frameRequest)) });
    if (!sameGeneration) return null;
    if (!payload || typeof payload !== "object") {
      if (frameRequest) frameEvidence.receive(frameRequest, null, null);
      noteProgressUnreadable(progressUrl, "the answer was not an object");
      return null;
    }
    progressComplainedAbout.delete(progressUrl);
    const timing = payload.snapshotTransport;
    const ageRange = hasCaptureClock(timing?.clockEpoch, timing?.snapshotClockEpoch)
      ? progressSnapshotAgeRange({ requestStartedAt, responseReceivedAt,
      requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
      snapshotAtProxy: timing?.snapshotAtProxyMs,
      responsePreparedAtProxy: timing?.responsePreparedAtProxyMs,
      requestClockEpoch: timing?.clockEpoch, snapshotClockEpoch: timing?.snapshotClockEpoch }) : null;
    if (ageRange) payload.snapshotAgeRangeMs = ageRange;
    else delete payload.snapshotAgeRangeMs;
    if (frameRequest && !frameEvidence.current(frameRequest)) return null;
    const frame = frameRequest ? frameEvidence.receive(frameRequest, payload.frameForecast, ageRange,
      ageRange ? { clockEpoch: timing.clockEpoch, completedAt: timing.snapshotAtProxyMs,
        delayStatedAt: timing.delayStatedAtProxyMs } : null) : null;
    if (frame) payload.frameForecast = frame;
    else delete payload.frameForecast;
    // What `readiness-observation.js` needs of this request. The stated delay has an age of its own: it counts from
    // `delayStatedAtProxyMs`, which is not the snapshot's mark.
    payload.readinessTiming = {
      requestedAtMs: requestStartedAt,
      receivedAtMs: responseReceivedAt,
      proxyMs: Number.isFinite(timing?.requestReceivedAtProxyMs) && Number.isFinite(timing?.responsePreparedAtProxyMs)
        ? timing.responsePreparedAtProxyMs - timing.requestReceivedAtProxyMs
        : null,
      statedAgeRangeMs: proxyInputAgeRange({ requestStartedAt, responseReceivedAt,
        requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
        responsePreparedAtProxy: timing?.responsePreparedAtProxyMs,
        requestClockEpoch: timing?.clockEpoch, captureClockEpoch: timing?.clockEpoch,
        captureStartedAt: timing?.delayStatedAtProxyMs, captureCompletedAt: timing?.delayStatedAtProxyMs })
    };
    const captures = payload.playbackReadiness?.inputCaptures;
    if (captures) {
      const proxyAge = capture => capture?.validity === "valid" ? proxyInputAgeRange({
        requestStartedAt,
        responseReceivedAt,
        requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
        responsePreparedAtProxy: timing?.responsePreparedAtProxyMs,
        requestClockEpoch: timing?.clockEpoch,
        captureClockEpoch: capture.clockEpoch,
        captureStartedAt: capture.startedAt,
        captureCompletedAt: capture.completedAt
      }) : null;
      const browserAge = capture => capture?.validity === "valid" ? browserCaptureAgeRange({
        requestStartedAt: requestStartedAtBrowser,
        responseReceivedAt: responseReceivedAtBrowser,
        clockEpoch: performance.timeOrigin,
        captureClockEpoch: capture.clockEpoch,
        captureStartedAt: capture.startedAt,
        captureCompletedAt: capture.completedAt
      }) : null;
      payload.inputCaptureAgesMs = {
        source: Array.isArray(captures.source) ? captures.source.map(item => ({ id: item.id,
          age: proxyAge(item.capture), forecast: proxyAge(item.capture?.downloadForecast), rates: item.capture?.rateReadings ? {
            recent: Object.fromEntries(Object.entries(item.capture.rateReadings.recent ?? {}).map(([kind, capture]) =>
              [kind, Array.isArray(capture) ? capture.map(proxyAge) : proxyAge(capture)])),
            tail: Object.fromEntries(Object.entries(item.capture.rateReadings.tail ?? {}).map(([kind, capture]) =>
              [kind, Array.isArray(capture) ? capture.map(proxyAge) : proxyAge(capture)]))
          } : null })) : [],
        encoder: Array.isArray(captures.encoder) ? captures.encoder.map(item => ({ id: item.id,
          age: proxyAge(item.capture), samples: item.capture?.samples?.map(proxyAge) ?? [] })) : [],
        link: { age: browserAge(captures.link), readings: captures.link?.rateReadings?.map(browserAge) ?? [] },
        buffer: browserAge(captures.buffer)
      };
    }
    return payload;
  } catch (error) {
    if (isAbortError(error) || error instanceof NoCapacityError) {
      throw error;
    }
    if (frameRequest) frameEvidence.receive(frameRequest, null, null);
    noteProgressUnreadable(progressUrl, error instanceof Error ? error.message : String(error));
    return null;
  }
}

/**
 * Which progress endpoints have already been complained about. Named for what
 * it HOLDS: an earlier version called it `progressReadable` while holding the
 * opposite, and a latch whose name inverts its contents is one a later edit
 * reads backwards.
 *
 * This poll runs about every one and a half seconds for as long as the viewer
 * is waiting, so the complaint is made on the EDGE — the first failure after a
 * good reading — and never on every poll.
 *
 * @type {Set<string>}
 */
const progressComplainedAbout = new Set();

/** How many sessions' complaints are remembered at once. See the use below. */
const PROGRESS_COMPLAINTS_KEPT = 8;

/**
 * Say once that the progress readings have stopped arriving, and why.
 *
 * The readings are what the viewer's estimate and the quality menu are built
 * from. When they stop, both simply freeze; without this the log holds nothing
 * at all between a healthy session and a viewer looking at a figure that never
 * changes.
 *
 * @param {string} progressUrl
 * @param {string} reason
 * @returns {void}
 */
function noteProgressUnreadable(progressUrl, reason) {
  if (progressComplainedAbout.has(progressUrl)) {
    return;
  }
  // One entry per session that ever failed, and a session is never seen again
  // once it is over — so the set is bounded here rather than left to grow for
  // the life of the page. The oldest goes first: what it costs is one repeated
  // line about a session from many episodes ago, which is not a flood.
  if (progressComplainedAbout.size >= PROGRESS_COMPLAINTS_KEPT) {
    const [oldest] = progressComplainedAbout;
    progressComplainedAbout.delete(oldest);
  }
  progressComplainedAbout.add(progressUrl);
  // Named, because more than one session can be in flight and a line that
  // cannot be attributed to one of them is a line nobody can act on.
  console.warn(`[torrent-tv][progress] no reading from the proxy for ${describeProgressUrl(progressUrl)}: ${reason}`);
}

/**
 * The session a progress endpoint belongs to, for a log line.
 *
 * @param {string} progressUrl
 * @returns {string}
 */
function describeProgressUrl(progressUrl) {
  const match = /transcode-sessions\/([^/?#]+)/.exec(progressUrl);
  return match ? `session ${match[1].slice(0, 8)}` : progressUrl.slice(0, 80);
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", cancelled);
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const cancelled = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", cancelled, { once: true });
    if (signal?.aborted) cancelled();
  });
}

/**
 * Local wall-clock `HH:MM:SS.mmm` for correlating browser logs with the proxy's
 * timestamped logs. TEMPORARY diagnostic helper.
 *
 * @returns {string}
 */
function nowHms() {
  // UTC HH:MM:SS.mmm — same timezone as the proxy logger, so browser and proxy
  // logs line up exactly when correlating them.
  return new Date().toISOString().slice(11, 23);
}

/**
 * Seconds of playable media buffered ahead of the playhead, for the viewer
 * report. The calculation comes from `buffer-metrics.js`, shared with the
 * startup wait and player, while this session-layer function supplies the
 * media element lazily by its stable id.
 *
 * @returns {number}
 */
function bufferedAheadSecondsForReporter() {
  const video = document.querySelector("#player__video");
  if (!(video instanceof HTMLVideoElement)) {
    return 0;
  }
  return measureBufferedAheadSeconds(video);
}

/**
 * Where the picture is, for the viewer net reporter. Looked up the same way
 * and for the same reason as `bufferedAheadSecondsForReporter` above.
 *
 * Null rather than zero when there is no element to read, because the proxy
 * places an audio run at the earliest position it is told and zero is a
 * position: reporting it for a viewer forty minutes in would send the run back
 * to the start of the film. The buffer above can answer zero safely — an
 * unreadable buffer really is no cushion — but a position cannot.
 *
 * @returns {number | null}
 */
function playbackPositionSeconds() {
  const video = document.querySelector("#player__video");
  if (!(video instanceof HTMLVideoElement)) {
    return null;
  }
  const at = video.currentTime;
  return Number.isFinite(at) && at >= 0 ? at : null;
}

/**
 * Whether the picture is moving.
 *
 * The third fact a viewer states about itself, beside where it is and how much
 * it holds. A viewer who has stopped consumes nothing, so nothing in front of
 * them falls due and the proxy's work goes to whoever is watching — and that
 * follows from this one boolean without any rule about pauses anywhere.
 *
 * Read from the element rather than remembered, so it is true at the moment it
 * is asked. An element that cannot be read counts as playing, which is the
 * cautious direction: it keeps the viewer's own work being made.
 *
 * A PICTURE STARVED OF DATA IS NOT MOVING, and `paused` does not say so: an
 * element waiting for bytes reports `paused === false` while nothing advances.
 * `readyState` is what separates them — below `HAVE_FUTURE_DATA` the element is
 * stating that it cannot continue from where it is. This matters because the
 * proxy carries the position forward by the clock between reports: told the
 * picture is moving while it stands still, it walks the viewer away from where
 * they actually are, which is exactly the case a frozen player is in.
 *
 * @returns {boolean}
 */
function pictureIsMoving() {
  const video = document.querySelector("#player__video");
  if (!(video instanceof HTMLVideoElement)) {
    return false;
  }
  return !video.paused && !video.ended && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
}

/**
 * Whether this viewer is WAITING for material we owe them.
 *
 * The third state, and the reason one boolean was not enough. A picture that is
 * not advancing is in one of two entirely different situations, and they are
 * opposite instructions to the proxy:
 *
 *   the viewer stopped it       they consume nothing and can wait;
 *   we have delivered nothing   they are the most urgent viewer there is.
 *
 * Reported as one boolean, the second read as the first: a viewer frozen on a
 * segment that had not been made counted as somebody who had chosen to stop, so
 * nothing of theirs fell due. A cold open is in this state by definition —
 * paused, holding nothing, having asked for a film — which is when it matters
 * most.
 *
 * Whose pause it was is not readable from the element (`paused` is true for
 * both) and is recorded where it is known: the handler of the element's own
 * events, which already tells our pauses from the viewer's.
 *
 * @returns {boolean}
 */
function viewerIsWaiting() {
  const video = document.querySelector("#player__video");
  if (!(video instanceof HTMLVideoElement)) {
    // No element to read: a session exists, so a film has been asked for, and
    // nothing is playing it. That is waiting.
    return true;
  }
  return !video.ended && !viewerHasStopped(video) && !pictureIsMoving();
}

function isAbortError(error) {
  if (error instanceof DOMException) {
    return error.name === "AbortError";
  }
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError";
}

function canUseSendBeacon() {
  return (
    typeof navigator === "object" &&
    navigator !== null &&
    typeof navigator.sendBeacon === "function"
  );
}
