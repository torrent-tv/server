/** @import { ProxyTransport } from './proxy-transport.js' */

import { PLAYER_EVENTS } from "../shared/events.js";
import { browserCaptureAgeRange, progressSnapshotAgeRange, proxyInputAgeRange, hasCaptureClock } from "./progress-snapshot-age.js";
import { pauseWithoutIntent, viewerHasStopped } from "./playback-intent.js";
import { pickWebSeedUrl, probeWebSeed } from "./webseed.js";
import { bufferedAheadSeconds as measureBufferedAheadSeconds } from "./buffer-metrics.js";
import { startNetReporter } from "./net-report.js";
import { NoCapacityError, OutputUnavailableError } from "./proxy-outcome.js";
import { pictureSizeOf } from "./visible-picture.js";
import { FrameForecastEvidence } from "./frame-forecast-evidence.js";
import { VIEWER_ID } from "./viewer-id.js";
import { deliveryObservationForResponse, reference } from "./delivery-trace.js";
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
  /** @type {(() => void) | null} */
  #seekCleanup = null;

  /**
   * The viewer's store (`viewing-store.js`), or null for a session that has nobody
   * to tell and no seek to wait for.
   */
  #viewing;

  /** The seek whose refused progress request was logged: one line for each, however often the poll is refused. */
  #refusalLoggedFor;

  /** @returns {string | null} The id of the present seek. */
  #presentSeekId = () => this.#viewing?.present?.id ?? null;

  /** @param {string | null} seekId */
  #noteProgressRefused = seekId => {
    if (this.#refusalLoggedFor === seekId) return;
    this.#refusalLoggedFor = seekId;
    console.warn("[progress] proxy refused a progress request (409)");
  };

  #frameEvidence;

  /**
   * @param {(line: string) => void} onLog
   * @param {{ viewing?: object | null, frameEvidence?: FrameForecastEvidence }} [options] - `frameEvidence` is the page's
   *   reader of the frame forecasts; without it no request asks for one.
   */
  constructor(onLog, { viewing = null, frameEvidence = new FrameForecastEvidence(() => null) } = {}) {
    this.#frameEvidence = frameEvidence;
    this.onLog = onLog;
    this.#viewing = viewing;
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
  }

  /**
   * Write which soundtrack the viewer listens to into the viewer's store, its one home: every proxy reads it from there.
   *
   * @param {number} trackIndex
   * @param {boolean | null} transcode - Whether the page asks for it re-encoded; null when that is unknown (a switch in
   *   place to a track of an unknown codec, or the player settled on another track than the chosen one), and then whether
   *   the browser plays it stays as it was.
   * @returns {void}
   */
  writeSoundtrack(trackIndex, transcode) {
    const browserPlays = typeof transcode === "boolean" ? !transcode : this.#viewing?.soundtrack?.browserPlays !== false;
    this.#viewing?.set("soundtrack", { trackIndex, browserPlays });
  }

  /**
   * The progress of the session on screen, read through the given connection
   * rather than the one the page is using — how a connection raised beside a
   * silent one proves the session is still there before it is adopted.
   * Rejects with `NoCapacityError` when the proxy refuses the wait.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {{ signal?: AbortSignal, onEnded?: (ended: "done" | "no-session") => void }} [options] - `signal` ends the
   *   read, beside the session's own. `onEnded` as of `fetchTranscodeProgress`.
   * @returns {Promise<object | null>}
   */
  async fetchActiveTranscodeProgressVia(transport, { signal, onEnded } = {}) {
    const poll = this.activeProgressPoll;
    if (!poll || typeof poll.progressUrl !== "string" || poll.progressUrl.length === 0 || !transport) {
      return null;
    }
    const fetchVia = (url, fetchOptions) => {
      const parsed = new URL(url);
      return transport.fetch(parsed.pathname + parsed.search, fetchOptions);
    };
    return fetchTranscodeProgress(poll.progressUrl,
      signal ? AbortSignal.any([signal, this.abortController.signal]) : this.abortController.signal, fetchVia,
      this.#presentSeekId, this.#noteProgressRefused, null, null, null, onEnded);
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
    if (!keepSource) {
      this.current = null;
    }
    // The registrations of every connection are dropped — a re-pick reconnects a fresh proxy and re-registers.
    this.registeredSourceKeys.clear();
    this.activeProgressPoll = null;
    this.currentTranscodeSession = null;
  }

  /**
   * Fetch the latest progress snapshot for the most recently created transcode
   * session. Lets callers keep updating the UI while the first segment is being
   * produced/buffered, after `waitForHlsPlaylist` has already returned.
   * Rejects with `NoCapacityError` when the proxy refuses the wait. A refusal of
   * a request made before the present seek or for a session since replaced is
   * dropped, unless the request is a probe.
   *
   * @param {{ isProbe?: boolean, onEnded?: (ended: "done" | "no-session") => void }} [options] - `isProbe`: the
   *   question of a reconnect whether the session is there, to which any refusal is an answer. `onEnded` as of
   *   `fetchTranscodeProgress`.
   * @returns {Promise<object | null>}
   */
  async fetchActiveTranscodeProgress({ isProbe = false, onEnded } = {}) {
    const poll = this.activeProgressPoll;
    if (!poll || typeof poll.progressUrl !== "string" || poll.progressUrl.length === 0) {
      return null;
    }
    return this.#readFrameProgress(poll.progressUrl, this.abortController.signal, poll.fetchFn, poll, isProbe, onEnded);
  }

  #readFrameProgress(url, signal, fetchFn, poll, isProbe = false, onEnded = null) {
    const parsed = new URL(url);
    const seekId = this.#presentSeekId();
    const valid = () => poll === this.activeProgressPoll && this.#presentSeekId() === seekId && !signal?.aborted;
    const request = this.#frameEvidence.begin(parsed.searchParams, { phase: "active", seekId, sourceKey: poll?.sourceKey, fileIndex: poll?.fileIndex, current: valid });
    return fetchTranscodeProgress(parsed.toString(), signal, fetchFn, this.#presentSeekId,
      this.#noteProgressRefused, this.#frameEvidence, request, isProbe ? null : () => !valid(), onEnded);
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
    if (this.activeTranscodeSessions.size === 0) {
      return;
    }
    const sessions = Array.from(this.activeTranscodeSessions.entries());
    this.activeTranscodeSessions.clear();
    this.#viewing?.sessionsReleased();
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
      const probe = await probeWebSeed(fileUrl, { signal: this.abortController.signal, openingResource: options.openingResource });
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
    const { playlistUrl, variantHeight, offeredHeights, lookaheadSeconds, mediaPlaylistUrl } =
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
        segmentFormat: typeof options.segmentFormat === "string" ? options.segmentFormat : "",
        getPlayingHeight: typeof options.getPlayingHeight === "function" ? options.getPlayingHeight : undefined,
        getVisiblePicture: typeof options.getVisiblePicture === "function" ? options.getVisiblePicture : undefined,
        getBufferLimitSeconds: typeof options.getBufferLimitSeconds === "function"
          ? options.getBufferLimitSeconds
          : undefined,
        getBufferedRanges: options.getBufferedRanges,
        getRequestStreams: options.getRequestStreams,
        getPositionSeconds: options.getPositionSeconds
      }
    );
    if (!playlistUrl) {
      throw new Error("Proxy audio transcode is unavailable.");
    }

    // A control can choose a new position while the start is in flight, so the
    // place is read after it. The proxy has that seek from the store.
    const startPosition = options.getStartPositionSeconds?.() ?? options.startPositionSeconds ?? 0;
    if (Number.isFinite(startPosition) && startPosition >= 0) {
      const position = waitTrace.delivery?.op("B4.alloc", "position");
      if (position?.edge("end", { value: startPosition, outcome: "success" })) position.cut("allocation-ready");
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
   * @returns {Promise<{ sourceKey: string, directUrl: string, mode: "direct" | "hls", audioCodec: string, videoCodec: string, container: string, durationSeconds: number, videoWidth: number, videoHeight: number, audioTracksPending: boolean, pending: boolean, cannotServe: string, mediaInfoForOffer: object | null }>}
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

    const opening = waitTrace.opening;
    const demand = opening?.capture();
    const signal = demand ? this.abortController.signal : undefined;
    const connection = opening ? transport.connection : undefined;
    const sourceKey = await this.registerSourceOnProxy(transport);
    const directProxyUrl = this.buildDirectProxyUrl(transport, sourceKey, fileIndex);
    const response = await transport.fetch("/api/playback-plan", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      signal: this.abortController.signal,
      ...(opening ? { actualTraceScope: demand?.legacyScope, openingDemand: demand } : {}),
      body: JSON.stringify({
        sourceKey,
        fileIndex,
        userAgent: pageUserAgent(),
        consumerId: this.consumerId,
        waitForReady: true
      })
    });

    const observed = opening?.response(response);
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
      observed?.finish("failed", "invalid-result");
      throw error;
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (observed) {
        const aborted = signal?.aborted || isAbortError(error) || !opening.isCurrent(observed.demand);
        observed.finish(aborted ? "cancelled" : "failed", aborted ? "stale-result" : "invalid-result", undefined, { body: false });
      }
      throw error;
    }
    const traceCurrent = observed && !(signal?.aborted ||
      transport.connection !== connection || !opening.isCurrent(observed.demand));
    if (observed && !traceCurrent) observed.finish("cancelled", "stale-result");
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
      observed?.finish("pending", "pending-result");
      throw error;
    }
    const pending = payload?.pending === true;
    if (traceCurrent && selection.openingCurrent?.() !== false) observed.finish("success", undefined, "plan");
    else if (traceCurrent) observed.finish("cancelled", "stale-result");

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
      // The proxy's answer that it cannot serve this file (empty when it can),
      // and the description other proxies judge the file by.
      cannotServe: typeof payload?.cannotServe === "string" ? payload.cannotServe : "",
      mediaInfoForOffer:
        payload?.mediaInfoForOffer && typeof payload.mediaInfoForOffer === "object" && !Array.isArray(payload.mediaInfoForOffer)
          ? payload.mediaInfoForOffer
          : null,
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
  }

  /**
   * Start the viewer's reports (`net-report.js`): at the opening of a file, and
   * again with the id and the readings of its session. They go on after a
   * release of the session; whoever closes the viewer's store stops them.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {{ getPositionSeconds?: () => number | null, getBufferLimitSeconds?: () => number | null, getBufferedRanges?: () => object, getRequestStreams?: (now: number) => object | null, getPlayingHeight?: () => number, getVisiblePicture?: () => { width: number, height: number } | null }} readings
   * @param {string} [sessionId]
   * @returns {void}
   */
  reportViewer(transport, readings, sessionId = "") {
    if (!this.#viewing) return;
    startNetReporter({
      viewing: this.#viewing,
      transport,
      // The session goes at its release, and the reports go on without it.
      getSessionId: () => (this.activeTranscodeSessions.has(sessionId) ? sessionId : ""),
      getBufferedAheadSec: bufferedAheadSecondsForReporter,
      getBufferLimitSeconds: readings.getBufferLimitSeconds,
      getBufferedRanges: readings.getBufferedRanges,
      getRequestStreams: readings.getRequestStreams,
      getPositionSeconds: readings.getPositionSeconds ?? playbackPositionSeconds,
      getPlaying: pictureIsMoving,
      getWaiting: viewerIsWaiting,
      getPlayingHeight: readings.getPlayingHeight,
      getVisiblePicture: readings.getVisiblePicture
    });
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
   * @param {{ transcodeAudio?: boolean, visiblePicture?: { width: number, height: number } | null, getBufferLimitSeconds?: () => number | null, getRequestStreams?: (now: number) => object | null, getPositionSeconds?: () => number | null }} options
   * @returns {Promise<{ sessionId: string, playlistUrl: string, variantHeight: number, offeredHeights: number[] | null, lookaheadSeconds: number, mediaPlaylistUrl: string }>}
   *   The manifest to load — a master playlist when the session offers quality
   *   variants, its media playlist otherwise — the height of the variant the
   *   proxy is already encoding (0 when there are no variants), the media
   *   playlist on its own, for a player that adapts by itself. The start is
   *   sent once the proxy has the present seek, which says where to prepare;
   *   it rejects as `whenAnswered` of `viewing-store.js` does.
   */
  async tryCreateTranscodeSession(
    transport,
    sourceKey,
    fileIndex,
    onTranscodeProgress,
    transcodeVideo = false,
    options = {}
  ) {
    const initialBufferLimit = Number(options.getBufferLimitSeconds?.());
    const transcodeAudio = options.transcodeAudio !== false;
    const audioTrackIndex =
      Number.isInteger(options.audioTrackIndex) && options.audioTrackIndex > 0 ? options.audioTrackIndex : 0;
    // Written before the wait. On a new connection the proxy reads it with the seek, so the answer to the seek says that it
    // has the soundtrack too. At an opening, and at a later start, that answer may be older than this write, so the start
    // carries the track and its mode itself.
    this.writeSoundtrack(audioTrackIndex, transcodeAudio);
    let attempt = 0;
    let response = null, allocation, retry;
    const recordAllocationRefusal = canRetry => {
      const refused = allocation?.edge("end", { outcome: "refused", reason: canRetry ? "retryable-response" : "terminal-response" });
      if (refused && !canRetry) allocation.cut("terminal", { request: allocation.request });
      return refused;
    };
    while (true) {
      this.abortController.signal.throwIfAborted();
      await this.#viewing?.whenAnswered(this.abortController.signal);
      allocation = undefined;
      const recorder = waitTrace.delivery;
      const captured = recorder?.capture();
      const adopted = this.#viewing && recorder?.op("B4.alloc", "allocation-seek", captured);
      const seek = adopted?.edge("end", { outcome: "success", reason: "seek-answer" });
      const deliveryRequest = captured ? { captured,
        describe: { row: "B1", kind: "allocation", traffic: "control", ...(seek ? { predecessor: reference(seek) } : {}) },
        observe: value => { allocation = value; },
        dispatch: value => {
          if (retry) recorder.op("SessionRetry", "retry-dispatch", captured)?.edge("dispatch",
            { predecessor: reference(retry), request: value.request });
        }
      } : undefined;
      response = await transport.fetch("/api/transcode-sessions", {
        deliveryRequest,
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
          transcodeAudio,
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
          fileName: this.#getFileLogName(fileIndex),
          bufferedAheadSec: 0,
          ...(Number.isFinite(initialBufferLimit) && initialBufferLimit > 0
            ? { bufferLimitSeconds: initialBufferLimit }
            : {}),
          audioTrackIndex: audioTrackIndex || undefined,
          // Only sent when this browser needs a specific container to decode
          // what it asked to be copied; otherwise the proxy's own setting
          // decides. See #requiredSegmentFormat in loading.js.
          segmentFormat:
            typeof options.segmentFormat === "string" && options.segmentFormat.length > 0
              ? options.segmentFormat
              : undefined
        })
      });

      allocation?.edge("receive");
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
        recordAllocationRefusal(false);
        throw unavailable;
      }

      const isWarmupError =
        response.status === 500 && /HLS playlist is still warming up/i.test(details);
      if (isWarmupError && !terminal) {
        attempt += 1;
        const refused = recordAllocationRefusal(true);
        retry = await delay(nextAskMs(null, attempt), this.abortController.signal,
          retryTimer("SessionRetry", "retryable-response", refused));
        continue;
      }

      const suffix = details ? `: ${details}` : "";
      const refusal = new Error(`Transcode session request failed (${response.status})${suffix}`);
      refusal.canRetry = !terminal && response.status === 503;
      recordAllocationRefusal(refusal.canRetry);
      throw refusal;
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      allocation?.edge("end", { outcome: "failed", reason: "malformed" });
      throw error;
    }
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
    const playlistPath = typeof payload?.playlistPath === "string" ? payload.playlistPath.trim() : "";
    if (!playlistPath) {
      allocation?.edge("end", { outcome: "failed", reason: "malformed" });
      throw new Error("Proxy did not return transcode playlist path.");
    }
    if (allocation?.edge("end", { outcome: "success" })) {
      // The answer is usable for setup, even if the actual playlist or a
      // newly chosen position is still pending.
      allocation.cut("allocation-ready", { request: allocation.request });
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
        `?consumer=${encodeURIComponent(this.consumerId)}`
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
      // [evt] TEMPORARY: timestamped session lifecycle for log correlation.
      // The id is the proxy's answer, untrusted: escaped for a log line.
      console.debug(
        `[evt] ${nowHms()} transcode-session create id=${JSON.stringify(sessionId.slice(0, 8))} fileIndex=${fileIndex}`
      );
      this.reportViewer(transport, options, sessionId);
    }

    // Build a fetchFn that routes through this transport (required for WebRTC,
    // harmless for HTTP where it just normalises the URL construction). A
    // request that fails on a lost connection says so by its code, whatever the
    // transport called it: no further request on it can succeed.
    const fetchFn = async (url, fetchOptions) => {
      const parsed = new URL(url);
      try {
        return await transport.fetch(parsed.pathname + parsed.search, fetchOptions);
      } catch (error) {
        if (isAbortError(error) || transport.isOpen !== false) throw error;
        throw Object.assign(new Error("Proxy connection lost.", { cause: error }), { code: "TRANSPORT_LOST" });
      }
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
      presentSeekId: this.#presentSeekId,
      fetchFn,
      onProgress: onTranscodeProgress,
      signal: this.abortController.signal
    });
    return {
      sessionId,
      playlistUrl,
      variantHeight: masterPath ? variantHeight : 0,
      offeredHeights,
      lookaheadSeconds,
      // The one-variant manifest, for a player that would adapt on its own.
      mediaPlaylistUrl
    };
  }

  /**
   * Start the session on screen again, as it was started, over `transport`:
   * a proxy that restarted no longer holds it. The soundtrack is that of the viewer's store, which an in-place
   * switch may have changed since the start. The proxy names a session by its
   * output, so the same output comes back under the same id.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey - The source's key on the connection `transport` carries now.
   * @returns {ReturnType<TorrentSession["tryCreateTranscodeSession"]>}
   */
  async startAgain(transport, sourceKey) {
    const start = this.currentTranscodeSession?.start;
    if (!start) {
      throw new Error("No transcode session on screen to start again.");
    }
    const soundtrack = this.#viewing?.soundtrack;
    return this.tryCreateTranscodeSession(transport, sourceKey, start.fileIndex, null, start.transcodeVideo, {
      ...start.options,
      ...(soundtrack ? { audioTrackIndex: soundtrack.trackIndex, transcodeAudio: !soundtrack.browserPlays } : {})
    });
  }

  #openingRegistrations;

  retainOpeningRegistration(transport, demand, sourceKey) {
    if (!demand || !this.current || !transport) return;
    const sourceId = `${this.current.sourceType}|${this.current.sourceValue}`;
    const registered = this.registeredSourceKeys.get(transport.connection);
    const key = registered?.get(sourceId);
    if (!key) return;
    const proof = this.#openingRegistrations?.get(registered)?.get(sourceId);
    if (!proof || proof.current !== this.current || proof.sourceKey !== key) return;
    if (sourceKey !== undefined && (sourceKey !== key || proof.transport !== transport ||
        proof.control !== transport.connection?.openingControlChannel ||
        !waitTrace.opening?.sameOpeningDemand(proof.demand, demand))) return;
    proof.operation.associate(demand);
  }

  /**
   * Rejects with `NoCapacityError` when the proxy refuses the torrent for want of memory.
   *
   * @param {import("./proxy-transport.js").ProxyTransport} transport
   * @param {((openingRequest: object) => void)} [onOpeningDispatch] - Exact successful wire-send observation.
   * @returns {Promise<string>} sourceKey
   */
  async registerSourceOnProxy(transport, onOpeningDispatch) {
    if (!this.current) {
      throw new Error("Torrent source is not loaded.");
    }

    // The connection is read once, before the request: a registration that finishes after the transport swapped its
    // connection is the old connection's, and does not count for the new one.
    const opening = waitTrace.opening;
    const demand = opening?.capture();
    const signal = demand ? this.abortController.signal : undefined;
    const current = demand ? this.current : undefined;
    const connection = transport.connection;
    const sourceId = `${this.current.sourceType}|${this.current.sourceValue}`;
    const existing = this.registeredSourceKeys.get(connection)?.get(sourceId);
    if (existing) {
      if (opening) {
        this.retainOpeningRegistration(transport, demand);
        const held = opening.op("A4", { phase: "milestone", demand, reason: "already-held" });
        held?.mark("milestone", { mark: "branch-selected", reason: "already-held" });
        held?.end("success");
      }
      return existing;
    }

    const body = JSON.stringify({
      sourceType: this.current.sourceType,
      source: this.current.sourceValue,
      consumerId: this.consumerId
    });
    let control;
    const observeDispatch = demand ? trace => {
      control = connection?.openingControlChannel;
      onOpeningDispatch?.(trace);
    } : undefined;
    const response = await transport.fetch("/api/sources", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      signal: this.abortController.signal,
      body,
      ...(opening ? { openingDemand: demand, actualTraceScope: demand?.legacyScope, onOpeningDispatch: observeDispatch } : {})
    });
    const observed = opening?.response(response);
    if (!response.ok) {
      const refusal = response.status === 409 ? await response.json().catch(() => null) : null;
      observed?.finish("failed", refusal?.outcome === "no-capacity" ? "capacity-refused" : "invalid-result");
      if (refusal?.outcome === "no-capacity") throw new NoCapacityError(refusal);
      throw new Error(`Proxy source registration failed (${response.status}).`);
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (observed) {
        const aborted = signal?.aborted || isAbortError(error) || !opening.isCurrent(observed.demand);
        observed.finish(aborted ? "cancelled" : "failed", aborted ? "stale-result" : "invalid-result", undefined, { body: false });
      }
      throw error;
    }
    const traceCurrent = observed && !signal?.aborted && current === this.current &&
      transport.connection === connection && opening.isCurrent(observed.demand);
    if (observed && !traceCurrent) observed.finish("cancelled", "stale-result");
    if (payload?.playbackMapVersion !== 1) {
      observed?.finish("failed", "invalid-result");
      throw new Error("The assigned proxy needs an update before this page can prepare playback.");
    }
    const sourceKey = typeof payload?.sourceKey === "string" ? payload.sourceKey : "";
    if (!sourceKey) {
      observed?.finish("failed", "invalid-result");
      throw new Error("Proxy did not return sourceKey.");
    }
    const onConnection = this.registeredSourceKeys.get(connection) ?? new Map();
    onConnection.set(sourceId, sourceKey);
    this.registeredSourceKeys.set(connection, onConnection);
    this.onLog(`source ${sourceKey} registered on connection ${connection?.signalSessionId ?? transport.baseUrl}`);
    if (traceCurrent && observed.operation) {
      const registrations = (this.#openingRegistrations ??= new WeakMap());
      const proofs = registrations.get(onConnection) ?? new Map();
      if (proofs.size >= 64 && !proofs.has(sourceId)) {
        proofs.delete(proofs.keys().next().value);
        opening.write("loss", { reason: "overflow", count: 1 });
      }
      proofs.set(sourceId, { operation: observed.operation, demand: observed.demand, current, sourceKey, transport, control });
      registrations.set(onConnection, proofs);
    }
    observed?.finish("success");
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
 *   presentSeekId?: () => string | null,
 *   signal?: AbortSignal | null
 * }} telemetry
 * @returns {Promise<void>} Rejects with an abort of `signal`, a refusal of the proxy, and a failure of `fetchFn` whose
 *   `code` is `TRANSPORT_LOST`. A later seek does not end the wait: the list is the same for every place of the film.
 */
export async function waitForHlsPlaylist(playlistUrl, telemetry = {}) {
  let attempt = 0, retry;
  let lastProgressPollMs = 0;
  const progressUrl =
    typeof telemetry.progressUrl === "string" ? telemetry.progressUrl.trim() : "";
  const presentSeekId = typeof telemetry.presentSeekId === "function" ? telemetry.presentSeekId : () => null;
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
        : await fetchTranscodeProgress(progressUrl, signal, fetchFn, presentSeekId);
      if (progress) {
        await onProgress(progress);
      }
      lastProgressPollMs = now;
    }

    let poll;
    try {
      const recorder = waitTrace.delivery;
      const captured = recorder?.capture();
      const deliveryRequest = captured ? { captured,
        describe: { row: "B3", kind: "playlist-poll", traffic: "playlist" },
        observe: value => { poll = value; },
        dispatch: value => {
          if (retry) recorder.op("PlaylistRetry", "retry-dispatch", captured)?.edge("dispatch",
            { predecessor: reference(retry), request: value.request });
        }
      } : undefined;
      const response = await fetchFn(playlistUrl, { cache: "no-store", signal: signal ?? undefined,
        ...(deliveryRequest ? { deliveryRequest } : {}) });
      poll?.edge("receive");
      const again = (ms, reason) => delay(ms, signal, retryTimer("PlaylistRetry", reason,
        poll?.edge("end", { outcome: "refused", reason })));
      if (response.status === 202) {
        const backoffMs = nextAskMs(response.headers.get("Retry-After"), attempt);
        attempt += 1;
        retry = await again(backoffMs, "producer-pending");
        continue;
      }
      if (response.ok) {
        const body = await response.text();
        // With HLS event-type playlists, #EXT-X-ENDLIST is only written when the
        // entire transcode is complete. Start playback as soon as the first
        // segment is present (#EXTINF:), which means buffering can begin immediately.
        if (body.includes("#EXTM3U") && (body.includes("#EXTINF:") || body.includes("#EXT-X-ENDLIST"))) {
          poll?.edge("end", { outcome: "success" }, "playlist-valid");
          return;
        }
        // A master playlist has neither of those and never will: it lists
        // variants, not segments. Waiting on one runs to the fifteen-minute
        // timeout behind a loading screen that never ends — which is exactly
        // what shipping the master did on 2026-08-11, on every session that
        // re-encodes video. Say so rather than wait: whoever passed it here
        // meant the media playlist.
        if (body.includes("#EXT-X-STREAM-INF")) {
          poll?.edge("end", { outcome: "success" }, "master-only");
          console.warn("[torrent-tv] waited on a master playlist; it lists variants, not segments");
          return;
        }
        attempt += 1;
        retry = await again(nextAskMs(null, attempt), "incomplete-playlist");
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
          retry = await again(nextAskMs(response.headers.get("Retry-After"), attempt), "retryable-response");
          continue;
        }
        poll?.edge("end", { outcome: "refused", reason: "terminal-response" });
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
      if (isAbortError(error) || error?.isProxyRefusal === true || error?.code === "TRANSPORT_LOST") {
        throw error;
      }
      // Playlist can be temporarily unavailable while ffmpeg is warming up.
    }
    attempt += 1;
    retry = await delay(nextAskMs(null, attempt), signal, retryTimer("PlaylistRetry", "unobserved",
      poll?.edge("end", { outcome: "failed", reason: "unobserved" })));
  }
}

/**
 * @param {string} progressUrl
 * @param {AbortSignal | null} signal
 * @param {(url: string, options?: object) => Promise<Response>} fetchFn
 * @param {() => string | null} [presentSeekId] - The seek an answer must name; null when there is no store to ask.
 * @param {((seekId: string | null) => void) | null} [onRefused] - Told when the
 *   proxy refuses a request made under the seek that is still the present one.
 * @param {(() => boolean) | null} [isLeftBehind] - True once a refusal for want
 *   of room would speak of a place or a session the viewer has left.
 * @param {((ended: "done" | "no-session") => void) | null} [onEnded] - Told that
 *   the proxy has the session, also by an answer to an earlier seek, or that it
 *   has none; not called at any other end.
 */
async function fetchTranscodeProgress(progressUrl, signal, fetchFn = fetch, presentSeekId = () => null,
  onRefused = null, frameEvidence = null, frameRequest = null, isLeftBehind = null, onEnded = null) {
  let observation;
  try {
    const askedUnder = presentSeekId();
    const requestStartedAt = performance.now();
    const requestStartedAtBrowser = performance.timeOrigin + requestStartedAt;
    const response = await fetchFn(progressUrl, { cache: "no-store", signal: signal ?? undefined });
    observation = waitTrace.enabled ? deliveryObservationForResponse(response) : null;
    if (response.status === 409) {
      observation?.edge("end", { outcome: "refused", reason: "refused" });
      // This proxy cannot take the wait the page is in: the same answer the
      // opening raises, so the page can move the viewer. Any other 409 is
      // dropped, and said when the seek of the request is still the present one.
      const body = await response.json().catch(() => null);
      const isSuperseded = Boolean(frameRequest) && !frameEvidence.current(frameRequest);
      if (frameRequest && !isSuperseded) frameEvidence.receive(frameRequest, null, null);
      if (body?.outcome === "no-capacity") {
        if (isLeftBehind?.()) return null;
        throw new NoCapacityError(body);
      }
      if (!isSuperseded && presentSeekId() === askedUnder) onRefused?.(askedUnder);
      return null;
    }
    if (!response.ok) {
      observation?.edge("end", { outcome: "failed", reason: "terminal-response" });
      if (frameRequest) frameEvidence.receive(frameRequest, null, null);
      noteProgressUnreadable(progressUrl, `the proxy answered ${response.status}`);
      if (response.status === 404) onEnded?.("no-session");
      return null;
    }
    const payload = await response.json();
    const responseReceivedAt = performance.now();
    const responseReceivedAtBrowser = performance.timeOrigin + responseReceivedAt;
    const seekId = presentSeekId();
    waitTrace.actual.clock(response, payload?.snapshotTransport, frameRequest, payload?.frameForecast,
      { current: seekId === askedUnder && (seekId === null || payload?.seekId === seekId) &&
        (!frameRequest || frameEvidence.current(frameRequest)) });
    if (!payload || typeof payload !== "object") {
      observation?.edge("end", { outcome: "failed", reason: "malformed" });
      if (frameRequest) frameEvidence.receive(frameRequest, null, null);
      noteProgressUnreadable(progressUrl, "the answer was not an object");
      return null;
    }
    onEnded?.("done");
    // An answer names the seek it was made for. One to an earlier seek says nothing of the place the viewer is at now.
    if (seekId !== null && payload.seekId !== seekId) {
      observation?.edge("discard", { outcome: "superseded", reason: "stale" });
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
    if (frameRequest && !frameEvidence.current(frameRequest)) {
      observation?.edge("discard", { outcome: "superseded", reason: "stale" });
      return null;
    }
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
    if (seekId === askedUnder) observation?.edge("end", { outcome: "success" }, "progress-adopted");
    else observation?.edge("discard", { outcome: "superseded", reason: "seek-changed" });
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

function retryTimer(row, reason, cause) {
  const recorder = waitTrace.delivery;
  const op = recorder?.op(row, "retry-timer");
  if (!op) return null;
  return {
    arm: ms => op.edge("queue", { reason, dueAt: recorder.now() + ms, ...(cause ? { predecessor: reference(cause) } : {}) }),
    wake: () => op.edge("release", { reason: "retry-timer" }),
    cancel: () => op.edge("discard", { outcome: "cancelled", reason: "aborted" })
  };
}

function delay(ms, signal, observation = null) {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", cancelled);
    observation?.arm(ms);
    const timer = setTimeout(() => { cleanup(); resolve(observation?.wake()); }, ms);
    const cancelled = () => {
      clearTimeout(timer);
      cleanup();
      observation?.cancel();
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
