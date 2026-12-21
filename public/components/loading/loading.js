import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { forecastFirstAdvancingFrame, observeFirstAdvancingFrame, sameFrameScope, coversFrame, observationRanges } from "../../domain/first-advancing-frame.js";
import { MEDIA_UNSUPPORTED, waitForMediaReady } from "../../domain/media-ready.js";
import { deliveryId, sameDeliveryScope } from "../../domain/delivery-trace.js";
import { createCaptureCheckpointControl } from "../../domain/capture-checkpoint-control.js";
import { waitTrace } from "../../domain/wait-trace.js";
import { createHlsPlayer } from "../../domain/hls-player.js";
import { SeekPosition } from "../../domain/seek-position.js";
import { openingAudioTrack } from "../../domain/audio-opening.js";
import { PlaybackTasks } from "../../domain/playback-tasks.js";
import { shouldReportWaiting } from "../../domain/waiting-signal.js";
import { sourceFileIndexesForOperations } from "../../domain/waiting-text.js";
import { APP_EVENT, APP_STATE, APP_SUPERSTATE, isWaiting, isWithin } from "../../domain/app-state.js";
import { StateDerivedView } from "../../shared/state-derived-view.js";
import {
  consumePauseCause,
  noteElementFailed,
  noteElementRecovered,
  pausedSeekDone,
  viewerHasStopped,
  PAUSE_CAUSE,
  pauseWithoutIntent
} from "../../domain/playback-intent.js";
import { describeMediaFailure } from "../../domain/media-failure.js";
import { measureLink, reportNow, ReportedPlace, stopNetReporter } from "../../domain/net-report.js";
import { onProxyOutcome, outcomeBelongsTo } from "../../domain/proxy-outcome.js";
import { describeFailure, VIEWER_FAILURE_MESSAGES, viewerError } from "../../domain/viewer-failure.js";
import { lastProxyRefusal } from "../../domain/proxy-refusal.js";
import { VisiblePictureWatch } from "../../domain/visible-picture.js";
import { PROXY_EVENTS, WAITING_EVENTS } from "../../shared/events.js";
import { StageTimeline } from "../../domain/stage-timeline.js";
import { getDebugState } from "../../shared/debug-state.js";
import { TorrentSession } from "../../domain/torrent-session.js";
import { ProxySelector } from "../proxy-selector/proxy-selector.js";
import { ProxyTransport } from "../../domain/proxy-transport.js";
import { createTunnelWatch } from "../../domain/tunnel-watch.js";
import { requestHeaders } from "../../shared/request-headers.js";
import { createWebRtcHlsLoader } from "../../domain/webrtc-hls-loader.js";
import { RECONNECT_BACKOFF_MS } from "../../domain/transport/delivery-deadline.js";
import { createViewingStore, SeekRefusedError } from "../../domain/viewing-store.js";
import { createMaterialReplicas } from "../../domain/material-replicas.js";
import { queryLocalNetworkPermission, probeLocalNetwork } from "../../domain/local-network-permission.js";
import { APP_EVENTS, ERROR_EVENTS, LOADING_EVENTS, MEDIA_INFO_EVENTS, PLAYER_EVENTS, SESSION_EVENTS, TORRENT_EVENTS, signalApp } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";
import {
  buildUrlSearch,
  decideHistoryWrite,
  decideNavigation,
  isAdvanceToNext,
  fileOpenState,
  playbackStateToRecord,
  readUrlState,
  resumePositionFor,
  sameRecord
} from "../../domain/url-state.js";
import { addressRecord } from "../../domain/media-info.js";
import {
  magnetNamesATracker,
  mediaFilesFrom,
  normalizeRemoteFileList,
  statesWhatIsInTheTorrent
} from "../../domain/torrent-parser.js";
import { WaitingModel } from "../../domain/waiting-model.js";
import { bufferedAheadSeconds, bufferedEndSeconds } from "../../domain/buffer-metrics.js";
import { PictureHolds, nextSeekHoldAsk } from "../../domain/picture-holds.js";
import { readinessVerdict } from "../../domain/readiness-gate.js";
import { observeReadiness, seekFramePrerequisites } from "../../domain/readiness-observation.js";
import { startPageTimings, timed } from "../../domain/page-timings.js";
import { SAMPLE_WINDOW_MS } from "../../domain/fragment-service.js";
import { FrameForecastEvidence } from "../../domain/frame-forecast-evidence.js";
import { requestSnapshotAgeRange, hasCaptureClock } from "../../domain/progress-snapshot-age.js";
import { mediaTrackLanguageInfo, trackLanguageTag, trackLanguageCode } from "../../domain/track-language.js";
import { SubtitlePlayback } from "./SubtitlePlayback.js";
import { subtitleStartHold } from "../../domain/subtitle-start.js";
import { mediaInfoHintFromFilename } from "../../domain/release-hints.js";
import { categoryOfTorrent } from "../../domain/torrent-category.js";

/**
 * One attempt to connect a proxy, and everyone waiting on it.
 *
 * @typedef {object} TransportAcquisition
 * @property {Promise<import("../../domain/proxy-transport.js").ProxyTransport>} promise
 * @property {Set<(proxyId: string) => void>} listeners - Each waiting
 *   caller's progress callback.
 * @property {string | null} announced - The id of the proxy that serves them, once one has
 *   been chosen. Replayed to a caller that joins after the announcement.
 * @property {AbortController} controller - Cancels the pending pool wait when
 *   this acquisition is abandoned.
 * @property {{ id: string, error: string }[]} tried - The proxies the server is
 *   told not to choose, each with why, each proxy at most once. A caller that
 *   joins does not change them. A limit from a file's name that is given up adds
 *   those not reached within it and those that refused in this viewing.
 * @property {((proxy: { id: string, error: string }) => void) | undefined} onUnreachable -
 *   Told each proxy that could not be connected to and was asked another in place
 *   of (none on the viewer's own network). That of the caller that began the
 *   attempt.
 */

// Auto-reconnect after a mid-playback connection loss (see the auto-reconnect
// OpenSpec change). Attempts 1..2 retry the SAME proxy (seamless swap under
// the live player); attempt 3 falls back to a full re-selection + rebuild.
const RECONNECT_SAME_PROXY_ATTEMPTS = 2;
const RECONNECT_TOTAL_ATTEMPTS = 3;
const RECONNECT_CONNECT_TIMEOUT_MS = 10_000;
const RECONNECT_STABLE_RESET_MS = 30_000; // healthy playback resets the cycle count
const RECONNECT_MAX_CYCLES = 3; // consecutive loss→recover cycles before giving up

import { trackIdentity, findTrackByIdentity, sameTrackIdentity } from "../../domain/track-memory.js";

/**
 * What a soundtrack IS, in the terms a choice survives an episode switch in:
 * its resolved language and team or meaningful title.
 *
 * Use the same normalized facts shown by the audio menu; never use the rendered
 * label as an identity.
 *
 * @param {object} track - One entry of the plan's audio list.
 * @returns {{ code: string, releaser: string | null } | null}
 */
function audioTrackIdentity(track) {
  const naming = track?.naming ?? { code: null, releaser: null };
  const language = mediaTrackLanguageInfo(track);
  return trackIdentity({
    code: language.code,
    releaser: naming.releaser || language.title
  });
}

/**
 * Loading view.
 *
 * Responsibilities:
 * - Show progress/status while processing torrent playback pipeline.
 * - Execute playback preparation pipeline on `LOADING:PROCESS_PLAYBACK`.
 * - Hide itself when player or error views are shown.
 */
export class Loading extends StateDerivedView {
  static SELECTOR = {
    actionButton: "#loading__action",
    // The overlay's own text line — the one the seek case already used. There
    // is one waiting interface, so there is one place its words go.
  };

  static MESSAGES = {
    missingDomNodes: "Loading component DOM nodes are missing.",
    readingMetadata: "Reading torrent metadata...",
    selectingProxy: "Selecting proxy...",
    connectingToProxy: "Connecting to proxy...",
    fetchingMetadata: "Fetching file metadata...",
    checkingCompatibility: "Checking playback compatibility...",
    preparingHls: "Preparing HLS transcode...",
    preparingHlsAudio: "Audio codec requires transcode. Preparing HLS...",
    preparingHlsVideo: "Video codec requires transcode. Preparing HLS...",
    startingDirectPlayback: "Starting direct playback...",
    probingDirectPlayback: "Verifying direct playback before transcoding...",
    noVideoFile: "No video file found in this torrent.",
    // The proxy said this file's output cannot be made, so waiting and Retry
    // change nothing: the viewer is told which file and what is left to do.
    outputCannotBeMade: (name) => `"${name}" couldn't be prepared for playback. Choose another file or torrent.`,
    torrentContentsNotStated:
      "This proxy could not say what is in this torrent. Try again — another proxy may answer.",
    noProxyAndNoWebseed: "No proxy is available and this torrent has no webseed video source.",
    alreadyProcessing: "Already processing another .torrent file.",
    selectedFileNotFound: "Selected video file was not found in torrent metadata.",
    selectedFileUnsupported: "Selected video file format is not supported by the browser.",
    fallingBackToTranscode: "Direct playback unsupported. Falling back to on-the-fly transcode...",
    fallingBackToVideoTranscode: "Video track unsupported. Falling back to on-the-fly video transcode...",
    playerNotReady: "Player is not ready.",
    startingTorrentProcessing: "Starting torrent processing...",
    switchingToSelectedFile: "Starting selected video...",
    chooseVideoFile: "Choose a video file from playlist.",
    headerDownloadStalled:
      "Torrent isn't downloading — no peers reachable for this file. Try again later or pick another source.",
    // The player itself has died and cannot be revived in place. Says what to
    // do rather than what broke: the viewer can only start it again, and
    // starting again does work — the position is remembered.
    playerCannotContinue:
      "The video player stopped and can't continue. Press Retry to start it again from where you were.",
    // Said instead of opening a session that will stall. The proxy answers what
    // it can sustain for this file at every height, including copying the
    // picture, which costs it no encoder at all; when nothing is left there is
    // no quality that would work and starting anyway produces a slideshow —
    // and takes the swarm and the processor from whoever is already watching.
    // Retry is offered because the answer changes: it is measured against the
    // machine as it is now, and a machine frees up.
    proxyCannotKeepUp:
      "This proxy doesn't currently have enough capacity to prepare this video. "
      + "Press Retry in a moment, or pick a different proxy or file.",
    // Shown with the picture STOPPED while the chosen soundtrack is prepared.
    // The alternative is letting the film run on in a language the viewer does
    // not understand and leaving them to seek back afterwards, which is a worse
    // thing to do to them than a wait they can see the reason for.
    audioPreparing: "Preparing the soundtrack you chose…",
    connectionLost: "Connection to the video source was lost. Press Retry to continue from where you were.",
    reconnecting: "Reconnecting...",
    // The connection is open and the proxy has not answered the present seek yet.
    waitingForAnswer: "Waiting for the video source to answer...",
    waitingForNetwork: "Waiting for the network to come back…",
    switchingAudio: "Switching audio track...",
    // Says what was observed and nothing else. It used to name the local
    // network as the cause, and on 2026-08-09 it did so while ICE was complete
    // over global IPv6, the send queue was empty and progress polls were being
    // answered in 9-43 ms — the one thing known to be in order. The real fault
    // was on the proxy, and this message cost real time on the way to finding
    // it. A message must not name a cause it has not established.
    lanPermissionExplainer:
      "The video source is a device on your own network. Your browser asks for permission before a website may talk to it — press Allow and confirm the browser's question.",
    lanPermissionWaiting: "Waiting for the browser's local network permission...",
    lanPermissionDenied:
      "Local network access is blocked for this site, so the video source on your network cannot be reached. Enable \"Local network\" in the browser's site settings (the icon next to the address), then press Check again.",
    lanAllowButton: "Allow",
    lanCheckAgainButton: "Check again",
    fetchingMagnetMetadata: "Fetching torrent metadata from the swarm...",
    // Two different situations, and the difference is in the link itself.
    //
    // A magnet may carry the trackers of the torrent it came from (`tr=`), and
    // then failing to find anyone means the swarm really is empty or
    // unreachable. A magnet pasted from elsewhere often carries NONE, and then
    // nothing was ever asked of a tracker: only the distributed hash table
    // could look, and for a swarm that lives on a tracker it finds nobody. The
    // old message said "no peers reachable" for both, which names a consequence
    // and hides the one thing the viewer could act on. Established 2026-08-20:
    // this app's own share links carry every tracker of the original file, and
    // with them the same film reached 52-67 seeders.
    magnetMetadataFailed:
      "Could not fetch metadata for this magnet link — no peers reachable. Try again later.",
    magnetMetadataFailedNoTrackers:
      "This magnet link names no tracker, so only the distributed hash table could look for the swarm — and it found nobody. The link is incomplete rather than the file being dead: a link that carries its trackers, or the original .torrent file, will usually work."
  };



  /** The last figure shown, and when — so the countdown can only go down. */
  /**
   * Whether this file has ever actually played. Distinguishes the first open —
   * where OUR prebuffer gate decides when the player is revealed — from a
   * later wait, where the player resumes by itself as soon as it has anything.
   * `#isProcessing` was used for this and is not the same thing: it is still
   * false for the first ticks of a cold open, which took those ticks down the
   * resume path and showed a 2 s target where 15 s was going to be enforced.
   */
  #hasPlayedOnce = false;
  /** When the address bar last received the playback position. */
  #urlPositionWrittenAt = 0;
  /** A rebuild after the proxy lost the session is in flight. */
  #rebuildingSession = false;
  /** A Back/Forward navigation is being carried out; see #onHistoryNavigate. */
  #navigatingHistory = false;
  #facts = pageFacts();
  #writeFacts = this.#facts.writer("files", "activeFile", "chosenFile");
  /** The pictures the proxy said the open torrent holds, with their episode markers. */
  #contentsItems = [];
  /** Said once per player: a torn-down element's zero is not a position. */
  #torndownPositionReported = false;
  /** The loading screen stepped aside for the playlist drawer. */
  #playlistOpenedFromLoading = false;

  /**
   * Which choice of release this is, for the metadata component: its answers
   * are dropped when they arrive for a choice that has been replaced.
   */
  #mediaSelection = 0;

  /** `selection:fileIndex` of the files whose hash was asked of the proxy. @type {Set<string>} */
  #fingerprintsAsked = new Set();

  /** Files whose container metadata was asked for, by `selection:fileIndex`. */
  #containerAsked = new Set();
  #actionButton;
  #videoElement = null;
  #session;
  #proxySelector;
  #hlsPlayer;
  #isProcessing = false;
  /**
   * The playback attempt (`#playbackEpoch`) of a reconnect whose player plays on from its buffer: the element still
   * describes the film on screen, so the address follows it although `#isProcessing` is set. Null once the reconnect
   * ends or rebuilds the player; a newer attempt does not match it.
   * @type {number | null}
   */
  #reconnectKeepsPlayerIn = null;
  /** True while the reconnect ladder (`#autoReconnect`) runs. */
  #isReconnecting = false;
  /**
   * While a reconnect keeps the player: the end of the time in which nothing may load, because the session is not known
   * to be there yet. A seek answered meanwhile waits for it. `adopted` when the player loads on, `connection-lost` when
   * it is rebuilt or the reconnect ends without a connection. Null outside such a reconnect.
   *
   * @type {{ promise: Promise<string>, resolve: (end: "adopted" | "connection-lost") => void } | null}
   */
  #keptPlayerReady = null;
  /**
   * The attempts (`#playbackEpoch`) before and after the last reconnect that kept the player: a seek made in the first
   * goes on in the second.
   *
   * @type {{ from: number, to: number } | null}
   */
  #keptPlayer = null;
  #diagnosticsAttached = false;
  #directPlaybackUnsupportedCache = new Set();
  #directPlaybackHints = new Map();
  /** @type {import("../../domain/webrtc-proxy.js").WebRtcProxy | null} */
  #proxy = null;
  /**
   * Asks the server, when the tab becomes visible or the network returns, whether
   * it still lists the proxy in hand, and tells the proxy when it does not
   * (torrent-tv/meta#541). Started once, at the first adopted proxy.
   */
  #tunnelWatch = createTunnelWatch({
    getProxy: () => this.#proxy,
    ask: async (id, signal) => {
      const response = await fetch("/api/proxy-clients/seen", {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify({ id }),
        signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    log: (...parts) => console.log(...parts)
  });
  /**
   * Proxies that answered they could sustain the file being opened, or null.
   *
   * Set after one has refused it, or when the file's name says that the proxy in
   * hand cannot. The next transport is chosen from these alone — the ordinary
   * score cannot express "and it must be able to serve THIS file", because a
   * viewer is given a proxy before the file is known. Emptied once a proxy has
   * accepted the file, and by a new viewing (`#beginPlaybackAttempt`). One that
   * comes from a name is also emptied when no connection is made within it.
   *
   * @type {string[] | null}
   */
  #restrictProxiesTo = null;
  /**
   * Whether the limit last set comes from what a file's name says, which is no
   * more than a hint. Says nothing while `#restrictProxiesTo` is null.
   */
  #restrictionFromName = false;
  /** Proxies that refused the file or its torrent in the current opening attempt. @type {Set<string>} */
  #refusedProxiesForThisOpen = new Set();
  /**
   * False once the pool has said that no proxy but the refusing one can serve the
   * file: the waits then read that proxy's `no-capacity` answer as one they cannot
   * read and ask again at their cadence. Set again when a wait begins, so the pool
   * is asked once per wait.
   */
  #anotherProxyMayServe = true;

  /**
   * The description of the file being opened that the rest of the pool
   * answers by arithmetic, as the proxy's plan carried it. Kept for the one
   * moment it is needed after the plan: the output being opened is refused
   * for want of a place on that machine, and the pool is asked before anything
   * plays (roadmap item 97, step 14).
   *
   * @type {object | null}
   */
  #mediaInfoForOffer = null;
  /** @type {import("../../domain/proxy-transport.js").ProxyTransport | null} */
  #captureTransport = null;
  #captureTransportGeneration = 0;
  #captureControl;
  get #transport() { return this.#captureTransport; }
  set #transport(value) {
    if (this.#captureTransport !== value) this.#captureTransportGeneration++;
    this.#captureTransport = value;
  }

  getCaptureCheckpointControl() {
    if (!waitTrace.enabled) return;
    return this.#captureControl ??= createCaptureCheckpointControl({
      actual: waitTrace.actual, transportOf: () => this.#transport,
      transportGenerationOf: () => this.#captureTransportGeneration,
      logger: typeof window === "object" ? window.__ttvClientLogger : undefined,
      enabled: () => waitTrace.enabled
    });
  }
  /**
   * The connect currently in flight, and everyone waiting on it. Null when no
   * connect is running. See {@link #acquireTransport}.
   *
   * @type {TransportAcquisition | null}
   */
  #transportAcquisition = null;
  /** @type {string} Proxy source currently supplying the active file. */
  #activeSourceKey = "";
  /** Ends the separately timed wait for a viewer to choose a file. */
  #openingFilesRetry;
  #openingTransport;
  #frameTransportObservation;
  #frameTransportSource;
  #openingSource;
  #openingContents;
  #openingHolder;
  #openingHolderPending;
  #openingCapacity;
  #openingPrerequisites;
  #openingPlanWait;
  #openingPlaylistChoice;
  #openingHolderMove;
  #openingPoolMove;
  #playlistChoiceEnd = null;
  /** @type {number} Invalidates late sidecar metadata responses after a file switch. */
  #audioMetadataRefreshSeq = 0;
  /**
   * Snapshot taken at the moment the proxy connection was lost, consumed by
   * the Retry action. Captured BEFORE the error flow runs, because the error
   * screen's #stopPlayback() clears `session.current`.
   *
   * After a loss before a file was chosen, the connection-lost screen's Retry
   * has no file to resume: `restartSource` is the source flow to run again.
   *
   * @type {{ fileIndex: number, positionSeconds: number, sessionCurrent: object } |
   *   { restartSource: () => Promise<void> } | null}
   */
  #resumeState = null;
  /**
   * The flow that reads the torrent source of the current opening (a torrent
   * file or a magnet link), with the arguments it started with. Run again when
   * the connection is lost before a file was chosen.
   *
   * @type {(() => Promise<void>) | null}
   */
  #sourceFlow = null;
  /** True while the source flow runs, from its start to its end. */
  #sourceFlowRunning = false;
  /**
   * Count of restarts of the source flow in a row after a loss before a file
   * was chosen. Owned by the source flow, never by the playback reconnect
   * ladder (`#reconnectCycles`). Reset when the viewer starts a source or
   * retries, and when the flow ends without error.
   *
   * @type {number}
   */
  #sourceFlowCycles = 0;
  /**
   * Descriptor of the last successfully connected proxy, so the auto-reconnect
   * flow can rebuild the SAME connection (same candidate policy → no permission
   * question on the same-proxy path). Refreshed by #adoptProxy on every
   * successful connect.
   *
   * @type {{ proxyId: string, proxyLocalPort: number | null, allowPrivateCandidates: boolean } | null}
   */
  #lastProxyDescriptor = null;
  /**
   * Count of consecutive loss→recover cycles. Reset to 0 after playback
   * survives {@link RECONNECT_STABLE_RESET_MS}. Guards against an endless
   * reconnect loop when playback keeps dying immediately after recovery.
   *
   * @type {number}
   */
  #reconnectCycles = 0;
  /** @type {ReturnType<typeof setTimeout> | null} Pending cycle-count reset timer. */
  #stableTimer = null;
  /**
   * A second connection being raised beside one whose delivery has stopped,
   * and the connection it is for. Null when none is. `cancelled` aborts its waits.
   *
   * @type {{ from: import("../../domain/webrtc-proxy.js").WebRtcProxy, cancelled: AbortSignal, cancel: () => void, startedAt: number } | null}
   */
  #rotation = null;
  /**
   * Cooperative cancellation for the in-flight loading flow. Checked at the
   * await boundaries via #throwIfCancelled(); the thrown AbortError rides the
   * existing silent abort-error handling, which also guarantees a cancelled
   * flow can never reach its PLAYBACK_READY dispatch.
   *
   * @type {boolean}
   */
  #cancelRequested = false;
  /**
   * Monotonic id of the current playback attempt. Bumped when a new attempt
   * starts and when the flow is cancelled, so a late failure from a superseded
   * or cancelled attempt (e.g. a data-channel request that rejects after the
   * user moved on) is recognised as stale and never shows the error screen over
   * whatever is playing now. See #failPlayback.
   *
   * @type {number}
   */
  #playbackEpoch = 0;
  /**
   * Of the player the opening waits for: aborted when that player cannot continue, also before the wait begins, with the
   * error the waits of `#waitForStart` then end with. Null until a player is made.
   *
   * @type {AbortController | null}
   */
  #playerEnded = null;
  #playbackTasks = new PlaybackTasks();
  /**
   * The element as it was when the current wait was noticed, or null when no
   * check is pending. What is compared against it decides whether the viewer is
   * told anything — see `shouldReportWaiting`.
   *
   * @type {{ positionSeconds: number, seeking: boolean, readyState: number } | null}
   */
  #waitingSampledAt = null;
  /** @type {number} Viewer-chosen audio track (type-relative; 0 = default). */
  #selectedAudioTrackIndex = 0;
  /** @type {{ code: string, releaser: string | null } | null} */
  #rememberedAudio = null;
  /** @type {Array<object>} Audio tracks from the active playback plan. */
  #audioTracks = [];
  /** @type {boolean} Whether the current plan requires an audio track. */
  #audioRequired = false;
  #audioInventoryKnown = false;
  #audioInventoryPending = false;
  #subtitlePlayback;
  /** @type {number} The height of the rung the player is playing, as hls.js last switched to (0 = not known yet). */
  #playingHeight = 0;
  // The height an automatic move is being made to right now, so a request
  // restated in every progress report (polled about every 1.5 s) is acted on
  // once rather than started afresh while the first move is still warming.
  #autoQualityRequestHeight = 0;
  /**
   * @type {number} Which quality pick is the current one. Warming a rung waits
   * on the proxy, so picks made close together finish in the order the rungs
   * happen to be ready — not the order they were made.
   */
  #qualityPickSeq = 0;
  #qualityPreparation = null;
  /**
   * The cushion this file needs before a switch between outputs is made, in
   * seconds, as the proxy last said (`minimumBufferSeconds`). Null until said.
   * @type {number | null}
   */
  #minimumBufferSeconds = null;
  /** Follows the picture as the viewer sees it (roadmap item 98). @type {VisiblePictureWatch | null} */
  #visiblePictureWatch = null;
  /** On what the proxy judged the output this viewer is given. @type {object | null} */
  #servingVerdict = null;
  /** Stops listening to the proxy's answers about this viewer's output, for the player it served. @type {(() => void) | null} */
  #stopOutcomes = null;
  /** A new viewing is being started after an address could no longer be given. @type {boolean} */
  #recoveringAssignment = false;
  /**
   * Which audio pick is the viewer's latest. Preparing a track takes seconds,
   * and only one plays — so a later pick cancels an earlier one rather than
   * queueing behind it.
   */
  #audioPickSeq = 0;
  #deliveryQualityChoice = null;
  #deliveryAudioChoice = null;
  #audioPreparation = null;
  /**
   * Which pick the picture is being held for, or null when it is not held. A
   * hold outlives the pick that took it — a second choice made during one
   * inherits it rather than ending it — so the two numbers are kept apart.
   *
   * @type {number | null}
   */
  #audioHoldPick = null;
  #audioHoldFrameId = null;
  /**
   * Who holds the picture now: the audio pick being prepared and the latest
   * seek (`domain/picture-holds.js`).
   */
  #holdTraceScopes = new Map();
  #holds = new PictureHolds({
    held: () => {
      this.#frameObserver?.interrupt();
      this.#frameTailCandidate = null;
      this.#refreshFrameEndpoint();
      signalApp(APP_EVENT.SWITCH_REQUESTED);
    },
    released: () => {
      this.#refreshFrameEndpoint();
      signalApp(APP_EVENT.SWITCH_FINISHED);
    }
  }, (state, owner, holds) => {
    if (!waitTrace.enabled) return;
    if (state === "taken" && !this.#holdTraceScopes.has(owner)) {
      this.#holdTraceScopes.set(owner, waitTrace.actual.observationScope(this.#frameAction));
    }
    const scope = this.#holdTraceScopes.get(owner);
    if (state !== "taken") this.#holdTraceScopes.delete(owner);
    waitTrace.actual.observeCaptured("frame-observation", "hold", { state, owner: owner.replace(":", "-"),
      holds: [...holds].map(item => item.replace(":", "-")) }, scope);
  });
  /** Whether the current stream's video is re-encoded rather than copied. */
  #videoIsReencoded = false;
  /** @type {number} Source coded width/height from the proxy plan (0 = unknown / not proxy-served). */
  #sourceVideoWidth = 0;
  #sourceVideoHeight = 0;
  /**
   * Cold-start phase marks (performance.now()) for the proxy-served flow, used
   * to log one summary line on a successful start. Set at the top of the
   * proxy branch of #switchToVideoFile; cleared when the summary is logged.
   *
   * @type {{ t0: number, t1?: number, t2?: number, t3?: number } | null}
   */
  #coldStart = null;
  #coldStartStages = null;
  #pendingOriginalWaitStartedAt = null;
  #pendingChoiceStartedAt = null;
  #actualQualityPending = null;
  #currentPlaybackWaitStartedAt = null;
  /**
   * True once the player view is revealed and playback is live, so buffer-empty
   * events are treated as mid-playback data starvation (buffering notice) rather
   * than the normal pre-buffer fill. Cleared when loading/error/stop take over.
   *
   * @type {boolean}
   */
  #playbackLive = false;

  /**
   * Pending seek-intent report (see #reportSeekIntent): its timer, and what the
   * frame of that seek was last said to wait for (`seekFramePrerequisites`),
   * so a drag says it once.
   *
   * @type {{ id: number, frameWaitsFor: string } | null}
   */
  #seekReportTimer = null;
  /** Wait trace opened by the viewer's seek input and retained through its moving frame. */
  #seekTraceWaitId = null;
  /** Debounce span for native seek controls. */
  #seekIntentTraceEnd = null;
  /** @type {ReturnType<typeof setTimeout> | null} Debounce before showing the buffering notice. */
  #bufferingTimer = null;
  /** @type {boolean} Whether the mid-playback buffering notice is currently shown. */
  #bufferingShown = false;
  /** @type {ReturnType<typeof setInterval> | null} Periodic stats poll while buffering (peers/speed/amount-left). */
  #bufferingPollTimer = null;
  /**
   * The poll of the latest `#showBuffering()` call, which the timer runs: a
   * re-entrant call keeps the timer of the first, and the first call's poll
   * would stop at its stale epoch before it could read a refusal.
   *
   * @type {(() => Promise<void>) | null}
   */
  #bufferingPoll = null;
  /**
   * Most recent torrent stats (peers / speed / bytes still needed), kept so
   * every surface that answers "how long until I can watch" can show the
   * supply stage — not just the one that happens to be polling right now.
   * Null until the first poll lands.
   *
   * @type {{ numPeers?: number, downloadSpeed?: number, resumeNeededBytes?: number | null, resumeDownloadedBytes?: number | null } | null}
   */
  #lastDownloadStats = null;
  /**
   * Bumped on every #showBuffering() call (a fresh buffering episode) and on
   * #clearBuffering(). A re-entrant #showBuffering() (e.g. a seek-settle
   * debounce firing, then a `stalled` event re-arming its own debounce before
   * the first one's poll() has resolved — both real events from the SAME
   * scrub, observed field-side ~3s apart) starts a SECOND overlapping poll()
   * with no ordering guarantee against the first; whichever network response
   * lands last wins the DOM write regardless of which was actually more
   * recent. Each poll() captures the epoch at its own #showBuffering() call
   * and only writes to the DOM while it is still current, so a slow, stale
   * response can never overwrite a fresher one — this is what "the percent
   * looked frozen" traced back to (field-reported 2026-08-01).
   *
   * @type {number}
   */
  #bufferingEpoch = 0;
  /**
   * When the picture stopped, and how long it has stood still in total on this
   * source.
   *
   * The same rule that decides whether to show the spinner decides what counts
   * here — `shouldReportWaiting`, which asks whether the PICTURE MOVED — so the
   * figure is the interruption the viewer actually saw, not every `waiting`
   * event the element fired. It is the one number that says whether a deeper
   * cushion did the thing it exists for; before it, the only evidence was
   * somebody remembering how a session felt (roadmap item 4).
   *
   * @type {number | null}
   */
  #stallStartedAt = null;
  #stallTotalMs = 0;
  #stallCount = 0;
  /**
   * Byte offset the resume window is pinned to for the CURRENT buffering
   * episode. Captured from the proxy's first poll response and sent back on
   * every subsequent poll of the SAME episode, so the proxy computes "bytes
   * needed" against a fixed target instead of the live read position — which
   * slides forward as playback/encoding progresses and would otherwise make
   * the number jump up mid-poll. Null = no episode in progress / not yet
   * captured. Reset at the start of each new episode (#showBuffering) and
   * cleared when it ends (#clearBuffering).
   * @type {number | null}
   */
  #bufferingResumeAnchorByteStart = null;

  /**
   * Whether the source's stats have already been reported as unreadable. The
   * poll behind them runs about once a second for as long as the viewer waits,
   * so the condition is said on its edge and not on every tick.
   *
   * @type {boolean}
   */
  #statsUnreadable = false;

  /** Same, for the transcode-progress polls. */
  #progressPollFailing = false;

  /**
   * How many seek hold loops run (`#holdSeekUntilReady`). While there is one,
   * it is the page's only reader of the progress and the buffering poll reads
   * nothing. A count, not `holdsSeek`: the hold is taken at `beginSeek`, before
   * the loop starts, and between the two nobody would read.
   */
  #seekHoldLoops = 0;

  /**
   * The playback (`#playbackEpoch`) whose last seek hold ended on the frame of
   * a picture the viewer had stopped, not on a forecast; null when none. No
   * forecast has cleared that position, so the viewer's next play there takes
   * a seek hold (the `APP_EVENTS.SIGNAL` listener). Cleared on a release by a
   * `ready: true` forecast and on every new seek hold; a new playback has
   * another epoch, so a mark of an earlier one names nothing.
   *
   * @type {number | null}
   */
  #playAwaitsForecast = null;

  /**
   * Ends when the latest progress read of `#readProgressInTurn` has ended, so a
   * read waits for the one in flight. It carries who asked (`reader`), when
   * (`askedAt`) and whether the read has ended (`ended`): the poll skips its
   * tick while the latest read has not, and a read that waits names it.
   *
   * @type {Promise<void> & { reader?: string, askedAt?: number, ended?: boolean }}
   */
  #waitProgressRead = Promise.resolve();

  /**
   * The seek gates' waits (`#untilMediaArrivesOr`), each to look again whether
   * its wait for subtitles is over: called when `SubtitlePlayback` says that it
   * may be (`subtitleWaitMayEnd`).
   *
   * @type {Set<() => void>}
   */
  #subtitleWaits = new Set();

  /** Same, for the metadata poll under the waiting interface. */
  #metadataPollFailing = false;
  /**
   * Playback position (seconds) from a shared `&currentTime=` link, applied once
   * the player is revealed and the media is seekable, then cleared. Named to
   * match `video.currentTime` — the same name across every layer. Null = none.
   * @type {number | null}
   */
  #pendingCurrentTime = null;
  #openingFileIndex = null;
  /** The running first-segment wait of `#waitForStart`; the proxy's terminal answer aborts it. */
  #preparationAbort = null;
  /**
   * Whether the proxy has said that this attempt's output cannot be made, and
   * the viewer has been told. A wait that ends at `#throwIfCancelled` then ends
   * at its next check: the gap before `#waitForStart` at its start and the
   * pre-buffer loop at its next turn; the first segment's wait is aborted
   * through `#preparationAbort`. Waits that read `#cancelRequested` directly
   * (`#waitForActionClick`, the reconnect loop) do not see it. Reset when an
   * attempt begins.
   */
  #outputCannotBeMade = false;
  /**
   * Whether the page is moving the viewer off the proxy the attempt was on
   * (`#moveToAnotherProxy`): set when the move starts, cleared when it ends
   * without moving the viewer, when the next proxy's player is made, and when
   * an attempt begins. While it is set the player in hand, if any, plays the
   * proxy being left, and its terminal answer ends nothing: it is held in
   * `#heldTerminalAnswer`. A move whose attempt was replaced returns without
   * clearing it: the next attempt began with it cleared and may have set it for
   * its own move.
   */
  #leavingProxy = false;
  /**
   * The player's report (hls.js's `details`) that the output of the proxy being
   * left cannot be made, received while `#leavingProxy` was set, or null. The
   * player says it once, so it is kept until the move ends: told when the
   * viewer stays on that proxy, dropped when the viewer is moved. Cleared when
   * a move starts and when an attempt begins.
   */
  #heldTerminalAnswer = null;
  #seekPosition = new SeekPosition();
  /** Set while the `seeking` of an assignment the page makes itself is still to come. */
  #seekEventPosition = null;
  #seekGesture = null;
  #lastSeekGesture = null;

  #beginSeekGesture = event => {
    const controller = document.getElementById("player__controller");
    if (!event.composedPath().includes(controller) && !event.composedPath().includes(this.#videoElement)) return;
    if (event.type === "keydown" && event.repeat && this.#seekGesture) return;
    this.#seekGesture = Symbol("seek-gesture");
  };

  #endSeekGesture = () => {
    const gesture = this.#seekGesture;
    queueMicrotask(() => {
      if (this.#seekGesture === gesture) this.#seekGesture = null;
    });
  };
  /** What the viewer wants, as the store every connected proxy reads: one for the page, holding the open file. */
  #viewing = createViewingStore({
    createWriter,
    createReader,
    createMaterialReplicas,
    log: (line) => console.debug(line),
    now: () => Date.now(),
    randomUUID: () => crypto.randomUUID(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => { clearTimeout(timer); }
  });
  /** Where the reports say the viewer is, also while the element cannot. */
  #reportedPlace = new ReportedPlace();

  #beginSeekWaitTrace(startedAt, targetSeconds, input) {
    if (!this.#playbackLive || this.#activeFileIndex < 0) return;
    const explicit = input === "player-seek-request";
    const previous = this.#frameAction;
    const pendingSeek = previous?.kind === "seek" && !this.#frameComplete;
    // The media controls emit many target updates inside a pointer or key gesture.
    // Without a gesture boundary, distinct explicit requests for the very same
    // target are commands, while changed targets can revise the still-pending seek.
    const newGesture = !pendingSeek || (this.#seekGesture !== null
      ? this.#lastSeekGesture !== this.#seekGesture
      : explicit && previous.targetSeconds === targetSeconds);
    this.#lastSeekGesture = this.#seekGesture;
    if (newGesture) waitTrace.actual.input("seek", startedAt, { distinct: true });
    this.#beginFrameAction("seek", startedAt, targetSeconds, this.#activeFileIndex, false, null, newGesture, "seek", true);
    if (!waitTrace.enabled) return;
    if (!newGesture && waitTrace.current?.wait === this.#seekTraceWaitId) {
      waitTrace.event("seek-input-update", { process: "S0", phase: "event", input, targetSeconds });
      return;
    }
    this.#seekIntentTraceEnd?.({ outcome: "superseded", targetSeconds });
    this.#seekIntentTraceEnd = null;
    waitTrace.begin("seek", startedAt);
    waitTrace.attempt(this.#activeFileIndex, startedAt, true);
    this.#seekTraceWaitId = waitTrace.current?.wait ?? null;
    waitTrace.actual.bind({ wait: this.#seekTraceWaitId, attempt: waitTrace.current.attempt });
    waitTrace.event("seek-input", { process: "S0", phase: "begin", input, targetSeconds });
  }

  #onMediaSeekRequest = (event) => {
    const controller = document.getElementById("player__controller");
    const path = event.composedPath();
    if (!path.includes(controller) || !Number.isFinite(event.detail)) return;
    this.#beginSeekWaitTrace(performance.now(), event.detail, "player-seek-request");
    // The control that asked: the first entry of the path is the element inside
    // the controls' shadow tree, where `target` names only its host.
    const origin = path[0] ?? event.target;
    void this.#moveToPosition(event.detail, `player-seek-request ${origin?.localName ?? "unknown"}`);
  };

  /**
   * Write a seek into the viewer's store. The reports name its position until a picture is there.
   *
   * @param {number} positionSeconds
   * @returns {{ id: string, ended: Promise<"adopted" | "superseded" | "connection-lost"> }} As the store's `seek`, but
   *   inside a reconnect that keeps the player `adopted` comes only once the player may load again.
   */
  #writeSeek(positionSeconds) {
    this.#reportedPlace.pin(positionSeconds);
    const { id, ended } = this.#viewing.seek(positionSeconds);
    if (this.#viewing.present?.state === "waiting") this.#proxy?.reopenControl();
    // A connection has proved itself only once it has answered: the count begins again at this seek's answer.
    if (!this.#isReconnecting && this.#reconnectCycles > 0) this.#armStabilityTimer();
    return { id, ended: ended.then((end) => (end === "adopted" && this.#keptPlayerReady ? this.#keptPlayerReady.promise : end)) };
  }

  /** Report where the viewer is, and whether they have stopped the picture, as one change. */
  #reportPlayback() {
    reportNow({ paused: viewerHasStopped(this.#videoElement) });
  }

  /** @returns {number | null} The place for the reports, in seconds; while the element is empty, the one read last. */
  #reportedPosition() {
    return this.#reportedPlace.read(this.#videoElement,
      this.#viewing.present?.state === "answered" && this.#pendingCurrentTime === null);
  }

  /** What the reporter reads of the player, with a session or without one. */
  #viewerReadings() {
    return {
      getPositionSeconds: () => this.#reportedPosition(),
      getVisiblePicture: () => this.#visiblePictureNow(),
      // Which rung is playing, so the proxy does not have to infer it from
      // which segments are requested.
      getPlayingHeight: () => this.#playingHeight,
      getBufferLimitSeconds: () => this.#browserBufferLimitSeconds,
      getBufferedRanges: () => this.#hlsPlayer.getBufferedRanges(this.#videoElement),
      getRequestStreams: (now) =>
        this.#hlsPlayer.requestStreams(now, this.#seekPosition.restating ? "seek-restatement" : null)
    };
  }

  /**
   * Open the file in the viewer's store with its first seek, and begin to report where the viewer is. A file whose
   * store is still open, after a lost connection or an error, keeps it and its seek.
   *
   * @param {import("../../domain/proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey
   * @param {number} fileIndex
   */
  #openViewing(transport, sourceKey, fileIndex) {
    const positionSeconds = this.#resumePositionFor(fileIndex).position ?? 0;
    this.#reportedPlace.pin(positionSeconds);
    this.#viewing.openFile({ sourceKey, fileIndex, positionSeconds, paused: viewerHasStopped(this.#videoElement) });
    this.#session.reportViewer(transport, this.#viewerReadings());
  }

  /** The viewer has left the file: end its store, the wait of its seek and its reports. */
  #closeViewing() {
    this.#viewing.closeFile();
    stopNetReporter();
  }

  /**
   * @param {number} position
   * @param {string} input - Which input made the seek, for the `seek intent` line:
   *   `player-seek-request <element>` or `native-seeking-event`.
   */
  async #moveToPosition(position, input) {
    if (!Number.isFinite(position) || position < 0) return;
    const endSeekCommand = waitTrace.open("S1.seek-command", { process: "S1", targetSeconds: position });
    const commandScope = waitTrace.enabled && this.#frameAction ? waitTrace.actual.observationScope(this.#frameAction) : null;
    const observeCommand = (phase, fields) => {
      if (commandScope) waitTrace.actual.observeCaptured("frame-observation", phase, fields, commandScope);
    };
    observeCommand("seek-command", { targetSeconds: position, state: "started" });
    let outcome = "completed";
    try {
      if (this.#seekReportTimer !== null) {
        clearTimeout(this.#seekReportTimer.id);
        this.#seekIntentTraceEnd?.({ outcome: "superseded", targetSeconds: position });
        this.#seekIntentTraceEnd = null;
      }
      this.#seekReportTimer = null;
      waitTrace.run("S1.1.record-seek-target", () => {
        this.#pendingCurrentTime = this.#isProcessing && !this.#hlsPlayer.isActive() ? position : null;
        // The control assigns the element after its request; a native seek has moved it already.
        if (input.startsWith("player-seek-request")) this.#seekEventPosition = position;
      }, { process: "S1.1", targetSeconds: position });
      waitTrace.run("S1.2.write-seek-position-to-history", () =>
        this.#writeHistory("replace", { ...readUrlState(location.search), currentTime: position }),
      { process: "S1.2", targetSeconds: position });
      waitTrace.run("S1.3.reset-wait-state", () => this.#waitingModel.reset(),
        { process: "S1.3", targetSeconds: position });
      this.#logEvt(`seek intent → ${position.toFixed(1)}s (${input})`);
      let epoch = this.#playbackEpoch;
      const frameAction = this.#frameAction;
      if (frameAction?.kind === "seek" && !this.#frameComplete) {
        // A native prepared seek's report was scheduled as background work.
        // Its submission may follow the advancing playhead; it does not turn
        // into a frame prerequisite just because the debounce has expired.
        const background = input === "native-seeking-event" &&
          this.#frameReportState === "pending" && !this.#frameReportRequired;
        this.#frameReportState = "pending";
        this.#frameReportRequired = !background;
        this.#frameReportDueAt = null;
      }
      // Held from the seek itself: the frame arriving must not start the picture
      // before the forecast for this position has been read. A film from its web
      // seed has no forecast that could end a hold: the element decides.
      const hold = waitTrace.run("S1.4.acquire-seek-hold",
        () => this.#playbackLive && !this.#playsFromWebSeed() ? this.#holds.beginSeek() : null,
        { process: "S1.4", targetSeconds: position });
      if (waitTrace.enabled && hold === null) {
        this.#observeFrame("hold", { owner: "seek", state: "skipped",
          reason: this.#playbackLive ? "web-seed" : "playback-inactive" }, frameAction);
      }
      if (hold !== null) {
        this.#playAwaitsForecast = null;
        this.#frameGate = null;
        this.#refreshFrameEndpoint();
      } else if (this.#playbackLive) {
        this.#logEvt("no seek hold: the film plays from its web seed");
      }
      try {
        let reportedAt = Number.POSITIVE_INFINITY;
        await this.#seekPosition.move(position, {
          stopLoad: () => {
            waitTrace.run("S1.5.stop-hls-loading", () => this.#hlsPlayer.stopLoad(),
              { process: "S1.5", targetSeconds: position });
            observeCommand("loader-stop", { targetSeconds: position });
          },
          reportSeek: (target) => {
            const { id, ended } = waitTrace.run("B4.position-restatement", () => this.#writeSeek(target), { process: "B4" });
            const submission = this.#beginFrameReport(frameAction, epoch, target, id);
            return { id, ended: ended.then((end) => {
              if (end === "adopted") reportedAt = performance.now();
              if (this.#keptPlayer?.from === epoch) epoch = this.#keptPlayer.to;
              this.#settleFrameReport(submission, end === "adopted");
              return end;
            }) };
          },
          // In the step that writes the seek, so the proxy reads the demand of
          // the new place before any request of it.
          announced: () => {
            try {
              reportNow();
            } catch (error) {
              console.warn(`[torrent-tv][seek] report with the seek failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
          restated: () => {
            try {
              reportNow();
            } catch (error) {
              console.warn(`[torrent-tv][seek] report at the seek answer failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
          startLoad: (target) => {
            waitTrace.run("S1.6.restart-hls-at-target", () => this.#hlsPlayer.seekTo(target, this.#videoElement),
              { process: "S1.6", targetSeconds: target });
            this.#reportedPlace.loadingStarted();
            observeCommand("loader-restart", { targetSeconds: target });
          }
        });
        if (hold !== null) {
          if (epoch === this.#playbackEpoch && Number.isFinite(reportedAt)) {
            void waitTrace.run("S2.seek-readiness-gate", () => this.#holdSeekUntilReady(hold, epoch, reportedAt,
              frameAction?.id === this.#frameAction?.id && frameAction?.targetSeconds === this.#frameAction?.targetSeconds
                ? this.#frameAction : frameAction),
              { process: "S2", targetSeconds: position });
          }
          else this.#holds.releaseSeek(hold);
        }
      } catch (error) {
        outcome = "error";
        if (hold !== null) this.#holds.releaseSeek(hold);
        if (epoch !== this.#playbackEpoch) return;
        const description = error instanceof Error ? error.message : String(error);
        waitTrace.finish("seek-error", { targetSeconds: position, error: description });
        this.#logEvt(`seek failed: ${description}`);
        const canRetry = this.#armRetryOfOpenFile();
        this.#logEvt(`seek to ${position}s failed (retry ${canRetry ? "offered" : "impossible"}): ${description}`);
        this.#failWith(epoch, error, { canRetry });
      }
    } finally {
      observeCommand("seek-command", { targetSeconds: position, state: "ended", outcome });
      endSeekCommand?.({ outcome });
    }
  }
  /**
   * The position a resume asked for, held until playback actually begins so the
   * two can be compared. Null when this start is not a resume.
   *
   * @type {number | null}
   */
  #resumeAskedFor = null;
  /**
   * File index from a shared `&fileIndex=` link — which file of a multi-file
   * torrent to open — consumed when the source's file list is known. Null = none.
   * @type {number | null}
   */
  #pendingFileIndex = null;

  /** @param {CustomEvent} event */
  #onShow = (event) => {
    const payload = event instanceof CustomEvent ? event.detail : null;
    this.#logEvt(`loading content set cause=LOADING:SHOW`);
    // Content and pipeline state only — whether this view is on screen follows
    // from the application state (`#onAppStateChanged`). This event now means
    // "a build is starting", which is what the machine reads it as.
    // The loading view is back in front — playback is no longer live; drop any
    // mid-playback buffering notice so it cannot leak onto the next state.
    this.#playbackLive = false;
    this.#clearBuffering();
    // Cleared with it: otherwise the next stream's first stall compares against
    // the last stream's answer and is never reported to the machine.
    this.#bufferingSignalled = false;
    if (typeof payload?.status === "string") {
      this.setStatus(payload.status);
    }
  };

  /** @param {CustomEvent} event */
  #onSetStatus = (event) => {
    const payload = event instanceof CustomEvent ? event.detail : null;
    this.setStatus(typeof payload?.value === "string" ? payload.value : "");
  };

  /** @param {CustomEvent} event */
  #onProcessPlayback = (event) => {
    const payload = event instanceof CustomEvent ? event.detail : null;
    this.#sourceFlowCycles = 0;
    this.#startSourceFlow(() => this.#processPlayback(payload));
  };

  /** @param {CustomEvent} event */
  #onPlayerReady = (event) => {
    const payload = event instanceof CustomEvent ? event.detail : null;
    const videoElement = payload?.videoElement;
    if (videoElement instanceof HTMLVideoElement) {
      this.#videoElement = videoElement;
      this.#attachPlaybackDiagnostics(videoElement);
      this.#watchVisiblePicture(videoElement);
    }
  };

  /** @param {CustomEvent} event */
  #frameAction = null;
  #retryFrame = null;
  #frameObserver = null;
  #frameSequence = 0;
  #frameGate = null;
  #framePermission = null;
  #frameReportDueAt = null;
  #frameReportState = "not-scheduled";
  #frameReportRequired = false;
  #frameReportSubmission = null;
  #frameAttemptSuspended = false;
  #frameAudioSwitchPending = false;
  #frameEpoch = null;
  #frameEvidence = null;
  #framePlayingAt = null;
  #frameComplete = false;
  #frameRevisionStartedAt = null;
  #frameDiagnostic = null;
  #frameLoggedStatus = null;
  #frameFile = null;
  #frameTailSamples = [];
  #frameTailCandidate = null;
  #frameForecastRevision = 0;
  #frameForecastEvidence = null;

  #frameEvidenceForRead() {
    this.#frameForecastEvidence ??= new FrameForecastEvidence(() => this.#currentFrameScope(), () => this.#refreshFrameEndpoint(),
      (response, frame) => waitTrace.enabled ? waitTrace.actual.predictionContext(response, frame) : null);
    return this.#frameForecastEvidence;
  }

  #currentFrameScope() {
    if (!this.#frameAction || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch) return null;
    return { action: this.#frameAction, sourceKey: this.#activeSourceKey, fileIndex: this.#frameFile,
      playbackEpoch: this.#playbackEpoch, transport: this.#transport, connection: this.#proxy };
  }

  #observeFrame(phase, fields, action = this.#frameAction, at) {
    if (waitTrace.enabled && action) waitTrace.actual.observe("frame-observation", phase, fields, action, at);
  }

  #beginFrameAction(kind, startedAt, targetSeconds, fileIndex = this.#activeFileIndex, forceRevision = false, report = null, newGesture = false, actualKind = kind, awaitingSeek = false) {
    const previous = this.#frameAction;
    const revise = !newGesture && previous && !this.#frameComplete && previous.kind === kind && this.#frameFile === fileIndex;
    if (!forceRevision && revise && kind === "seek" && previous.targetSeconds === targetSeconds) return;
    if (revise) this.#observeFrame("disposition", { outcome: "superseded" }, previous);
    this.#cancelFrameAction(revise ? null : "superseded");
    const action = { id: revise ? previous.id : `frame-${++this.#frameSequence}`,
      revision: revise ? previous.revision + 1 : 0, kind,
      startedAt: revise ? previous.startedAt : startedAt, targetSeconds };
    this.#frameAction = action;
    waitTrace.actual.frame(action, kind === "seek" && newGesture ? null : waitTrace.current, actualKind, awaitingSeek);
    waitTrace.actual.source(this.#activeSourceKey);
    if (Number.isSafeInteger(fileIndex) && fileIndex >= 0) waitTrace.actual.bind({ file: fileIndex });
    this.#frameEpoch = this.#playbackEpoch;
    this.#frameAttemptSuspended = false;
    this.#frameRevisionStartedAt = performance.now();
    this.#frameEvidence = null;
    this.#frameFile = fileIndex;
    this.#frameComplete = false;
    this.#frameGate = null;
    this.#framePermission = null;
    this.#frameReportDueAt = report?.dueAt ?? null;
    this.#frameReportState = report?.state ?? "not-scheduled";
    this.#frameReportRequired = report?.required ?? false;
    this.#frameReportSubmission = report?.submission ?? null;
    this.#framePlayingAt = null;
    this.#frameTailCandidate = null;
    this.#frameDiagnostic = null;
    this.#frameForecastRevision = 0;
    this.#frameLoggedStatus = null;
    if (waitTrace.enabled) this.#frameTransportSource = this.#activeSourceKey;
    this.#observeCurrentFrameTransport();
    if (waitTrace.enabled) {
      const { videoRanges, audioRanges } = this.#frameRanges();
      const audioRequirement = this.#frameAudioRequirement();
      const position = targetSeconds ?? this.#videoElement?.currentTime;
      const videoCovered = Number.isFinite(position) && coversFrame(videoRanges, position);
      const audioCovered = audioRequirement === "required" && Number.isFinite(position) && coversFrame(audioRanges, position);
      const prepared = videoCovered && (audioRequirement === "absent" || audioCovered);
      this.#observeFrame("intent", { startedAt: action.startedAt, targetSeconds, prepared, audioRequirement,
        mediaTime: position, selectedAudioTrack: this.#selectedAudioTrackIndex, ranges: observationRanges(videoRanges),
        audioRanges: observationRanges(audioRanges), rangeCount: videoRanges?.length, audioRangeCount: audioRanges?.length,
        videoCovered, audioCovered: audioRequirement === "required" ? audioCovered : undefined });
    }
    this.#frameObserver = observeFirstAdvancingFrame({ action,
      audioDecodedBaseline: this.#videoElement?.webkitAudioDecodedByteCount ?? null,
      onObservation: waitTrace.enabled ? (phase, fields, at) => this.#observeFrame(phase, fields, action, at) : undefined,
      onComplete: result => this.#completeFrame(result) });
    this.#refreshFrameEndpoint();
  }

  #cancelFrameAction(outcome = "cancelled") {
    if (outcome && this.#frameAction && !this.#frameComplete) {
      this.#observeFrame("disposition", { outcome });
      waitTrace.actual.finish(outcome);
    }
    this.#frameObserver?.cancel();
    this.#frameObserver = null;
    this.#frameTailCandidate = null;
    if (this.#frameAction && !this.#frameComplete && !this.#frameAttemptSuspended) this.#publishFrameEndpoint("cancelled");
    this.#frameAction = null;
  }

  // Keep the original viewer action but revoke the callbacks and decoder evidence
  // immediately at an attempt boundary, before the next source can attach.
  #suspendFrameAttempt() {
    this.#frameTailSamples = [];
    this.#frameTailCandidate = null;
    if (!this.#frameAction || this.#frameComplete || this.#frameAttemptSuspended) return;
    this.#observeFrame("media-event", { state: "suspended", reason: "media-attempt-retired" });
    this.#frameObserver?.cancel();
    this.#frameObserver = null;
    this.#frameAttemptSuspended = true;
    this.#publishFrameEndpoint("cancelled");
  }

  #renewFrameAttempt() {
    const action = this.#frameAction;
    if (!action || this.#frameComplete) return;
    const report = { state: this.#frameReportState, required: this.#frameReportRequired,
      dueAt: this.#frameReportDueAt, submission: this.#frameReportSubmission };
    this.#beginFrameAction(action.kind, action.startedAt, action.targetSeconds, this.#frameFile, true, report);
  }

  #beginFrameReport(action, epoch, position, seekId) {
    if (!sameFrameScope(this.#frameAction, action) || this.#frameComplete ||
        this.#frameAttemptSuspended || epoch !== this.#playbackEpoch ||
        action.kind !== "seek" || !Number.isFinite(position)) return null;
    const submission = { action, position, seekId };
    this.#frameReportSubmission = submission;
    this.#observeFrame("report-dispatched", { targetSeconds: position, seekId,
      reportRequired: this.#frameReportRequired }, action);
    return submission;
  }

  #settleFrameReport(submission, accepted) {
    const current = this.#frameAction;
    // The reply follows the position actually sent, not the viewer action's
    // original target. Only that issued report can settle this obligation.
    // A media/track-only revision may keep the submission, and so does a
    // reconnect, over which the seek is the same; a different target discards it.
    if (!accepted || !submission || submission !== this.#frameReportSubmission || !current ||
        this.#frameComplete || this.#frameAttemptSuspended ||
        submission.action.id !== current.id || current.kind !== "seek" ||
        submission.seekId !== this.#viewing.present?.id ||
        submission.action.targetSeconds !== current.targetSeconds) return;
    this.#observeFrame("report-acknowledged", { seekId: submission.seekId, targetSeconds: submission.position }, current);
    this.#frameReportState = "settled";
    this.#frameReportDueAt = null;
    this.#frameReportSubmission = null;
    this.#refreshFrameEndpoint();
  }

  #frameAudioRequirement() {
    if (this.#audioInventoryPending) return "unknown";
    if (this.#audioRequired || this.#audioTracks.length > 0) return "required";
    return this.#audioInventoryKnown ? "absent" : "unknown";
  }

  #frameRanges() {
    const ranges = this.#hlsPlayer.getBufferedRanges(this.#videoElement);
    return { videoRanges: ranges?.video ?? (!this.#hlsPlayer.isActive() ? ranges?.media ?? null : null),
      audioRanges: this.#frameAudioSwitchPending ? null : ranges?.audio ?? null };
  }

  #publishFrameEndpoint(state, forecast = null, observed = null, report = null, at = performance.now(), prediction = null) {
    const action = this.#frameAction;
    const forecastRevision = ++this.#frameForecastRevision;
    if (prediction) waitTrace.actual.framePrediction({ action, forecastRevision, at, forecast, report, ...prediction });
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.FRAME_ENDPOINT, {
      detail: { action, at, state, forecast, observed, forecastRevision,
        ...(report ? { report } : {}) }
    }));
  }

  #presentationKey(requirement) {
    const rate = this.#videoElement?.playbackRate;
    if (!Number.isFinite(rate) || rate <= 0 || !this.#activeSourceKey || this.#frameAudioSwitchPending ||
        !Number.isSafeInteger(this.#frameFile) || this.#frameFile < 0) return null;
    return JSON.stringify([this.#activeSourceKey, this.#frameFile, this.#playbackEpoch,
      this.#frameAction?.kind, this.#selectedAudioTrackIndex, this.#hlsPlayer.currentAudioTrack?.(),
      this.#playingHeight, this.#videoIsReencoded, this.#videoElement?.videoWidth, this.#videoElement?.videoHeight,
      requirement, rate]);
  }

  #refreshFrameEndpoint(fromPlaying = false) {
    const action = this.#frameAction;
    if (!action || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch) return;
    const now = performance.now();
    const scope = { id: action.id, revision: action.revision };
    const done = { state: "done", scope, at: now };
    const absent = { state: "not-required", scope };
    const unknown = reason => ({ state: "unknown", scope, reason });
    const bounded = (earliestAt, latestAt, source) => ({ state: "forecast", scope,
      earliestAt, latestAt, evidence: { kind: "bounded", source } });
    const mediaTime = action.targetSeconds ?? this.#videoElement?.currentTime;
    const { videoRanges, audioRanges } = this.#frameRanges();
    const video = coversFrame(videoRanges, mediaTime) ? done : unknown("video-range-unavailable");
    const requirement = this.#frameAudioRequirement();
    const audio = requirement === "absent" ? absent : requirement === "required" && coversFrame(audioRanges, mediaTime)
      ? done : unknown(requirement === "unknown" ? "audio-inventory-unavailable" : "audio-range-unavailable");
    const prepared = video === done && (audio === done || audio === absent);
    const gate = this.#frameGate?.state === "done" ? this.#frameGate :
      this.#frameGate?.latestAt >= now ? this.#frameGate :
      action.kind === "seek" && !this.#holds.held && !this.#playAwaitsForecast && prepared ? absent :
        unknown(this.#frameGate?.reason ?? "readiness-observation-unavailable");
    const reportStatus = { state: this.#frameReportState, required: this.#frameReportRequired && this.#frameReportState !== "settled",
      remainingMs: this.#frameReportState === "settled" ? 0 :
        Number.isFinite(this.#frameReportDueAt) ? Math.max(0, this.#frameReportDueAt - now) : null };
    const report = !reportStatus.required || this.#frameGate ? absent :
      this.#frameReportDueAt !== null && this.#frameReportDueAt >= now
        ? bounded(this.#frameReportDueAt, this.#frameReportDueAt, "seek-report") : unknown("seek-report-unavailable");
    const permission = viewerHasStopped(this.#videoElement) ?
      { state: "external", scope, reason: "viewer-paused" } :
      this.#framePermission ?? unknown("play-permission-unavailable");
    const required = { video, audio, metadata: this.#videoElement?.readyState >= 1 ? done : unknown("metadata-unavailable"),
      gate, report, holds: this.#holds.heldBeyondSeek ? unknown("hold-release-unavailable") : done };
    const decoder = this.#videoElement?.webkitAudioDecodedByteCount;
    const completeDependencies = Object.values(required).every(fact => ["done", "not-required"].includes(fact.state)) &&
      permission.state === "done" && !this.#holds.held && !this.#videoElement?.paused &&
      !this.#videoElement?.seeking && (requirement === "absent" || Number.isFinite(decoder));
    const key = completeDependencies ? this.#presentationKey(requirement) : null;
    if (fromPlaying && key !== null && !this.#frameTailCandidate) {
      this.#frameTailSamples = this.#frameTailSamples.filter(sample => sample.completedAt >= now - SAMPLE_WINDOW_MS);
      this.#frameTailCandidate = { key, startedAt: this.#framePlayingAt, decoder,
        durationsMs: this.#frameTailSamples.filter(sample => sample.key === key).map(sample => sample.durationMs) };
    }
    const candidate = this.#frameTailCandidate;
    if (candidate && (key === null || key !== candidate.key ||
        (requirement === "required" && (!Number.isFinite(decoder) || decoder < candidate.decoder)))) {
      this.#frameTailCandidate = null;
    } else if (candidate && requirement === "required") candidate.decoder = decoder;

    const service = this.#frameTailCandidate;
    const presentation = service?.durationsMs.length > 0
      ? { state: "empirical", scope, startedAt: service.startedAt, durationsMs: service.durationsMs }
      : unknown(requirement === "required" && !Number.isFinite(decoder)
        ? "audio-decoder-evidence-unavailable" : "decode-presentation-service-unavailable");
    const forecast = forecastFirstAdvancingFrame({ action, now, required, permission, presentation });
    const proxyInput = this.#frameForecastEvidence?.latest();
    if (proxyInput) forecast.proxyInput = { ...proxyInput.evidence, age: proxyInput.age, capture: proxyInput.capture };
    const state = forecast.state === "external" ? "external" : "pending";
    // Comparing absolute completion marks (not a freshly computed relative
    // countdown) prevents ordinary browser time from renewing the deadline.
    const diagnostic = JSON.stringify({ state, forecast: { ...forecast,
      earliestAt: forecast.support ? forecast.support.startedAt + forecast.support.minimumMs : forecast.earliestAt,
      pointMs: forecast.pointAt ?? forecast.pointMs,
      proxyInput: proxyInput ? { phase: proxyInput.evidence.phase, state: proxyInput.evidence.state,
        reason: proxyInput.evidence.reason, capture: proxyInput.capture } : null,
      releaseEarliestAt: forecast.releaseEarliestAt === now ? "done" : forecast.releaseEarliestAt,
      releaseLatestAt: forecast.releaseLatestAt === now ? "done" : forecast.releaseLatestAt
    }, report: forecast.support && !reportStatus.required ? { ...reportStatus, remainingMs: null } : reportStatus });
    if (diagnostic === this.#frameDiagnostic) return;
    this.#frameDiagnostic = diagnostic;
    const loggedStatus = JSON.stringify({ state, reason: forecast.reason, pointAt: forecast.pointAt,
      support: forecast.support, proxyInput: forecast.proxyInput, reportState: reportStatus.state, required: reportStatus.required });
    if (loggedStatus !== this.#frameLoggedStatus) {
      this.#frameLoggedStatus = loggedStatus;
      const age = proxyInput?.age;
      this.#logEvt(`[frame-endpoint] action=${action.id} revision=${action.revision} state=${state} reason=${forecast.reason ?? "none"} report=${reportStatus.state} required=${reportStatus.required} remainingMs=${reportStatus.remainingMs ?? "unknown"}` +
        ` forecastRevision=${this.#frameForecastRevision + 1} deadline=${forecast.pointAt ?? "unknown"} support=${forecast.support?.samples ?? 0}` +
        ` phase=${proxyInput?.evidence.phase ?? "-"} ageMs=${age ? `${age.minimumAgeMs}-${age.maximumAgeMs}` : "unknown"}`);
    }
    this.#publishFrameEndpoint(state, forecast, null, reportStatus, now, waitTrace.enabled
      ? { required, permission, presentation, receipt: proxyInput?.receipt } : null);
  }

  #setFrameGate(action, result, at, released = false) {
    if (!sameFrameScope(this.#frameAction, action) || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch) return;
    if (!released && this.#frameGate?.state === "done") return;
    this.#observeCurrentFrameTransport();
    const scope = { id: action.id, revision: action.revision };
    this.#frameGate = released ? { state: "done", scope, at } :
      Number.isFinite(result?.earliestMs) && Number.isFinite(result?.latestMs) ?
        { state: "forecast", scope, earliestAt: at + result.earliestMs, latestAt: at + result.latestMs,
          evidence: { kind: "bounded", source: "readiness-observation" } } :
        { state: "unknown", scope, reason: result?.unknown ?? "readiness-observation-unavailable" };
    this.#refreshFrameEndpoint();
  }

  #onFrameSample = event => {
    const sample = event.detail;
    if (!sameFrameScope(this.#frameAction, sample?.scope) || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch || sample.at < this.#frameRevisionStartedAt) return;
    this.#refreshFrameEndpoint();
    if (this.#frameReportRequired && this.#frameReportState !== "settled") {
      this.#observeFrame("callback", { reason: "report-pending", mediaTime: sample.mediaTime,
        presentedFrames: sample.presentedFrames }, this.#frameAction, sample.at);
      return;
    }
    const evidence = { ...sample, ...this.#frameRanges(),
      held: this.#holds.held, audioRequirement: this.#frameAudioRequirement() };
    if (waitTrace.enabled) {
      evidence.selectedAudioTrack = this.#selectedAudioTrackIndex;
      evidence.holds = this.#holds.owners.map(owner => owner.replace(":", "-"));
    }
    const result = this.#frameObserver?.frame(evidence);
    if (result) {
      const canonical = result.frameAt === evidence.at ? evidence : this.#frameEvidence;
      if (canonical?.at === result.frameAt) {
        console.debug(`[first-frame-buffers] action=${result.action.id} revision=${result.action.revision} frameAt=${canonical.at} mediaTime=${canonical.mediaTime} audioDecodedBytes=${canonical.audioDecodedBytes} tracks=${JSON.stringify({ video: canonical.videoRanges, audio: canonical.audioRanges })}`);
      }
    }
    if (this.#frameEvidence?.presentedFrames !== evidence.presentedFrames) this.#frameEvidence = evidence;
  };

  #onFramePermission = event => {
    const { scope, state, at, reason } = event.detail ?? {};
    if (!sameFrameScope(this.#frameAction, scope) || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch) return;
    this.#observeFrame("permission", { state, reason }, this.#frameAction, at);
    this.#framePermission = state === "granted" ? { state: "done", scope, at } :
      { state: state === "external" ? "external" : "unknown", scope, reason: reason ?? "play-permission-unavailable" };
    this.#refreshFrameEndpoint();
  };

  #completeFrame(result) {
    if (!sameFrameScope(this.#frameAction, result.action) || this.#frameComplete || this.#frameAttemptSuspended || this.#frameEpoch !== this.#playbackEpoch) return;
    const { action, frameAt, confirmedAt, elapsedMs, mediaTime } = result;
    const candidate = this.#frameTailCandidate;
    if (candidate && candidate.key === this.#presentationKey(this.#frameAudioRequirement()) &&
        result.audioReady && frameAt >= candidate.startedAt && Number.isFinite(frameAt - candidate.startedAt)) {
      const durationMs = frameAt - candidate.startedAt;
      if (candidate.startedAt + durationMs === frameAt) {
        this.#frameTailSamples.push({ key: candidate.key, durationMs, completedAt: frameAt });
      }
    }
    this.#frameTailCandidate = null;
    this.#observeFrame("confirmed", { frameAt, confirmedAt, mediaTime, presentedFrames: result.presentedFrames }, action, confirmedAt);
    this.#frameComplete = true;
    waitTrace.actual.finish("success", frameAt);
    const playingAt = this.#framePlayingAt;
    const start = action.kind === "seek" ? action.startedAt : playingAt;
    if (Number.isFinite(start) && start <= frameAt) {
      waitTrace.span("C6.presentation", { process: "C6", startedAt: start, endedAt: frameAt,
        confirmedAt, action });
      if (action.kind === "seek" && Number.isFinite(playingAt) && playingAt <= frameAt) {
        waitTrace.span("C6.frame-presentation-tail", { process: "C6a", startedAt: playingAt,
          endedAt: frameAt, confirmedAt, action });
      }
    }
    waitTrace.event("C7.audio-ready", { process: "C7", phase: "event", at: frameAt, ...result });
    waitTrace.finish("advancing-with-decoded-audio", { firstAdvancingFrameAt: frameAt,
      firstAdvancingFrameElapsedMs: elapsedMs, at: frameAt, elapsed: elapsedMs, startedAt: action.startedAt, ...result });
    const stages = action.kind === "open" ? this.#coldStartStages : null;
    this.#coldStartStages = null;
    const stageFields = stages ? ` coldStartTotalMs=${stages.totalMs.toFixed(3)} transportMs=${stages.transportMs.toFixed(3)}` +
      ` planMs=${stages.planMs.toFixed(3)} prepareMs=${stages.prepareMs.toFixed(3)} prebufferMs=${stages.prebufferMs.toFixed(3)}` +
      ` presentationMs=${Math.max(0, elapsedMs - stages.totalMs).toFixed(3)}` : "";
    const seekId = this.#viewing.present?.id;
    const consumer = this.#session?.consumerId;
    if (consumer && seekId && this.#activeSourceKey && this.#activeFileIndex >= 0) {
      const waitId = `${this.#activeSourceKey}:${this.#activeFileIndex}:${seekId}`;
      console.debug(`[first-frame-observation] consumer=${consumer} seek=${seekId} waitId=${waitId} wait=${this.#frameSequence} audioReady=true elapsedMs=${elapsedMs.toFixed(3)}${stageFields}`);
    }
    this.#logEvt(`[frame-endpoint] action=${action.id} revision=${action.revision} frameAt=${frameAt} confirmedAt=${confirmedAt} elapsedMs=${elapsedMs} mediaTime=${mediaTime} audioReady=true`);
    this.#publishFrameEndpoint("observed", null, result);
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.FIRST_FRAME, { detail: result }));
  }

  /**
   * [evt] TEMPORARY: timestamped playback diagnostics (seek/stall/play) for
   * correlating the browser timeline with the proxy's segment/restart logs.
   *
   * @param {HTMLVideoElement} videoElement
   * @returns {void}
   */
  #attachPlaybackDiagnostics(videoElement) {
    if (this.#diagnosticsAttached) {
      return;
    }
    this.#diagnosticsAttached = true;
    const log = (name) => {
      // UTC HH:MM:SS.mmm — same timezone as the proxy logger, so browser and
      // proxy logs line up exactly when correlating them.
      const t = new Date().toISOString().slice(11, 23);
      console.debug(
        `[evt] ${t} ${name} currentTime=${videoElement.currentTime.toFixed(1)} ` +
          `bufferedAhead=${bufferedAheadSeconds(videoElement).toFixed(1)}s`
      );
    };
    for (const name of ["seeking", "seeked", "waiting", "playing", "pause", "ended", "stalled", "error"]) {
      videoElement.addEventListener(name, () => {
        log(name);
        const pauseCause = name === "pause" ? consumePauseCause(videoElement) : null;
        const nativeSeekAt = name === "seeking" && waitTrace.enabled ? performance.now() : null;
        if (!this.#frameComplete && name !== "playing" && name !== "seeking") {
          this.#observeFrame("media-event", { state: name, mediaTime: videoElement.currentTime });
        }
        if (name === "error") {
          this.#suspendFrameAttempt();
          this.#onMediaElementFailed(videoElement);
        }
        this.#onPlaybackSignalForBuffering(name, pauseCause);
        // Explicit controls own viewer intent; recovery preserves that decision.
        if (name === "playing") {
          noteElementRecovered(videoElement);
        }
        this.#reportSeekIntent(name, videoElement, nativeSeekAt);
        if (nativeSeekAt !== null && !this.#frameComplete) {
          this.#observeFrame("media-event", { state: name, mediaTime: videoElement.currentTime }, this.#frameAction, nativeSeekAt);
        }
        if (["seeking", "waiting", "pause", "stalled", "error", "ended"].includes(name)) this.#frameTailCandidate = null;
        if (name === "pause") {
          this.#frameObserver?.interrupt();
          if (pauseCause === PAUSE_CAUSE.VIEWER) this.#framePermission = { state: "external",
            scope: this.#frameAction, reason: "viewer-paused" };
        }
        if (name === "playing") {
          this.#framePlayingAt = performance.now();
          if (!this.#frameComplete) this.#observeFrame("playing", { mediaTime: videoElement.currentTime }, this.#frameAction, this.#framePlayingAt);
        }
        if (!this.#frameComplete && name === "pause" && pauseCause === PAUSE_CAUSE.VIEWER) {
          this.#observeFrame("permission", { state: "external", reason: "viewer-paused" });
        }
        if (name === "ended") this.#cancelFrameAction("no-frame");
        else this.#refreshFrameEndpoint(name === "playing");
        // Whether the picture is moving is a fact the proxy orders its work by:
        // a viewer who has stopped consumes nothing, so nothing in front of them
        // falls due and the work goes to whoever is watching. Sent the moment it
        // changes, like a seek — waiting up to ten seconds for the next periodic
        // report would leave the proxy working for somebody who is not watching.
        //
        // `waiting` is in this list because a picture starved of data has
        // stopped without being paused, and the proxy carries a viewer's
        // position forward by the clock between reports: unsaid, a frozen
        // player goes on "moving" for up to ten seconds of film it never
        // played.
        if (name === "pause" || name === "playing" || name === "ended" || name === "waiting") {
          reportNow();
        }
        // The moments where the position has definitely changed and settled.
        if (name === "seeked" || name === "pause" || name === "playing") {
          this.#reflectStateInUrl();
        }
      });
    }
    videoElement.addEventListener("emptied", () => this.#suspendFrameAttempt());
    for (const name of ["progress", "loadedmetadata", "loadeddata", "canplay", "timeupdate", "ratechange"]) {
      videoElement.addEventListener(name, () => {
        if (name === "loadedmetadata" && this.#frameAttemptSuspended && this.#frameEpoch === this.#playbackEpoch) this.#renewFrameAttempt();
        this.#refreshFrameEndpoint();
      });
    }
    document.addEventListener(APP_EVENTS.SIGNAL, (event) => {
      const signal = event.detail?.event;
      // The one owner of the fact that a play now starts from a position whose
      // seek hold ended on its frame: no forecast has cleared it. The mark
      // counts only while it names the current playback and playback is live.
      const playAwaitsForecast = this.#playbackLive && this.#playAwaitsForecast === this.#playbackEpoch;
      // The machine asks it when a play arrives in PAUSED.
      if (event.detail?.ask === APP_EVENTS.PLAY_AWAITS_FORECAST) {
        event.detail.answer = playAwaitsForecast;
        return;
      }
      // Such a play takes a seek hold in this same synchronous dispatch, so
      // the state is SWITCHING when the player reads acceptsPlaybackInput and
      // the player prevents the play of the element until a ready forecast.
      if (signal === APP_EVENT.PAUSED_BY_VIEWER) {
        if (!this.#frameComplete) this.#observeFrame("permission", { state: "external", reason: "viewer-paused" });
        this.#frameTailCandidate = null;
        this.#frameObserver?.interrupt();
        this.#refreshFrameEndpoint();
      }
      if (signal === APP_EVENT.RESUMED) {
        this.#framePermission = null;
        this.#refreshFrameEndpoint();
      }
      if (signal === APP_EVENT.RESUMED && playAwaitsForecast) {
        this.#frameGate = null;
        const seq = this.#holds.beginSeek();
        this.#playAwaitsForecast = null;
        this.#logEvt(`play after a paused seek: picture held until the forecast at ${videoElement.currentTime.toFixed(1)}s`);
        this.#reportPlayback();
        void this.#holdSeekUntilReady(seq, this.#playbackEpoch, performance.now());
        return;
      }
      if (signal === APP_EVENT.PAUSED_BY_VIEWER || signal === APP_EVENT.RESUMED) this.#reportPlayback();
    });
    // While playing, the position moves continuously and the address bar has to
    // follow it, or a bookmark taken mid-film reopens at the last discrete
    // event. `timeupdate` fires about four times a second, which is far too
    // often to write history — Safari begins throttling around a hundred calls
    // in thirty seconds — so it is written at most once every
    // URL_POSITION_INTERVAL_MS. At that rate it is six calls per thirty
    // seconds, an order of magnitude under any browser's limit, and cheap
    // enough on a phone.
    videoElement.addEventListener("timeupdate", () => {
      const now = Date.now();
      if (now - this.#urlPositionWrittenAt < URL_POSITION_INTERVAL_MS) {
        return;
      }
      this.#urlPositionWrittenAt = now;
      this.#reflectStateInUrl();
    });
    // Leaving, or being sent to the background, is the last chance to record
    // where the viewer got to. `pagehide` and `visibilitychange` are the pair
    // that fire reliably on iOS, where `beforeunload` is ignored.
    // Entering or leaving picture-in-picture is a change of who is watching:
    // the tab may be hidden while the viewer watches the picture floating over
    // something else. Said at once, like a pause, because a hidden tab has its
    // timers throttled and the periodic report may be a long way off.
    for (const name of ["enterpictureinpicture", "leavepictureinpicture"]) {
      videoElement.addEventListener(name, () => reportNow());
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.#reflectStateInUrl();
      }
      // WHETHER THIS PAGE IS ON SCREEN, said the moment it changes. A hidden tab
      // asks for nothing and looked exactly like a viewer holding a full
      // cushion; sent on the change, because once hidden the browser throttles
      // the timer that would otherwise carry it — measured 800 ms of event-loop
      // lag in the field, against a ten-second reporting interval.
      reportNow();
    });
    window.addEventListener("pagehide", () => this.#reflectStateInUrl());
    document.addEventListener(SESSION_EVENTS.GONE, () => { void this.#rebuildGoneSession(); });
    // Leaving for the picker has to reach the address bar too. Nothing else
    // does it: every other write is driven by an event of the <video> element,
    // and by this point there is no longer anything playing.
    // Leaving for the picker is the one moment the address is cleared: the
    // viewer said so. Every other path that finds no source — a failure, a
    // teardown — leaves the address alone, because it is what Retry and a
    // reload read the position from.
    document.addEventListener(APP_EVENTS.RESET_TO_PICKER, () => {
      if (location.search.length > 0) {
        this.#writeHistory("push", { magnet: "", fileIndex: -1, currentTime: 0 });
      }
    });
    window.addEventListener("popstate", () => { void this.#onHistoryNavigate(); });
    // Periodic bottleneck classification while playing. Distinguishes, from
    // client-visible symptoms, whether playback is limited by the client's own
    // decode (dropped frames while the buffer holds) or by something upstream
    // (buffer draining — proxy CPU / proxy download / delivery, split later by
    // the budget using the proxy's own speed/download signals). Logged as
    // [bottleneck]; the client logger forwards it to the server log for field
    // analysis.
    let prevAhead = bufferedAheadSeconds(videoElement);
    let prevDropped = 0;
    let prevTotal = 0;
    window.setInterval(() => {
      if (videoElement.paused || videoElement.ended || videoElement.readyState < 2) {
        return;
      }
      const t = new Date().toISOString().slice(11, 23);
      const ahead = bufferedAheadSeconds(videoElement);
      const aheadDelta = ahead - prevAhead;
      prevAhead = ahead;

      // Dropped-frame ratio over this window (decode can't keep up).
      let droppedRatio = 0;
      let windowFrames = 0;
      let windowDropped = 0;
      if (typeof videoElement.getVideoPlaybackQuality === "function") {
        const q = videoElement.getVideoPlaybackQuality();
        windowFrames = Math.max(0, q.totalVideoFrames - prevTotal);
        windowDropped = Math.max(0, q.droppedVideoFrames - prevDropped);
        prevTotal = q.totalVideoFrames;
        prevDropped = q.droppedVideoFrames;
        droppedRatio = windowFrames > 0 ? windowDropped / windowFrames : 0;
      }

      // Classify. Buffer draining toward empty = upstream-limited; heavy frame
      // drops with a held buffer = client decode-limited.
      const draining = aheadDelta < -1 && ahead < 8;
      const decodeStruggling = droppedRatio > 0.05 && windowFrames > 10;
      let bottleneck;
      if (decodeStruggling && draining) {
        bottleneck = "client-decode+upstream";
      } else if (decodeStruggling) {
        bottleneck = "client-decode";
      } else if (draining) {
        bottleneck = "upstream"; // proxy CPU / download / delivery — split by the budget
      } else {
        bottleneck = "ok";
      }
      console.debug(
        `[bottleneck] ${t} ${bottleneck} bufferedAhead=${ahead.toFixed(1)}s ` +
          `delta=${aheadDelta.toFixed(1)}s dropped=${windowDropped}/${windowFrames} ` +
          `(${(droppedRatio * 100).toFixed(1)}%)`
      );
    }, 10_000);
  }

  /**
   * Take a move of the element for a seek of the viewer, unless the page made it.
   *
   * Debounced on `seeking`: a scrub emits a continuous stream of `seeking`
   * events (one per pointer move — a single drag produced dozens, measured),
   * and only the position it settles on matters. `SEEK_REPORT_DEBOUNCE_MS`
   * after the last one, that position is sent.
   *
   * This is the sole source of seek intent. The proxy cannot infer it: one seek
   * leaves ~25 concurrent segment requests outstanding across a wide span, so
   * any rule over them picks noise (field 2026-08-02: nine encoder restarts in
   * a minute, ~70 s to complete one seek).
   *
   * @param {string} name - The <video> event name.
   * @param {HTMLVideoElement} videoElement
   * @returns {void}
   */
  #reportSeekIntent(name, videoElement, nativeSeekAt = null) {
    if (name === "seeked" || name === "playing") this.#seekEventPosition = null;
    if (name !== "seeking") {
      return;
    }
    // The control assignment generates this native event. Browsers may round
    // currentTime, so event ownership must not depend on numeric equality.
    if (this.#seekEventPosition !== null) {
      this.#frameObserver?.interrupt();
      this.#seekEventPosition = null;
      return;
    }
    // OUR OWN MOVE IS NOT SOMEBODY'S DECISION.
    //
    // hls.js moves `currentTime` when a fragment lands with a gap before it,
    // and a rebuild of the media source puts the element back where it was;
    // the element fires `seeking` exactly as it does for a person dragging the
    // time bar. Reported as a seek, that moves the priority map and through it
    // every encoder — for every viewer of that film, not only this one. Field
    // 2026-09-06: eight seek requests against one action by a person, the
    // other seven all following a jump over a hole this proxy had itself
    // created. A rebuild reported as a seek would also stop the load that is
    // putting the picture back.
    //
    // Asked now, while `currentTime` still names where the move goes: after
    // the debounce a rebuilt picture may already be playing on from there.
    // The position is still updated by the ordinary reports; what is withheld
    // is the claim that somebody chose to go there.
    const ownMove = this.#hlsPlayer?.wasOwnMove?.(videoElement.currentTime) ?? null;
    if (ownMove !== null) {
      this.#frameObserver?.interrupt();
      this.#logEvt(`${ownMove} (${videoElement.currentTime.toFixed(1)}s) — not reported as a seek`);
      return;
    }
    this.#beginSeekWaitTrace(nativeSeekAt ?? performance.now(), videoElement.currentTime, "native-seeking-event");
    if (this.#seekReportTimer !== null) {
      clearTimeout(this.#seekReportTimer.id);
    } else if (waitTrace.enabled) {
      this.#seekIntentTraceEnd = waitTrace.open("S0.seek-debounce", { process: "S0" });
    }
    const now = performance.now();
    const ranges = this.#frameRanges();
    const target = videoElement.currentTime;
    const targetHeld = coversFrame(ranges.videoRanges, target) &&
      (this.#frameAudioRequirement() === "absent" ||
        (this.#frameAudioRequirement() === "required" && coversFrame(ranges.audioRanges, target)));
    const { waitsFor, remainingMs, reportRemainingMs } = seekFramePrerequisites({
      targetHeld, holdTaken: this.#holds.held,
      reportDueAt: now + SEEK_REPORT_DEBOUNCE_MS, now });
    if (waitsFor !== this.#seekReportTimer?.frameWaitsFor) {
      this.#logEvt(`native seek frame waits for ${waitsFor}: remaining ${remainingMs === null ? "unknown" : `${Math.round(remainingMs)}ms`}` +
        `${reportRemainingMs === null ? "" : `, report in ${Math.round(reportRemainingMs)}ms`}`);
    }
    const reportAction = this.#frameAction;
    const reportScope = waitTrace.enabled && reportAction ? waitTrace.actual.observationScope(reportAction) : null;
    const dueAt = now + SEEK_REPORT_DEBOUNCE_MS;
    this.#observeFrame("report-scheduled", { dueAt, reportRequired: !targetHeld || this.#holds.held }, reportAction, now);
    if (targetHeld && !this.#holds.held) {
      this.#observeFrame("report-skipped", { reason: "target-buffered", reportRequired: false }, reportAction, now);
      this.#observeFrame("hold", { owner: "seek", state: "skipped", reason: "target-buffered" }, reportAction, now);
    }
    const id = window.setTimeout(() => {
      if (reportScope) waitTrace.actual.observeCaptured("frame-observation", "report-woken", { dueAt }, reportScope);
      this.#seekReportTimer = null;
      this.#frameReportDueAt = null;
      const position = videoElement.currentTime;
      this.#seekIntentTraceEnd?.({ outcome: Number.isFinite(position) ? "settled" : "invalid-position",
        targetSeconds: Number.isFinite(position) ? position : null });
      this.#seekIntentTraceEnd = null;
      if (!Number.isFinite(position)) {
        return;
      }
      // The control's explicit request already owns this position. Native
      // controls and media-session seeks still enter through this fallback.
      void this.#moveToPosition(position, "native-seeking-event");
    }, SEEK_REPORT_DEBOUNCE_MS);
    this.#seekReportTimer = { id, frameWaitsFor: waitsFor };
    this.#frameReportDueAt = now + SEEK_REPORT_DEBOUNCE_MS;
    this.#frameReportState = "pending";
    this.#frameReportRequired ||= !targetHeld || this.#holds.held;
    this.#refreshFrameEndpoint();
  }

  /**
   * Pass the player's own "this fragment is nowhere near my buffer" reading on
   * to the proxy, which is the only side that can say what it means.
   *
   * @param {{ sn: number, track?: string, fragStartSec: number, bufferEndSec: number, currentTimeSec: number }} report
   * @returns {void}
   */
  #reportFragmentFar(report) {
    void this.#session?.reportFragmentFar(report);
  }

  /**
   * Map a raw <video> event to the mid-playback buffering notice. A stall or a
   * seek (`waiting`/`stalled`/`seeking`) schedules the notice after a short
   * debounce; a resume or a stop (`playing`/`seeked`/`pause`/`ended`) clears
   * it. `seeking` is included so a seek into not-yet-downloaded data shows the
   * spinner even while paused (scrubbing on a paused player). A failure of the
   * element, and the pause it makes, clear nothing: the frame is still wanted.
   *
   * @param {string} name
   * @param {string | null} [pauseCause] - Who caused a `pause` (`PAUSE_CAUSE`).
   * @returns {void}
   */
  #onPlaybackSignalForBuffering(name, pauseCause = null) {
    if (name === "waiting" || name === "stalled" || name === "seeking") {
      this.#scheduleBufferingCheck();
      return;
    }
    // `seeked` = the seek genuinely completed (data arrived); `ended` is
    // terminal. `error` is not: a failed element is either being rebuilt or
    // handed to the restart, and whichever of the two runs decides what is
    // shown (`#onMediaElementFailed`).
    if (name === "seeked" || name === "ended") {
      this.#clearBuffering();
      return;
    }
    // The pause a failing element makes is not the picture becoming
    // available: the frame is still wanted and is not there.
    if (name === "pause" && pauseCause === PAUSE_CAUSE.ELEMENT) {
      return;
    }
    // A pause/resume toggled WHILE a seek is still pending must NOT hide the
    // spinner — the target data has not arrived yet (start seek → pause → play →
    // pause with the seek unfinished keeps it visible). Clear only when no seek
    // is in progress.
    if (name === "playing") {
      // Where a resume ASKED to start against where it actually started. The
      // two are not the same and the difference was invisible: reported
      // 2026-08-06 as "about five seconds earlier than where I stopped", of
      // which the address's two-second write interval and its rounding down
      // explain three, and nothing in the log accounted for the rest. Written
      // once per resume, on the edge, and only when a position was asked for.
      if (this.#resumeAskedFor !== null) {
        const startedAt = this.#videoElement instanceof HTMLVideoElement
          ? this.#videoElement.currentTime
          : 0;
        this.#logEvt(
          `resume asked for ${this.#resumeAskedFor.toFixed(2)}s, playback began at ` +
          `${startedAt.toFixed(2)}s (${(startedAt - this.#resumeAskedFor).toFixed(2)}s)`
        );
        this.#resumeAskedFor = null;
      }
      // From here on the player gates its own resumes; our prebuffer cushion
      // applies only to the first reveal. Cleared with the rest of the
      // per-attempt state in #beginPlaybackAttempt.
      this.#hasPlayedOnce = true;
    }
    if (name === "playing" || name === "pause") {
      const video = this.#videoElement;
      if (!(video instanceof HTMLVideoElement) || !video.seeking) {
        this.#clearBuffering();
      }
    }
  }

  /**
   * After a short debounce, show the buffering notice only if playback is still
   * genuinely starved — lacking enough buffered data to proceed. A paused player
   * is NOT excluded (a paused seek into not-yet-downloaded data must show the
   * spinner); an ended/errored one is. The debounce keeps a normal sub-second
   * wait or an instant in-buffer seek from flashing the notice.
   *
   * @returns {void}
   */
  /**
   * The three facts about the element the waiting rule is decided from, or null
   * when there is no element to read.
   *
   * @returns {{ positionSeconds: number, seeking: boolean, readyState: number } | null}
   */
  #sampleWaiting() {
    const video = this.#videoElement;
    if (!(video instanceof HTMLVideoElement)) {
      return null;
    }
    return {
      positionSeconds: video.currentTime,
      seeking: video.seeking === true,
      readyState: video.readyState
    };
  }

  #scheduleBufferingCheck() {
    if (!this.#playbackLive || this.#bufferingTimer !== null) {
      return;
    }
    // What the element looks like NOW, to be compared against what it looks
    // like after the debounce. A picture that has moved in between is running,
    // and a wait beside a running picture belongs to something else being
    // refilled — the audio track the viewer just changed. See
    // `shouldReportWaiting`, which holds the whole rule.
    const sampled = this.#sampleWaiting();
    if (sampled !== null) {
      this.#waitingSampledAt = sampled;
      if (this.#actualQualityPending && !sampled.seeking) this.#actualQualityPending.stoppedAt ??= performance.now();
    }
    this.#bufferingTimer = window.setTimeout(() => {
      this.#bufferingTimer = null;
      const video = this.#videoElement;
      if (!(video instanceof HTMLVideoElement) || video.ended || video.error) {
        return;
      }
      // Show when a seek is STILL in progress after the debounce — the target
      // data has not arrived. `video.seeking` (true from `seeking` until
      // `seeked`) is reliable across browsers INCLUDING iOS native HLS, where
      // `readyState` can stay optimistically high during a paused scrub, so the
      // readyState check alone missed the iPhone non-fullscreen paused-seek case.
      // Otherwise fall back to genuine buffer starvation (readyState below
      // HAVE_FUTURE_DATA).
      const now = this.#sampleWaiting();
      const before = this.#waitingSampledAt;
      this.#waitingSampledAt = null;
      if (now === null || before === null) {
        return;
      }
      if (shouldReportWaiting(before, now)) {
        if (this.#actualQualityPending?.stoppedAt != null && !now.seeking &&
            (!this.#frameAction || this.#frameComplete)) {
          const { stoppedAt } = this.#actualQualityPending;
          this.#actualQualityPending = null;
          waitTrace.actual.input("switch", stoppedAt, { distinct: true });
          this.#beginFrameAction("open", stoppedAt, video.currentTime,
            this.#activeFileIndex, false, null, true, "switch");
        }
        void this.#showBuffering();
      } else if (this.#actualQualityPending) {
        this.#actualQualityPending.stoppedAt = null;
      }
    }, 250);
  }

  /** @returns {string | null} What the wait for the answer to the present seek is for; null when it has one. */
  #seekWaitText() {
    if (this.#viewing.present?.state !== "waiting") return null;
    return this.#proxy?.isOpen ? Loading.MESSAGES.waitingForAnswer : Loading.MESSAGES.reconnecting;
  }

  /**
   * Show the spinner immediately, then add the live peer count below it so a
   * stalled viewer sees the torrent is still downloading (few peers) rather
   * than a frozen player.
   *
   * @returns {Promise<void>}
   */
  async #showBuffering() {
    const epoch = ++this.#bufferingEpoch;
    if (this.#stallStartedAt === null) {
      this.#stallStartedAt = Date.now();
    }
    this.#bufferingShown = true;
    this.#bufferingResumeAnchorByteStart = null; // fresh episode — re-pin on the first poll
    this.#anotherProxyMayServe = true;
    this.#dispatchBuffering(true);
    // Poll live stats while buffering. Two DISTINCT stages, shown one at a time:
    // while there is no active transcode session yet, show download progress
    // (peers/speed/bytes-left); once a transcode session exists for the file
    // (the download-phase byte target has effectively been met and encoding has
    // started), show ITS progress instead — a downloaded-bytes count is no
    // longer the meaningful number once ffmpeg is actively producing segments.
    // Stopped by #clearBuffering. Guarded by `epoch` (see #bufferingEpoch) so a
    // re-entrant #showBuffering() call's poll can never have its DOM write
    // clobbered by a slower, now-stale response from an earlier one.
    // A move is being made, or was made: the later ticks of the poll start none.
    let moving = false;
    let moved = false;
    let shownSeekWait = "";
    const poll = async () => {
      // Without the answer to the present seek there is no progress to ask for:
      // the notice says what the page waits for instead.
      const seekWait = this.#seekWaitText() ?? "";
      if (seekWait !== shownSeekWait) {
        shownSeekWait = seekWait;
        this.setStatus(seekWait);
      }
      if (seekWait !== "") return;
      // While a seek hold loop runs it is the one reader of the progress (it
      // applies the rule for answers asked before the seek was reported, and
      // it asks again when the forecast says); the poll reads nothing.
      // Nor does it while a read holds or waits for the turn: that read's answer
      // is the one this tick would ask for.
      if (moving || moved || this.#seekHoldLoops > 0 || this.#waitProgressRead.ended === false) {
        return;
      }
      let downloadStats = null;
      let transcodeProgress = null;
      try {
        ({ progress: transcodeProgress } = await this.#readProgressInTurn("poll"));
        downloadStats = await this.#fetchBufferingStats(this.#activeFileIndex, transcodeProgress?.playbackReadiness?.operations);
      } catch (error) {
        // Aborted when the session is torn down under the wait — a failure
        // that ends playback does exactly that — and then there is nothing
        // left to read. Any other failure is said once, on the edge, as the
        // pre-buffer wait does: this poll runs every 1.5 s.
        if (error?.name === "AbortError" || epoch !== this.#bufferingEpoch) {
          return;
        }
        // The proxy refuses the wait: the viewer moves to another one, at this
        // position, once however many reads are in flight.
        if (error?.outcome === "no-capacity" && this.#anotherProxyMayServe) {
          if (moving || moved) {
            return;
          }
          moving = true;
          let result;
          try {
            result = await this.#moveToAnotherProxy(error, { outsideTask: true });
          } finally {
            moving = false;
          }
          if (result === "moved") {
            moved = true;
            void this.#rebuildAtPosition("proxy has no place for this video", { afterMove: true });
            return;
          }
        }
        if (!this.#progressPollFailing) {
          this.#progressPollFailing = true;
          console.warn(
            `[torrent-tv] the transcode progress stopped being readable: ` +
            `${error instanceof Error ? error.message : String(error)}`
          );
        }
        return;
      }
      if (downloadStats) {
        this.#lastDownloadStats = downloadStats;
      }
      this.#noteEffectiveQuality(transcodeProgress);
      // Publish what the proxy said, exactly as it said it. Who needs a figure
      // out of this works it out for themselves — the overlay from its own
      // model, this component from its own. Handing round conclusions is how
      // one of them came to be told what to display.
      document.dispatchEvent(new CustomEvent(PROXY_EVENTS.MEASURED, {
        detail: { downloadStats, transcodeProgress }
      }));
    };
    this.#bufferingPoll = poll;
    await poll();
    if (this.#bufferingShown && epoch === this.#bufferingEpoch && this.#bufferingPollTimer === null) {
      this.#bufferingPollTimer = window.setInterval(() => { void this.#bufferingPoll?.(); }, 1500);
    }
  }







  /**
   * How long the bytes still missing will take, given that the swarm is still
   * speeding up.
   *
   * Dividing what is left by the speed RIGHT NOW is only right once the speed
   * has settled. A cold torrent does not start at its final rate — measured
   * 2026-08-04 on one session: 74 KB/s, then 1264, 2635, 3587, 3987 at two
   * second intervals — so an estimate taken during the climb divides by a
   * number the rest of the transfer will never see again. Every measured error
   * was in the same direction, and the largest of them at the moment the viewer
   * is most likely to be looking:
   *
   *   | when            | shown | real |
   *   |-----------------|-------|------|
   *   | 4.7 s to go     |  35 s | 4.7 s|
   *   | 2.5 s to go     | 8.5 s | 2.5 s|
   *   | 6.2 s to go     |  19 s | 6.2 s|
   *
   * So the climb is part of the estimate. With a rate `v` rising at `a` per
   * second, `R` bytes take the `t` that solves `R = v·t + a·t²/2`. On the three
   * cases above this gives 10.4 s, 4.8 s and 6.6 s — the last almost exact, the
   * others still high but no longer wrong by a factor of seven.
   *
   * When the rate has levelled off `a` is zero and this is exactly `R / v`
   * again, so a settled connection is unaffected.
   *
   * @param {number} remainingBytes
   * @param {number} speedNow - Bytes per second, as the proxy reports it.
   * @returns {number} Seconds.
   */

  /**
   * Let the estimate be revised upward again. Called when the thing being
   * waited for CHANGES — a seek, another file, a fresh attempt — because the
   * previous countdown was about something else.
   *
   * @returns {void}
   */






  /**
   * Cancel a pending buffering check + the stats poll, and hide the notice if
   * it is showing.
   *
   * @returns {void}
   */
  #clearBuffering() {
    this.#bufferingEpoch += 1; // invalidate any in-flight poll() from this or a prior episode
    if (this.#bufferingTimer !== null) {
      clearTimeout(this.#bufferingTimer);
      this.#bufferingTimer = null;
    }
    if (this.#bufferingPollTimer !== null) {
      clearInterval(this.#bufferingPollTimer);
      this.#bufferingPollTimer = null;
    }
    if (this.#bufferingShown) {
      this.#bufferingShown = false;
      this.#dispatchBuffering(false);
    }
    if (this.#stallStartedAt !== null) {
      const lastedMs = Date.now() - this.#stallStartedAt;
      this.#stallStartedAt = null;
      this.#stallTotalMs += lastedMs;
      this.#stallCount += 1;
      this.#logEvt(
        `picture stood still ${(lastedMs / 1000).toFixed(1)}s ` +
          `(${this.#stallCount} time(s), ${(this.#stallTotalMs / 1000).toFixed(1)}s total on this source)`
      );
    }
    this.#bufferingResumeAnchorByteStart = null;
  }

  /**
   * Hold the picture while a soundtrack the viewer chose is made ready.
   *
   * The whole of it is one signal. Everything a hold looks like — the picture
   * stopped, the waiting overlay on screen, the play control refusing input —
   * is an output of the state and belongs to the views that derive it; this
   * says only that the viewer asked for a change, which is the fact the machine
   * needs. The pause is issued by the player as one of OURS, so the viewer's
   * own last decision survives the wait and is what decides where it ends.
   *
   * The stall counter is deliberately untouched. It measures interruptions the
   * supply caused, which is what the cushion is judged by; a wait the viewer
   * asked for by changing language is not one of those, and counting it would
   * corrupt the only measurement that says whether playback is smooth.
   *
   * @param {number} pick - Which pick owns the hold, so a later one inherits it
   *   rather than the earlier one releasing what it no longer owns.
   * @returns {void}
   */
  #holdForAudio(pick) {
    const newWait = !this.#frameAction || this.#frameComplete || this.#audioHoldFrameId === this.#frameAction.id;
    if (newWait) {
      const stoppedAt = performance.now();
      waitTrace.actual.input("switch", stoppedAt, { distinct: true });
      this.#beginFrameAction("open", stoppedAt, this.#videoElement?.currentTime ?? 0,
        this.#activeFileIndex, false, null, true, "switch");
      this.#audioHoldFrameId = this.#frameAction?.id;
    } else {
      // The picture has not yet advanced for the action already on screen.
      // The track changes its revision rather than starting a second wait.
      this.#audioHoldFrameId = null;
    }
    this.#audioHoldPick = pick;
    this.#holds.take("audio");
    this.setStatus(Loading.MESSAGES.audioPreparing);
  }

  /**
   * Let the picture go again, however the change ended — applied, refused, or
   * abandoned because the viewer picked something else meanwhile.
   *
   * Two guards, and each answers a case that happens. A pick that is no longer
   * the latest releases nothing: the hold has passed to the pick that came
   * after it, and ending it here would start the picture in the middle of a
   * wait somebody is still in. And a hold that was never taken — a pick refused
   * before it began, or the viewer choosing the track already playing — is
   * released all the same when this pick is the latest, because that choice is
   * exactly how a viewer changes their mind back.
   *
   * @param {number} pick
   * @returns {void}
   */
  #releaseAudioHold(pick) {
    if (this.#audioPickSeq !== pick || this.#audioHoldPick === null) {
      return;
    }
    this.#audioHoldPick = null;
    this.#audioHoldFrameId = null;
    this.#holds.release("audio");
  }

  /**
   * HOLD THE PICTURE AFTER A SEEK UNTIL THE PROXY FORECASTS IT CAN PLAY ON.
   *
   * The first start waits for the proxy's continuity forecast
   * (`playbackReadiness`, `#waitForPrebuffer`); a seek did not: `seeked`
   * ended the wait and the element went on with the first segment that
   * arrived. Field r28 (torrent-tv/meta#178): back to 100 s, the picture moved
   * with 4.0 s buffered while the picture encoder made 4 s in about 4.5 s, and
   * stood 3.35 s at 116 s. The same forecast now decides here, for the
   * position the proxy was told of: a forecast asked for before the seek was
   * reported may describe the old position and is not read.
   *
   * The seek takes the hold at once, so the frame arriving does not start the
   * picture, and a later seek takes it over: an earlier seek's answer releases
   * nothing. An answer without a forecast holds it, as at start; a timestamp
   * gap fails playback, as at start (`readinessVerdict`).
   * The viewer's own pause is kept (`SWITCHING` decides where the hold ends).
   *
   * One release reads no forecast: the proxy gives none to a viewer who has
   * paused (it answers `viewer-not-waiting`), so the seek hold of a picture
   * the viewer stopped ends on its frame (`pausedSeekDone`), checked before
   * each progress read, after a read that keeps the wait or cannot be read,
   * and after each wait for media (torrent-tv/meta#247). The page then goes
   * to PAUSED and marks the playback (`#playAwaitsForecast`), the one owner of
   * that fact: the machine asks it when the viewer plays
   * (`APP_EVENTS.PLAY_AWAITS_FORECAST`) and goes to SWITCHING, and that play
   * takes a seek hold and waits for a `ready: true` forecast, as any seek
   * does.
   *
   * The hold is taken by `#moveToPosition` (`#holds.beginSeek()`), and not for a
   * film from its web seed (`#playsFromWebSeed`), which no proxy forecasts; this
   * releases it. A forecast that cannot be read is asked again rather than
   * read as none, and the seek's owner is let go however the wait ends, so a
   * hold never outlives the playback it was taken in. A proxy that refuses the
   * wait (`no-capacity`) moves the viewer to another one at this position
   * (`#moveToAnotherProxy`); with none to move to the hold asks again.
   *
   * While the answer does not name the embedded subtitle the viewer has chosen,
   * the hold goes on, as the start does (`subtitleStartHold`,
   * torrent-tv/meta#261). A ready answer refused only for that releases the hold
   * as soon as the viewer turns subtitles off or chooses a file. An answer
   * refused for subtitles, by the page or by the proxy, is asked for again as
   * soon as the choice is another than when it was asked for.
   *
   * @param {number} seq - The seek, from `#holds.beginSeek()`.
   * @param {number} epoch - The playback this seek belongs to.
   * @param {number} reportedAt - When the proxy had adopted the seek (`performance.now()`).
   * @returns {Promise<void>}
   */
  async #holdSeekUntilReady(seq, epoch, reportedAt, frameAction = this.#frameAction) {
    const current = () => epoch === this.#playbackEpoch && this.#holds.holdsSeek(seq);
    this.#subtitlePlayback.observeInheritedSelection?.(frameAction, this.#activeFileIndex);
    const observation = observeReadiness({ gate: "seek", log: line => this.#logEvt(line), trace: waitTrace, action: frameAction });
    // Said again after every step that changes when the next answer is read.
    const forecastObservation = () => {
      observation.subtitleReport(this.#subtitlePlayback.startSelection());
      const now = performance.now();
      this.#setFrameGate(frameAction, observation.forecast(now), now);
    };
    const frameShown = () => {
      const video = this.#videoElement;
      if (!current() || !pausedSeekDone(video)) return false;
      this.#logEvt(`seek hold released: viewer paused, frame shown at ${video.currentTime.toFixed(1)}s ` +
        `ahead=${bufferedAheadSeconds(video).toFixed(1)}s`);
      this.#playAwaitsForecast = epoch;
      observation.ended("frame-shown");
      this.#setFrameGate(frameAction, { unknown: "paused-target-awaits-forecast" }, performance.now());
      return true;
    };
    this.#anotherProxyMayServe = true;
    let loggedReason = "";
    // A ready answer that only the page refused, to be judged again without an
    // ask: the choice it was refused for is now off or a file.
    let heldAnswer = null;
    this.#seekHoldLoops += 1;
    try {
      forecastObservation();
      while (current()) {
        if (frameShown()) break;
        let progress = null;
        let requestedAt = -Infinity;
        let superseded = false;
        let unread = false;
        const judgedAgain = heldAnswer;
        heldAnswer = null;
        if (!judgedAgain) {
          observation.asking();
          if (this.#waitProgressRead.ended === false) forecastObservation();
        }
        try {
          ({ progress, requestedAt, superseded } = judgedAgain ?? await waitTrace.run("S2.1.read-proxy-readiness", () =>
            this.#readProgressInTurn("seek hold", current, sentAt => {
              observation.sent(sentAt, this.#subtitlePlayback.startSelection());
              forecastObservation();
            }), { process: "S2.1" }));
          if (superseded) break;
        } catch (error) {
          if (error?.name === "AbortError") break;
          // The proxy refuses the wait: the viewer moves to another one, at this
          // position, and the hold ends with the picture it held.
          if (error?.outcome === "no-capacity" && this.#anotherProxyMayServe && current()) {
            const result = await this.#moveToAnotherProxy(error, { outsideTask: true });
            if (result === "moved") {
              observation.ended("moved");
              void this.#rebuildAtPosition("proxy has no place for this video", { afterMove: true });
              break;
            }
          }
          unread = true;
          // Said on the edge, as the start's own wait does: this poll runs
          // every 1.5 s while the picture is held.
          if (!this.#progressPollFailing) {
            this.#progressPollFailing = true;
            console.warn(
              `[torrent-tv] the forecast after a seek could not be read; asking again: ` +
              `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
        if (!current()) break;
        if (unread) {
          // A frame shown while the read was in flight ends the hold now.
          if (frameShown()) break;
          observation.scheduled({ at: performance.now() + observation.askEveryMs, by: "read-retry" });
          forecastObservation();
          await waitTrace.run("S2.6.wait-before-readiness-retry",
            () => new Promise(resolve => setTimeout(resolve, observation.askEveryMs)), { process: "S2.6" });
          continue;
        }
        const answeredAt = judgedAgain?.answeredAt ?? performance.now();
        const answer = { progress, requestedAt, superseded, answeredAt };
        const readiness = progress?.playbackReadiness;
        const { verdict, reason } = waitTrace.run("S2.2.evaluate-readiness", () =>
          readinessVerdict({ readiness, requestedAt, reportedAt,
            subtitleHold: subtitleStartHold(this.#subtitlePlayback.startSelection(), readiness) }),
        { process: "S2.2" });
        const evaluatedReadiness = waitTrace.enabled
          ? waitTrace.actual.readinessEvaluation(progress, "seek", verdict, reason, performance.now())
          : undefined;
        if (verdict === "stale") continue;
        const heldByPage = readiness?.ready === true && reason === "subtitles-pending";
        if (waitTrace.enabled && heldByPage) this.#subtitlePlayback.observeVeto(frameAction, reason, evaluatedReadiness?.request);
        if (!judgedAgain) observation.answered({ at: answeredAt, progress, evaluatedAt: performance.now() });
        // A frame shown while the read was in flight ends the hold now, not
        // after the S2.6 wait; a forecast that releases or fails decides first.
        if (verdict === "wait" && frameShown()) break;
        // What the buffering poll does with each answer, done here from the
        // same answer: the poll reads nothing while this loop runs.
        this.#noteEffectiveQuality(progress);
        const ahead = waitTrace.run("S2.3.read-buffer", () => {
          const video = this.#videoElement;
          return video instanceof HTMLVideoElement ? bufferedAheadSeconds(video) : 0;
        }, { process: "S2.3" });
        if (verdict === "wait") {
          // The supply line follows each read that keeps the wait; an answer
          // that releases or fails reads none, so its release is not delayed.
          const stats = await this.#fetchBufferingStats(this.#activeFileIndex, readiness?.operations);
          if (!current()) break;
          if (stats) this.#lastDownloadStats = stats;
        }
        // Held by the page's own wait for the subtitle choice, the proxy's `ready: true` is not what the viewer waits
        // for: the overlay is given the wait, as the start gives it.
        if (heldByPage) {
          progress = { ...progress, playbackReadiness: { ...readiness, ready: false, delaySeconds: null, reason } };
        }
        const shownReadiness = progress?.playbackReadiness ?? null;
        waitTrace.run("S2.4.update-browser-readiness", () => this.#waitingModel.update({
          playbackReadiness: shownReadiness,
          bufferedAhead: ahead
        }), { process: "S2.4" });
        waitTrace.run("S2.5.publish-transcode-readings", () => this.#publishTranscodeMeasurements(progress),
          { process: "S2.5" });
        if (verdict === "release") {
          this.#playAwaitsForecast = null;
          this.#logEvt(`seek hold released: forecast ready ahead=${ahead.toFixed(1)}s ` +
            `reserve=${Number(readiness.reserveSeconds).toFixed(1)}s`);
          const releasedAt = performance.now();
        observation.released(releasedAt, evaluatedReadiness);
        this.#setFrameGate(frameAction, null, releasedAt, true);
          break;
        }
        if (verdict === "fail") {
          observation.ended("error");
          this.#logEvt("seek hold: media continuity unavailable");
          this.#failWith(epoch, new Error("Prepared media contains a timestamp gap; playback cannot start."));
          break;
        }
        if (reason !== loggedReason) {
          loggedReason = reason;
          this.#logEvt(`seek hold: waiting ahead=${ahead.toFixed(1)}s ` +
            `delay=${Number.isFinite(shownReadiness?.delaySeconds) ? `${shownReadiness.delaySeconds.toFixed(2)}s` : "unknown"} reason=${reason}`);
        }
        // Asked again when the forecast says it may be ready, or at the start's
        // own cadence for the same forecast (`#waitForPrebuffer`) — or at once
        // when the element says the position's media has arrived, which is what
        // the forecast was waiting for. Back to 30 s in r69 the media arrived at
        // 22.01 and the hold asked again only at 23.52 (torrent-tv/meta#178).
        // Refused for subtitles, the wait also ends, or does not begin, when
        // the page itself learns that it is over: the choice is now off or a
        // file, which releases a ready answer that only the page refused, or it
        // is another one than when this answer was asked for, so that the next
        // one can differ.
        const subtitleWaitEndedBy = () => {
          const choice = this.#subtitlePlayback.startSelection();
          if (heldByPage && choice.state === "none") return "no-track-chosen";
          return observation.choiceWrittenSinceAsk(choice) ? "subtitle-choice-written" : null;
        };
        const waitsForSubtitles = reason === "subtitles-pending";
        let endedBy = waitsForSubtitles ? subtitleWaitEndedBy() : null;
        if (endedBy === null) {
          const askAfterMs = nextSeekHoldAsk(readiness, observation.askEveryMs);
          const now = performance.now();
          const waitMs = Math.max(0, askAfterMs - (now - answeredAt));
          observation.scheduled({ at: now + waitMs, by: askAfterMs < observation.askEveryMs ? "stated-delay" : "cadence" });
          forecastObservation();
          endedBy = await waitTrace.run("S2.6.wait-for-media-or-readiness-poll",
            () => this.#untilMediaArrivesOr(waitMs, waitsForSubtitles ? subtitleWaitEndedBy : null), { process: "S2.6" });
        }
        if (frameShown()) break;
        if (endedBy === "no-track-chosen") {
          heldAnswer = answer;
        } else if (endedBy !== "timer" && current()) {
          observation.woken({ at: performance.now(), by: endedBy });
          forecastObservation();
        }
      }
      waitTrace.run("S2.7.release-seek-hold", () => this.#holds.releaseSeek(seq),
        { process: "S2.7", outcome: current() ? "released" : "cancelled" });
    } finally {
      // Ends a run nothing above has ended: a later seek, another playback or an aborted read.
      observation.ended("cancelled");
      this.#seekHoldLoops -= 1;
    }
  }

  /**
   * Resolve after `ms`, or as soon as the video element reports that media at
   * its position has arrived (`seeked`, `canplay`) or that the wait for
   * subtitles is over, whichever comes first.
   *
   * @param {number} ms
   * @param {(() => "no-track-chosen" | "subtitle-choice-written" | null) | null} subtitleWaitEndedBy - What
   *   ended the wait for subtitles, null while it goes on; null itself when nothing waits for them.
   * @returns {Promise<"media-arrived" | "no-track-chosen" | "subtitle-choice-written" | "timer">} What ended the wait.
   */
  #untilMediaArrivesOr(ms, subtitleWaitEndedBy) {
    const video = this.#videoElement;
    return new Promise(resolve => {
      const end = (endedBy) => {
        clearTimeout(timer);
        if (video instanceof HTMLVideoElement) {
          video.removeEventListener("seeked", arrived);
          video.removeEventListener("canplay", arrived);
        }
        if (subtitleWaitEndedBy) this.#subtitleWaits.delete(lookAgain);
        resolve(endedBy);
      };
      const arrived = () => end("media-arrived");
      const lookAgain = () => {
        const endedBy = subtitleWaitEndedBy();
        if (endedBy !== null) end(endedBy);
      };
      const timer = setTimeout(() => end("timer"), ms);
      if (video instanceof HTMLVideoElement) {
        video.addEventListener("seeked", arrived);
        video.addEventListener("canplay", arrived);
      }
      if (subtitleWaitEndedBy) this.#subtitleWaits.add(lookAgain);
    });
  }

  /**
   * Tell the state machine that a frame is wanted and is not there, or that it
   * is there again: the predicate STALLED is defined by. The notice of the wait
   * is drawn from the state and from the step (`waiting.js`).
   *
   * Only while a stream exists: before that the wait is the cold open, which is
   * OPENING and is already true. And only on a CHANGE.
   *
   * @param {boolean} active
   * @returns {void}
   */
  #dispatchBuffering(active) {
    if (!this.#playbackLive || active === this.#bufferingSignalled) {
      return;
    }
    this.#bufferingSignalled = active;
    // The viewer's own decision, not `!video.paused`: the element is also
    // paused when we stopped it or when it stopped itself after failing, and
    // read that way a picture rebuilt after a failure landed in PAUSED with
    // nobody to start it.
    signalApp(active ? APP_EVENT.FRAME_BLOCKED : APP_EVENT.FRAME_AVAILABLE, {
      viewerWantsPlayback: this.#viewerWantsPlayback()
    });
  }

  /**
   * Read the progress of the session on screen, after the read in flight has
   * ended: the buffering poll and a seek hold loop (or the loops of two seeks)
   * never have two progress requests in flight. `previous` never rejects, as
   * each read resolves it in a `finally`. A read ends by its answer, by the
   * rejection a lost connection gives every request outstanding on it
   * (`webrtc-proxy.js` `#fireConnectionLost`, `#rejectChannel`, `close`) or by
   * the session's abort; the page puts no time limit on a proxy that is
   * connected and does not answer.
   *
   * The read's right to be sent is checked at its turn, not only when it is
   * asked for: the wait for the turn can outlast the reason for the read. A read
   * that `stillWanted` no longer wants sends no request, hands the turn on and
   * answers `superseded`. The poll asks nothing of it and is never dropped.
   *
   * @param {string} reader - Who asks, for the log.
   * @param {() => boolean} [stillWanted] - Asked at the turn.
   * @param {(requestedAt: number) => void} [sent] - Told just before the
   *   request is sent.
   * @returns {Promise<{ progress: object | null, requestedAt: number, superseded?: boolean }>}
   *   `requestedAt` is taken when the request is sent, after the turn.
   */
  async #readProgressInTurn(reader, stillWanted = () => true, sent = () => {}) {
    const previous = this.#waitProgressRead;
    let ended;
    const askedAt = performance.now();
    const ahead = previous.ended === false ? previous : null;
    const read = new Promise(resolve => { ended = resolve; });
    this.#waitProgressRead = Object.assign(read, { reader, askedAt, ended: false });
    try {
      if (ahead !== null) {
        console.debug(`[progress] ${reader} read waits for the read in flight, asked ` +
          `${Math.round(askedAt - ahead.askedAt)} ms ago by ${ahead.reader}`);
      }
      await previous;
      const waitedMs = Math.round(performance.now() - askedAt);
      if (!stillWanted()) {
        console.debug(`[progress] ${reader} read dropped at its turn after ${waitedMs} ms: its seek is no longer held`);
        return { progress: null, requestedAt: -Infinity, superseded: true };
      }
      if (ahead !== null) {
        console.debug(`[progress] ${reader} read got its turn after ${waitedMs} ms`);
      }
      const requestedAt = performance.now();
      sent(requestedAt);
      return { progress: await this.#session.fetchActiveTranscodeProgress(), requestedAt };
    } finally {
      read.ended = true;
      ended();
    }
  }

  /**
   * Live stats for the file the caller names (peers + download speed). Reuses the cached
   * sourceKey (no re-registration), so it is a single cheap stats fetch.
   * Returns null on any failure — the pill then stays with just the spinner.
   *
   * Pins the resume window to a fixed byte offset for the duration of one
   * buffering episode: sends back `#bufferingResumeAnchorByteStart` once it has
   * been captured from an earlier poll of the SAME episode, so the proxy
   * computes "bytes needed" against a fixed target instead of the live read
   * position (see the field's doc comment).
   *
   * @param {number} fileIndex - The file to read the stats of; anything but a
   *   non-negative integer answers null with no request.
   * @param {object[]} [operations]
   * @returns {Promise<{ numPeers: number, downloadSpeed: number } | null>}
   */
  async #fetchBufferingStats(fileIndex, operations = []) {
    try {
      if (!this.#transport || !Number.isInteger(fileIndex) || fileIndex < 0) {
        return null;
      }
      const sourceKey = await this.#session.registerSourceOnProxy(this.#transport);
      const anchorParam = this.#bufferingResumeAnchorByteStart !== null
        // Pinned no longer. The anchor freezes the point the window is measured
        // ahead of, which is right for a stable progress denominator and wrong
        // for "how much is still needed before the picture can move": within
        // seconds it describes a stretch already passed. Field 2026-08-09 —
        // "16.0 MB left" stood unchanged across three phases at 4.2 MB/s, a
        // rate that would clear 16 MB in four seconds. Measured against the
        // live read position it answers the question actually being asked.
        ? ""
        : "";
      const requiredFileIndexes = sourceFileIndexesForOperations(operations);
      const fileIndexes = new Set([fileIndex, ...(requiredFileIndexes ?? [])]);
      const entries = await Promise.all([...fileIndexes].map(async fileIndex => {
        // These are source-only reads, not the viewer's owned statistics.
        const response = await this.#transport.fetch(
          `/api/sources/${encodeURIComponent(sourceKey)}/stats?fileIndex=${fileIndex}${anchorParam}`,
          { cache: "no-store", actualTraceScope: null }
        );
        return response.ok ? { fileIndex, stats: await response.json() } : { fileIndex, stats: null };
      }));
      const stats = entries.find(entry => entry.fileIndex === fileIndex)?.stats;
      if (!stats) return null;
      // Capture the anchor ONCE per episode (first successful poll) — later
      // polls keep sending that same value above, so we must not overwrite it
      // with a newer live position on every response.
      if (this.#bufferingResumeAnchorByteStart === null && typeof stats?.resumeAnchorByteStart === "number") {
        this.#bufferingResumeAnchorByteStart = stats.resumeAnchorByteStart;
      }
      // Readable again: a later failure is a new condition and is worth one
      // more line.
      this.#statsUnreadable = false;
      const completeDemand = requiredFileIndexes !== null && entries.every(({ stats: fileStats }) =>
        Number.isFinite(fileStats?.resumeNeededBytes) && Number.isFinite(fileStats?.resumeDownloadedBytes));
      return {
        ...(Number.isFinite(stats.numPeers) ? { numPeers: stats.numPeers } : {}),
        ...(Number.isFinite(stats.downloadSpeed) ? { downloadSpeed: stats.downloadSpeed } : {}),
        resumeNeededBytes: completeDemand
          ? entries.reduce((sum, { stats: fileStats }) => sum + fileStats.resumeNeededBytes, 0)
          : null,
        resumeDownloadedBytes: completeDemand
          ? entries.reduce((sum, { stats: fileStats }) => sum + fileStats.resumeDownloadedBytes, 0)
          : null
      };
    } catch (error) {
      // The peer count and the download speed are what the waiting interface
      // shows while nothing else is known. Losing them leaves the viewer
      // watching a spinner with no figures at all, and the reason was never
      // recorded — so it is now, once per run of the condition rather than on
      // every poll.
      if (!this.#statsUnreadable) {
        this.#statsUnreadable = true;
        console.warn(
          `[torrent-tv] the source's stats cannot be read: ` +
          `${error instanceof Error ? error.message : String(error)}`
        );
      }
      return null;
    }
  }

  /**
   * The waiting view is on screen exactly while a wanted frame is missing —
   * a cold open or a stall — and off screen otherwise. Derived from the state;
   * see `domain/app-state.js`.
   *
   * @param {string} state
   * @param {boolean} belongsOnScreen
   */
  applyAppState(state, belongsOnScreen) {
    super.applyAppState(state, belongsOnScreen);
    if (state === APP_STATE.ADVANCING && !this.#playbackLive) {
      this.#logEvt("playback is live");
      // Playback is live now — buffer-empty events mean data starvation, not
      // the pre-buffer fill, so the mid-playback buffering notice applies.
      this.#playbackLive = true;
      if (this.#frameAction?.kind === "open" && !this.#frameGate) {
        this.#setFrameGate(this.#frameAction, null, performance.now(), true);
      }
      this.#applyPendingResume();
    }
    // Nothing used to end this: the polls are stopped by whoever started them,
    // and a failure leaves by another door. Field 2026-09-03, after the app had
    // already declared the session unrecoverable and released it, this component
    // went on polling a dead session every 1.5 s and feeding the readings to a
    // model that had just been reset — which started a FRESH countdown from 28 s
    // down to zero over a session that no longer existed, and would have gone on
    // for as long as the page stayed open. The state says the wait is over; that
    // is the one place the answer belongs.
    //
    // PAUSED is not the end of a wait — the viewer stopped the picture, the
    // pipeline did not — which is the same exception the overlay makes.
    if (!isWaiting(state) && state !== APP_STATE.PAUSED) {
      this.#clearBuffering();
      this.#waitingModel.reset();
    }
  }

  /**
   * Seek to the shared-link resume position once, when the player is revealed.
   * Waits for the media to become seekable (duration known — the synthetic VOD
   * playlist provides it) if it is not ready yet. One-shot.
   *
   * @returns {void}
   */
  #applyPendingResume() {
    if (this.#isProcessing || this.#openingFileIndex !== null) return;
    const currentTime = this.#pendingCurrentTime;
    if (currentTime == null || !(this.#videoElement instanceof HTMLVideoElement)) {
      return;
    }
    this.#pendingCurrentTime = null;
    const video = this.#videoElement;
    const epoch = this.#playbackEpoch;
    const seek = () => {
      if (epoch !== this.#playbackEpoch) return;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        try {
          if (video.readyState > 0) this.#seekEventPosition = currentTime;
          video.currentTime = Math.min(currentTime, video.duration - 1);
          this.#logEvt(`resume seek to ${currentTime}s`);
        } catch (error) {
          // The viewer asked to continue where they stopped, and this is the
          // line that puts them there. Refused, playback starts from the
          // beginning instead — which is exactly the complaint that made this
          // path exist — so the refusal is named rather than swallowed.
          console.warn(
            `[torrent-tv] could not resume at ${currentTime}s: ` +
            `${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
    };
    if (Number.isFinite(video.duration) && video.duration > 0) {
      seek();
    } else {
      video.addEventListener("loadedmetadata", seek, { once: true });
    }
  }

  /** @param {CustomEvent} event */
  #onSelectMediaFile = (event) => {
    const payload = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = Number(payload?.fileIndex);
    if (!Number.isInteger(fileIndex)) {
      return;
    }
    if (!this.#session.current) {
      return;
    }
    // Another file is asked for: a Retry pressed from here on has nothing to open.
    this.#resumeState = null;
    this.#retryFrame = null;
    this.#cancelFrameAction("superseded");
    this.#pendingChoiceStartedAt = performance.now();
    waitTrace.actual.input("playlist", this.#pendingChoiceStartedAt);
    document.dispatchEvent(
      new CustomEvent(LOADING_EVENTS.SHOW, {
        detail: {
          status: Loading.MESSAGES.switchingToSelectedFile
        }
      })
    );
    this.#runPlaybackTask(() => {
      this.#pendingCurrentTime = 0;
      this.#selectedAudioTrackIndex = 0;
      this.#playingHeight = 0;
      return this.#switchToVideoFile(fileIndex);
    });
  };

  /** @param {CustomEvent} event */
  #onProcessMagnet = (event) => {
    const magnetUri = event instanceof CustomEvent ? event.detail?.magnetUri : "";
    const currentTime = event instanceof CustomEvent ? (event.detail?.currentTime ?? null) : null;
    const fileIndex = event instanceof CustomEvent ? (event.detail?.fileIndex ?? null) : null;
    const startedAt = event instanceof CustomEvent && Number.isFinite(event.detail?.startedAt)
      ? event.detail.startedAt : performance.now();
    waitTrace.actual.input("open", startedAt);
    this.#sourceFlowCycles = 0;
    this.#startSourceFlow(() => this.#processMagnetPlayback(magnetUri, currentTime, fileIndex, startedAt));
  };

  /**
   * Start the flow that reads a torrent source, and keep it so a loss before a
   * file is chosen can run it again over a new connection.
   *
   * @param {() => Promise<void>} flow
   * @param {(() => void)} [onOpeningRestart] - Observation at the accepted task entry.
   * @returns {Promise<void>}
   */
  #startSourceFlow(flow, onOpeningRestart) {
    this.#sourceFlow = flow;
    return this.#runPlaybackTask(() => {
      onOpeningRestart?.();
      return this.#runSourceFlow(flow);
    });
  }

  /**
   * Run a source flow marked as running, so `#sourceFlowHasNoFile` can tell a
   * loss in it from a loss in another flow.
   *
   * @param {() => Promise<void>} flow
   * @returns {Promise<void>}
   */
  async #runSourceFlow(flow) {
    this.#sourceFlowRunning = true;
    try {
      await flow();
      this.#sourceFlowCycles = 0;
    } finally {
      this.#sourceFlowRunning = false;
    }
  }

  /**
   * A source flow is reading the torrent and has chosen no file yet.
   *
   * @returns {boolean}
   */
  #sourceFlowHasNoFile() {
    return this.#sourceFlowRunning && this.#openingFileIndex === null;
  }

  /**
   * Replace the playback task that runs with this one, as a new attempt.
   *
   * @param {() => Promise<void>} run
   * @param {{ preservePlayer?: boolean, keepRefusedProxies?: boolean, keepSeek?: boolean }} [options] - `preservePlayer`
   *   leaves the player and its buffer on screen; the other two are those of `#beginPlaybackAttempt`.
   * @returns {Promise<void>}
   */
  #runPlaybackTask(run, { preservePlayer = false, keepRefusedProxies = false, keepSeek = false } = {}) {
    const traceId = waitTrace.current?.wait;
    let epoch = this.#playbackEpoch;
    return this.#playbackTasks.replace(async () => {
      epoch = this.#beginPlaybackAttempt({ keepRefusedProxies, keepSeek });
      this.#cancelRequested = false;
      await run();
    }, () => {
      if (traceId && waitTrace.current?.wait === traceId) waitTrace.event("preparation-reset");
      this.#cancelRequested = true;
      this.#retireOpeningWaits();
      this.#suspendFrameAttempt();
      this.#playbackEpoch += 1;
      this.#qualityPreparation?.abort();
      this.#audioPreparation?.abort();
      this.#session.abortPendingRequests();
      if (!preservePlayer) {
        this.#hlsPlayer.clear();
        this.#subtitlePlayback.clear();
      }
    }).catch((error) => {
      const traced = traceId && waitTrace.current?.wait === traceId;
      if (this.#isAbortError(error)) {
        // The viewer was told the output cannot be made (`#onPlayerUnrecoverable`):
        // the wait ends on the proxy's answer, not on a cancel.
        if (error.outcome === "output-failed" && traced) waitTrace.finish("output-failed");
        return;
      }
      if (traced) waitTrace.finish("error", { error: String(error?.message ?? error) });
      const message = error instanceof Error ? error.message : String(error);
      console.error("[torrent-tv] playback failed:", message, error);
      if (epoch === this.#playbackEpoch) {
        if (error instanceof SeekRefusedError) this.#armRetryOfOpenFile();
        else if (error?.code === "SERVER_FULL" || (error?.code === "NO_PROXY_AVAILABLE" && error.canRetry)) this.#armRetryOfConnection();
      }
      this.#failWith(epoch, error);
    });
  }

  #onErrorShow = () => {
    // For a multi-file torrent keep the parsed source so the error screen's
    // "Back to episodes" → pick another episode re-enters the loading flow;
    // otherwise `session.current` is null and #onSelectMediaFile bails out,
    // leaving an empty player.
    this.#stopPlayback({ keepSource: this.#videoFileCount() > 1 });
  };

  #onPageHide = () => {
    this.#closeViewing();
    this.#stopPlayback({ preferBeacon: true, reason: "pagehide" });
  };

  #onBeforeUnload = () => {
    this.#closeViewing();
    this.#stopPlayback({ preferBeacon: true, reason: "beforeunload" });
  };

  /**
   * The last thing said to the machine about whether a frame is missing, so
   * that it is not said again.
   *
   * @type {boolean}
   */
  #bufferingSignalled = false;

  /**
   * The one place the figures are worked out. The overlay has its own for what
   * it shows; this one answers the pipeline's own question — whether there is
   * enough buffered to let the picture start. Same class, so the two can never
   * disagree about what "enough" means.
   *
   * @type {WaitingModel}
   */
  #waitingModel = new WaitingModel();

  /**
   * The buffer reading published by the component that owns the element.
   *
   * One reading, so the gate and the overlay cannot answer the same question
   * differently. Measuring it here as well is what let the overlay say the
   * cushion was met while the gate went on waiting.
   *
   * @type {number | null}
   */
  #lastBufferedAhead = null;

  /** @type {number | null} */
  #browserBufferLimitSeconds = null;

  /**
   * Everything the waiting overlay is allowed to say something about, in one
   * object. Two writers used to share that line — the pipeline's stage string
   * and the buffering formatter — so the same wait read one way while opening
   * and another once it stalled, and there was no single place to look to find
   * out why. Measurements accumulate here; the words are made from them in one
   * function, `formatWaitingText`.
   *
   * @type {import("../../domain/waiting-text.js").WaitingMeasurements}
   */
  #waiting = {};

  /**
   * Which tracks the proxy is re-encoding for this session. Copied tracks cost
   * nothing and have no encoder to describe, so a session that copies both
   * contributes no encoder line at all.
   *
   * @type {{ video: boolean, audio: boolean }}
   */
  #encodingTracks = { video: false, audio: false };

  /**
   * The stages of the wait in progress. Every step the viewer is shown opens
   * one, so closing it logs how long that step took and how far that was from
   * what was predicted — for the connect, which used to be a single opaque
   * label over a health poll, an ICE exchange and a liveness check, and for a
   * seek, which used to show a number of seconds with no name at all.
   *
   * @type {StageTimeline}
   */
  #stages = new StageTimeline({ log: (message) => this.#logEvt(message) });

  /**
   * Whether the viewer wants the picture to move — read from the element, which
   * owns the fact. Sent with a stream that has just become usable so a rebuild
   * finishing under a pause does not start playing at someone who stopped it.
   *
   * @returns {boolean}
   */
  #viewerWantsPlayback() {
    return !viewerHasStopped(this.#videoElement);
  }

  #onAppReset = () => {
    // The file and any output session are over, but keeping the already-open
    // proxy connection saves the next selection another ICE exchange.
    this.#stopPlayback({ keepTransport: true });
    // The machine hears this event after this component. It is told now, or a reader would find a playing state without its file.
    signalApp(APP_EVENT.CLOSED);
    this.#resetSourceState();
    this.setStatus("");
    this.#directPlaybackUnsupportedCache.clear();
  };

  /** Forget source preferences and publish empty source facts to their owners. */
  #retireOpeningWaits() {
    this.#openingPlaylistChoice?.end("cancelled");
    this.#openingPlaylistChoice = undefined;
    this.#finishOpeningFilesRetry(this.#openingFilesRetry, "cancelled", "stale-result");
    this.#openingHolderMove?.end("cancelled");
    this.#openingHolderMove = undefined;
    this.#openingHolderPending = undefined;
    this.#openingPoolMove?.end("cancelled");
    this.#openingPoolMove = undefined;
    this.#openingPlanWait?.operation.end("cancelled", "stale-result");
    this.#openingPlanWait = undefined;
  }

  #finishOpeningFilesRetry(operation, outcome, reason) {
    // A woken retry is still the actual pending operation until its request
    // settles, or the playback owning it is retired. A late old continuation
    // must not finish the newer retry, or emit a second terminal record.
    if (!operation || this.#openingFilesRetry !== operation) return;
    this.#openingFilesRetry = undefined;
    operation.retry(outcome === "cancelled" ? "discard" : "end", reason, { outcome });
    operation.end(outcome, outcome === "failed" || outcome === "cancelled" ? reason : undefined);
  }

  #clearOpeningPrerequisite(row) {
    const operation = this.#openingPrerequisites?.get(row);
    operation?.end("superseded", "stale-result");
    this.#openingPrerequisites?.delete(row);
  }

  #retireOpeningPrerequisites() {
    if (!this.#openingPrerequisites) return;
    for (const row of this.#openingPrerequisites.keys()) this.#clearOpeningPrerequisite(row);
  }

  /** @returns {number} Index of the file currently playing (-1 = none). */
  get #activeFileIndex() {
    return this.#facts.get("activeFile");
  }

  /** What is known of the release. */
  get #mediaInfo() {
    return this.#facts.get("mediaInfo");
  }

  /** @param {{ all: object[], video?: object[], audio?: object[], subtitles?: object[] }} files */
  #writeFiles({ all, video = [], audio = [], subtitles = [] }) {
    this.#writeFacts({ files: { all, video, audio, subtitles } });
  }

  /** @param {number} fileIndex - The file that is being opened. */
  #writeChosenFile(fileIndex) {
    this.#writeFacts({ chosenFile: fileIndex });
  }

  /** @param {number} fileIndex - The file that plays. */
  #writeActiveFile(fileIndex) {
    this.#writeFacts({ activeFile: Number.isInteger(fileIndex) ? fileIndex : null });
  }

  /** The source is closed or replaced: nobody reads one of its facts beside another that is gone. */
  #endSourceFacts() {
    this.#writeFacts({ files: null, activeFile: null, chosenFile: null });
  }

  /** @param {number} fileIndex */
  #fileAt(fileIndex) {
    return this.#facts.get("files").all.find((file) => file.index === fileIndex) ?? null;
  }

  #resetSourceState() {
    this.#retireOpeningWaits();
    this.#retireOpeningPrerequisites();
    this.#openingSource?.owner.retire();
    this.#openingSource = this.#openingContents = this.#openingHolder = this.#openingHolderPending = this.#openingCapacity = undefined;
    this.#retryFrame = null;
    this.#pendingChoiceStartedAt = null;
    this.#closeViewing();
    this.#cancelFrameAction();
    this.#frameAudioSwitchPending = false;
    this.#actualQualityPending = null;
    this.#audioInventoryKnown = false;
    this.#audioInventoryPending = false;
    this.#audioMetadataRefreshSeq += 1;
    this.#endSourceFacts();
    this.#activeSourceKey = "";
    waitTrace.actual.source(null);
    this.#resumeState = null;
    this.#selectedAudioTrackIndex = 0;
    this.#rememberedAudio = null;
    this.#playingHeight = 0;
    this.#sourceVideoWidth = 0;
    this.#sourceVideoHeight = 0;
    this.#audioTracks = [];
    this.#audioRequired = false;
    this.#subtitlePlayback.reset();
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_AUDIO_TRACKS, { detail: { tracks: [], activeIndex: 0 } }));
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_SHARE_LINK, { detail: { url: "" } }));
  }

  #stopPlayback(options = {}) {
    this.#retryFrame = null;
    this.#pendingChoiceStartedAt = null;
    this.#cancelFrameAction();
    if (this.#seekReportTimer !== null) clearTimeout(this.#seekReportTimer.id);
    this.#seekReportTimer = null;
    this.#seekIntentTraceEnd?.({ outcome: "playback-stopped" });
    this.#seekIntentTraceEnd = null;
    this.#qualityPreparation?.abort();
    this.#audioPreparation?.abort();
    this.#rotation?.cancel();
    this.#playbackTasks.invalidate();
    this.#cancelRequested = true;
    this.#retireOpeningWaits();
    this.#retireOpeningPrerequisites();
    if (options.keepSource !== true) {
      this.#openingSource?.owner.retire();
      this.#openingSource = this.#openingContents = this.#openingHolder = this.#openingHolderPending =
        this.#openingCapacity = undefined;
    }
    this.#playbackEpoch += 1;
    this.#seekPosition.reset();
    this.#seekEventPosition = null;
    this.#seekGesture = null;
    this.#lastSeekGesture = null;
    this.#audioMetadataRefreshSeq += 1;
    this.#isProcessing = false;
    this.#openingFileIndex = null;
    this.#playbackLive = false;
    this.#clearBuffering();
    // Cleared with it: otherwise the next stream's first stall compares against
    // the last stream's answer and is never reported to the machine.
    this.#bufferingSignalled = false;
    this.#session.clear({
      preferBeacon: options?.preferBeacon === true,
      reason: typeof options?.reason === "string" ? options.reason : "",
      keepSource: options?.keepSource === true
    });
    this.#reportedPosition(); // kept for the reports: the element is emptied next
    this.#hlsPlayer.clear();
    this.#subtitlePlayback.clear();
    // Before the proxy is torn down, so a connect that finishes a moment later
    // cannot put a live one back on a component that has just let go of it.
    // Only an open one is kept: a connect that failed leaves the transport of the lost connection, and the next file would ask over it.
    if (options.keepTransport === true && this.#transport?.isOpen) this.#abandonTransportAcquisition();
    else this.#leaveProxy();
    if (this.#videoElement instanceof HTMLVideoElement) {
      pauseWithoutIntent(this.#videoElement);
      this.#videoElement.removeAttribute("src");
      this.#videoElement.load();
    }
  };

  constructor() {
    // OPENING only, NOT `isWaiting`. This view is a MODAL dialog: shown for a
    // stall it covers the video and the whole control bar, and being modal it
    // makes them inert, so a viewer who seeks into missing data cannot pause,
    // scrub back or play until the data arrives. A stall is answered by the
    // small overlay inside the player instead. Collapsing the two waiting
    // interfaces into one is roadmap item 8; until then they stay separate and
    // this one keeps the job it can do without trapping anyone.
    super((state) => state === APP_STATE.OPENING);
    this.#actionButton = document.querySelector(Loading.SELECTOR.actionButton);

    if (!this.#actionButton) {
      throw new Error(Loading.MESSAGES.missingDomNodes);
    }

    this.#viewing.onConnectionFailed = (connection, reason) => { connection.lose(reason); };
    // The proxy's quality advice and the sessions that have ended, as its store tells them, never polled for.
    this.#viewing.onAdvice = (advice) => this.#onViewingAdvice(advice);
    this.#viewing.onSessionsEnded = (ids) => { for (const id of ids) this.#onSessionGone(id); };
    // The chapters of the open file, as the proxy's store of them has them.
    this.#viewing.onChapters = (snapshot) => {
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHAPTERS, { detail: snapshot }));
    };
    // And the lines of its subtitle tracks, from the store of each.
    this.#viewing.onTrack = (trackIndex) => this.#subtitlePlayback.showTrack(trackIndex);
    this.#session = new TorrentSession((line) => this.#logEvt(line), { getFiles: () => this.#facts.get("files").all, viewing: this.#viewing, frameEvidence: this.#frameEvidenceForRead() });
    waitTrace.actual.setViewer(() => ({ consumer: this.#session.consumerId, seekId: this.#viewing.present?.id ?? null,
      generation: this.#playbackEpoch }));
    // The page's own long frames, set against the calls timed inside them
    // (`domain/page-timings.js`, torrent-tv/meta#178).
    startPageTimings((line) => console.debug(line));
    this.#subtitlePlayback = new SubtitlePlayback({
      getVideoElement: () => this.#videoElement,
      getTransport: () => this.#transport,
      getFiles: () => this.#facts.get("files").all,
      registerSourceOnProxy: (transport) => this.#session.registerSourceOnProxy(transport),
      getAbortSignal: () => this.#session.abortController.signal,
      logEvent: (message) => this.#logEvt(message),
      viewing: this.#viewing,
      subtitleWaitMayEnd: () => { for (const look of [...this.#subtitleWaits]) look(); }
    });
    this.#proxySelector = new ProxySelector({
      viewing: this.#viewing,
      // Its control connection is then not built again: the attempt fails, and the next one follows.
      insideAttempt: (proxy) => this.#isReconnecting || this.#proxy !== proxy
    });
    this.#hlsPlayer = createHlsPlayer((message) => {
      console.debug("[torrent-tv][hls]", message);
      this.setStatus(message);
    });
    this.#loadDirectPlaybackHints();
    this.#setupEventHandlers();
    this.#connectEarly();
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.REQUEST_READY));
  }

  /**
   * TAKE A PROXY THE MOMENT THE PAGE OPENS, before anything has been chosen.
   *
   * Everything a viewer does needs one — the list of what is in a torrent as
   * much as the video itself — and choosing one and connecting to it is seconds
   * of round trips that used to begin only after a file had been picked. Begun
   * here, it runs while the person is finding their torrent, and by the time
   * they drop it the connection is usually already there.
   *
   * Deliberately silent. It says nothing on screen, because nobody is waiting
   * for it yet, and it swallows its failure: the real attempt is made by
   * whatever the viewer does next, which reports for itself. `#acquireTransport`
   * is joinable, so that attempt joins this one rather than starting a second.
   *
   * @returns {void}
   */
  #connectEarly() {
    void this.#acquireTransport().catch(() => undefined);
  }

  #setupEventHandlers() {
    document.addEventListener(LOADING_EVENTS.SHOW, this.#onShow);
    document.addEventListener(LOADING_EVENTS.SET_STATUS, this.#onSetStatus);
    document.addEventListener(LOADING_EVENTS.PROCESS_PLAYBACK, this.#onProcessPlayback);
    document.addEventListener(LOADING_EVENTS.PROCESS_MAGNET, this.#onProcessMagnet);
    this.#facts.listen(["mediaInfo"], () => this.#reflectRecordInUrl());
    document.addEventListener(PLAYER_EVENTS.SELECT_MEDIA_FILE, this.#onSelectMediaFile);
    document.addEventListener(PLAYER_EVENTS.SELECT_AUDIO_TRACK, this.#onSelectAudioTrack);
    // The subtitle menu and its key belong to the player view; the tracks they
    // act on belong to the subtitle component, which is the only thing here
    // that changes a track's mode.
    document.addEventListener(PLAYER_EVENTS.SELECT_SUBTITLE_TRACK, (event) => {
      this.#subtitlePlayback.select(event instanceof CustomEvent ? String(event.detail?.key ?? "") : "");
    });
    document.addEventListener(PLAYER_EVENTS.TOGGLE_SUBTITLES, () => this.#subtitlePlayback.toggle());
    document.addEventListener(APP_EVENTS.RETRY_PLAYBACK, this.#onRetryPlayback);
    document.addEventListener(PLAYER_EVENTS.READY, this.#onPlayerReady);
    document.addEventListener(PLAYER_EVENTS.FRAME_SAMPLE, this.#onFrameSample);
    document.addEventListener(PLAYER_EVENTS.PLAY_PERMISSION, this.#onFramePermission);
    document.addEventListener("mediaseekrequest", this.#onMediaSeekRequest, true);
    for (const name of ["pointerdown", "keydown"]) document.addEventListener(name, this.#beginSeekGesture, true);
    for (const name of ["pointerup", "pointercancel", "keyup"]) document.addEventListener(name, this.#endSeekGesture, true);
    document.addEventListener(ERROR_EVENTS.SHOW, this.#onErrorShow);
    document.addEventListener(APP_EVENTS.RESET_TO_PICKER, this.#onAppReset);
    document.addEventListener(PLAYER_EVENTS.BUFFER, (event) => {
      const ahead = event instanceof CustomEvent ? event.detail?.bufferedAhead : null;
      this.#lastBufferedAhead = typeof ahead === "number" && Number.isFinite(ahead) ? ahead : null;
    });
    document.addEventListener(PLAYER_EVENTS.BUFFER_CEILING, (event) => {
      const ceiling = event instanceof CustomEvent ? event.detail?.ceilingSeconds : null;
      const attemptId = event instanceof CustomEvent ? event.detail?.attemptId : null;
      if (attemptId !== this.#playbackEpoch) {
        return;
      }
      this.#browserBufferLimitSeconds = typeof ceiling === "number" && Number.isFinite(ceiling) && ceiling > 0
        ? ceiling
        : null;
    });
    window.addEventListener("pagehide", this.#onPageHide);
    window.addEventListener("beforeunload", this.#onBeforeUnload);
    document.addEventListener(PLAYER_EVENTS.CLOSE_PLAYLIST, this.#onPlaylistClosed);
  }

  /**
   * Throw a silent AbortError when the user cancelled the in-flight flow, or
   * when the proxy said its output cannot be made and the viewer was told
   * (`#outputCannotBeMade`). Called at the await boundaries of the loading
   * pipeline.
   */
  #throwIfCancelled(epoch = this.#playbackEpoch) {
    const cancelled = this.#cancelRequested || epoch !== this.#playbackEpoch;
    if (!cancelled && !this.#outputCannotBeMade) {
      return;
    }
    if (!cancelled) {
      throw this.#outputCannotBeMadeAbort();
    }
    const error = new Error("Loading cancelled by the user.");
    error.name = "AbortError";
    throw error;
  }

  /**
   * The silent AbortError that ends the waits of an attempt whose viewer was
   * told the output cannot be made (`#outputCannotBeMade`). Its `outcome` keeps
   * it apart from the viewer's cancel in the wait trace and the subtitle hold.
   *
   * @returns {Error & { outcome: "output-failed" }}
   */
  #outputCannotBeMadeAbort() {
    const error = new Error("The proxy said the output cannot be made; the viewer was told.");
    error.name = "AbortError";
    return Object.assign(error, { outcome: "output-failed" });
  }

  /**
   * Mark the start of a new playback attempt and return its epoch. The caller
   * passes this epoch to #failPlayback so a failure that arrives after the
   * attempt was superseded/cancelled is ignored.
   *
   * @param {{ keepRefusedProxies?: boolean, keepSeek?: boolean }} [options] - A move to another
   *   proxy keeps the proxies that refused, or two of them would send the viewer
   *   to each other, and the restriction to those that can serve the file; any
   *   other attempt starts a new viewing, with neither. A reconnect that keeps the player keeps its open seek
   *   (`keepSeek`), which has still to start the loading.
   * @returns {number}
   */
  #beginPlaybackAttempt({ keepRefusedProxies = false, keepSeek = false } = {}) {
    this.#suspendFrameAttempt();
    if (!keepSeek && this.#frameAction?.kind === "seek" && !this.#frameComplete && this.#frameReportRequired &&
        this.#frameReportState !== "settled") {
      this.#seekPosition.reset(this.#frameAction.targetSeconds);
    }
    this.#playbackEpoch += 1;
    this.#outputCannotBeMade = false;
    this.#leavingProxy = false;
    this.#heldTerminalAnswer = null;
    this.#openingFileIndex = null;
    this.#browserBufferLimitSeconds = null;
    this.#hasPlayedOnce = false;
    this.#waitingModel.reset();
    if (!keepRefusedProxies) {
      this.#refusedProxiesForThisOpen.clear();
      this.#restrictProxiesTo = null;
    }
    this.#anotherProxyMayServe = true;
    return this.#playbackEpoch;
  }

  /**
   * Surface a playback failure — but only if `epoch` is still the current
   * attempt. A late rejection from a superseded or cancelled attempt is logged
   * and dropped, so it never replaces live playback with the error screen.
   *
   * @param {number} epoch
   * @param {{ description: string, canRetry?: boolean }} detail
   * @returns {void}
   */
  /**
   * Fail playback with an error: the viewer is shown what is written for them,
   * and everything else about the failure goes to the log
   * (`describeFailure`, torrent-tv/meta#73). A lost connection, whichever request met it, is shown as one, with
   * Retry.
   *
   * @param {number} epoch
   * @param {unknown} error
   * @param {{ canRetry?: boolean }} [options] - Overrides the error's own
   *   `canRetry` when the caller decides it.
   * @returns {void}
   */
  #failWith(epoch, error, { canRetry } = {}) {
    let shown = error;
    if (error?.isWithoutConnection && !error.canRetry) {
      // It says nothing of the film, and a proxy may be there by the next press. Asked first: a connection
      // that ends before the page has it was not lost to the viewer.
      this.#logEvt(`no connection to a proxy, offering Retry: ${error.message}`);
      shown = viewerError(VIEWER_FAILURE_MESSAGES.noSource, { canRetry: true });
    } else if (epoch === this.#playbackEpoch && this.#isTransportClosedError(error)) {
      this.#logEvt(`connection lost, offering Retry: ${error.message}`);
      this.#armRetryOfConnection();
      shown = viewerError(Loading.MESSAGES.connectionLost, { canRetry: true });
    }
    const failure = describeFailure(shown, { canRetry: shown === error ? canRetry : undefined, proxyRefusal: lastProxyRefusal() });
    // What failed may offer Retry without having said of what, as a proxy's refusal does.
    if (failure.canRetry && this.#resumeState === null && epoch === this.#playbackEpoch) this.#armRetryOfConnection();
    if (failure.logDetail) this.#logEvt(`playback failure, not shown to the viewer: ${failure.logDetail}`);
    this.#failPlayback(epoch, { description: failure.description, canRetry: failure.canRetry },
      error?.name === "TimeoutError" || error?.code === "ETIMEDOUT" ? "timeout" : "failed");
  }

  #failPlayback(epoch, detail, outcome = "failed") {
    if (epoch !== this.#playbackEpoch) {
      this.#logEvt(`stale playback failure ignored (epoch ${epoch}≠${this.#playbackEpoch}): ${detail?.description ?? ""}`);
      return;
    }
    this.#retryFrame = detail?.canRetry && !this.#frameComplete && this.#frameAction
      ? { action: this.#frameAction, fileIndex: this.#frameFile } : null;
    waitTrace.actual.finishInput(outcome);
    this.#cancelFrameAction(outcome);
    document.dispatchEvent(new CustomEvent(LOADING_EVENTS.PLAYBACK_FAILED, { detail }));
    // After the state, which names a playing file as long as it says that one plays.
    this.#writeFacts({ activeFile: null });
  }

  /**
   * Open the playlist without abandoning the load.
   *
   * A load can take a long time for reasons the viewer cannot influence — a
   * torrent with no seeders is the honest example — and until now the only way
   * out was Cancel, which throws away the whole session and returns to the
   * picker. Switching to another episode is usually what the viewer actually
   * wants, and it needs neither of those things: the playlist's own selection
   * handler supersedes the attempt in flight.
   *
   * @returns {void}
   */
  #onPlaylistClick = () => {
    this.#logEvt("playlist opened from the loading screen");
    // This dialog is modal, so nothing outside it can be clicked while it is
    // open. It steps aside for the drawer and comes back if the drawer is
    // closed without a choice being made — and if a choice IS made, the new
    // attempt shows it again itself.
    this.#playlistOpenedFromLoading = true;
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.OPEN_PLAYLIST));
  };

  /**
   * The playlist drawer closed; forget that it was opened from here.
   *
   * @returns {void}
   */
  #onPlaylistClosed = () => {
    if (!this.#playlistOpenedFromLoading) {
      return;
    }
    this.#playlistOpenedFromLoading = false;
  };

  /**
   * Show or hide the way out of a long load. Only worth offering when there is
   * somewhere else to go.
   *
   * @param {boolean} visible
   * @returns {void}
   */
  #setPlaylistButtonVisible(visible) {
    // The player's own playlist button is on screen throughout, so the waiting
    // interface does not carry a second one.
  }

  /** @param {string} value */
  setStatus(value) {
    document.dispatchEvent(
      new CustomEvent(WAITING_EVENTS.STEP, { detail: { value: typeof value === "string" ? value : "" } })
    );
  }

  /**
   * @param {{ file?: File, torrentBytes?: Uint8Array, meta?: object } | null} payload
   * @returns {Promise<void>}
   */
  async #processPlayback(payload) {
    const openStartedAt = Number.isFinite(payload?.startedAt) ? payload.startedAt : performance.now();
    waitTrace.actual.input("open", openStartedAt);
    this.#pendingOriginalWaitStartedAt = null;
    this.#pendingChoiceStartedAt = null;
    this.#currentPlaybackWaitStartedAt = null;
    const file = payload?.file;
    const torrentBytes = payload?.torrentBytes;
    const meta = payload?.meta;
    if (!(file instanceof File) || !(torrentBytes instanceof Uint8Array) || !meta || typeof meta !== "object") {
      return;
    }
    if (!(this.#videoElement instanceof HTMLVideoElement)) {
      throw new Error(Loading.MESSAGES.playerNotReady);
    }
    if (this.#isProcessing) {
      throw viewerError(Loading.MESSAGES.alreadyProcessing);
    }

    // A fresh torrent invalidates any pending resume state, cancellation and
    // track selection.
    this.#resetSourceState();
    this.#cancelRequested = false;
    // Shared-link position/file, applied once the player is shown / files known.
    this.#pendingCurrentTime = Number.isFinite(payload?.currentTime) ? payload.currentTime : null;
    this.#pendingFileIndex = Number.isFinite(payload?.fileIndex) ? payload.fileIndex : null;
    this.#isProcessing = true;

    try {
      this.#hlsPlayer.clear();
      this.#subtitlePlayback.clear();
      this.#session.clear();
      const opening = waitTrace.opening;
      const owner = opening?.inputOwner(meta);
      const install = opening?.op("A1", { resource: owner?.resource });
      const parsed = waitTrace.run("A1.source-details", () => this.#session.openParsedTorrentDetails({
        fileName: file.name,
        torrentBytes,
        meta
      }));
      install?.end("success");
      if (owner) this.#openingSource = { owner, current: this.#session.current };
      // Which files are pictures is the proxy's answer; until then the list is the torrent file's own.
      this.#writeFiles({ all: meta.files });
      if (meta.files.length === 1 || Number.isSafeInteger(payload?.fileIndex)) {
        const fileIndex = Number.isSafeInteger(payload?.fileIndex)
          ? payload.fileIndex : (Number.isSafeInteger(meta.files[0]?.index) ? meta.files[0].index : 0);
        this.#pendingOriginalWaitStartedAt = openStartedAt;
        this.#beginFrameAction("open", openStartedAt, this.#pendingCurrentTime, fileIndex);
        this.#writeChosenFile(fileIndex);
        document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOSEN, {
          detail: { fileIndex, startedAt: openStartedAt, originalOpen: true }
        }));
      }
      const addressed = this.#addressedRecord();
      this.#recordSourceIntent();
      const mediaSelection = this.#announceMediaSelection([file.name, parsed.name], categoryOfTorrent(meta), {
        createdAt: Number.isInteger(parsed.createdAt) ? parsed.createdAt : null,
        ...addressed
      });

      this.setStatus(Loading.MESSAGES.startingTorrentProcessing);
      this.setStatus(Loading.MESSAGES.readingMetadata);

      // WHAT IS IN THIS TORRENT COMES FROM THE PROXY, for a dropped `.torrent`
      // exactly as for a magnet. The bytes of the file say what the trackers
      // and the web seeds are, which nothing else can see; which files carry a
      // picture, and what kind each other file is, is one answer and it is
      // given there.
      //
      // It costs a connection before the list of episodes appears, and that
      // connection is being opened from the moment this page loads — see
      // `#connectEarly` — so by the time a file has been dropped it is usually
      // already there.
      await waitTrace.run("A2.connect", () => this.#acquireTransport());
      this.#throwIfCancelled();
      // The film is known now and the torrent has not been handed to anybody
      // yet: the last moment at which changing proxy is still cheap.
      await waitTrace.run("A3.choose-holder", () => this.#useProxyForTheFilm());
      this.#throwIfCancelled();
      const { transport, sourceKey } = await waitTrace.run("A4.register", () => this.#registerTorrent());
      this.#activeSourceKey = sourceKey;
      waitTrace.actual.source(sourceKey);
      const contents = await waitTrace.run("A6.files", () => this.#askWhatIsInTheTorrent(transport, sourceKey, () => {
        this.setStatus(Loading.MESSAGES.readingMetadata);
      }));
      const answered = normalizeRemoteFileList(
        typeof contents?.name === "string" && contents.name.length > 0 ? contents.name : parsed.name,
        contents?.files
      );
      if (answered.length > 0) parsed.isMultiFile = answered.length > 1;
      const files = answered.length > 0 ? answered : meta.files;
      const mediaFiles = mediaFilesFrom(files, contents?.items);
      this.#announceMediaContents(mediaSelection, contents, { all: files, ...mediaFiles }, transport, sourceKey);
      this.#nameTheFilmInTheLog(parsed.name, parsed.infoHashHex);
      const debugState = getDebugState();
      debugState.torrent = {
        fileName: file.name,
        name: typeof parsed.name === "string" ? parsed.name : "",
        infoHashHex: typeof parsed.infoHashHex === "string" ? parsed.infoHashHex : "",
        isMultiFile: Boolean(parsed.isMultiFile)
      };

      this.#setPlaylistButtonVisible(mediaFiles.video.length > 1);

      const videoCount = mediaFiles.video.length;
      if (videoCount <= 0) {
        throw viewerError(Loading.MESSAGES.noVideoFile);
      }
      if (videoCount > 1 && this.#sharedVideoFileIndex() == null) {
        this.#playlistChoiceEnd = waitTrace.open("A7.playlist-choice", { process: "A7", videoCount });
        this.#openingPlaylistChoice = waitTrace.opening?.op("A7", { role: "external" });
      }
      // Start the torrent NOW, before the viewer has picked an episode. None of
      // what a cold torrent must do first depends on which file is wanted:
      // announce to the trackers, connect to peers, be unchoked by them. On a
      // single-video torrent the file is known already, so the two pieces at
      // its edges — the ones the codec probe reads — are fetched too. Measured
      // 2026-08-04 on a cold 7.4 GB torrent: 6.7 s of the 10.3 s before
      // playback was exactly that, and all of it happened after the file was
      // chosen. Reading a list of episodes takes about as long.
      this.#warmSourceInBackground(videoCount === 1 ? mediaFiles.video[0].index : null);
      const sharedVideoFileIndex = this.#sharedVideoFileIndex();
      if (videoCount === 1) {
        const videoFileIndex = mediaFiles.video[0].index;
        await this.#playVideoFile(videoFileIndex);
      } else if (sharedVideoFileIndex != null) {
        // A shared link targeted a specific file of a multi-file torrent — open
        // it directly instead of the playlist.
        this.#pendingFileIndex = null;
        await this.#playVideoFile(sharedVideoFileIndex);
      } else {
        this.#openingPlaylistChoice ??= waitTrace.opening?.op("A7", { role: "external" });
        this.setStatus(Loading.MESSAGES.chooseVideoFile);
        document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOICE_READY));
        document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.OPEN_PLAYLIST));
        return;
      }

      this.#observeFrame("permission", { state: "ready-signal",
        reason: this.#viewerWantsPlayback() ? "viewer-wants-playback" : "viewer-paused" });
      waitTrace.event("C4.playback-ready", { process: "C4", phase: "end",
        viewerWantsPlayback: this.#viewerWantsPlayback() });
      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.PLAYBACK_READY, {
          detail: { viewerWantsPlayback: this.#viewerWantsPlayback() }
        }));
    } finally {
      this.#isProcessing = false;
      if (this.#playbackLive) this.#applyPendingResume();
    }
  }

  /**
   * Get the proxy working on this torrent while the viewer is still choosing.
   *
   * Never awaited and never allowed to fail loudly: everything it does, the
   * ordinary playback path does again for itself, and both steps are cached, so
   * the worst case of a failure here is the behaviour we had before. It is
   * bound to the current attempt, so a torrent abandoned mid-choice cannot have
   * a late warm-up land on top of the next one.
   *
   * @param {number | null} fileIndex - The file to fetch the edges of, when the
   *   torrent holds exactly one video. Null for a pack: warming twenty
   *   episodes' edges would spend the pool owner's bandwidth on nineteen files
   *   nobody opened.
   * @returns {void}
   */
  /**
   * Where this file would start if it were opened now, WITHOUT consuming the
   * field that holds it.
   *
   * Two callers need the same answer at two different moments: the warm-up, as
   * soon as a file is chosen, and the pipeline, when it builds the session. The
   * pipeline clears the field afterwards; the warm-up must not, or the position
   * would be lost before anything used it.
   *
   * @param {number} fileIndex
   * @returns {{ fromField: number | null, fromUrl: number, position: number | null }}
   */
  #resumePositionFor(fileIndex) {
    const fromField = this.#pendingCurrentTime;
    const fromUrl = resumePositionFor(readUrlState(location.search), fileIndex);
    return {
      fromField,
      fromUrl,
      position: fromField != null && fromField >= 0 ? fromField : (fromUrl > 0 ? fromUrl : null)
    };
  }

  /**
   * A release was chosen: tell the metadata component what is known of it, so
   * its search runs while the proxy is being asked what is inside. Nothing here
   * waits for the answer.
   *
   * @param {string[]} names - The `.torrent` file's name and the torrent's own,
   *   or a magnet's `dn`.
   * @param {"adult" | null} [category] - What the torrent says it is, when it says.
   * @param {{ createdAt?: number | null, record?: object | null, recordFileIndex?: number }} [known] - When
   *   the torrent was made (a `.torrent` file states it), and the work the
   *   address already names for one of its files.
   * @returns {number} This choice's number, for the contents that follow.
   */
  #announceMediaSelection(names, category = null, known = {}) {
    this.#mediaSelection += 1;
    document.dispatchEvent(
      new CustomEvent(MEDIA_INFO_EVENTS.SELECTED, {
        detail: { selection: this.#mediaSelection, names, category, ...known }
      })
    );
    return this.#mediaSelection;
  }

  /**
   * The work the address names for the source being opened, before anything
   * rewrites the address: a refresh or a shared link asks for that record
   * instead of searching again.
   *
   * @returns {{ record?: object, recordFileIndex?: number }}
   */
  #addressedRecord() {
    const addressed = readUrlState(location.search);
    return addressed.record && addressed.magnet === this.#currentMagnetUri()
      ? { record: addressed.record, recordFileIndex: addressed.fileIndex }
      : {};
  }

  /**
   * Write the work of the chosen file into the address, replacing — not
   * adding — the entry: it describes the same thing watched. A record the
   * address already holds is kept until the service names one, so a refresh
   * does not lose it while the answer is on its way.
   */
  #reflectRecordInUrl() {
    const fileIndex = this.#facts.get("chosenFile");
    if (this.#navigatingHistory || fileIndex < 0) {
      return;
    }
    const record = addressRecord(this.#mediaInfo, fileIndex);
    if (!record) {
      return;
    }
    const current = readUrlState(location.search);
    if (current.magnet !== this.#currentMagnetUri() || current.fileIndex !== fileIndex || sameRecord(current.record, record)) {
      return;
    }
    this.#writeHistory("replace", { ...current, record });
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_SHARE_LINK, { detail: { url: this.#buildShareUrl() } }));
  }

  /**
   * Tell this page's log which torrent is being watched, so the log file the
   * proxy keeps is named after it.
   *
   * Called by both ways a torrent arrives. Only the `.torrent` file path used
   * to call it, so every viewing opened from a magnet link — the demo film and
   * every shared link — left a file named `no-torrent-yet` on the proxy.
   *
   * @param {unknown} name
   * @param {unknown} infoHash
   * @returns {void}
   */
  #nameTheFilmInTheLog(name, infoHash) {
    window.__ttvClientLogger?.setFilm?.({
      name: typeof name === "string" ? name : "",
      infoHash: typeof infoHash === "string" ? infoHash : ""
    });
  }

  /**
   * Ask the proxy for the OpenSubtitles hash of a file and pass it on: release
   * databases name an exact release by it. Asked again while the two edges of
   * the file have not arrived (`202`); it ends when they have, when the file has
   * none (`404`, or a proxy that does not know the route), or when another
   * release is chosen. Nothing waits for it.
   *
   * @param {number} selection
   * @param {number} fileIndex
   * @param {object} transport
   * @param {string | null} sourceKey
   */
  async #announceFingerprint(selection, fileIndex, transport, sourceKey) {
    if (!sourceKey || !Number.isInteger(fileIndex)) return;
    const asked = `${selection}:${fileIndex}`;
    if (this.#fingerprintsAsked.has(asked)) return;
    this.#fingerprintsAsked.add(asked);
    const opening = waitTrace.opening;
    const capture = opening?.capture();
    const competing = opening?.op("A13", { role: "competing", statement: "fingerprint", demand: capture });
    try {
      for (;;) {
        if (selection !== this.#mediaSelection) {
          competing?.end("cancelled", "stale-result");
          return;
        }
        const response = await transport.fetch(
          `/api/sources/${encodeURIComponent(sourceKey)}/files/${fileIndex}/fingerprint`,
          { signal: this.#session.abortController.signal, timeoutMs: 0 }
        );
        if (selection !== this.#mediaSelection) {
          competing?.end("cancelled", "stale-result");
          return;
        }
        if (response.status === 200) {
          const fingerprint = await response.json();
          const valid = /^[0-9a-f]{16}$/u.test(fingerprint?.hash) && Number.isInteger(fingerprint?.size);
          if (competing) {
            const current = selection === this.#mediaSelection && opening.isCurrent(capture);
            competing.end(!current ? "cancelled" : valid ? "success" : "failed",
              !current ? "stale-result" : valid ? undefined : "invalid-result");
          }
          if (valid) {
            document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.FINGERPRINT, {
              detail: { selection, fileIndex, fingerprint: { hash: fingerprint.hash, size: fingerprint.size } }
            }));
          }
          return;
        }
        if (response.status !== 202) {
          competing?.end("failed", "invalid-result");
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    } catch (error) {
      competing?.end(this.#isAbortError(error) ? "cancelled" : "failed");
      if (!this.#isAbortError(error)) this.#logEvt(`file hash unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Ask the proxy what a file states about its work — and, when it carries a
   * cover inside it, for the cover — and pass both on. The proxy reads them
   * only from the edges of the file, which opening it fetches anyway, so this
   * asks the swarm for nothing; it answers `202` until those edges are here,
   * and `404` from a file that states nothing or a proxy that does not know the
   * route. Nothing waits for it. Only the opened file is asked about: the heads
   * of a pack's other files are not fetched for the picker.
   *
   * @param {number} selection
   * @param {number} fileIndex
   * @param {object} transport
   * @param {string | null} sourceKey
   */
  async #announceContainerMetadata(selection, fileIndex, transport, sourceKey) {
    if (!sourceKey || !Number.isInteger(fileIndex)) return;
    const asked = `${selection}:${fileIndex}`;
    if (this.#containerAsked.has(asked)) return;
    this.#containerAsked.add(asked);
    const opening = waitTrace.opening;
    const capture = opening?.capture();
    const competing = opening?.op("A13", { role: "competing", statement: "metadata", demand: capture });
    const ask = async (path) => {
      for (;;) {
        if (selection !== this.#mediaSelection) return null;
        const response = await transport.fetch(`/api/sources/${encodeURIComponent(sourceKey)}/files/${fileIndex}/${path}`,
          { signal: this.#session.abortController.signal, timeoutMs: 0 });
        if (selection !== this.#mediaSelection) return null;
        if (response.status !== 202) return response.status === 200 ? response : null;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    };
    try {
      const response = await ask("container-metadata");
      const container = response ? await response.json() : null;
      if (!container || typeof container !== "object") {
        competing?.end(selection !== this.#mediaSelection ? "cancelled" : "failed", "invalid-result");
        return;
      }
      if (competing) {
        const current = selection === this.#mediaSelection && opening.isCurrent(capture);
        competing.end(current ? "success" : "cancelled", current ? undefined : "stale-result");
      }
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CONTAINER, { detail: { selection, fileIndex, container } }));
      if (!container.cover) return;
      const image = await ask("cover");
      if (!image) return;
      const type = image.headers.get("content-type") ?? container.cover.type ?? "image/jpeg";
      const cover = new Blob([await image.arrayBuffer()], { type });
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CONTAINER_COVER, { detail: { selection, fileIndex, cover } }));
    } catch (error) {
      competing?.end(this.#isAbortError(error) ? "cancelled" : "failed");
      if (!this.#isAbortError(error)) this.#logEvt(`container metadata unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * The proxy said what is in the release: write its list and pass the answer
   * on for identification, as one step. The playlist is so grouped when it is
   * first drawn, and asks only for the names in view.
   *
   * @param {number} selection
   * @param {object} contents - The proxy's answer.
   * @param {{ all: object[], video: object[], audio: object[], subtitles: object[] }} files - The same list as
   *   the page reads it.
   */
  #announceMediaContents(selection, contents, files, transport, sourceKey) {
    this.#contentsItems = Array.isArray(contents?.items) ? contents.items : [];
    this.#facts.step(() => {
      this.#writeFiles(files);
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CONTENTS, { detail: { selection, contents } }));
    });
    // A release of one picture is that picture: its hash is wanted now, not when
    // the plan of playback is ready, which on a cold torrent takes minutes. A
    // pack's file is asked when it is opened.
    const items = Array.isArray(contents?.items) ? contents.items : [];
    if (items.length === 1) {
      void this.#announceFingerprint(selection, items[0].fileIndex, transport, sourceKey);
      void this.#announceContainerMetadata(selection, items[0].fileIndex, transport, sourceKey);
    }
  }

  /**
   * ASK THE PROXY WHAT IS IN THIS TORRENT, and take its answer as the truth.
   *
   * Which files carry a picture, and which are soundtracks and subtitle files,
   * is decided there and nowhere else; which of those belong to a picture comes
   * with its playback plan. This page used
   * to decide it as well — a list of extensions in the torrent parser and a
   * second, shorter pair inside the picker — and the three answers had already
   * diverged: measured 2026-09-12, `.dat` was offered here as video and not
   * counted there, which also decides whether a sidecar whose name matches
   * nothing can belong to the only video present.
   *
   * The answer comes back `pending` while a magnet's metadata is still being
   * fetched, so a single request never races the transport timeout and a
   * slow-to-appear source keeps trying. There is no wall-clock deadline: the
   * loading screen says what it is waiting for until it arrives or the viewer
   * cancels.
   *
   * @param {object} transport
   * @param {string} sourceKey
   * @param {() => void} [whileWaiting] - Called before each further attempt.
   * @returns {Promise<{ name?: string, infoHash?: string, files?: object[], items: object[] }>}
   * @throws {Error} When the answer carries no statement of what is in the torrent.
   */
  async #askWhatIsInTheTorrent(transport, sourceKey, whileWaiting) {
    const opening = waitTrace.opening;
    const demand = opening?.capture();
    const isMagnet = this.#session.current?.sourceType === "magnet";
    if (isMagnet && opening) {
      if (this.#openingSource?.owner) {
        opening.branch("A3", "route-not-used", demand, this.#openingSource.owner.resource);
      }
      this.#observeOpeningCut(opening, demand, { metadataPending: true });
    }
    this.#clearOpeningPrerequisite("A6");
    let retry;
    let previous;
    const openingEpoch = opening ? this.#playbackEpoch : undefined;
    const controller = opening ? this.#session.abortController : undefined;
    const originalSource = opening ? this.#session.current : undefined;
    for (;;) {
      this.#throwIfCancelled();
      const query = new URLSearchParams({ consumerId: this.#session.consumerId });
      const seekId = this.#viewing.present?.id ?? null;
      const epoch = this.#playbackEpoch;
      const request = this.#frameEvidenceForRead().begin(query, { phase: "file", seekId, sourceKey,
        current: () => (this.#viewing.present?.id ?? null) === seekId && this.#playbackEpoch === epoch });
      const requestStartedAt = performance.now();
      const connection = opening ? transport.connection : undefined;
      const observedDispatch = opening && !controller.signal.aborted && openingEpoch === epoch;
      if (retry && this.#openingFilesRetry === retry && observedDispatch) opening.retry();
      let control;
      const onDispatch = observedDispatch ? emitted => {
        control = connection?.openingControlChannel;
        if (retry && this.#openingFilesRetry === retry) {
          retry.retry("dispatch", "retry-timer", { request: emitted.request, attempt: emitted.demand.attempt.id,
            ...(previous?.request ? { link: previous.request } : {}) });
        }
      } : undefined;
      let response;
      try {
        response = await transport.fetch(
          `/api/sources/${encodeURIComponent(sourceKey)}/files?${query}`,
          { signal: this.#session.abortController.signal, timeoutMs: 0,
            ...(opening ? { openingDemand: observedDispatch ? opening.recapture(demand) : null,
              onOpeningDispatch: onDispatch } : {}) }
        );
      } catch (error) {
        if (retry) {
          const cancelled = this.#isAbortError(error) || error?.name === "TransportReplacedError" ||
            controller.signal.aborted || this.#cancelRequested || epoch !== this.#playbackEpoch;
          this.#finishOpeningFilesRetry(retry, cancelled ? "cancelled" : "failed",
            cancelled ? "stale-result" : "connect-failed");
        }
        throw error;
      }
      const observed = opening?.response(response);
      if (opening && (this.#cancelRequested || controller.signal.aborted || epoch !== this.#playbackEpoch)) {
        observed?.finish("cancelled", "stale-result", undefined, { body: false });
        this.#finishOpeningFilesRetry(retry, "cancelled", "stale-result");
      }
      this.#throwIfCancelled();
      if (response.ok) {
        let body;
        try {
          body = await response.json();
        } catch (error) {
          const cancelled = opening && (this.#isAbortError(error) || this.#cancelRequested ||
            controller.signal.aborted || epoch !== this.#playbackEpoch || !opening.isCurrent(observed?.demand));
          observed?.finish(cancelled ? "cancelled" : "failed", cancelled ? "stale-result" : "invalid-result", undefined, { body: false });
          this.#finishOpeningFilesRetry(retry, cancelled ? "cancelled" : "failed", cancelled ? "stale-result" : "invalid-result");
          throw error;
        }
        const current = !opening || (!controller.signal.aborted && epoch === this.#playbackEpoch &&
          (this.#viewing.present?.id ?? null) === seekId && transport.connection === connection &&
          this.#session.current === originalSource &&
          opening.isCurrent(observed?.demand));
        if (!current) {
          observed?.finish("cancelled", "stale-result");
          this.#finishOpeningFilesRetry(retry, "cancelled", "stale-result");
        }
        this.#throwIfCancelled(epoch);
        if (request) {
          const timing = body?.sourceSnapshotTransport;
          const selected = body?.files?.find(file => file?.index === request.fileIndex);
          waitTrace.actual.clock(response, timing, request, selected?.frameForecast,
            { current: this.#frameForecastEvidence.current(request) });
          const responseReceivedAt = performance.now();
          const age = hasCaptureClock(timing?.clockEpoch, timing?.snapshotClockEpoch)
            ? requestSnapshotAgeRange({ requestStartedAt, responseReceivedAt,
              requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
              snapshotStartedAtProxy: timing?.snapshotStartedAtProxyMs,
              snapshotCompletedAtProxy: timing?.snapshotCompletedAtProxyMs,
              responsePreparedAtProxy: timing?.responsePreparedAtProxyMs,
              requestClockEpoch: timing.clockEpoch, snapshotClockEpoch: timing.snapshotClockEpoch }) : null;
          this.#frameForecastEvidence.receive(request, selected?.frameForecast, age,
            age ? { clockEpoch: timing.clockEpoch, startedAt: timing.snapshotStartedAtProxyMs,
              completedAt: timing.snapshotCompletedAtProxyMs } : null, response);
        }
        if (!body?.pending) {
          // A STATEMENT, or nothing — the difference is `statesWhatIsInTheTorrent`
          // and is explained there. Retryable, because the next attempt may be
          // answered by another proxy.
          if (!statesWhatIsInTheTorrent(body)) {
            observed?.finish("failed", "invalid-result");
            this.#finishOpeningFilesRetry(retry, "failed", "invalid-result");
            throw viewerError(Loading.MESSAGES.torrentContentsNotStated, { canRetry: true });
          }
          if (current) {
            observed?.finish("success");
            if (observed?.operation) this.#openingContents = { operation: observed.operation, demand: observed.demand,
              current: originalSource, transport, connection, control, sourceKey };
          }
          this.#finishOpeningFilesRetry(retry, current ? "success" : "cancelled", current ? "retry-timer" : "stale-result");
          return body;
        }
        if (current) observed?.finish("pending", isMagnet ? "metadata-pending" : "pending-result");
      } else {
        observed?.finish("failed", "invalid-result", undefined, { body: false });
        this.#finishOpeningFilesRetry(retry, "failed", "invalid-result");
        const error = new Error(`Torrent file list request failed (${response.status}).`);
        error.canRetry = response.status >= 500;
        throw error;
      }
      whileWaiting?.();
      this.#finishOpeningFilesRetry(retry, "pending", "pending-result");
      previous = observed;
      retry = observed && opening.isCurrent(observed.demand)
        ? opening.op("FilesRetry", { phase: "suspend", demand: observed.demand }) : undefined;
      const armed = retry;
      const attempt = observed?.demand.attempt.id;
      if (armed) this.#openingFilesRetry = armed;
      await new Promise((resolve) => {
        const scheduledAt = armed ? opening.now() : undefined;
        setTimeout(() => {
          armed?.retry("wake", "retry-timer", attempt ? { attempt } : {});
          resolve();
        }, 2_000);
        armed?.retry("arm", "retry-timer", { scheduledAt, dueAt: scheduledAt + 2_000, delayMs: 2_000,
          ...(attempt ? { attempt, request: observed.request } : {}) });
      });
      if (armed && (controller.signal.aborted || epoch !== this.#playbackEpoch || this.#cancelRequested)) {
        this.#finishOpeningFilesRetry(armed, "cancelled", "stale-result");
        retry = undefined;
      }
    }
  }

  #warmSourceInBackground(fileIndex, positionSeconds = 0) {
    const epoch = this.#playbackEpoch;
    const observed = waitTrace.opening?.op("A8", { role: "competing" });
    const endTrace = waitTrace.open("A8.warm-up", { fileIndex });
    void (async () => {
      try {
        const transport = await this.#acquireTransport();
        // The ordinary way this ends: the viewer picked a file while the warm-up
        // was still connecting, so a newer attempt owns the pipeline. Said out
        // loud because the silence otherwise reads as a proxy that ignored the
        // request — and the two are indistinguishable in the log.
        if (epoch !== this.#playbackEpoch) {
          this.#logEvt(`warm-up abandoned before registering: a newer attempt began (file ${fileIndex ?? "-"})`);
          observed?.end("superseded", "stale-result");
          endTrace({ outcome: "superseded", phase: "before-register" });
          return;
        }
        const sourceKey = await this.#session.registerSourceOnProxy(transport);
        if (epoch !== this.#playbackEpoch) {
          this.#logEvt(`warm-up abandoned after registering: a newer attempt began (file ${fileIndex ?? "-"})`);
          observed?.end("superseded", "stale-result");
          endTrace({ outcome: "superseded", phase: "after-register" });
          return;
        }
        this.#logEvt(`source ${sourceKey} registered for viewer-owned preparation`);
        observed?.end("success");
        endTrace({ outcome: "registered", sourceKey });
      } catch (error) {
        if (this.#isAbortError(error)) {
          // Abandoned work says so. An aborted warm-up is ordinary — the viewer
          // moved on before the swarm answered — but a warm-up that never
          // happened and never explained itself reads afterwards as a proxy
          // that ignored the request.
          this.#logEvt("warm-up abandoned: the attempt was cancelled");
          observed?.end("cancelled");
          endTrace({ outcome: "cancelled" });
          return;
        }
        this.#logEvt(`warm-up skipped: ${error instanceof Error ? error.message : String(error)}`);
        observed?.end("failed");
        endTrace({ outcome: "error", error: String(error?.message ?? error) });
      }
    })();
  }

  /**
   * @param {{ video?: Array<object>, audio?: Array<object>, subtitles?: Array<object> } | undefined} mediaFiles
   * @param {Array<object>} parsedFiles
   * @returns {{ video: Array<object>, audio: Array<object>, subtitles: Array<object> }}
   */
  /**
   * Magnet flow: the file list is unknown locally — register the magnet on a
   * proxy, wait for the swarm metadata (`/api/sources/:key/files`), then
   * continue exactly like the parsed-torrent flow.
   *
   * @param {string} magnetUri
   * @returns {Promise<void>}
   */
  async #processMagnetPlayback(magnetUri, currentTime = null, fileIndex = null, startedAt = performance.now()) {
    const openStartedAt = Number.isFinite(startedAt) ? startedAt : performance.now();
    this.#pendingOriginalWaitStartedAt = null;
    this.#pendingChoiceStartedAt = null;
    this.#currentPlaybackWaitStartedAt = null;
    if (typeof magnetUri !== "string" || magnetUri.trim().length === 0) {
      return;
    }
    if (!(this.#videoElement instanceof HTMLVideoElement)) {
      throw new Error(Loading.MESSAGES.playerNotReady);
    }
    if (this.#isProcessing) {
      throw viewerError(Loading.MESSAGES.alreadyProcessing);
    }

    // A fresh source invalidates any pending resume state, cancellation and
    // track selection (same as the parsed-torrent flow).
    this.#resetSourceState();
    this.#cancelRequested = false;
    // Shared-link position/file, applied once the player is shown / files known.
    this.#pendingCurrentTime = Number.isFinite(currentTime) ? currentTime : null;
    this.#pendingFileIndex = Number.isFinite(fileIndex) ? fileIndex : null;
    this.#isProcessing = true;

    try {
      this.#hlsPlayer.clear();
      this.#subtitlePlayback.clear();
      this.#session.clear();
      const opening = waitTrace.opening;
      const owner = opening?.owner();
      const magnet = opening?.op("Magnet", { role: "envelope" });
      if (owner) {
        // The actual magnet entry uses no locally reconstructed torrent.
        for (const row of ["A0.0", "A0.1", "A0.2"]) opening.branch(row, "route-not-used", opening.capture(), owner.resource);
      }
      const installed = opening?.op("A1", { resource: owner?.resource });
      const current = this.#session.openMagnetDetails({ magnetUri });
      installed?.end("success");
      if (owner) this.#openingSource = { owner, current };
      const addressed = this.#addressedRecord();
      this.#recordSourceIntent();

      // Display name from the magnet's dn parameter until metadata arrives.
      let displayName = "Magnet link";
      try {
        const dn = new URLSearchParams(magnetUri.slice(magnetUri.indexOf("?") + 1)).get("dn");
        if (dn && dn.trim().length > 0) {
          displayName = dn.trim();
        }
      } catch {
        // silent-ok: a magnet whose query will not parse carries no display
        // name, and the fallback is already in place.
      }

      this.setStatus(Loading.MESSAGES.fetchingMagnetMetadata);
      const mediaSelection = this.#announceMediaSelection(displayName === "Magnet link" ? [] : [displayName], null, addressed);

      const { transport, sourceKey } = await this.#registerTorrent();
      this.#activeSourceKey = sourceKey;
      waitTrace.actual.source(sourceKey);
      this.#throwIfCancelled();

      const contents = await this.#askWhatIsInTheTorrent(transport, sourceKey, () => {
        this.setStatus(Loading.MESSAGES.fetchingMagnetMetadata);
      });

      const name =
        typeof contents?.name === "string" && contents.name.length > 0 ? contents.name : displayName;
      const files = normalizeRemoteFileList(name, contents?.files);
      if (files.length === 0) {
        throw viewerError(this.#magnetFailureMessage(magnetUri));
      }

      current.name = name;
      current.isMultiFile = files.length > 1;
      magnet?.end("success");
      const mediaFiles = mediaFilesFrom(files, contents?.items);
      this.#announceMediaContents(mediaSelection, contents, { all: files, ...mediaFiles }, transport, sourceKey);
      this.#nameTheFilmInTheLog(name, contents?.infoHash);

      const videoCount = mediaFiles.video.length;
      const sharedVideoFileIndex = this.#sharedVideoFileIndex();
      if ((files.length === 1 && videoCount === 1) || sharedVideoFileIndex != null) {
        const selectedFileIndex = sharedVideoFileIndex ?? files[0].index;
        this.#pendingOriginalWaitStartedAt = openStartedAt;
        this.#beginFrameAction("open", openStartedAt, this.#pendingCurrentTime, selectedFileIndex);
        this.#writeChosenFile(selectedFileIndex);
        document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOSEN, {
          detail: { fileIndex: selectedFileIndex, startedAt: openStartedAt, originalOpen: true }
        }));
      }
      this.#setPlaylistButtonVisible(mediaFiles.video.length > 1);

      if (videoCount <= 0) {
        throw viewerError(Loading.MESSAGES.noVideoFile);
      }
      // Start the torrent NOW, before the viewer has picked an episode. None of
      // what a cold torrent must do first depends on which file is wanted:
      // announce to the trackers, connect to peers, be unchoked by them. On a
      // single-video torrent the file is known already, so the two pieces at
      // its edges — the ones the codec probe reads — are fetched too. Measured
      // 2026-08-04 on a cold 7.4 GB torrent: 6.7 s of the 10.3 s before
      // playback was exactly that, and all of it happened after the file was
      // chosen. Reading a list of episodes takes about as long.
      this.#warmSourceInBackground(videoCount === 1 ? mediaFiles.video[0].index : null);
      if (videoCount === 1) {
        const videoFileIndex = mediaFiles.video[0].index;
        await this.#playVideoFile(videoFileIndex);
      } else if (sharedVideoFileIndex != null) {
        // A shared link targeted a specific file of a multi-file torrent — open
        // it directly instead of the playlist.
        this.#pendingFileIndex = null;
        await this.#playVideoFile(sharedVideoFileIndex);
      } else {
        this.#openingPlaylistChoice ??= waitTrace.opening?.op("A7", { role: "external" });
        this.setStatus(Loading.MESSAGES.chooseVideoFile);
        document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOICE_READY));
        document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.OPEN_PLAYLIST));
        return;
      }

      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.PLAYBACK_READY, {
          detail: { viewerWantsPlayback: this.#viewerWantsPlayback() }
        }));
    } finally {
      this.#isProcessing = false;
      if (this.#playbackLive) this.#applyPendingResume();
    }
  }

  /**
   * Why fetching a magnet's metadata came to nothing, said as far as it is
   * known rather than as the consequence the viewer already saw.
   *
   * @param {string} magnetUri
   * @returns {string}
   */
  #magnetFailureMessage(magnetUri) {
    return magnetNamesATracker(magnetUri)
      ? Loading.MESSAGES.magnetMetadataFailed
      : Loading.MESSAGES.magnetMetadataFailedNoTrackers;
  }

  /**
   * Number of video files in the current source. Used to decide whether an
   * error should preserve the parsed source (so the playlist stays usable) —
   * matches the criterion the error screen uses to offer "Back to episodes".
   *
   * @returns {number}
   */
  #videoFileCount() {
    return this.#videoFileIndexes().length;
  }

  /**
   * Reconstruct a shareable URL for the current source. Always a `?magnet=…`
   * link: for a magnet source the original URI; for a `.torrent`-file source a
   * magnet BUILT from the infohash (+ name + trackers) — NOT the whole torrent
   * file base64-embedded, which produced multi-KB URLs that browsers truncate
   * past their length limit. The recipient's proxy fetches metadata from the
   * swarm/DHT, the same path a normal magnet already uses. Empty when there is
   * no current source or no infohash to build from.
   *
   * (Position-resume is a future extension, ties to the cross-device handoff
   * roadmap item.)
   *
   * @returns {string}
   */
  /**
   * Keep the address bar describing what is on screen: which torrent, which
   * file, and where in it.
   *
   * The requirement it serves is exactly one sentence long — a bookmark must
   * reopen the same file of the same torrent at the same moment, with no extra
   * steps — and it decides the shape. The magnet is long and full of characters
   * that cannot sit in a path segment, so these are query parameters, the same
   * three the share link already builds and `torrent.js` already parses on
   * load.
   *
   * `replaceState`, never `push`: the position changes constantly, and pushing
   * would bury the viewer's real history under hundreds of entries of the same
   * film. The cost is one synchronous call at the rate below.
   *
   * Silent when there is nothing to describe — no source, no infohash, or the
   * player has not started — so the address bar is never half-written.
   *
   * @returns {void}
   */
  /**
   * Build a new transcode session for the file already on screen, continuing
   * from where the viewer was.
   *
   * A session can vanish under a player that is otherwise fine: the proxy
   * disposes it after the browser has been away, or the proxy restarts. Every
   * request then answers 404, and the player has no way to interpret that — it
   * polled a dead id indefinitely behind a spinner (field 2026-08-06, eleven
   * minutes of it). Nothing needs to be fetched again to recover: the source
   * and the file are in memory and the position is on the video element, so
   * the honest response to "your session is gone" is to make another one.
   *
   * Only ever one rebuild at a time, and never during the loading flow, which
   * owns its own failure path.
   *
   * @returns {Promise<void>}
   */
  async #rebuildGoneSession() {
    await this.#rebuildAtPosition("session gone");
  }

  /**
   * Whether `#rebuildAtPosition` can start: no rebuild under way, no playback
   * task running, a file on screen.
   *
   * @returns {boolean}
   */
  #canRebuildAtPosition() {
    return !this.#rebuildingSession && !this.#isProcessing &&
      Number.isInteger(this.#activeFileIndex) && this.#activeFileIndex >= 0;
  }

  /**
   * Open the file on screen again at the position it stands at, outside a
   * playback task. Shared by a vanished session and by a move to another proxy.
   *
   * @param {string} why - What the log says started it.
   * @param {{ afterMove?: boolean }} [options] - A move to another proxy shows
   *   the switching overlay, as picking a file does, and keeps the proxies that
   *   refused (`#beginPlaybackAttempt`).
   * @returns {Promise<void>}
   */
  async #rebuildAtPosition(why, { afterMove = false } = {}) {
    if (!this.#canRebuildAtPosition()) {
      return;
    }
    const fileIndex = this.#activeFileIndex;
    const video = this.#videoElement;
    const position = video instanceof HTMLVideoElement ? video.currentTime : 0;
    this.#rebuildingSession = true;
    this.#logEvt(`${why} — rebuilding at ${position.toFixed(1)}s`);
    if (afterMove) {
      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.SHOW, {
        detail: { status: Loading.MESSAGES.switchingToSelectedFile }
      }));
    }
    try {
      await this.#runPlaybackTask(async () => {
        this.#pendingCurrentTime = position > 0 ? position : null;
        await this.#switchToVideoFile(fileIndex);
      }, { keepRefusedProxies: afterMove });
    } catch (error) {
      this.#logEvt(`session rebuild failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.#rebuildingSession = false;
    }
  }

  /**
   * Go where the Back or Forward button just pointed.
   *
   * The browser restores an address and nothing else — everything the
   * application held in memory belongs to the state being left — so the address
   * is the whole instruction. {@link decideNavigation} turns it into the
   * cheapest correct action for where we already are: another torrent has to be
   * loaded, another file of the SAME torrent only opened, the same file only
   * seeked, and a difference of a second is not a navigation at all.
   *
   * Nothing here writes history. The rule that decides push-or-replace already
   * makes that safe — after a restore the address names the state, so a write
   * replaces — but a `timeupdate` from the file being left can arrive
   * mid-transition, when the address and the player disagree, and that one
   * WOULD push. Hence the flag.
   *
   * @returns {Promise<void>}
   */
  async #onHistoryNavigate() {
    const target = readUrlState(location.search);
    const video = this.#videoElement;
    const state = this.#facts.get("state");
    const current = {
      magnet: this.#currentMagnetUri(),
      // Only a file that plays can be stayed in or moved within. One being opened is given up, also when a Back a moment
      // ago asked for it, and one that failed is opened again.
      fileIndex: isWithin(state, APP_SUPERSTATE.LIVE) ? this.#activeFileIndex : -1,
      currentTime: video instanceof HTMLVideoElement ? Math.floor(video.currentTime) : 0
    };
    const decided = decideNavigation(current, target);
    const { fileIndex, currentTime } = decided;
    let { action } = decided;
    // By the state, not by the release: the failure of a release of one film has let that go, and its screen still stands.
    if (target.magnet.length === 0) action = state === APP_STATE.IDLE ? "none" : "picker";
    else if (target.magnet === current.magnet) action = this.#actionWithinRelease(state, decided);
    if (action === "none") {
      return;
    }
    this.#logEvt(`history → ${action} file=${fileIndex} at=${currentTime}s`);
    this.#navigatingHistory = true;
    try {
      if (action === "seek") {
        if (video instanceof HTMLVideoElement) {
          video.currentTime = currentTime;
        }
        return;
      }
      if (action === "picker") {
        document.dispatchEvent(new CustomEvent(APP_EVENTS.RESET_TO_PICKER));
        return;
      }
      if (action === "playlist") {
        if (state === APP_STATE.OPENING) this.#giveUpOpening();
        else document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
        return;
      }
      if (action === "load-source") {
        // The whole source again, with the file and position the entry names —
        // the same path a shared link takes, which already accepts both. It
        // begins with the machine: from any state, a failure too, the source opens.
        document.dispatchEvent(new CustomEvent(TORRENT_EVENTS.MAGNET_READY, {
          detail: {
            magnetUri: target.magnet,
            fileIndex: fileIndex >= 0 ? fileIndex : null,
            currentTime: currentTime > 0 ? currentTime : null,
            startedAt: performance.now()
          }
        }));
        return;
      }
      // open-file: the torrent is already loaded, so only the file changes, and Retry no longer names the one before.
      this.#resumeState = null;
      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.SHOW, {
        detail: { status: Loading.MESSAGES.switchingToSelectedFile }
      }));
      await this.#runPlaybackTask(async () => {
        this.#pendingCurrentTime = currentTime;
        await this.#switchToVideoFile(fileIndex);
      });
    } catch (error) {
      this.#logEvt(`history navigation failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.#navigatingHistory = false;
    }
  }

  /**
   * Where Back leads within the open release. What the addresses alone do not tell is whether its list is there and on screen.
   *
   * @param {string} state
   * @param {ReturnType<typeof decideNavigation>} decided
   * @returns {ReturnType<typeof decideNavigation>["action"]}
   */
  #actionWithinRelease(state, { action, fileIndex }) {
    // Its files are not known yet, so there is no list and no file to go to: it is opened again, by the new address.
    if (this.#videoFileCount() === 0) return "load-source";
    // A release of one film has no list, so its opening goes on.
    const isListHidden = state !== APP_STATE.CHOOSING_FILE && this.#videoFileCount() > 1;
    return fileIndex < 0 && isListHidden ? "playlist" : action;
  }

  /** Back to the list while a file is being opened: the opening ends, and the release stays with its connection. */
  #giveUpOpening() {
    this.#closeViewing();
    this.#stopPlayback({ keepSource: true, keepTransport: true });
    this.#resumeState = null;
    document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOICE_READY));
    this.#writeFacts({ activeFile: null });
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.OPEN_PLAYLIST));
  }

  #reflectStateInUrl() {
    // Given up and not begun anew, the source here is still the one being left,
    // and its `pause` comes now: Back's address would be pushed over by it.
    if (this.#navigatingHistory || this.#cancelRequested) {
      return;
    }
    const magnet = timed("url-state:magnet", () => this.#currentMagnetUri());
    if (magnet.length === 0) {
      // Nothing to say. The address is cleared only when the viewer DELIBERATELY
      // leaves — see the RESET_TO_PICKER handler — never merely because the
      // source is momentarily absent. A failure clears the session too, and
      // wiping the address then threw away the one record of what was being
      // watched and where: after a router reboot the error screen's Retry had
      // nothing to return to (reported 2026-08-06).
      return;
    }
    const video = this.#videoElement;
    const current = timed("url-state:read", () => readUrlState(location.search));
    // Not `video.currentTime` outright: a torn-down element reports zero
    // through the very events that record a position, and a zero written here
    // removes the parameter altogether — the viewer's refresh then starts the
    // film from the beginning. `positionToRecord` decides what the element's
    // reading is worth.
    const next = timed("url-state:record", () => playbackStateToRecord(current, {
      magnet,
      fileIndex: this.#activeFileIndex >= 0 ? this.#activeFileIndex : -1,
      opening: (this.#isProcessing && this.#reconnectKeepsPlayerIn !== this.#playbackEpoch) ||
        this.#openingFileIndex !== null,
      element: video instanceof HTMLVideoElement ? video : null
    }));
    if (
      video instanceof HTMLVideoElement &&
      video.readyState === 0 &&
      current.currentTime > 0 &&
      !this.#torndownPositionReported
    ) {
      this.#torndownPositionReported = true;
      this.#logEvt(
        `the player holds nothing (readyState=0); keeping ${current.currentTime}s in the address ` +
        "rather than the zero it reports"
      );
    }
    timed("url-state:write", () => this.#writePlaybackState(current, next));
  }

  #writePlaybackState(current, next) {
    const how = decideHistoryWrite(current, next, this.#videoFileCount() !== 1);
    // Moving on to the next episode means this one is finished, so the entry
    // being left loses its position and Back opens it from the start. Reading
    // the intention from the DESTINATION avoids having to decide how near the
    // end counts as the end — credits run for different lengths in every
    // release, and most people skip them, so no threshold could be right.
    if (
      how === "push" &&
      current.magnet === next.magnet &&
      isAdvanceToNext(current.fileIndex, next.fileIndex, this.#videoFileIndexes())
    ) {
      this.#writeHistory("replace", { ...current, currentTime: 0 });
    }
    this.#writeHistory(how, next);
  }

  #recordSourceIntent() {
    if (this.#navigatingHistory) return;
    const current = readUrlState(location.search);
    const magnet = this.#currentMagnetUri();
    const fileIndex = this.#pendingFileIndex ?? -1;
    this.#writePlaybackState(current, {
      magnet,
      fileIndex,
      currentTime: this.#pendingCurrentTime ?? 0,
      // The work the address names stays with the file it was written for.
      ...(current.record && current.magnet === magnet && current.fileIndex === fileIndex ? { record: current.record } : {})
    });
  }

  /**
   * @param {"push" | "replace"} how
   * @param {{ magnet: string, fileIndex: number, currentTime: number }} state
   * @returns {void}
   */
  #writeHistory(how, state) {
    if (how === "none") {
      return;
    }
    const url = `${location.origin}${location.pathname}${buildUrlSearch(state)}`;
    try {
      if (how === "push") {
        history.pushState(null, "", url);
      } else {
        history.replaceState(null, "", url);
      }
    } catch {
      // silent-ok: a browser that refuses (rate limit, sandboxed frame) keeps the address
      // it had; nothing about playback depends on this.
    }
  }

  /**
   * The magnet for whatever is loaded, or "" when there is nothing to name.
   *
   * @returns {string}
   */
  #currentMagnetUri() {
    const current = this.#session.current;
    if (current?.sourceType === "magnet") {
      return typeof current.sourceValue === "string" ? current.sourceValue : "";
    }
    if (current?.sourceType === "torrent") {
      return this.#buildMagnetFromCurrent(current);
    }
    return "";
  }

  /**
   * Indexes of the playable files, in the order the playlist shows them — what
   * "the next one" means to a viewer, which is not the next index in a pack
   * that also carries subtitles, samples and artwork.
   *
   * @returns {number[]}
   */
  #videoFileIndexes() {
    return this.#facts.get("files").all.filter((file) => file.isVideo === true).map((file) => file.index);
  }

  #buildShareUrl() {
    const current = this.#session.current;
    const base = `${location.origin}${location.pathname}`;
    let magnetUri = "";
    if (current?.sourceType === "magnet") {
      magnetUri = typeof current.sourceValue === "string" ? current.sourceValue : "";
    } else if (current?.sourceType === "torrent") {
      magnetUri = this.#buildMagnetFromCurrent(current);
    }
    if (magnetUri.length === 0) {
      return "";
    }
    let url = `${base}?magnet=${encodeURIComponent(magnetUri)}`;
    // For a multi-file torrent, carry which file is playing so the recipient
    // opens the same one directly instead of the playlist (`fileIndex` — the
    // same name the receiver parses; see torrent.js #loadFromUrl).
    const fileIndex = this.#facts.get("chosenFile");
    if (fileIndex >= 0 && this.#videoFileCount() > 1) {
      url += `&fileIndex=${fileIndex}`;
    }
    // Which work it is, so the recipient's page looks the record up instead
    // of searching (torrent-tv/meta#172).
    const record = fileIndex >= 0 ? addressRecord(this.#mediaInfo, fileIndex) : null;
    if (record) {
      url += buildUrlSearch({ magnet: "m", fileIndex: -1, currentTime: 0, record }).replace(/^\?magnet=m/u, "");
    }
    return url;
  }

  /**
   * The shared-link file index (`#pendingFileIndex`) when it points to a valid
   * video file of the current source, else null. Lets a shared link open a
   * specific file of a multi-file torrent directly instead of the playlist.
   *
   * @returns {number | null}
   */
  #sharedVideoFileIndex() {
    const fileIndex = this.#pendingFileIndex ?? this.#addressedEpisodeFileIndex();
    if (fileIndex == null) {
      return null;
    }
    return this.#fileAt(fileIndex)?.isVideo === true ? fileIndex : null;
  }

  /**
   * The file an address with no `fileIndex` names by its episode: the one
   * picture whose marker carries that episode number (and that season, where
   * the file states one). `null` unless exactly one does.
   *
   * @returns {number | null}
   */
  #addressedEpisodeFileIndex() {
    const { record } = readUrlState(location.search);
    if (!Number.isInteger(record?.episode)) {
      return null;
    }
    const matches = this.#contentsItems.filter((item) => {
      const marker = item?.episode;
      return Array.isArray(marker?.episodes) && marker.episodes.includes(record.episode) &&
        (!Number.isInteger(record.season) || !Number.isInteger(marker.season) || marker.season === record.season);
    });
    return matches.length === 1 ? matches[0].fileIndex : null;
  }

  /**
   * Build a magnet URI from the parsed torrent details of the current source:
   * `magnet:?xt=urn:btih:<hash>&dn=<name>&tr=<tracker>…`. Keeps the link short
   * (the swarm/DHT supplies the metadata) instead of embedding the whole file.
   *
   * @param {{ infoHashHex?: string, name?: string, announce?: string, announceList?: unknown }} current
   * @returns {string} Magnet URI, or "" when the infohash is unavailable.
   */
  #buildMagnetFromCurrent(current) {
    const hash = typeof current?.infoHashHex === "string" ? current.infoHashHex.trim() : "";
    if (!/^[0-9a-f]{40}$/i.test(hash)) {
      return "";
    }
    const parts = [`magnet:?xt=urn:btih:${hash.toLowerCase()}`];
    if (typeof current.name === "string" && current.name.trim().length > 0) {
      parts.push(`dn=${encodeURIComponent(current.name.trim())}`);
    }
    const trackers = new Set();
    const addTracker = (candidate) => {
      const trackerString = this.#toTrackerString(candidate);
      if (trackerString && /^(https?|udp|wss?):\/\//i.test(trackerString)) {
        trackers.add(trackerString);
      }
    };
    addTracker(current.announce);
    if (Array.isArray(current.announceList)) {
      for (const tier of current.announceList) {
        if (Array.isArray(tier)) {
          tier.forEach(addTracker);
        } else {
          addTracker(tier);
        }
      }
    }
    for (const tracker of trackers) {
      parts.push(`tr=${encodeURIComponent(tracker)}`);
    }
    return parts.join("&");
  }

  /**
   * Coerce a tracker value to a string. The bencode parser may leave
   * announce-list entries as raw byte arrays; decode those as UTF-8.
   *
   * @param {unknown} value
   * @returns {string}
   */
  #toTrackerString(value) {
    if (typeof value === "string") {
      return value.trim();
    }
    if (value instanceof Uint8Array) {
      try {
        return new TextDecoder().decode(value).trim();
      } catch {
        // silent-ok: bytes that are not text carry no name, and "" is that
        // answer rather than a failure to report.
        return "";
      }
    }
    if (Array.isArray(value) && value.every((byte) => Number.isInteger(byte))) {
      try {
        return new TextDecoder().decode(Uint8Array.from(value)).trim();
      } catch {
        // silent-ok: a byte array that is not text carries no name either.
        return "";
      }
    }
    return "";
  }

  /**
   * A transport-level failure — the WebRTC data channel closed while a
   * loading request was in flight — as opposed to a content/logic error.
   * Field-diagnosed: ICE connects, then the channel dies ~6s later while
   * source registration or the playback-plan request is still in flight.
   * Decided in one place, `#failWith`, for every request of a flow: the registration, the plan, the playlists.
   * For the same loss `#onTransportLost` starts the reconnect of that opening,
   * which replaces this flow's task (epoch bump): the failure raised from this
   * error is then dropped as stale (`#failPlayback`). Not permanent: a retry acquires a FRESH proxy (`#acquireTransport`
   * never reuses a dead one), so it is retryable, not a dead end.
   *
   * @param {unknown} error
   * @returns {boolean}
   */
  #isTransportClosedError(error) {
    return error?.code === "TRANSPORT_LOST";
  }

  /**
   * Build a retryable loading-stage error and arm a resume so the error
   * screen offers a Retry that resumes this file at the viewer's place. Used
   * for failure modes that are not permanent, as data starvation (few peers),
   * so none dead-ends the viewer.
   *
   * @param {number} fileIndex
   * @param {string} [message] - Defaults to the data-starvation stall message.
   * @returns {Error}
   */
  #armRetryableStall(fileIndex, message = Loading.MESSAGES.headerDownloadStalled) {
    if (this.#session.current) {
      // Where the viewer actually was. Zero was written here regardless, so
      // Retry after a lost connection started the film from the beginning —
      // reported 2026-08-06 after a router reboot forty minutes in. The
      // position is on the video element until the player is torn down, and
      // the address bar holds it afterwards, so one of the two always knows.
      const video = this.#videoElement;
      const playing = video instanceof HTMLVideoElement ? Math.floor(video.currentTime) : 0;
      const remembered = readUrlState(location.search).currentTime;
      this.#resumeState = {
        fileIndex,
        positionSeconds: playing > 0 ? playing : Math.max(0, remembered),
        sessionCurrent: this.#session.current
      };
    }
    return viewerError(message, { canRetry: true });
  }

  /**
   * As `#armRetryableStall`, where a proxy has refused the file and no other one takes it. The error carries the
   * refusal's `outcome`, as `NoCapacityError` does: whoever catches it reads an answer that stands, not a lost
   * connection or a failure another attempt could mend.
   *
   * @param {number} fileIndex
   * @returns {Error}
   */
  #armRetryAfterRefusal(fileIndex) {
    return Object.assign(this.#armRetryableStall(fileIndex, Loading.MESSAGES.proxyCannotKeepUp), { outcome: "no-capacity" });
  }

  /**
   * Arm Retry for the file being opened or, with none, for the one on screen.
   *
   * @returns {boolean} False when there is no such file.
   */
  #armRetryOfOpenFile() {
    const fileIndex = this.#openingFileIndex ?? this.#activeFileIndex;
    if (fileIndex < 0) return false;
    this.#armRetryableStall(fileIndex);
    return true;
  }

  /** Arm Retry for the file being opened or on screen or, before one is chosen, for the source. */
  #armRetryOfConnection() {
    if (!this.#armRetryOfOpenFile()) this.#resumeState = { restartSource: this.#sourceFlow };
  }

  /**
   * @param {number} fileIndex
   * @returns {Promise<void>}
   */
  async #switchToVideoFile(fileIndex) {
    if (!(this.#videoElement instanceof HTMLVideoElement)) {
      throw new Error(Loading.MESSAGES.playerNotReady);
    }
    this.#cancelRequested = false;
    this.#isProcessing = true;
    try {
      this.#hlsPlayer.clear();
      this.#subtitlePlayback.clear();
      // The same <video> element serves every file, and it keeps the position
      // the last one was left at. Attaching a new stream to it therefore
      // resumed the NEW episode wherever the PREVIOUS one had got to — a
      // viewer who switched forty minutes into episode one began episode two
      // forty minutes in. Only when nothing has asked for a position: a resume
      // from the address, from Retry or from Back sets one before getting here,
      // and that is exactly the case this must not overwrite.
      if (!(this.#pendingCurrentTime > 0) && this.#videoElement.currentTime > 0) {
        if (this.#videoElement.readyState > 0) this.#seekEventPosition = 0;
        this.#videoElement.currentTime = 0;
      }
      // Release the previous file's transcode session so the proxy stops its
      // ffmpeg immediately. Otherwise switching episodes leaves the old encode
      // running in parallel with the new one, splitting the (ARM) CPU and
      // dropping both below realtime → stalls.
      this.#session.releaseActiveTranscodeSessions({ reason: "switch-file" });
      this.setStatus(Loading.MESSAGES.switchingToSelectedFile);
      await this.#playVideoFile(fileIndex);
      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.PLAYBACK_READY, {
          detail: { viewerWantsPlayback: this.#viewerWantsPlayback() }
        }));
    } finally {
      this.#isProcessing = false;
      if (this.#playbackLive) this.#applyPendingResume();
    }
  }

  /**
   * @param {number} fileIndex
   * @param {(() => void)} [onOpeningRestart] - Observation at the accepted retry entry.
   * @returns {Promise<void>}
   */
  async #playVideoFile(fileIndex, onOpeningRestart) {
    if (!Number.isInteger(fileIndex) || fileIndex < 0) {
      throw viewerError(Loading.MESSAGES.noVideoFile);
    }
    const current = this.#session.current;
    if (!current || this.#fileAt(fileIndex)?.isVideo !== true) {
      throw viewerError(Loading.MESSAGES.selectedFileNotFound);
    }
    // Another file: the store of the one before ends here, with its chapters and lines, and not only when the new file is
    // registered, which waits for a proxy. The same file, resumed or opened again, keeps its store.
    if (this.#viewing.openFileIndex !== fileIndex) this.#closeViewing();
    onOpeningRestart?.();
    const waitStartedAt = this.#pendingOriginalWaitStartedAt ?? this.#pendingChoiceStartedAt ?? performance.now();
    this.#pendingChoiceStartedAt = null;
    this.#openingPlaylistChoice?.end("success");
    this.#openingPlaylistChoice = undefined;
    this.#playlistChoiceEnd?.({ outcome: "chosen", fileIndex });
    this.#playlistChoiceEnd = null;
    waitTrace.attempt(fileIndex, waitStartedAt, this.#pendingOriginalWaitStartedAt !== null);
    this.#pendingOriginalWaitStartedAt = null;
    this.#currentPlaybackWaitStartedAt = waitStartedAt;
    this.#openingFileIndex = fileIndex;
    this.#audioInventoryKnown = false;
    this.#audioInventoryPending = true;
    if (this.#frameAction && !this.#frameComplete && this.#frameFile === fileIndex) {
      this.#renewFrameAttempt();
    } else {
      this.#beginFrameAction("open", waitStartedAt, this.#pendingCurrentTime, fileIndex);
    }
    const address = readUrlState(location.search);
    const intent = fileOpenState(address, this.#currentMagnetUri(), fileIndex, this.#pendingCurrentTime);
    if (!this.#navigatingHistory) this.#writePlaybackState(address, intent);
    this.#audioMetadataRefreshSeq += 1;
    // Reset the source resolution; it is set again only when the proxy plan
    // provides it below. This gates the quality menu to proxy-served streams
    // (a direct webseed play, which cannot be transcoded, leaves it 0 → no menu).
    this.#sourceVideoWidth = 0;
    this.#sourceVideoHeight = 0;
    // The cushion a switch waits for belongs to the file it was said for.
    this.#minimumBufferSeconds = null;
    // The stall tally belongs to the source it was measured on. Carried over,
    // it would say a fresh file had already been standing still.
    this.#stallStartedAt = null;
    this.#stallTotalMs = 0;
    this.#stallCount = 0;
    // Which file is being LOADED, before anything is ready — so what the page
    // shows while waiting (the episode's picture) is this file's, not the last.
    const hasWebseed = Array.isArray(current?.webSeeds) && current.webSeeds.length > 0;
    const proxySourceKey = this.#activeSourceKey;
    if (hasWebseed) this.#activeSourceKey = "";
    this.#writeChosenFile(fileIndex);
    document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOSEN, {
      detail: { fileIndex, startedAt: waitStartedAt }
    }));
    if (!hasWebseed) {
      const evidence = waitTrace.opening;
      const demand = evidence?.capture();
      const planWait = evidence?.blocked("A12", "dependency-pending", demand, undefined, true);
      this.#openingPlanWait?.operation.end("superseded", "stale-result");
      if (planWait) this.#openingPlanWait = { operation: planWait, current, fileIndex };
      await waitTrace.run("A9.capacity", () => this.#preferProxyFromFilename(fileIndex));
      this.#throwIfCancelled();
    }

    if (hasWebseed) {
      const evidence = waitTrace.opening;
      const demand = evidence?.capture();
      const native = evidence?.op("Webseed", { demand, lane: "direct" });
      const epoch = native ? this.#playbackEpoch : undefined;
      const priorPreparation = native ? { source: current, sourceKey: proxySourceKey, transport: this.#transport,
        connection: this.#transport?.connection, control: this.#proxy?.openingControlChannel,
        input: this.#openingSource, inputDemand: this.#openingSource?.demand,
        holder: this.#openingHolder, contents: this.#openingContents,
        selected: this.#openingTransport } : undefined;
      this.setStatus(Loading.MESSAGES.startingDirectPlayback);
      let output;
      try {
        output = await this.#session.streamFileToVideo(fileIndex, this.#videoElement,
          native ? { openingResource: native.resource } : undefined);
      } catch (error) {
        native?.end(this.#isAbortError(error) ? "cancelled" : "failed", "invalid-result");
        throw error;
      }
      try {
        await this.#ensureVideoReady();
        // Played without a proxy, so nobody is told of the viewer.
        this.#closeViewing();
        this.#setActiveMediaFile(fileIndex);
        if (native && output?.mode === "webseed" && epoch === this.#playbackEpoch && evidence.isCurrent(demand)) {
          native.end("success");
          evidence.write("opening-witness", { row: "Webseed", link: native.op, op: native.op,
            resource: native.resource, request: native.op, ...evidence.scoped(demand), phase: "adopt" });
          this.#associateOpeningPreparation(evidence, demand, priorPreparation);
          evidence.branch("A9", "route-not-used", demand, native.resource);
          evidence.branch("A15", "route-not-used", demand, native.resource);
          evidence.branch("A17", "route-not-used", demand, native.resource);
          evidence.cut("no-plan", demand, { link: native.op });
        } else {
          native?.end("cancelled", "stale-result");
        }
      } catch (error) {
        native?.end(this.#isAbortError(error) ? "cancelled" : "failed", this.#isUnsupportedError(error) ? "unsupported" : undefined);
        if (!this.#isUnsupportedError(error)) {
          throw error;
        }
        evidence?.state("Webseed", "off-path", "unsupported", demand);
        this.setStatus(Loading.MESSAGES.fallingBackToTranscode);
        const transport = await this.#acquireTransport();
        this.#throwIfCancelled();
        if (transport) {
          // The webseed cannot be played, so the proxy is told of the viewer only now.
          const sourceKey = await this.#session.registerSourceOnProxy(transport);
          this.#throwIfCancelled();
          this.#openViewing(transport, sourceKey, fileIndex);
        }
        try {
          this.#activeSourceKey = proxySourceKey;
          waitTrace.actual.source(proxySourceKey);
          await this.#playWithProxyTranscode(fileIndex, { transcodeAudio: false });
          this.#setActiveMediaFile(fileIndex);
        } catch (transcodeError) {
          if (!this.#isUnsupportedError(transcodeError)) {
            throw transcodeError;
          }
          this.setStatus(Loading.MESSAGES.fallingBackToVideoTranscode);
          this.#activeSourceKey = proxySourceKey;
          waitTrace.actual.source(proxySourceKey);
          await this.#playWithProxyTranscode(fileIndex, { transcodeVideo: true, transcodeAudio: false });
          this.#setActiveMediaFile(fileIndex);
        }
      }
      this.#startSubtitlesForVideo(fileIndex);
      return;
    }

    this.setStatus(Loading.MESSAGES.selectingProxy);
    const metadataSelection = this.#mediaSelection;
    // Cold-start timing (proxy-served flow): t0 = entry, filled through the
    // phases and logged once on a successful prebuffer.
    this.#coldStart = { t0: waitStartedAt };
    this.#coldStartStages = null;
    // Honest status split: the pick is instant; the time is the WebRTC connect.
    // Relabel to "Connecting to proxy" once the selector starts the connect.
    const onConnecting = () => this.setStatus(Loading.MESSAGES.connectingToProxy);
    const connect = waitTrace.opening?.op("A10", { role: "envelope", lane: "transport" });
    let transport;
    try {
      transport = await waitTrace.run("A10.connect", () => this.#acquireTransport({ onConnecting }));
    } catch (error) {
      connect?.end(this.#isAbortError(error) ? "cancelled" : "failed", "connect-failed");
      this.#throwIfCancelled();
      // After a refusal, none of those the pool named could be connected: the refusal stands.
      if (error?.name === "AbortError" || error?.code === "SERVER_FULL" || this.#refusedProxiesForThisOpen.size === 0) {
        throw error;
      }
      this.#debug("no other proxy could be connected after a refusal", { fileIndex, why: String(error?.message ?? error) });
      throw this.#armRetryAfterRefusal(fileIndex);
    }
    this.#throwIfCancelled();
    if (!transport) {
      connect?.end("failed", "no-proxy");
      throw viewerError(Loading.MESSAGES.noProxyAndNoWebseed);
    }
    connect?.end("success");
    this.#coldStart.t1 = performance.now();
    // The connection is made, so stop saying it is being made. Nothing cleared
    // this step before, and the next one was published much later — so the
    // overlay read "Connecting to proxy…" while showing peers and a download
    // rate, which can only come FROM a proxy that is already connected. A step
    // that has finished must be replaced at the moment it finishes.
    this.setStatus(Loading.MESSAGES.fetchingMetadata);

    // Register the torrent source early so we can poll live stats while
    // the proxy pre-fetches file metadata (MOOV atom / EBML headers).
    // prepareProxyPlaybackPlan will reuse the cached sourceKey.
    let earlySourceKey;
    const register = waitTrace.opening?.op("A10", { role: "envelope" });
    try {
      ({ transport, sourceKey: earlySourceKey } = await waitTrace.run("A10.register",
        () => this.#registerTorrent({ onConnecting })));
      register?.end("success");
      this.#activeSourceKey = earlySourceKey;
      // Before the plan, so the proxy knows where the viewer is when it is asked for one.
      this.#openViewing(transport, earlySourceKey, fileIndex);
      // Said again: a refused registration may have connected to another proxy.
      this.setStatus(Loading.MESSAGES.fetchingMetadata);
      waitTrace.actual.source(earlySourceKey);
    } catch (registerError) {
      register?.end(this.#isAbortError(registerError) ? "cancelled" : "failed");
      if (registerError?.outcome === "no-capacity") {
        throw this.#armRetryAfterRefusal(fileIndex);
      }
      throw registerError;
    }
    const stopStatsPoll = this.#startTorrentStatsPoll(transport, earlySourceKey, fileIndex);

    let prepared;
    const openingEpoch = waitTrace.enabled ? this.#playbackEpoch : undefined;
    // Warm the file that was actually chosen. The warm-up above runs while the
    // viewer is still reading the list, so it can only name a file when the
    // torrent holds exactly one — on a twelve-episode release it sends none, and
    // everything that warm-up does for a CHOSEN file therefore never ran: field
    // 2026-08-31, both calls answered "file not chosen yet", and the soundtrack
    // beside the picture had nothing downloaded when the viewer asked for it,
    // so the first switch to it timed out. Fire-and-forget, so the plan below is
    // not held up by it.
    this.#warmSourceInBackground(fileIndex, this.#resumePositionFor(fileIndex).position ?? 0);
    try {
      this.#throwIfCancelled();
      this.#openingPlanWait?.operation.end("superseded", "stale-result");
      this.#openingPlanWait = undefined;
      prepared = await waitTrace.run("A12.plan", () => this.#session.prepareProxyPlaybackPlan(fileIndex, transport,
        waitTrace.opening ? { openingCurrent: () => !this.#cancelRequested && this.#playbackEpoch === openingEpoch } : undefined));
    } finally {
      stopStatsPoll();
    }

    this.#coldStart.t2 = performance.now();
    const finishTrackSetup = waitTrace.open("A13-A14.track-and-page-setup");
    this.#throwIfCancelled();
    if (Number.isFinite(prepared.durationSeconds) && prepared.durationSeconds > 0) {
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.PROBED, {
        detail: {
          selection: metadataSelection,
          fileIndex,
          durationSeconds: prepared.durationSeconds,
          // What language the audio is in, against a work's original language.
          audioLanguages: [...new Set((Array.isArray(prepared.audioTracks) ? prepared.audioTracks : [])
            .map((track) => trackLanguageCode(trackLanguageTag(track) || ""))
            .filter((code) => /^[a-z]{2,3}$/u.test(code) && code !== "und"))]
        }
      }));
    }
    void waitTrace.run("A13.fingerprint", () =>
      this.#announceFingerprint(metadataSelection, fileIndex, transport, earlySourceKey));
    void waitTrace.run("A13.container-metadata", () =>
      this.#announceContainerMetadata(metadataSelection, fileIndex, transport, earlySourceKey));
    this.setStatus(Loading.MESSAGES.checkingCompatibility);

    // Track inventory of the active file (drives the audio menu and the
    // embedded-subtitle loading).
    this.#audioTracks = Array.isArray(prepared.audioTracks) ? prepared.audioTracks : [];
    this.#audioInventoryPending = prepared.audioTracksPending === true;
    this.#audioInventoryKnown = !this.#audioInventoryPending;
    this.#audioRequired = prepared.audioTracksPending === true || this.#audioTracks.length > 0 ||
      (typeof prepared.audioCodec === "string" && prepared.audioCodec.length > 0);
    this.#refreshFrameEndpoint();
    const inventory = waitTrace.delivery?.op("AudioList", "inventory");
    const audioState = this.#audioInventoryPending || this.#audioRequired || !Array.isArray(prepared.audioTracks) ? "unknown" : "absent";
    inventory?.edge(this.#audioInventoryPending ? "block" : "end", { audioState, trackCount: this.#audioTracks.length,
      ...(audioState === "unknown" ? { reason: "audio-unknown" } : { outcome: "success" }) });
    const audioMetadataRefreshSeq = ++this.#audioMetadataRefreshSeq;
    if (prepared.audioTracksPending) {
      void this.#refreshAudioTrackMetadata({
        fileIndex,
        sourceKey: prepared.sourceKey,
        transport,
        sequence: audioMetadataRefreshSeq, inventory
      });
    }
    this.#subtitlePlayback.setPlan({
      subtitleTracks: Array.isArray(prepared.subtitleTracks) ? prepared.subtitleTracks : [],
      // The files BESIDE this picture that belong to it, paired and read by the
      // proxy. This browser used to pair them again, with a looser rule, and
      // read their names with a stricter one — two answers about the same file,
      // compared nowhere. Measured 2026-09-04 over 115 real torrents: of 1249
      // video files the two pairings differed on ten, and every difference
      // reached the viewer, because the proxy warms what IT paired while this
      // side offered what IT paired. A track offered but never warmed waits for
      // its first piece off the swarm.
      sidecarSubtitles: Array.isArray(prepared.sidecarSubtitles) ? prepared.sidecarSubtitles : [],
    });
    // Subtitles start with the plan, not after playback. The track the file
    // opens with is written for the proxy now, so its cues are read while the
    // cushion fills, and the start of playback waits for them
    // (`#waitForPrebuffer`). Started after playback, as this was, the opening
    // played without the subtitles the file says to show (torrent-tv/meta#8).
    this.#startSubtitlesForVideo(fileIndex);
    // Source coded resolution — drives the manual quality menu.
    this.#sourceVideoWidth = Number.isFinite(prepared.videoWidth) ? prepared.videoWidth : 0;
    this.#sourceVideoHeight = Number.isFinite(prepared.videoHeight) ? prepared.videoHeight : 0;
    if (this.#selectedAudioTrackIndex >= this.#audioTracks.length) {
      this.#selectedAudioTrackIndex = 0;
    }
    this.#applyRememberedAudioTrack(prepared);
    // Neither track 0 nor the one remembered from an earlier episode is played
    // where the file marks it unusable (torrent-tv/meta#49).
    const opening = openingAudioTrack(this.#audioTracks, this.#selectedAudioTrackIndex);
    if (opening !== this.#selectedAudioTrackIndex) {
      this.#logEvt(`audio track ${this.#selectedAudioTrackIndex} is marked unusable; opening on ${opening}`);
      this.#selectedAudioTrackIndex = opening;
    }

    // The codec of the track that will actually be PLAYED, not of the file's
    // first one. They are the same track until a viewer chooses another, and can
    // differ entirely once a release ships its dub as a separate file: a picture
    // whose own sound is AAC beside an AC-3 dub, where deciding from the picture
    // would copy AC-3 into a browser that cannot decode it. The plan states a
    // codec per track; the file-level one remains the answer when it does not.
    const chosenAudioTrack = (this.#audioTracks).find(
      (track) => track?.index === this.#selectedAudioTrackIndex
    );
    const chosenAudioCodec =
      typeof chosenAudioTrack?.codec === "string" && chosenAudioTrack.codec.length > 0
        ? chosenAudioTrack.codec
        : prepared.audioCodec;
    finishTrackSetup();
    const codecs = waitTrace.opening?.op("A15");
    const codecSupport = await waitTrace.run("A15.codecs", () => this.#predictCodecSupport({
      audioCodec: chosenAudioCodec,
      videoCodec: prepared.videoCodec
    }, codecs));
    codecs?.mark("milestone", { mark: "branch-selected" });
    codecs?.end("success", codecSupport.videoSupported && codecSupport.audioSupported ? undefined : "unsupported");
    // Decide per stream, independently: transcode the video track only if the
    // browser cannot decode the video codec, and the audio track only if it
    // cannot decode the audio codec.  The proxy's advisory `mode` is NOT used
    // to force audio transcoding — we transcode strictly what is unsupported.
    //
    // A copy of the source is never re-encoded here because it is taller than
    // the picture on screen (roadmap item 98): only a codec this browser cannot
    // play makes the page ask for a re-encode, and a link that cannot carry the
    // copy is the proxy's to answer.
    const shouldTranscodeVideo = codecSupport.videoSupported === false;
    const shouldTranscodeAudio = codecSupport.audioSupported === false;
    // Refused before a session exists, because a session made here would stall.
    // `cannotServe` is the proxy's own answer that it cannot sustain this file
    // at ANY height — not even by copying the picture, which needs no encoder.
    // Retryable, not fatal: the answer is measured against the machine as it is
    // at this moment.
    if (typeof prepared.cannotServe === "string" && prepared.cannotServe.length > 0) {
      this.#debug("proxy cannot serve this file", { fileIndex, why: prepared.cannotServe });
      const evidence = waitTrace.opening;
      const old = evidence?.capture();
      const retry = this.#observeCapacityRetry(evidence, old);
      // Before giving up: ask the rest of the pool the same question. They can
      // answer it because the description travels with the refusal — the
      // expensive half, finding out what this file IS, was paid once here, and
      // everyone else answers by arithmetic against their own startup
      // benchmarks without adding the torrent or fetching a byte. This is where
      // the ordering is repaired: a viewer is given a proxy BEFORE the file is
      // known, by a score that reads processor load and free memory, neither of
      // which can answer a question about a particular source.
      if (this.#proxy?.proxyId) {
        this.#refusedProxiesForThisOpen.add(this.#proxy.proxyId);
      }
      const epoch = this.#playbackEpoch;
      let elsewhere;
      try {
        elsewhere = (await this.#proxiesThatCanServe(prepared.mediaInfoForOffer, { process: "A16" }))
          .filter((id) => !this.#refusedProxiesForThisOpen.has(id));
        // The viewer may have left while the candidates were being asked.
        this.#throwIfCancelled(epoch);
      } catch (error) {
        this.#finishCapacityRetry(retry, error, epoch);
        throw error;
      }
      if (elsewhere.length > 0) {
        this.#debug("retrying the file on another proxy that can serve it", {
          fileIndex,
          candidates: elsewhere
        });
        this.#restrictProxiesToPool(elsewhere);
        let handled = false;
        const observeEntry = retry ? () => {
          handled = true;
          if (this.#cancelRequested || !evidence.isCurrent(old)) {
            retry.retry("discard", "stale-result", { outcome: "cancelled" });
            retry.end("cancelled", "stale-result");
            return;
          }
          evidence.retry();
          const next = evidence.capture();
          if (next) {
            retry.associate(next);
            retry.retry("dispatch", "capacity-refused", { attempt: next.attempt.id });
          }
          retry.end("success");
        } : undefined;
        try {
          return await this.#playVideoFile(fileIndex, observeEntry);
        } catch (error) {
          // A synchronous invalid/cancelled entry can fail before the observer.
          if (!handled) this.#finishCapacityRetry(retry, error);
          throw error;
        }
      }
      retry?.end("failed", "no-proxy");
      throw this.#armRetryAfterRefusal(fileIndex);
    }
    // Cleared once a proxy has accepted the file: a refusal is about one file
    // on one machine at one moment, and holding the pool narrow afterwards
    // would send the rest of this viewing to the same few. A new viewing clears
    // it itself (`#beginPlaybackAttempt`).
    this.#restrictProxiesTo = null;
    this.#mediaInfoForOffer = prepared.mediaInfoForOffer ?? null;
    // The plan is what the torrent and the probe together produced: from here
    // the pre-roll is our own session work, and the stage line separates the
    // two rather than reporting one span nobody can act on.
    this.#debug("playback decision", {
      fileIndex,
      container: prepared.container,
      audioCodec: prepared.audioCodec,
      // What the CHOSEN track is, which is what the decision was made on. Equal
      // to the line above until the viewer picks another track, or the release
      // ships its sound in a file of its own.
      chosenAudioCodec,
      chosenAudioTrackIndex: this.#selectedAudioTrackIndex,
      videoCodec: prepared.videoCodec,
      audioSupported: codecSupport.audioSupported,
      videoSupported: codecSupport.videoSupported,
      plannerMode: prepared.mode,
      shouldTranscodeVideo,
      shouldTranscodeAudio,
      transport: transport.isHttp ? "http" : "webrtc"
    });
    const directRetryKey = this.#buildDirectRetryCacheKey(fileIndex, prepared);
    const directHintKey = this.#buildDirectPlaybackHintKey(prepared);
    const directHint = this.#getDirectPlaybackHint(directHintKey);

    // A non-default audio track can only be delivered by the proxy selecting it
    // — direct play always carries the container's default track, and a track
    // that lives in a file of its own is not in the container being played at
    // all. Either way this attempt cannot be a direct one.
    const forceAudioRemux = this.#selectedAudioTrackIndex > 0;

    // Direct URL probing only works for HTTP transports — WebRTC uses fake URLs.
    // A forced quality must go through the transcode path, so skip every
    // direct-play shortcut when it is set.
    const canProbeDirectUrl = transport.isHttp && !forceAudioRemux;
    if (!canProbeDirectUrl) waitTrace.opening?.state("A17", "inapplicable", "route-not-used");

    if (
      canProbeDirectUrl &&
      shouldTranscodeVideo &&
      !shouldTranscodeAudio &&
      !this.#directPlaybackUnsupportedCache.has(directRetryKey) &&
      directHint !== "unsupported"
    ) {
      const directSucceeded = await this.#tryPlayDirectUrl(prepared.directUrl, {
        statusMessage: Loading.MESSAGES.probingDirectPlayback
      });
      if (directSucceeded) {
        this.#setDirectPlaybackHint(directHintKey, true);
        this.#directPlaybackUnsupportedCache.delete(directRetryKey);
        this.#setActiveMediaFile(fileIndex);
        return;
      }
      this.#setDirectPlaybackHint(directHintKey, false);
      this.#directPlaybackUnsupportedCache.add(directRetryKey);
    }

    if (shouldTranscodeAudio || shouldTranscodeVideo || forceAudioRemux) {
      if (
        canProbeDirectUrl &&
        shouldTranscodeAudio &&
        !this.#directPlaybackUnsupportedCache.has(directRetryKey) &&
        directHint !== "unsupported"
      ) {
        const directSucceeded = await this.#tryPlayDirectUrl(prepared.directUrl, {
          statusMessage: Loading.MESSAGES.probingDirectPlayback
        });
        if (directSucceeded) {
          this.#setDirectPlaybackHint(directHintKey, true);
          this.#directPlaybackUnsupportedCache.delete(directRetryKey);
          this.#setActiveMediaFile(fileIndex);
          return;
        }
        this.#setDirectPlaybackHint(directHintKey, false);
        this.#directPlaybackUnsupportedCache.add(directRetryKey);
      }

      const transcodeReason = this.#buildTranscodeReason({
        audioCodec: prepared.audioCodec,
        videoCodec: prepared.videoCodec,
        audioSupported: codecSupport.audioSupported,
        videoSupported: codecSupport.videoSupported,
        plannerMode: prepared.mode,
        shouldTranscodeAudio,
        shouldTranscodeVideo
      });
      const statusMessage = shouldTranscodeVideo
        ? Loading.MESSAGES.preparingHlsVideo
        : Loading.MESSAGES.preparingHlsAudio;
      this.setStatus(`${statusMessage}\n${transcodeReason}`);
      const transcodeAudioTrack =
        shouldTranscodeAudio || !this.#canCopyAudioCodecForHls(prepared.audioCodec);
      await this.#playWithProxyTranscode(fileIndex, {
        transport,
        sourceKey: prepared.sourceKey,
        transcodeVideo: shouldTranscodeVideo,
        transcodeAudio: transcodeAudioTrack,
        segmentFormat: this.#requiredSegmentFormat({
          audioCodec: prepared.audioCodec,
          transcodeAudio: transcodeAudioTrack
        }),
        statusMessage: `${statusMessage}\n${transcodeReason}`
      });
      this.#setActiveMediaFile(fileIndex);
      return;
    }

    if (canProbeDirectUrl) {
      const directSucceeded = await this.#tryPlayDirectUrl(prepared.directUrl, {
        statusMessage: Loading.MESSAGES.startingDirectPlayback
      });
      if (directSucceeded) {
        this.#setDirectPlaybackHint(directHintKey, true);
        this.#directPlaybackUnsupportedCache.delete(directRetryKey);
        this.#setActiveMediaFile(fileIndex);
        return;
      }
      this.#setDirectPlaybackHint(directHintKey, false);
      this.#directPlaybackUnsupportedCache.add(directRetryKey);
      this.setStatus(Loading.MESSAGES.fallingBackToTranscode);
      try {
        await this.#playWithProxyTranscode(fileIndex, {
          transport,
          sourceKey: prepared.sourceKey,
          transcodeAudio: false
        });
        this.#setActiveMediaFile(fileIndex);
      } catch (transcodeError) {
        if (!this.#isUnsupportedError(transcodeError)) {
          throw transcodeError;
        }
        this.setStatus(Loading.MESSAGES.fallingBackToVideoTranscode);
        try {
          await this.#playWithProxyTranscode(fileIndex, {
            transport,
            sourceKey: prepared.sourceKey,
            transcodeVideo: true,
            transcodeAudio: false
          });
          this.#setActiveMediaFile(fileIndex);
        } catch (fullTranscodeError) {
          if (!this.#isUnsupportedError(fullTranscodeError)) {
            throw fullTranscodeError;
          }
          this.setStatus(Loading.MESSAGES.preparingHlsVideo);
          await this.#playWithProxyTranscode(fileIndex, {
            transport,
            sourceKey: prepared.sourceKey,
            transcodeVideo: true,
            transcodeAudio: true
          });
          this.#setActiveMediaFile(fileIndex);
        }
      }
      return;
    }

    // WebRTC transport: no direct URL probing possible — go straight to HLS transcode.
    const transcodeAudioTrack =
      shouldTranscodeAudio || !this.#canCopyAudioCodecForHls(prepared.audioCodec);
    await this.#playWithProxyTranscode(fileIndex, {
      transport,
      sourceKey: prepared.sourceKey,
      transcodeVideo: shouldTranscodeVideo,
      transcodeAudio: transcodeAudioTrack,
      segmentFormat: this.#requiredSegmentFormat({
        audioCodec: prepared.audioCodec,
        transcodeAudio: transcodeAudioTrack
      })
    });
    this.#setActiveMediaFile(fileIndex);
  }

  /**
   * Which proxies say they could sustain this file, the one in hand excluded
   * unless `includeCurrent`. The server is told the size of the torrent in hand
   * and names no proxy without the memory for it, save the one in hand when it
   * is included: that one holds the torrent already.
   *
   * Costs one round trip for the whole pool: the server asks every connected
   * proxy over the tunnel it already holds, and each answers from its own
   * startup benchmarks and the description — no torrent, no bytes, no ffmpeg.
   *
   * @param {object | null | undefined} mediaInfo
   * @returns {Promise<string[]>}
   */
  async #proxiesThatCanServe(mediaInfo, { includeCurrent = false, process = "A9", openingResult } = {}) {
    if (!mediaInfo || typeof mediaInfo !== "object") {
      return [];
    }
    const observed = waitTrace.opening?.op(process);
    try {
      const response = await waitTrace.fetch("/api/proxy-clients/can-serve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mediaInfo,
          ...(includeCurrent
            ? { current: this.#proxy?.proxyId ?? null }
            : { exclude: this.#proxy?.proxyId ?? "" }),
          torrent: this.#session?.torrentSize() ?? null
        })
      }, process);
      if (!response.ok) {
        observed?.end("failed", "invalid-result");
        if (observed) openingResult?.(observed);
        return [];
      }
      const payload = await response.json();
      observed?.end(Array.isArray(payload.clients) ? "success" : "failed", Array.isArray(payload.clients) ? undefined : "invalid-result");
      if (observed) openingResult?.(observed);
      return Array.isArray(payload.clients)
        ? payload.clients.map((client) => client.id).filter((id) => typeof id === "string")
        : [];
    } catch {
      observed?.end("failed", "connect-failed");
      if (observed) openingResult?.(observed);
      // silent-ok: an unanswered question is the same as nobody being able to
      // help, and the viewer is told that instead.
      return [];
    }
  }

  /**
   * Before the plan of a file, limit the next transport to the proxies that say
   * they can serve what its name states, when the one in hand is not among them.
   * A proxy that refused in this viewing is left out of them. A page that is
   * limited already asks nothing: that limit comes from what the file was found
   * to be, or from this question, and a name says less. An opening cancelled or
   * replaced while the server is asked ends there, and the name limits nothing.
   * The limit set here is given up when no connection is made within it
   * (`#connectBeyondName`).
   *
   * @param {number} fileIndex
   * @returns {Promise<void>}
   */
  async #preferProxyFromFilename(fileIndex) {
    this.#clearOpeningPrerequisite("A9");
    if (this.#restrictProxiesTo) {
      // An existing pool limit is more authoritative than a new filename hint.
      const opening = waitTrace.opening;
      const operation = opening?.branch("A9", "not-required", opening.capture());
      if (operation) this.#openingCapacity = { operation, current: this.#session.current, fileIndex };
      return;
    }
    const hint = mediaInfoHintFromFilename(this.#fileAt(fileIndex)?.name);
    if (!hint) {
      const opening = waitTrace.opening;
      const operation = opening?.branch("A9", "not-required", opening.capture());
      if (operation) this.#openingCapacity = { operation, current: this.#session.current, fileIndex };

      return;
    }
    const epoch = this.#playbackEpoch;
    const current = this.#session.current;
    let observed;
    const candidates = (await this.#proxiesThatCanServe(hint, { includeCurrent: true,
      ...(waitTrace.enabled ? { openingResult: operation => { observed = operation; } } : {})
    })).filter((id) => !this.#refusedProxiesForThisOpen.has(id));
    if (observed && (this.#cancelRequested || epoch !== this.#playbackEpoch || this.#session.current !== current)) {
      observed.retire();
    }
    this.#throwIfCancelled(epoch);
    if (observed && this.#session.current === current) {
      const opening = waitTrace.opening;
      const effect = observed.available ? observed
        : opening?.branch("A9", "capacity-unknown", opening.capture(), undefined, "unknown");
      if (effect) this.#openingCapacity = { operation: effect, current, fileIndex };
    }
    // A filename is not authoritative. Use the hint only when at least one
    // proxy answers positively; otherwise the actual playback plan decides.
    if (candidates.length === 0 || candidates.includes(this.#proxy?.proxyId)) {
      return;
    }
    this.#logEvt(`filename hints ${hint.width}x${hint.height}${hint.codec ? ` ${hint.codec}` : ""}; trying a proxy that reports capacity`);
    const opening = waitTrace.opening;
    this.#openingPoolMove = opening?.op("A9r", { reason: "route-changed" });
    opening?.retry();
    this.#restrictProxiesToPool(candidates, { fromName: true });
  }

  /**
   * The proxy refused a wait the viewer is in (`no-capacity`): find another proxy
   * for them. The refuser is noted for this viewing, the pool is asked which
   * proxies can serve the file, those that refused are left out, and the next
   * connection is limited to the rest. The caller opens the file again: the
   * opening and the start wait inside their task, a hold or a stall by
   * `#rebuildAtPosition` (`outsideTask`).
   *
   * Nothing is released or closed unless the viewer can be moved: not when
   * the viewer has moved on while the pool was asked, nor, outside a task, when
   * the file cannot be opened again now.
   *
   * From the start of the move until the next proxy's player is made, a
   * terminal answer of the proxy being left ends nothing (`#leavingProxy`) and
   * is held. Before the move returns with the viewer still on that proxy ("no
   * other proxy", or "moved on" when the file cannot be opened again now) the
   * held answer tells the viewer, so the caller's next cancel check ends the
   * attempt; when the viewer is moved, or left that proxy, it is dropped. A
   * move whose attempt was replaced leaves both to the next attempt, which
   * began with them cleared (`#beginPlaybackAttempt`).
   *
   * @param {{ reason?: string, figures?: object | null }} refusal
   * @param {{ outsideTask?: boolean }} [options] - The caller opens the file again
   *   by `#rebuildAtPosition`, which must be able to start.
   * @returns {Promise<"moved" | "no other proxy" | "moved on">} "no other proxy"
   *   also sets `#anotherProxyMayServe` false, so the waits go on asking.
   */
  async #moveToAnotherProxy(refusal, { outsideTask = false } = {}) {
    if (outsideTask && !this.#canRebuildAtPosition()) {
      return "moved on";
    }
    this.#debug("proxy has no place for this video", { why: refusal.reason, figures: refusal.figures });
    const refuser = this.#proxy?.proxyId;
    const epoch = this.#playbackEpoch;
    if (refuser) {
      this.#refusedProxiesForThisOpen.add(refuser);
    }
    // Only what the proxy being left says during this move is held.
    this.#leavingProxy = true;
    this.#heldTerminalAnswer = null;
    const elsewhere = (await this.#proxiesThatCanServe(this.#mediaInfoForOffer, { process: "A16" }))
      .filter((id) => !this.#refusedProxiesForThisOpen.has(id));
    if (epoch !== this.#playbackEpoch) {
      // The attempt was replaced; what it held is not the next one's.
      return "moved on";
    }
    const stays = this.#proxy?.proxyId === refuser;
    if (!stays || (outsideTask && !this.#canRebuildAtPosition())) {
      this.#endMoveWithoutMoving(epoch, stays);
      return "moved on";
    }
    if (elsewhere.length === 0) {
      this.#anotherProxyMayServe = false;
      this.#endMoveWithoutMoving(epoch, true);
      return "no other proxy";
    }
    this.#heldTerminalAnswer = null;
    this.#debug("retrying the file on another proxy that can serve it", { candidates: elsewhere });
    // Released on the refuser while its connection is still open.
    this.#session.releaseActiveTranscodeSessions({ reason: "switch-file" });
    this.#restrictProxiesToPool(elsewhere);
    return "moved";
  }

  /**
   * Register the torrent being opened with a proxy, and with the next one while
   * one refuses it for want of memory (`no-capacity`).
   *
   * The server is asked for a proxy with every refuser named as tried, and with
   * every proxy that could not be connected to on an earlier turn. It ends:
   * each turn adds one proxy to those that refused, and one that is given again
   * ends it. When no connection to another one can be made, whatever the
   * failure, the last refusal is thrown. An opening that was cancelled or
   * replaced meanwhile ends with an `AbortError`, also when the proxy took the
   * torrent.
   *
   * @param {{ onConnecting?: (proxyId: string) => void }} [options]
   * @returns {Promise<{ transport: import("../../domain/proxy-transport.js").ProxyTransport, sourceKey: string }>}
   */
  async #registerTorrent({ onConnecting } = {}) {
    this.#clearOpeningPrerequisite("A4");
    const epoch = this.#playbackEpoch;
    let refusal = null;
    const unreachable = [];
    let openingRetry;
    let refusedDemand;
    for (;;) {
      let transport;
      const opening = waitTrace.opening;
      let nextDemand;
      try {
        if (openingRetry && opening?.isCurrent(refusedDemand)) {
          opening.retry();
          nextDemand = opening.capture();
        }
        transport = await this.#acquireTransport({
          onConnecting,
          tried: refusal
            ? [...[...this.#refusedProxiesForThisOpen].map((id) => ({ id, error: "no-capacity" })), ...unreachable]
            : [],
          onUnreachable: (proxy) => unreachable.push(proxy)
        });
      } catch (error) {
        this.#finishCapacityRetry(openingRetry, error, epoch);
        this.#throwIfCancelled(epoch);
        if (!refusal || error?.name === "AbortError" || error?.code === "SERVER_FULL") {
          throw error;
        }
        break;
      }
      if (openingRetry && (epoch !== this.#playbackEpoch || this.#cancelRequested)) {
        openingRetry?.retry("discard", "stale-result", { outcome: "cancelled" });
        openingRetry?.end("cancelled", "stale-result");
      }
      this.#throwIfCancelled(epoch);
      if (!transport) {
        openingRetry?.end("failed", "no-proxy");
        throw viewerError(Loading.MESSAGES.noProxyAndNoWebseed);
      }
      const asked = this.#proxy?.proxyId;
      try {
        const replacement = openingRetry;
        const onOpeningDispatch = replacement && nextDemand ? ({ demand, request }) => {
          if (demand.attempt === nextDemand.attempt && opening.isCurrent(demand)) {
            replacement.associate(demand);
            replacement.retry("dispatch", "capacity-refused", { attempt: demand.attempt.id, request });
          }
        } : undefined;
        const sourceKey = await this.#session.registerSourceOnProxy(transport, onOpeningDispatch);
        this.#throwIfCancelled(epoch);
        openingRetry?.end("success");
        return { transport, sourceKey };
      } catch (error) {
        if (error?.outcome !== "no-capacity") {
          this.#finishCapacityRetry(openingRetry, error, epoch);
          throw error;
        }
        if (openingRetry && (epoch !== this.#playbackEpoch || this.#cancelRequested)) {
          this.#finishCapacityRetry(openingRetry, error, epoch);
        }
        this.#throwIfCancelled(epoch);
        const again = refusal !== null && this.#refusedProxiesForThisOpen.has(asked);
        refusal = error;
        if (!asked || again) {
          break;
        }
        openingRetry?.end("failed", "capacity-refused");
        refusedDemand = opening?.capture();
        openingRetry = this.#observeCapacityRetry(opening, refusedDemand);
        this.#refusedProxiesForThisOpen.add(asked);
        this.#leaveProxy();
      }
    }
    // Retry reads the torrent again: no file has been chosen that it could resume.
    if (this.#sourceFlowHasNoFile()) {
      this.#resumeState = { restartSource: this.#sourceFlow };
    }
    openingRetry?.end("failed", "no-proxy");
    throw refusal;
  }

  #observeCapacityRetry(opening, demand) {
    if (!demand) return undefined;
    const retry = opening.op("A16", { reason: "capacity-refused", demand });
    retry?.retry("arm", "capacity-refused", { attempt: demand.attempt.id });
    retry?.retry("wake", "capacity-refused", { attempt: demand.attempt.id });
    return retry;
  }

  #finishCapacityRetry(retry, error, epoch) {
    if (!retry) return;
    const cancelled = this.#isAbortError(error) || this.#cancelRequested || epoch !== undefined && epoch !== this.#playbackEpoch;
    if (cancelled) retry.retry("discard", "stale-result", { outcome: "cancelled" });
    retry.end(cancelled ? "cancelled" : "failed", cancelled ? "stale-result" : "connect-failed");
  }

  /**
   * End a move to another proxy that did not move the viewer
   * (`#moveToAnotherProxy`). The answers of the proxy the attempt is on count
   * again; a terminal answer held during the move tells the viewer now if the
   * viewer `stays` on the proxy that gave it, and is dropped otherwise.
   *
   * @param {number} epoch - The attempt of the move, still the live one.
   * @param {boolean} stays - The viewer is still on the proxy that refused.
   * @returns {void}
   */
  #endMoveWithoutMoving(epoch, stays) {
    this.#leavingProxy = false;
    const held = this.#heldTerminalAnswer;
    this.#heldTerminalAnswer = null;
    if (held === null || !stays) {
      return;
    }
    this.#logEvt(`the move ended on the proxy that cannot make the output (${held}) — telling the viewer`);
    this.#onPlayerUnrecoverable(held, epoch, { outputTerminal: true });
  }

  /**
   * Limit the next transport to proxies that answered they can serve this file.
   *
   * @param {string[]} proxyIds
   * @param {{ fromName?: boolean }} [options] - `fromName`: they were named for
   *   what the file's name says, not for what the file was found to be.
   * @returns {void}
   */
  #restrictProxiesToPool(proxyIds, { fromName = false } = {}) {
    this.#restrictProxiesTo = proxyIds;
    this.#restrictionFromName = fromName;
    this.#leaveProxy();
  }

  /**
   * Close the connection in hand, and give up on one being made: the next
   * request for a transport asks the server for a proxy.
   *
   * @returns {void}
   */
  #leaveProxy() {
    this.#abandonTransportAcquisition();
    try {
      this.#proxy?.close();
    } catch {
      // silent-ok: a connection that is already gone needs no closing, and this
      // one is being replaced either way — the failure carries no information.
    }
    this.#proxy = null;
    this.#transport = null;
    this.#openingTransport?.owner?.retire();
    this.#openingTransport = undefined;
  }

  /**
   * The infohash of the film being opened, or "".
   *
   * The one name a proxy and this page share for a film: a magnet and a
   * `.torrent` describing the same content carry it identically, which is why
   * the proxy keys its sources by it too. Used to prefer a proxy that is already
   * downloading this film — see `chooseBestProxy`.
   *
   * @returns {string}
   */
  #currentInfoHash() {
    const current = this.#session?.current;
    const parsed = typeof current?.infoHashHex === "string" ? current.infoHashHex.trim() : "";
    if (/^[0-9a-f]{40}$/i.test(parsed)) {
      return parsed.toLowerCase();
    }
    // A magnet is opened before anything is parsed, and carries the hash itself.
    // Before anything is opened at all — the connection taken as the page
    // opens — the address names the film a refresh or a shared link is for.
    const source = current?.sourceType === "magnet" && typeof current.sourceValue === "string"
      ? current.sourceValue
      : current ? "" : readUrlState(location.search).magnet;
    const magnet = /xt=urn:btih:([0-9a-z]{40})/i.exec(source);
    return magnet ? magnet[1].toLowerCase() : "";
  }

  /** What a choice of a proxy is told about the film in hand. */
  #filmForChoice() {
    return { infoHash: this.#currentInfoHash(), torrent: this.#session?.torrentSize() ?? null };
  }

  /**
   * Make sure the proxy in hand is the right one for the film about to be
   * opened, and change it if it is not.
   *
   * WHY THIS EXISTS. A proxy is taken the moment the page opens. When the
   * address names a film (a refresh, a shared link) that choice already knows
   * its infohash; when the viewer then drops a `.torrent` or pastes a magnet,
   * it was made with no film in hand, and `#acquireTransport` returns that
   * same connection to everyone who asks afterwards.
   *
   * The page moves only for one of two reasons: another proxy holds this film
   * and has room while the one in hand does not hold it (torrent-tv/meta#36),
   * or the one in hand has no memory for the torrent and another has
   * (torrent-tv/meta#588). A difference in load alone is not worth a reconnect.
   *
   * Field 2026-09-13: two viewers opened one film 76 seconds apart and landed
   * on two different proxies, each of which downloaded and encoded it
   * separately. The second could have joined the first for the cost of an
   * encode.
   *
   * Called before the torrent is handed to a proxy, which is the last moment
   * that is still cheap: what is warmed by then is one connection, 232 ms
   * measured. After it, the torrent is added, peers are found, metadata is
   * fetched and header pieces are downloaded — and all of that is lost on a
   * change.
   *
   * An opening that was cancelled or replaced while the server was asked ends
   * with an `AbortError` and leaves the connection in hand.
   *
   * @returns {Promise<void>}
   */
  async #useProxyForTheFilm() {
    const infoHash = this.#currentInfoHash();
    const opening = waitTrace.opening;
    this.#clearOpeningPrerequisite("A3");
    if (!infoHash || !this.#proxy) {
      if (this.#openingSource?.owner) opening?.branch("A3", "not-required", opening.capture(), this.#openingSource.owner.resource);
      return;
    }
    const epoch = this.#playbackEpoch;
    const holderDemand = opening?.capture();
    const holder = opening?.op("A3", { demand: holderDemand });
    const holderSource = opening ? this.#session.current : undefined;
    const holderConnection = opening ? this.#transport?.connection : undefined;
    let answered;
    const wanted = await this.#proxySelector.betterProxyIdFor({
      ...this.#filmForChoice(),
      onlyIds: this.#restrictProxiesTo,
      current: this.#proxy.proxyId
    }, holder ? result => { answered = result; } : undefined);
    if (holder && (this.#cancelRequested || epoch !== this.#playbackEpoch)) holder.end("cancelled", "stale-result");
    this.#throwIfCancelled(epoch);
    holder?.end(answered === "failed" ? "failed" : "success",
      answered === "failed" ? "connect-failed" : answered === "empty" ? "no-proxy" : wanted ? "holder-changed" : "no-change");
    if (!wanted) {
      if (holder && holderSource === this.#session.current && holderConnection === this.#transport?.connection) {
        const effect = answered === "failed"
          ? opening.branch("A3", "connect-failed", opening.capture(), undefined, "unknown")
          : holder;
        if (effect) this.#openingHolder = { operation: effect, demand: holderDemand, current: holderSource, connection: holderConnection };
      }
      return;
    }
    this.#logEvt(`proxy ${this.#proxy.proxyId?.slice(0, 8)} is not the best for this film; moving to ${wanted.slice(0, 8)}`);
    this.#openingHolderMove = opening?.op("A3r", { reason: "holder-changed" });
    if (holder) this.#openingHolderPending = { operation: holder, demand: holderDemand, current: holderSource, move: this.#openingHolderMove };
    opening?.retry();
    this.#leaveProxy();
  }

  /**
   * Return the current open transport, or connect a new proxy and create one.
   * Stores the result in `#proxy` / `#transport` for reuse within the same session.
   *
   * Two-stage connect ("prompt-free first"): the first attempt uses only the
   * proxy's PUBLIC addresses, so the browser never touches the local network
   * and never asks for the local-network permission — a same-LAN viewer then
   * connects through the router's public side when it supports looping the
   * packets back inside (most home routers do). Only when that fails does the
   * flow obtain the permission (explainer + one click that makes the browser
   * ask) and retry with the proxy's local addresses included.
   *
   * Callers that arrive while a connection is already being built JOIN it
   * rather than starting a second one. The check above only sees a FINISHED
   * connection, and two callers run concurrently by design — the background
   * warm-up starts when the torrent is opened, the playback flow when a file is
   * picked a moment later — so without this both built one. Measured
   * 2026-08-14: the proxy took two offers 7 ms apart and brought up two full
   * connections with two data channels each; one carried 5 MB, the other 1204
   * bytes and stayed open, unclosed, for the whole session.
   *
   * @param {{ onConnecting?: (proxyId: string) => void, tried?: { id: string, error: string }[], onUnreachable?: (proxy: { id: string, error: string }) => void }} [options]
   *   `onConnecting` fires once a proxy is chosen. `tried` are the proxies the
   *   server is told not to choose; `onUnreachable` is told each proxy that could
   *   not be connected to and was asked another in place of (none on the viewer's
   *   own network). Neither has an effect on a connection in hand or an attempt in
   *   flight.
   * @returns {Promise<import("../../domain/proxy-transport.js").ProxyTransport>}
   */
  async #acquireTransport({ onConnecting, tried = [], onUnreachable } = {}) {
    const opening = waitTrace.opening;
    const demand = opening?.capture();
    const early = demand ? () => {
      if (this.#session?.current?.sourceType === "magnet" && this.#openingFileIndex === null) return;
      this.#observeOpeningCut(opening, demand);
    } : undefined;
    if (this.#transport && (!this.#proxy || this.#proxy.isOpen)) {
      this.#observeHeldTransport(opening, demand);
      early?.();
      return this.#transport;
    }
    const running = this.#transportAcquisition;
    if (running) {
      // Each caller still gets its own progress. The proxy is announced ONCE,
      // the moment it is chosen and before the seconds of connecting — so a
      // joiner arriving after that moment is told what was announced, rather
      // than sitting on "selecting a proxy" for the whole connect. That is the
      // common case, not the rare one: the warm-up announces nothing, and the
      // playback flow joins whenever the viewer finishes choosing an episode.
      if (typeof onConnecting === "function") {
        running.listeners.add(onConnecting);
        if (running.announced !== null) {
          try {
            onConnecting(running.announced);
          } catch {
            // silent-ok: a status line must never break the connect it
            // describes, and the connect continues either way.
          }
        }
      }
      this.#attachOpeningTransport(running, demand);
      early?.();
      return running.promise;
    }
    /** @type {TransportAcquisition} */
    const record = {
      promise: /** @type {any} */ (null),
      listeners: new Set(typeof onConnecting === "function" ? [onConnecting] : []),
      announced: null,
      controller: new AbortController(),
      tried,
      onUnreachable
    };
    if (opening) {
      this.#openingTransport?.owner?.retire();
      this.#openingTransport = undefined;
      record.openingOwner = opening.owner();
      record.openingOperation = opening.op("A2", { resource: record.openingOwner?.resource, demand: null, role: "envelope" });
      record.openingEdges = [];
      record.openingHolderMove = this.#openingHolderMove;
      record.openingHolderPending = this.#openingHolderPending;
      record.openingPoolMove = this.#openingPoolMove;
      if (record.openingPoolMove) record.openingPoolSelection = { source: this.#session.current, file: this.#openingFileIndex };
      this.#attachOpeningTransport(record, demand);
      early?.();
    }
    record.promise = this.#connectTransport(record).then((transport) => {
      if (record.openingOperation) {
        const adopted = this.#openingAcquisitionIsCurrent(record, transport);
        const outcome = adopted ? "success" : "cancelled";
        this.#finishOpeningTransport(record, outcome);
        if (adopted) this.#openingTransport = { operation: record.openingOperation,
          owner: record.openingOwner, connection: record.openingConnection, control: this.#proxy?.openingControlChannel,
          media: this.#proxy?.openingMediaChannel,
          transport, loadingGeneration: this.#captureTransportGeneration, connectionGeneration: transport.captureConnectionGeneration };
        this.#finishOpeningMoves(record, outcome, transport);
      }
      // From here the page's own log goes to the PROXY, which keeps it beside
      // its own on a durable disk. Until now it went to the registry server's
      // standard output, which every release of it destroys — and explaining a
      // failure needs both halves.
      window.__ttvClientLogger?.setProxySink?.({
        isOpen: () => transport.isOpen,
        send: (body) => transport.fetch("/api/client-logs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body
        })
      });
      // MEASURE THE LINK NOW, while the person is still finding their film. The
      // figure used to come only from segments of the film itself, so it did
      // not exist until playback had begun — after every decision that wants
      // it. Best-effort and unawaited: nothing here waits on it.
      void waitTrace.run("A2.5.link-probe", () => measureLink(transport, opening && record.openingOperation
        ? { opening, openingResource: record.openingOperation.resource } : undefined), {
        process: "A2.5",
        traceContext: waitTrace.contextForOperation("A2")
      });
      return transport;
    }, error => {
      const outcome = error?.name === "AbortError" ? "cancelled" : "failed";
      this.#finishOpeningTransport(record, outcome);
      this.#finishOpeningMoves(record, outcome);
      record.openingOwner?.retire();
      if (outcome === "failed" && error instanceof Error) error.isWithoutConnection = true;
      throw error;
    }).finally(() => {
      // Only if it is still ours: an abandoned attempt was replaced long ago
      // and must not clear the connect that replaced it.
      if (this.#transportAcquisition === record) {
        this.#transportAcquisition = null;
      }
    });
    this.#transportAcquisition = record;
    return record.promise;
  }

  #associateOpeningPreparation(opening, demand, direct) {
    const source = this.#session.current;
    const transport = this.#transport;
    const connection = this.#transport?.connection;
    const input = this.#openingSource;
    const owner = input && input.current === source && (!direct || direct.source === source && direct.input === input &&
      opening.sameOpeningDemand(direct.inputDemand, demand)) ? input.owner : null;
    if (owner) {
      if (direct) owner.retain(demand);
      else owner.adopt(demand);
      input.demand = demand;
    }
    // At a direct cut, the old selected connection can contribute only if the
    // same physical handle and both real channels survived native preparation.
    const selected = this.#openingTransport;
    const retainedTransport = !direct || direct.source === source && direct.transport === transport &&
      direct.connection === connection && direct.selected === selected && selected?.connection === connection &&
      this.#proxy === connection && transport?.isOpen && this.#proxy?.openingChannelsHeld &&
      direct.control === this.#proxy.openingControlChannel && direct.control === selected.control;
    if (direct && retainedTransport) {
      selected.owner?.retain(demand);
      selected.operation?.associate(demand);
    }
    const holder = this.#openingHolder;
    const contents = this.#openingContents;
    const sourceKey = direct ? direct.sourceKey : this.#activeSourceKey;
    const holderRetained = retainedTransport && holder && holder.current === source && holder.connection === connection &&
      (!direct || direct.holder === holder && opening.sameOpeningDemand(holder.demand, demand));
    const contentsRetained = retainedTransport && contents && contents.current === source && contents.connection === connection &&
      contents.sourceKey === sourceKey && (!direct || direct.contents === contents && contents.transport === transport &&
        contents.control === direct.control && opening.sameOpeningDemand(contents.demand, demand));
    if (holderRetained) holder.operation.associate(demand);
    if (contentsRetained) contents.operation.associate(demand);
    if (direct && contentsRetained) this.#session.retainOpeningRegistration(transport, demand, sourceKey);
    return { source, owner, holderRetained, contentsRetained };
  }

  #observeOpeningCut(opening, demand, { metadataPending = false } = {}) {
    if (!demand || opening.hasCut("early", demand)) return;
    const { source, owner, holderRetained, contentsRetained } = this.#associateOpeningPreparation(opening, demand);
    const capacity = this.#openingCapacity;
    if (capacity && capacity.current === source && capacity.fileIndex === this.#openingFileIndex) capacity.operation.associate(demand);

    const waiting = (row, reason, suspended = false) => {
      this.#clearOpeningPrerequisite(row);
      const operation = opening.blocked(row, reason, demand, owner?.resource, suspended);
      if (operation) (this.#openingPrerequisites ??= new Map()).set(row, operation);
    };
    opening.state("A5", "unknown", "no-snapshot", demand);
    opening.state("A15", "not-released", "not-reached", demand);
    if (!holderRetained && source?.sourceType !== "magnet") waiting("A3", "dependency-pending");
    if (!this.#activeSourceKey) {
      waiting("A4", "source-pending", true);
      for (const row of ["W2", "W3", "W4", "W5"]) opening.state(row, "not-released", "dependency-pending", demand);
    } else {
      this.#session.retainOpeningRegistration(this.#transport, demand);
      if (metadataPending) {
        opening.state("W3", "unknown", "first-peer-pending", demand);
        opening.state("W4", "blocked", "metadata-pending", demand);
        opening.state("W5", "not-released", "metadata-pending", demand);
      }
    }
    const beforeChoice = this.#openingFileIndex === null && !Number.isSafeInteger(this.#frameFile);
    if (!contentsRetained) waiting("A6", metadataPending ? "metadata-pending" : "source-pending", true);
    const planWait = this.#openingPlanWait;
    const preparingSelectedFile = planWait && planWait.current === source && planWait.fileIndex === this.#openingFileIndex;
    if (preparingSelectedFile) planWait.operation.associate(demand);
    if (beforeChoice || !this.#activeSourceKey || preparingSelectedFile) {
      for (const row of ["P2", "P3", "P4", "P4.1", "P5", "X1"]) {
        opening.state(row, "not-released", "dependency-pending", demand);
      }
    }
    if (!capacity || capacity.current !== source || capacity.fileIndex !== this.#openingFileIndex) {
      waiting("A9", beforeChoice ? "file-not-chosen" : "dependency-pending");
    }
    opening.cut("early", demand);
  }

  // This is observation of the transport already adopted by the product, not
  // a new acquisition. Revisions and seeks can change while the native peer
  // survives. The stored transport generations distinguish A→B→A replacement.
  #observeCurrentFrameTransport() {
    const opening = waitTrace.opening;
    if (!opening) return;
    const frame = this.#currentFrameScope();
    if (!frame || !frame.sourceKey || !Number.isSafeInteger(frame.fileIndex) || frame.fileIndex < 0) return;
    const demand = opening.capture();
    if (!opening.isCurrent(demand) || demand.scope.action !== frame.action.id || demand.scope.revision !== frame.action.revision) return;
    if (this.#frameTransportSource && this.#frameTransportSource !== frame.sourceKey) return;
    this.#frameTransportSource = frame.sourceKey;
    this.#observeHeldTransport(opening, demand, true);
  }

  #observeHeldTransport(opening, demand, frameOnly = false) {
    if (!demand) return;
    const held = this.#openingTransport, transport = this.#transport, proxy = this.#proxy;
    const exact = held?.owner && transport && held.connection === transport.connection && held.operation?.held &&
      held.transport === transport && held.loadingGeneration === this.#captureTransportGeneration &&
      held.connectionGeneration === transport.captureConnectionGeneration;
    const webrtc = exact && !transport.isHttp && proxy && proxy === transport.connection;
    const channelsHeld = Boolean(webrtc && transport.isOpen && proxy.openingChannelsHeld && proxy.openingControlChannel &&
      proxy.openingMediaChannel && proxy.openingMediaChannel === held.media);
    const control = proxy?.openingControlChannel, media = proxy?.openingMediaChannel;
    // The existing ordinary branch also describes HTTP / replacement control.
    // The additional frame witness is stricter: no HTTP or replaced owner is
    // inferred to have retained the earlier native physical connection.
    const positive = frameOnly ? channelsHeld && control === held.control : Boolean(exact && proxy?.openingChannelsHeld !== false);
    const key = JSON.stringify([demand.scope, demand.legacyScope.seekId, demand.attempt.id,
      this.#captureTransportGeneration, transport?.captureConnectionGeneration, held?.operation?.op, positive]);
    const prior = this.#frameTransportObservation;
    if (prior?.key === key && prior.control === control && prior.media === media) return;
    if (frameOnly) {
      this.#frameTransportObservation = { key, control, media };
      if (!positive) {
        opening.state("A2", "unknown", exact ? "dependency-pending" : "before-opt-in", demand);
        return;
      }
      this.#observeOpeningTransport(held.owner, demand, true);
      held.operation.link("retain", demand);
      return;
    }
    if (!exact) {
      opening.state("A2", "unknown", "before-opt-in", demand);
      return;
    }
    this.#observeOpeningTransport(held.owner, demand, positive);
    held.pending?.end("superseded", "stale-result");
    held.pending = undefined;
    if (positive) {
      if (control !== held.control || media !== held.media) {
        const current = opening.op("A2", { demand, phase: "milestone", reason: "already-held" });
        current?.mark("milestone", { mark: "both-open" });
        current?.end("success");
        if (current) { held.operation = current; held.control = control; held.media = media; }
      } else {
        held.operation.link("retain", demand);
      }
      held.operation.work("operations", { provenance: "measured", total: 1, done: 1, remaining: 0 });
      this.#frameTransportObservation = { key, control, media };
    } else {
      held.pending = opening.blocked("A2", "dependency-pending", demand, held.owner?.resource);
    }
  }

  #observeOpeningTransport(owner, demand, held) {
    if (!owner || !demand) return;
    owner.adopt(demand);
    // Missing candidate callbacks are not evidence of zero ICE work. The
    // currently adopted owner is known, but has no observed event for these
    // optional paths. Pending handshakes own their actual unfinished rows.
    for (const row of ["A2.2.4", "A2.2.5"]) {
      owner.missing(row, held ? "workload-unknown" : "dependency-pending", demand);
    }
    if (held) owner.missing("A2.3", "workload-unknown", demand);
    if (!held) {
      for (const row of ["A2.1", "A2.2.1", "A2.2.2", "A2.2.3", "A2.2m", "A2.2c", "A2.3"]) {
        owner.missing(row, "dependency-pending", demand);
      }
      for (const row of ["A2.4.1", "A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5"]) {
        owner.missing(row, "route-undecided", demand);
      }
    }
  }

  #attachOpeningTransport(record, demand) {
    if (!demand || !record.openingOperation) return;
    if (record.openingEdges.length >= 64) {
      waitTrace.opening?.write("loss", { reason: "overflow", count: 1 });
      return;
    }
    const edge = record.openingOperation.link("attach", demand);
    record.openingEdges.push({ edge, demand });
    record.openingHolderMove?.associate(demand);
    record.openingPoolMove?.associate(demand);
    this.#observeOpeningTransport(record.openingOwner, demand, false);
  }

  #finishOpeningTransport(record, outcome) {
    const operation = record?.openingOperation;
    if (!operation) return;
    operation.end(outcome, outcome === "failed" ? "connect-failed" : undefined);
    for (const { edge, demand } of record.openingEdges) {
      const opening = waitTrace.opening;
      const current = outcome === "success" && opening?.isCurrent(demand);
      if (current) this.#observeOpeningTransport(record.openingOwner, demand, true);
      operation.link(current ? "satisfy" : "detach", demand, edge, current ? {} : { reason: "stale-result" });
    }
    record.openingEdges.length = 0;
  }

  #openingAcquisitionIsCurrent(record, transport) {
    return this.#transportAcquisition === record && this.#transport === transport &&
      this.#proxy === record.openingProxy && transport?.connection === record.openingConnection && transport?.isOpen;
  }

  #finishOpeningMoves(record, outcome, transport) {
    if (!record) return;
    const { openingHolderMove: holder, openingHolderPending: proposal, openingPoolMove: pool,
      openingPoolSelection: selection } = record;
    if (!holder && !pool) return;
    // The suggestion/route restriction is not success. Its exact acquisition
    // must have been adopted and its opening demand satisfied first.
    const adopted = outcome === "success" && this.#openingAcquisitionIsCurrent(record, transport);
    const currentHolder = adopted && holder && proposal && holder === this.#openingHolderMove && proposal?.move === holder &&
      proposal.current === this.#session.current;
    const currentPool = adopted && pool && selection && pool === this.#openingPoolMove && selection?.source === this.#session.current &&
      selection.file === this.#openingFileIndex;
    const finish = (operation, current) => operation?.end(current ? "success" :
      outcome === "failed" ? "failed" : "cancelled", current ? undefined : outcome === "failed" ? "connect-failed" : "stale-result");
    finish(holder, currentHolder);
    finish(pool, currentPool);
    if (currentHolder) {
      this.#openingHolder = { operation: proposal.operation, demand: proposal.demand, current: proposal.current, connection: transport.connection };
    }
    if (holder === this.#openingHolderMove) {
      this.#openingHolderMove = undefined;
      this.#openingHolderPending = undefined;
    }
    if (pool === this.#openingPoolMove) this.#openingPoolMove = undefined;
  }

  /**
   * Give up on the connect in flight, if any.
   *
   * The callers already waiting on it keep their promise and its rejection;
   * what stops is its claim on the component — the next request for a
   * transport starts a fresh connect, and this one may no longer adopt the
   * proxy it is building. Without this a connect begun before a cancel stayed
   * the answer given to everyone who asked afterwards, so a cancelled attempt
   * failed the NEXT one too; and one that finished after `#stopPlayback` put a
   * live proxy back on a component that had just torn one down.
   *
   * @returns {void}
   */
  #abandonTransportAcquisition() {
    // The waiters keep the promise; what they stop getting is progress. An
    // abandoned attempt still has a second half to run (the local-address
    // retry), and its status line would otherwise re-label a screen that has
    // moved on.
    this.#finishOpeningTransport(this.#transportAcquisition, "cancelled");
    this.#finishOpeningMoves(this.#transportAcquisition, "cancelled");
    this.#transportAcquisition?.openingOwner?.retire();
    this.#transportAcquisition?.controller.abort();
    this.#transportAcquisition?.listeners.clear();
    this.#transportAcquisition = null;
  }

  /**
   * Build a transport: pick a proxy, connect, adopt it. Where no connection is
   * made within a limit from a file's name, it chooses once more among all
   * (`#connectBeyondName`). The single flight behind {@link #acquireTransport}
   * — never call it directly, or the duplicate-connection it exists to prevent
   * comes back.
   *
   * @param {TransportAcquisition} record - This attempt: who is waiting on it,
   *   and what has been announced to them. The same object the component holds
   *   while the attempt is current, so identity answers "is this still the
   *   attempt in flight".
   * @returns {Promise<import("../../domain/proxy-transport.js").ProxyTransport>}
   */
  async #connectTransport(record) {
    const opening = waitTrace.opening;
    const openingResource = record.openingOperation?.resource;
    const retryOpeningTransport = record.openingOwner ? () => {
      record.openingOwner.resetTransport();
      const prior = record.openingEdges.at(-1)?.demand;
      if (prior && opening.isCurrent(prior)) {
        opening.retry();
        this.#attachOpeningTransport(record, opening.capture());
      }
    } : undefined;
    const traceContext = waitTrace.contextForOperation("A2");
    const onConnecting = (proxyId) => {
      record.announced = proxyId;
      for (const listener of record.listeners) {
        try {
          listener(proxyId);
        } catch {
          // silent-ok: as above — a listener that throws costs a line of text,
          // not the connection.
        }
      }
    };
    // Close stale proxy if present. Its transport object stays: `#adoptProxy`
    // swaps the new connection into it, so whatever holds it (the loader of a
    // player the reconnect ladder keeps) goes on over the new one. A caller
    // that wants a new object drops the old one first.
    if (this.#proxy) {
      this.#proxy.close();
      this.#proxy = null;
    }
    const unreached = [];
    const onUnreachable = (one) => {
      unreached.push(one);
      record.onUnreachable?.(one);
    };
    let proxy;
    try {
      // Attempt 1: public addresses only — never triggers the permission
      // question. Shorter timeout: either the public path works within
      // seconds or it never will.
      proxy = await this.#proxySelector.chooseBestProxy({
        allowPrivateCandidates: false,
        connectTimeoutMs: 12_000,
        onConnecting,
        signal: record.controller.signal,
        ...this.#filmForChoice(),
        onlyIds: this.#restrictProxiesTo,
        tried: record.tried,
        onUnreachable,
        openingResource, openingRetry: retryOpeningTransport
      });
      if (record.openingOwner) {
        // A usable public-only transport actually bypassed the entire permission path.
        for (const row of ["A2.4.1", "A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5"]) {
          opening.branch(row, "route-not-used", null, record.openingOwner.resource);
        }
      }
    } catch (publicOnlyError) {
      this.#throwIfCancelled();
      // Checked separately from cancellation: playback can be torn down
      // without a cancel (an error screen, a reset, the page going away), and
      // the local path's next step puts a permission explainer on the screen.
      // Asking for a network permission on behalf of an attempt nobody is
      // waiting for is worse than merely wasteful.
      this.#throwIfAbandoned(record);
      // No other proxy and no permission helps when the server has no place for the page.
      if (publicOnlyError?.code === "SERVER_FULL") throw publicOnlyError;
      if (publicOnlyError?.code === "NO_PROXY_AVAILABLE") {
        return this.#connectBeyondName(record, unreached, publicOnlyError, retryOpeningTransport);
      }
      const lanProbeUrl =
        publicOnlyError instanceof Error && typeof publicOnlyError.lanProbeUrl === "string"
          ? publicOnlyError.lanProbeUrl
          : null;
      const endLocalRetry = waitTrace.open("A2.4.local-network-retry", {
        process: "A2.4", proxyId: record.announced ?? null,
        publicOnlyError: String(publicOnlyError?.message ?? publicOnlyError)
      }, traceContext);
      const demand = record.openingEdges?.at(-1)?.demand ?? null;
      const reason = opening && this.#proxySelector.openingLivenessFailed(publicOnlyError) ? "liveness-failed" : "connect-failed";
      const local = opening?.op("A2.4", { ...(openingResource ? { resource: openingResource } : {}), demand, reason });
      try {
        this.#logEvt(`public-only connect failed (${publicOnlyError?.message ?? publicOnlyError}); trying local path`);
        await this.#ensureLocalNetworkPermission(lanProbeUrl, traceContext, local, demand, record.openingOwner);
        this.#throwIfCancelled();
        this.#throwIfAbandoned(record);
        // Attempt 2: all addresses, permission (when the browser has such a
        // mechanism) obtained above.
        retryOpeningTransport?.();
        proxy = await this.#proxySelector.chooseBestProxy({
          allowPrivateCandidates: true,
          onConnecting,
          signal: record.controller.signal,
          ...this.#filmForChoice(),
          onlyIds: this.#restrictProxiesTo,
          tried: record.tried,
          onUnreachable,
          openingResource, openingRetry: retryOpeningTransport
        });
        local?.end("success");
        endLocalRetry({ outcome: "connected" });
      } catch (error) {
        local?.end(error?.name === "AbortError" ? "cancelled" : "failed", "connect-failed");
        endLocalRetry({ outcome: error?.name === "AbortError" ? "cancelled" : "error",
          error: String(error?.message ?? error) });
        if (error?.code === "SERVER_FULL") throw error;
        // silent-ok: the error goes to `#connectBeyondName`, which throws it, or
        // logs that the limit is given up.
        return this.#connectBeyondName(record, unreached, error, retryOpeningTransport);
      }
    }
    // Adopting now would hand a live proxy to a component that has torn its
    // own down, so the connection is closed rather than left running.
    if (this.#transportAcquisition !== record) {
      proxy.close();
      this.#throwIfAbandoned(record);
    }
    const transport = this.#adoptProxy(proxy);
    if (record.openingOperation) {
      record.openingProxy = proxy;
      record.openingConnection = transport.connection;
    }
    return transport;
  }

  /**
   * No connection was made within the limit of an attempt. A limit that comes
   * from a file's name is given up, and a proxy is chosen once more among all,
   * the ones not reached and the ones that refused in this viewing
   * (`no-capacity`) named as tried, each proxy at most once. Any other limit
   * stays, and the error is thrown as it is.
   *
   * @param {TransportAcquisition} record
   * @param {{ id: string, error: string }[]} unreached - Those the attempt could
   *   not connect to and asked another in place of.
   * @param {unknown} error - Why there is no connection.
   * @returns {Promise<import("../../domain/proxy-transport.js").ProxyTransport>}
   */
  async #connectBeyondName(record, unreached, error, openingRetry) {
    if (this.#restrictProxiesTo === null || !this.#restrictionFromName || error?.name === "AbortError") {
      throw error;
    }
    this.#throwIfCancelled();
    this.#throwIfAbandoned(record);
    this.#logEvt("the proxies the file's name suggests cannot take it; choosing among all");
    this.#restrictProxiesTo = null;
    // One on the viewer's own network is not asked another in place of, so it is not among `unreached`.
    const last = record.announced;
    const local = last === null || unreached.some(({ id }) => id === last)
      ? [] : [{ id: last, error: String(error?.message ?? error) }];
    const refused = [...this.#refusedProxiesForThisOpen].map((id) => ({ id, error: "no-capacity" }));
    const tried = [...record.tried, ...unreached, ...local, ...refused];
    record.tried = tried.filter((one, index) => tried.findIndex(({ id }) => id === one.id) === index);
    record.openingPoolMove?.mark("milestone", { mark: "branch-selected", reason: "route-changed" });
    openingRetry?.();
    return this.#connectTransport(record);
  }

  /**
   * Stop a connect attempt that is no longer the one in flight.
   *
   * Thrown as an `AbortError` because that is what every call site already
   * recognises as "this attempt was superseded" and swallows without putting an
   * error screen in front of the viewer.
   *
   * @param {TransportAcquisition} record
   * @returns {void}
   */
  #throwIfAbandoned(record) {
    if (this.#transportAcquisition === record) {
      return;
    }
    const abandoned = new Error("Proxy connect abandoned.");
    abandoned.name = "AbortError";
    throw abandoned;
  }

  /**
   * Bind a freshly connected proxy as the active transport: wire the
   * connection-loss handler, remember the connection descriptor for
   * auto-reconnect, and either reuse the existing transport object (swapping
   * its inner proxy in place, so the running HLS loader / torrent-session keep
   * their reference — seamless reconnect) or create one on first connect.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy} proxy
   * @returns {import("../../domain/proxy-transport.js").ProxyTransport}
   */
  #adoptProxy(proxy) {
    // Nothing else closes a connection this one replaces. The reconnect flow
    // adopts a fresh proxy over a dead one, where closing is a no-op; a live
    // one being replaced is the case that leaked, and a leaked connection keeps
    // its channels, its keepalives and its ICE alive on both machines for as
    // long as the page is open.
    if (this.#proxy && this.#proxy !== proxy) {
      try {
        // Retired, not merely closed: whatever is still waiting on it is
        // answered at once as replaced, so the player asks again on the new
        // connection instead of waiting out a request nobody will answer.
        this.#proxy.retire();
      } catch (error) {
        // Already gone — the point was that it is not left open. Said out loud
        // all the same: a connection that refuses to close is exactly the shape
        // of the leak this block exists to prevent, and it kept its channels,
        // its keepalives and its ICE alive on both machines when it happened.
        console.debug(
          `[torrent-tv][transport] the replaced connection would not close ` +
          `(sig=${this.#proxy?.signalSessionId ?? "-"} proxy=${this.#proxy?.proxyId ?? "-"}): ` +
          `${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    // Surface a mid-playback loss of this connection (auto-reconnect flow). A
    // close() by #stopPlayback never fires this.
    proxy.onConnectionLost = () => this.#onTransportLost(proxy);
    // The control association alone ended while the media one is open.
    proxy.onControlEnded = () => this.#onControlEnded(proxy);
    // A connection that stays open and stops delivering. Not a loss: a second
    // connection is raised beside it and adopted only once it has proved itself.
    proxy.onDeliveryStalled = () => this.#onDeliveryStalled(proxy);
    proxy.onDeliveryResumed = () => this.#onDeliveryResumed(proxy);
    // Stamp the forwarded log with the connection that is about to carry the
    // session. The connection announces itself as soon as its offer has an id, which
    // is what covers the connect phase; this is the correction, for the case
    // where the one that got there first is not the one being used.
    if (proxy.signalSessionId) {
      try {
        window.__ttvClientLogger?.setSignalSession?.(proxy.signalSessionId);
      } catch {
        // silent-ok: the forwarder is a debugging aid; playback must not depend
        // on a diagnostic being tagged.
      }
    }
    this.#frameTailSamples = [];
    this.#frameTailCandidate = null;
    if (waitTrace.enabled) {
      const reconnect = proxy.openingReconnect;
      if (reconnect && proxy.isOpen) {
        this.#openingTransport?.owner?.retire();
        this.#openingTransport = { ...reconnect, connection: proxy, control: proxy.openingControlChannel, media: proxy.openingMediaChannel };
        const demand = waitTrace.opening?.capture();
        if (demand) {
          reconnect.operation.associate(demand);
          this.#observeOpeningTransport(reconnect.owner, demand, true);
        }
      }
    }
    this.#proxy = proxy;
    this.#tunnelWatch.start();
    if (this.#transport && !this.#transport.isHttp) {
      this.#transport.replaceWebRtcProxy(proxy);
    } else {
      this.#transport = ProxyTransport.fromWebRtc(proxy);
    }
    if (this.#openingTransport?.connection === proxy && proxy.openingReconnect) {
      Object.assign(this.#openingTransport, { transport: this.#transport, loadingGeneration: this.#captureTransportGeneration,
        connectionGeneration: this.#transport.captureConnectionGeneration });
    }
    this.#lastProxyDescriptor = {
      proxyId: proxy.proxyId,
      proxyLocalPort: proxy.proxyLocalPort,
      allowPrivateCandidates: proxy.allowsPrivateCandidates
    };
    return this.#transport;
  }

  /**
   * Make sure the browser lets this page reach the proxy's local address.
   * No-op when the browser has no such permission mechanism (Firefox), or the
   * permission is already granted. Otherwise walks the user through it:
   * an explainer + an "Allow" button whose click performs the local request
   * that makes the browser show its own permission question; a denied state
   * shows guidance and a "Check again" button.
   *
   * @param {string | null} lanProbeUrl - `http://<proxy-lan-ip>:<port>/healthz`, when known.
   * @returns {Promise<void>}
   */
  async #ensureLocalNetworkPermission(lanProbeUrl, traceContext, local, demand, owner) {
    const opening = waitTrace.opening;
    const observe = opening && local ? row => opening.op(row, { resource: local.resource, demand }) : null;
    const skipped = opening && owner ? reason => {
      for (const row of ["A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5"]) {
        if (!owner.hasObserved(row)) opening.branch(row, reason, demand, owner.resource);
      }
    } : undefined;
    for (;;) {
      this.#throwIfCancelled();
      const query = observe?.("A2.4.1");
      const state = await waitTrace.run("A2.4.1.query-local-network-permission",
        () => queryLocalNetworkPermission(), { process: "A2.4.1", traceContext });
      if (query) {
        const reason = state === "granted" || state === "denied" || state === "prompt" || state === "unsupported"
          ? `permission-${state}` : "invalid-result";
        query.end(reason === "invalid-result" ? "failed" : "success", reason);
      }
      waitTrace.event("A2.4.permission-state", { process: "A2.4.1", state }, traceContext);
      if (state === "unsupported" || state === "granted") {
        skipped?.("route-not-used");
        return;
      }
      if (!lanProbeUrl) {
        // No local address was met, so the permission is not what is missing.
        // Proceed; the attempt itself will succeed or fail on its own.
        skipped?.("no-local-address");
        return;
      }
      if (state === "prompt") {
        const prompt = observe?.("A2.4.2");
        await waitTrace.run("A2.4.2.show-local-network-permission-explainer", () =>
          {
            this.setStatus(Loading.MESSAGES.lanPermissionExplainer);
            prompt?.mark("milestone", { mark: "prompt-published" });
            prompt?.end("success");
          },
        { process: "A2.4.2", traceContext });
        const allow = observe?.("A2.4.3");
        await waitTrace.run("A2.4.3.wait-for-local-network-allow-click", () =>
          this.#waitForActionClick(Loading.MESSAGES.lanAllowButton, allow),
        { process: "A2.4.3", traceContext });
        this.#throwIfCancelled();
        const gesture = observe?.("A2.4.4");
        const responded = await waitTrace.run("A2.4.4.request-local-network-permission", async () => {
          this.setStatus(Loading.MESSAGES.lanPermissionWaiting);
          return probeLocalNetwork(lanProbeUrl);
        }, { process: "A2.4.4", traceContext });
        gesture?.mark("milestone", { mark: "actual-permission" });
        gesture?.end(responded ? "success" : "failed", responded ? undefined : "invalid-result");
        continue; // re-check the permission state
      }
      // denied — the browser will not ask again; guide to the site settings.
      const recheck = observe?.("A2.4.5");
      recheck?.retry("arm", "external-choice");
      await waitTrace.run("A2.4.5.wait-for-local-network-permission-check-again", async () => {
        this.setStatus(Loading.MESSAGES.lanPermissionDenied);
        return this.#waitForActionClick(Loading.MESSAGES.lanCheckAgainButton, recheck, true);
      }, { process: "A2.4.5", traceContext });
    }
  }

  /**
   * Show the loading view's action button with `label` and resolve on click.
   * The button is hidden again afterwards. The end of the attempt
   * is honoured: the wait ends and the caller's next #throwIfCancelled throws.
   *
   * @param {string} label
   * @returns {Promise<void>}
   */
  #waitForActionClick(label, opening, retry = false) {
    return new Promise((resolve) => {
      const button = this.#actionButton;
      button.textContent = label;
      button.hidden = false;
      const cancelPoll = setInterval(() => {
        if (this.#cancelRequested) {
          opening?.end("cancelled");
          finish();
        }
      }, 250);
      const onClick = () => {
        if (retry) opening?.retry("wake", "external-choice");
        opening?.mark("milestone", { mark: "viewer-click" });
        opening?.end("success");
        finish();
      };
      const finish = () => {
        clearInterval(cancelPoll);
        button.removeEventListener("click", onClick);
        button.hidden = true;
        resolve();
      };
      button.addEventListener("click", onClick);
    });
  }

  /**
   * @param {number} fileIndex
   * @param {{ sourceKey?: string, audioCodec?: string, videoCodec?: string }} prepared
   * @returns {string}
   */
  #buildDirectRetryCacheKey(fileIndex, prepared) {
    const sourceKey = typeof prepared?.sourceKey === "string" ? prepared.sourceKey : "";
    const audioCodec = typeof prepared?.audioCodec === "string" ? prepared.audioCodec : "";
    const videoCodec = typeof prepared?.videoCodec === "string" ? prepared.videoCodec : "";
    return `${sourceKey}:${fileIndex}:${audioCodec}:${videoCodec}`;
  }

  /**
   * @param {{ audioCodec?: string, videoCodec?: string, mode?: string }} prepared
   * @returns {string}
   */
  #buildDirectPlaybackHintKey(prepared) {
    const audioCodec = typeof prepared?.audioCodec === "string" ? prepared.audioCodec : "";
    const videoCodec = typeof prepared?.videoCodec === "string" ? prepared.videoCodec : "";
    const mode = typeof prepared?.mode === "string" ? prepared.mode : "";
    return `${this.#getBrowserProfileKey()}:${audioCodec}:${videoCodec}:${mode}`;
  }

  /**
   * @returns {string}
   */
  #getBrowserProfileKey() {
    const ua = typeof navigator?.userAgent === "string" ? navigator.userAgent : "";
    const platform = typeof navigator?.platform === "string" ? navigator.platform : "unknown-platform";
    const browser = this.#extractBrowserMajor(ua);
    return `${browser}:${platform}`;
  }

  /**
   * @param {string} userAgent
   * @returns {string}
   */
  #extractBrowserMajor(userAgent) {
    const ua = typeof userAgent === "string" ? userAgent : "";
    const patterns = [
      { name: "Edge", regex: /Edg\/(\d+)/ },
      { name: "Chrome", regex: /Chrome\/(\d+)/ },
      { name: "Firefox", regex: /Firefox\/(\d+)/ },
      { name: "Safari", regex: /Version\/(\d+).+Safari/ }
    ];
    for (const pattern of patterns) {
      const match = ua.match(pattern.regex);
      if (match) {
        return `${pattern.name}-${match[1]}`;
      }
    }
    return "Unknown";
  }

  /**
   * @param {string} key
   * @returns {"supported" | "unsupported" | "unknown"}
   */
  #getDirectPlaybackHint(key) {
    const entry = this.#directPlaybackHints.get(key);
    if (!entry || typeof entry !== "object") {
      return "unknown";
    }
    if (Date.now() - entry.updatedAt > DIRECT_PLAYBACK_HINT_TTL_MS) {
      this.#directPlaybackHints.delete(key);
      this.#persistDirectPlaybackHints();
      return "unknown";
    }
    return entry.directSupported === true ? "supported" : "unsupported";
  }

  /**
   * @param {string} key
   * @param {boolean} supported
   */
  #setDirectPlaybackHint(key, supported) {
    this.#directPlaybackHints.set(key, {
      directSupported: supported,
      updatedAt: Date.now()
    });
    this.#trimDirectPlaybackHints();
    this.#persistDirectPlaybackHints();
  }

  #trimDirectPlaybackHints() {
    if (this.#directPlaybackHints.size <= DIRECT_PLAYBACK_HINTS_MAX_ENTRIES) {
      return;
    }
    const sortedEntries = Array.from(this.#directPlaybackHints.entries()).sort(
      (left, right) => left[1].updatedAt - right[1].updatedAt
    );
    const removeCount = sortedEntries.length - DIRECT_PLAYBACK_HINTS_MAX_ENTRIES;
    for (let index = 0; index < removeCount; index += 1) {
      this.#directPlaybackHints.delete(sortedEntries[index][0]);
    }
  }

  #loadDirectPlaybackHints() {
    if (typeof window === "undefined" || !window.localStorage) {
      return;
    }
    try {
      const raw = window.localStorage.getItem(DIRECT_PLAYBACK_HINTS_STORAGE_KEY);
      if (!raw) {
        return;
      }
      const payload = JSON.parse(raw);
      if (!Array.isArray(payload)) {
        return;
      }
      for (const item of payload) {
        if (!Array.isArray(item) || item.length !== 2) {
          continue;
        }
        const [key, value] = item;
        if (typeof key !== "string" || !value || typeof value !== "object") {
          continue;
        }
        const updatedAt = Number(value.updatedAt);
        const directSupported = value.directSupported === true;
        if (!Number.isFinite(updatedAt) || updatedAt <= 0) {
          continue;
        }
        this.#directPlaybackHints.set(key, { updatedAt, directSupported });
      }
      this.#trimDirectPlaybackHints();
    } catch (error) {
      // The cache is best-effort, but a cache that quietly never loads means
      // every open re-probes the codecs and nothing says why.
      console.debug(
        `[torrent-tv][codec] stored playback hints could not be read (${error instanceof Error ? error.message : String(error)}); starting from none`
      );
    }
  }

  #persistDirectPlaybackHints() {
    if (typeof window === "undefined" || !window.localStorage) {
      return;
    }
    try {
      const payload = JSON.stringify(Array.from(this.#directPlaybackHints.entries()));
      window.localStorage.setItem(DIRECT_PLAYBACK_HINTS_STORAGE_KEY, payload);
    } catch (error) {
      // Usually a full or refused storage (private windows refuse writes).
      // Worth a word: the effect is that codec probing never gets cheaper, and
      // that is otherwise invisible.
      console.debug(
        `[torrent-tv][codec] playback hints could not be stored (${error instanceof Error ? error.message : String(error)})`
      );
    }
  }

  /**
   * @param {string} directUrl
   * @param {{ statusMessage: string, progress: number }} options
   * @returns {Promise<boolean>}
   */
  async #tryPlayDirectUrl(directUrl, options) {
    this.#renewFrameAttempt();
    const observed = waitTrace.opening?.op("A17");
    const endTrace = waitTrace.open("A17.direct-play");
    this.setStatus(options.statusMessage);
    try {
      await this.#session.playFromUrl(this.#videoElement, directUrl);
      await this.#ensureVideoReady();
      observed?.end("success");
      endTrace({ outcome: "supported" });
      return true;
    } catch (error) {
      observed?.end(this.#isAbortError(error) ? "cancelled" : "failed", this.#isUnsupportedError(error) ? "unsupported" : undefined);
      if (!this.#isUnsupportedError(error)) {
        endTrace({ outcome: "error", error: String(error?.message ?? error) });
        throw error;
      }
      endTrace({ outcome: "unsupported" });
      return false;
    }
  }

  /** @param {number} fileIndex */
  #startSubtitlesForVideo(fileIndex) {
    const endTrace = waitTrace.open("A14.start-subtitles", { fileIndex });
    void this.#subtitlePlayback.loadForVideo(fileIndex).then(() => endTrace({ outcome: "reported" }), e => {
      endTrace({ outcome: this.#isAbortError(e) ? "cancelled" : "error", error: String(e?.message ?? e) });
      if (!this.#isAbortError(e)) {
        console.warn("[torrent-tv][subtitles] load failed:", e);
      }
    });
  }

  /**
   * @param {number} fileIndex
   */
  #setActiveMediaFile(fileIndex) {
    this.#writeActiveFile(fileIndex);
    this.#openingFileIndex = null;
    // A shareable link for what's playing (the address bar cleaned the source
    // param on load). Same source for every file of the torrent.
    document.dispatchEvent(
      new CustomEvent(PLAYER_EVENTS.SET_SHARE_LINK, {
        detail: { url: this.#buildShareUrl() }
      })
    );
    this.#reflectRecordInUrl();
    this.#publishAudioTracks();
  }

  /**
   * Move the player to the quality rung the proxy asked for, having first asked
   * the proxy to make one ready. The quality is always the automatic choice
   * (roadmap item 98): nothing on the page picks a rung, so every move here is
   * the proxy's.
   *
   * The rung does not exist until it is asked for: its encoder starts from
   * nothing and its first segment takes as long as it takes — 15 988 ms
   * measured on 2026-08-11. Switching first and waiting second puts that wait
   * on screen as a spinner. Asking first puts it behind the picture that is
   * still playing, and the switch happens when there is something to switch to.
   *
   * READY is the proxy's answer that the piece the player will ask for next is
   * closed on the rung — not that the whole film has been made.
   *
   * THEN THE CUSHION, for a move that is not urgent — a step up, or a move to a
   * smaller picture on screen: the switch waits until the viewer holds the
   * cushion this file needs (`minimumBufferSeconds`, stated by the proxy). A
   * move asked for because the viewer's buffer would run dry before anything
   * else could arrive is made at once: a cushion that is shrinking would be
   * waited for for ever. A file for which the proxy has stated no cushion yet
   * has none to wait for.
   *
   * @param {{ index: number, height: number }} level
   * @param {number} height
   * @param {{ urgent?: boolean }} [options]
   * @returns {Promise<void>}
   */
  #deliveryChoice(row, kind, signal, fields = {}) {
    const trace = waitTrace.delivery;
    if (!trace) return null;
    const operation = trace.op(row, kind, undefined, { change: deliveryId(), ...fields });
    if (!operation) return null;
    operation.edge("begin", { startedAt: trace.now() });
    let settled = false;
    const finish = (outcome, reason, extra = {}) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", superseded);
      operation.edge(outcome === "superseded" ? "discard" : "end", { outcome, ...(reason ? { reason } : {}), ...extra });
    };
    const superseded = () => finish("superseded", "replaced");
    signal.addEventListener("abort", superseded, { once: true });
    return { operation, finish };
  }

  async #switchQualityLevel(level, height, { urgent = false } = {}) {
    // Which pick this is. Warming waits on the proxy, so two picks in quick
    // succession are two waits that finish in whatever order the rungs happen
    // to be ready — and without this the one that finishes LAST wins, which is
    // not the one asked for last. A later request, or the proxy withdrawing
    // this one, supersedes it (`#followQualityRequest`).
    const pick = (this.#qualityPickSeq ?? 0) + 1;
    this.#qualityPickSeq = pick;
    this.#qualityPreparation?.abort();
    const preparation = new AbortController();
    this.#qualityPreparation = preparation;
    this.#deliveryQualityChoice?.observation.finish("superseded", "replaced");
    this.#deliveryQualityChoice = null;
    const observation = this.#deliveryChoice("Quality", "picture-quality", preparation.signal, { level: level.index });
    try {
    // Prepare at the PLAYHEAD, and let the run cover everything after it.
    //
    // Read from the vendored hls.js rather than guessed: `nextLevelSwitch()`
    // flushes from the start of the fragment FOLLOWING the one holding
    // `currentTime + fetchdelay`, where `fetchdelay` is
    // `fragCurrent.duration × nextLevel.maxBitrate / (1000 × fragLastKbps) + 1`
    // while playing and 0 while paused. So the landing point is the playhead
    // plus between zero and one fragment — never the end of the buffer, which
    // is what this used to send. Measured 2026-08-14: warmed at 2398.6 s, the
    // player asked for 2371.5 s with the playhead at 2370.2 s, and the proxy
    // read the 27 s difference as a seek BACKWARDS, killed the run and threw
    // away the 21.8 s that thirty seconds of warming had produced.
    //
    // `fragLastKbps` is hls.js's own internal measurement, so predicting the
    // exact landing point from here is fragile. Starting at the playhead makes
    // that unnecessary: wherever it lands is inside the run already going, and
    // the proxy answers "already within the running encode". The price is the
    // encoder producing a few segments the player already holds, which is
    // affordable exactly when the rung runs faster than realtime — which is
    // what roadmap item 1 now establishes before the rung is offered at all.
    const position = await this.#preparationPlace(`quality: ${height}p`, preparation.signal);
    this.#logEvt(
      `quality: preparing ${height}p at the playhead ${Math.round(position)}s ` +
      `(buffered to ${Math.round(this.#videoElement instanceof HTMLVideoElement ? bufferedEndSeconds(this.#videoElement) : 0)}s) ` +
      `before switching`
    );
    const { ready, unavailable } = await this.#session.prepareQualityVariant(height, position, preparation.signal);
    if (preparation.signal.aborted || this.#qualityPickSeq !== pick) {
      this.#logEvt(`quality: ${height}p was superseded; not switching`);
      return;
    }
    // Nothing at that height suits this viewer's link. The viewer keeps what is
    // playing; nobody is waiting on a move they did not ask for, so it is said
    // in the log only.
    if (unavailable) {
      observation?.finish("refused", "terminal-response");
      this.#logEvt(
        `quality: ${height}p is not available for this link — ${unavailable.reason} ` +
        `${JSON.stringify(unavailable.figures)}`
      );
      return;
    }
    // Not ready means not ready. Switching regardless throws away everything
    // buffered — the player flushes on a level change — and puts nothing in its
    // place: measured 2026-08-14, a 64 s cushion went to 1.1 s, the picture
    // stopped for thirteen seconds, and the rung's first segment then took
    // another 21.6 s because the encoder had been restarted by the switch
    // itself. The viewer keeps what they were watching; the proxy asks again
    // if it still wants the move.
    if (!ready) {
      observation?.finish("refused", "producer-pending");
      this.#logEvt(`quality: ${height}p is not ready; staying on the current one rather than emptying the buffer`);
      return;
    }
    if (!urgent && !(await this.#cushionHeld(pick, height, preparation.signal))) {
      this.#logEvt(`quality: ${height}p was superseded while the cushion was filling; not switching`);
      return;
    }
    this.#logEvt(`quality: ${height}p is ready, switching${urgent ? " at once — the buffer would run dry first" : ""}`);
    this.#actualQualityPending = { stoppedAt: null };
    if (observation) {
      this.#deliveryQualityChoice = { observation, height, level: level.index, pick };
      // A successful loading choice does not mean its picture is advancing.
      observation.operation.edge("dispatch", { reason: "unobserved" });
    }
    if (!this.#hlsPlayer.switchLevel(level.index)) {
      if (this.#deliveryQualityChoice?.observation === observation) this.#deliveryQualityChoice = null;
      this.#actualQualityPending = null;
      observation?.finish("refused", "refused");
      this.#logEvt(`quality: the player refused the switch to ${height}p`);
    }
    } finally {
      if (this.#deliveryQualityChoice?.observation !== observation) {
        observation?.finish(preparation.signal.aborted ? "superseded" : "no-change",
          preparation.signal.aborted ? "replaced" : "unobserved");
      }
      if (this.#qualityPreparation === preparation) this.#qualityPreparation = null;
    }
  }

  /**
   * The place a preparation of a soundtrack or a quality names. It names one,
   * so while the proxy has not answered the present seek the preparation waits
   * for that answer, over any later seek; aborting `signal` ends the wait.
   *
   * @param {string} what - What is prepared, for the log.
   * @param {AbortSignal} signal
   * @returns {Promise<number>} Seconds: the playhead, or after a wait the viewer's place.
   */
  async #preparationPlace(what, signal) {
    const video = this.#videoElement instanceof HTMLVideoElement ? this.#videoElement : null;
    const seek = this.#viewing.present;
    if (seek && seek.state !== "answered") {
      this.#logEvt(`${what}: waits for the proxy's answer to the seek before it is prepared`);
      await this.#viewing.untilAnswered(signal);
      signal.throwIfAborted();
      const place = this.#viewing.place(this.#activeFileIndex);
      if (place !== null) return place;
    }
    return video && Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
  }

  /**
   * Wait until the viewer holds the cushion this file needs, or until the pick
   * is superseded.
   *
   * Driven by the element's own events — `progress` as data arrives,
   * `timeupdate` as the picture moves, `emptied` when the source goes — and
   * nothing polls.
   *
   * @param {number} pick
   * @param {number} height
   * @returns {Promise<boolean>} True when the cushion is held; false when the
   *   pick was superseded or the element let go of its source.
   */
  #cushionHeld(pick, height, signal) {
    if (signal.aborted) return Promise.resolve(false);
    const video = this.#videoElement;
    if (!(video instanceof HTMLVideoElement)) {
      return Promise.resolve(false);
    }
    const holds = () => {
      const needed = this.#minimumBufferSeconds;
      return !(Number.isFinite(needed) && needed > 0) || bufferedAheadSeconds(video) >= needed;
    };
    if (holds()) {
      return Promise.resolve(true);
    }
    this.#logEvt(
      `quality: ${height}p is ready; switching once ${this.#minimumBufferSeconds}s are held ` +
      `(holding ${bufferedAheadSeconds(video).toFixed(1)}s)`
    );
    return new Promise((resolve) => {
      let settled = false;
      const finish = (held) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", gone);
        video.removeEventListener("progress", check);
        video.removeEventListener("timeupdate", check);
        video.removeEventListener("emptied", gone);
        resolve(held);
      };
      const check = () => {
        if (this.#qualityPickSeq !== pick) {
          finish(false);
        } else if (holds()) {
          finish(true);
        }
      };
      const gone = () => finish(false);
      video.addEventListener("progress", check);
      video.addEventListener("timeupdate", check);
      video.addEventListener("emptied", gone);
      signal.addEventListener("abort", gone, { once: true });
      if (signal.aborted) gone(); else check();
    });
  }

  /**
   * The viewer picked another audio track: replay the active file through
   * the remux/transcode path with `-map 0:a:N`, preserving the position.
   *
   * @param {CustomEvent} event
   */
  #onSelectAudioTrack = async (event) => {
    // Whether the proxy prepared the track at the playhead. It answers only
    // once the piece there exists — there is no "not ready" answer — so the
    // one way this stays false is that there was no live session to prepare it
    // on, and then the track is prepared by rebuilding the session with it.
    let prepared = true;
    // What this page told the proxy about the track it moves to, kept for the
    // moment the switch is made, when it is written as the viewer's soundtrack.
    /** @type {boolean | null} */
    let statedNeed = null;
    const detail = event instanceof CustomEvent ? event.detail : null;
    const trackIndex = Number(detail?.trackIndex);
    // Read before anything is claimed. An event that names no track is not a
    // pick, and treating it as one would cancel a wait the viewer is in.
    if (!Number.isInteger(trackIndex) || trackIndex < 0) {
      return;
    }
    // The viewer's LAST word wins. Preparing a track takes seconds, so two
    // quick picks would otherwise be applied in the order the proxy happened to
    // finish them — and the earlier one, landing last, would move the sound
    // away from what was asked for. Only one track plays, so a later pick
    // simply cancels the earlier: the proxy stops the abandoned track's encoder
    // when it is asked for the new one, and this side stops waiting for it.
    const pick = (this.#audioPickSeq ?? 0) + 1;
    this.#audioPickSeq = pick;
    this.#qualityPreparation?.abort();
    this.#audioPreparation?.abort();
    const preparation = new AbortController();
    const epoch = this.#playbackEpoch;
    this.#audioPreparation = preparation;
    this.#deliveryAudioChoice?.observation.finish("superseded", "replaced");
    this.#deliveryAudioChoice = null;
    const observation = this.#deliveryChoice("AudioChange", "soundtrack", preparation.signal);
    // Every way out of this handler releases the hold, including the ones that
    // return before it was ever taken and the ones that throw. A hold nothing
    // releases is a picture the viewer cannot restart, so it is released in one
    // place rather than at each exit — `#releaseAudioHold` decides whether this
    // pick is still the one that owns it.
    try {
      // Choosing the track that is already playing. Ordinarily there is nothing
      // to do — but during a hold it is the viewer changing their mind back,
      // and it is what takes the picture out of the hold the earlier pick put
      // it in.
      if (trackIndex === this.#selectedAudioTrackIndex) {
        if (this.#audioHoldFrameId && this.#frameAction?.id === this.#audioHoldFrameId) this.#cancelFrameAction("cancelled");
        return;
      }
      if (this.#isProcessing || this.#activeFileIndex < 0 || !this.#session.current) {
        return;
      }
      // Published as its own rendition, the track is the player's to switch: it
      // fetches the other one and swaps it in without touching the picture. The
      // rebuild below is a cold start with the screen empty — measured in tens
      // of seconds on a weak host — and it is what every stream without
      // renditions still gets.
      if (this.#hlsPlayer.audioTracks().length > 1) {
        // The picture is HELD for this wait, and that is the point. Letting it
        // run on means the viewer keeps watching in a language they do not
        // understand, and then has to seek back over the part they could not
        // follow — asked for 2026-08-31, in those words. A wait they can see the
        // reason for is a smaller cost than a stretch of film they have to watch
        // twice.
        //
        // The hold is a STATE and not a pause of the element (server 0.24.2).
        // Pausing it here was read as the viewer stopping playback, so the
        // machine went to PAUSED: the overlay came off, the play button worked,
        // and the viewer resumed into the language they had just replaced — then
        // the track landed and the sound changed under them without warning.
        //
        // It is also why the track is made ready BEFORE the player is told to
        // move: changing track discards the audio the player holds, and it
        // cannot show a frame until the new track covers the playhead (measured
        // 2026-08-15, a track switched to before it was ready cost 48 s of
        // spinner).
        this.#holdForAudio(pick);
        // What this browser needs for the track it is moving TO. The proxy
        // decides from it how the track is produced, by the rule it uses when a
        // file is opened, so a track the browser cannot play is re-encoded and
        // a track it can play is copied unless nothing states its rate.
        const needsTranscode = await this.#trackNeedsTranscode(trackIndex);
        statedNeed = needsTranscode;
        const place = await this.#preparationPlace(`audio track ${trackIndex}`, preparation.signal);
        const readyAt = Date.now();
        const answer = await this.#session.prepareAudioTrack(trackIndex, place, needsTranscode, preparation.signal);
        if (this.#audioPickSeq !== pick) return;
        prepared = answer !== false;
        this.#logEvt(
          `audio track ${trackIndex} ${answer} after ${Date.now() - readyAt}ms at ${place.toFixed(1)}s`
        );
      }
      // Nothing was prepared: there was no live session to prepare the track
      // on. Switching in place would discard the audio the player holds and
      // leave the picture with nothing to play, and putting the menu back would
      // ignore the viewer's choice — so the session is rebuilt with the track
      // below (torrent-tv/meta#68).
      if (!prepared) {
        this.#logEvt(`audio track ${trackIndex}: no live session to prepare it on; rebuilding the session with it`);
      }
      if (prepared && this.#hlsPlayer.audioTracks().length > 1) {
        this.#frameTailSamples = [];
        this.#frameTailCandidate = null;
        this.#frameAudioSwitchPending = true;
        this.#renewFrameAttempt();
      }
      if (observation && prepared && this.#hlsPlayer.audioTracks().length > 1) {
        this.#deliveryAudioChoice = { observation, trackIndex, pick };
        observation.operation.edge("dispatch", { audioState: "separate" });
      }
      if (prepared && this.#hlsPlayer.audioTracks().length > 1 && this.#hlsPlayer.switchAudioTrack(trackIndex)) {
        // What the PLAYER settled on, not what was asked for. Assigning a track
        // is a request: hls.js applies it asynchronously and can decline it or
        // choose another itself (a level switch changes group), and nothing
        // rebuilds the session here — so a menu written from the request would
        // keep asserting a track that is not playing, with nothing to correct
        // it.
        const applied = this.#hlsPlayer.currentAudioTrack();
        const selected = applied >= 0 ? applied : trackIndex;
        this.#selectedAudioTrackIndex = selected;
        // A track the player settled on by itself was not the one stated.
        this.#session.writeSoundtrack(
          this.#selectedAudioTrackIndex,
          applied >= 0 && applied !== trackIndex ? null : statedNeed
        );
        this.#rememberAudioChoice();
        this.#logEvt(
          `audio track ${trackIndex} switched in place, without rebuilding the session` +
          (applied >= 0 && applied !== trackIndex ? ` (the player settled on ${applied})` : "")
        );
        // The picture starts again from exactly where it was held, in the new
        // language, and it is the player that starts it — releasing the hold
        // leaves the machine in the state the viewer's own last decision names.
        // Nothing of the film is skipped and nothing has to be watched twice.
        this.#publishAudioTracks();
        return;
      }
      // The session is about to be rebuilt instead, which starts at a position
      // of its own and shows the waiting view. The hold belongs to a picture
      // that is going away, so it is released before the rebuild is asked for:
      // afterwards the machine is in OPENING, where releasing it means nothing.
      if (this.#deliveryAudioChoice?.observation === observation) this.#deliveryAudioChoice = null;
      observation?.finish("no-change", "restart");
      this.#releaseAudioHold(pick);
      const fileIndex = this.#activeFileIndex;
      const position =
        this.#videoElement instanceof HTMLVideoElement && Number.isFinite(this.#videoElement.currentTime)
          ? this.#videoElement.currentTime
          : 0;
      if (!this.#frameAction || this.#frameComplete) {
        const stoppedAt = performance.now();
        waitTrace.actual.input("switch", stoppedAt, { distinct: true });
        this.#beginFrameAction("open", stoppedAt, position, fileIndex, false, null, true, "switch");
      }
      this.#selectedAudioTrackIndex = trackIndex;
      this.#rememberAudioChoice();
      document.dispatchEvent(
        new CustomEvent(LOADING_EVENTS.SHOW, {
          detail: { status: Loading.MESSAGES.switchingAudio }
        })
      );
      await this.#runPlaybackTask(async () => {
        this.#pendingCurrentTime = position > 0 ? position : null;
        await this.#switchToVideoFile(fileIndex);
      });
    } catch (error) {
      this.#logEvt(`audio preparation ended: ${error?.message ?? error}`);
      if (error?.name !== "AbortError" && this.#audioPickSeq === pick) {
        this.#failWith(epoch, error);
      }
    } finally {
      if (this.#deliveryAudioChoice?.observation !== observation) {
        observation?.finish(preparation.signal.aborted ? "superseded" : "no-change",
          preparation.signal.aborted ? "replaced" : "not-reached");
      }
      if (this.#audioPreparation === preparation) this.#audioPreparation = null;
      this.#releaseAudioHold(pick);
    }
  };

  /**
   * Whether the browser reads the playing file from its web seed by itself, so that no proxy serves or
   * forecasts it. An address of its own on the element is the web seed's: what a proxy sends comes through hls.js.
   *
   * @returns {boolean}
   */
  #playsFromWebSeed() {
    return this.#activeFileIndex >= 0 && /^https?:/u.test(this.#videoElement?.src ?? "");
  }

  /**
   * The proxy connection died after being established (not closed by us).
   * With a file playing, capture everything recovery needs BEFORE anything
   * clears the session, then start the automatic reconnect loop. While a
   * file is being opened the same loop runs for that opening: the running
   * wait cannot be answered over a lost transport, so the new playback task
   * replaces it (epoch bump, pending requests aborted). That cancelled the
   * opening flow that would finish the start, so the loop rebuilds playback of
   * the opening's file from its start position and never resumes the player
   * from its buffer, even when the proxy still holds the session. A source flow
   * with no file chosen yet has nothing to resume: its connection is closed and
   * the flow runs again over a new one (`#restartSourceFlow`). Any other running
   * flow, a playback reconnect, handles its own failure. A film that plays from
   * its web seed needs no connection: it plays on, and one is made in the background.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy | null} [lostProxy]
   * @returns {void}
   */
  #onTransportLost(lostProxy = this.#proxy) {
    if (lostProxy && this.#proxy !== lostProxy) {
      return;
    }
    this.#logEvt("transport lost (data channel closed/failed)");
    // A second connection being raised beside this one is the ladder's to
    // replace now.
    this.#rotation?.cancel();
    const current = this.#session.current;
    // A file being opened: `#activeFileIndex` is still the previous file (-1 on a
    // cold start) and the video element stands at 0, so neither says what to resume.
    const opening = this.#isProcessing && Boolean(current) && this.#openingFileIndex !== null;
    if (this.#isProcessing && !opening) {
      if (this.#sourceFlowHasNoFile()) {
        this.#restartSourceFlow();
      }
      return;
    }
    const isFromWebSeed = !opening && this.#playsFromWebSeed();
    if (isFromWebSeed) this.#logEvt("the film plays on from its web seed; connecting in the background");
    if (!current || isFromWebSeed || (!opening && this.#activeFileIndex < 0)) {
      this.#abandonTransportAcquisition();
      this.#proxy = null;
      this.#transport = null;
      if (!this.#cancelRequested) {
        this.#connectEarly();
      }
      return;
    }
    // A fresh loss invalidates any pending "playback is stable" reset, so a
    // quick relapse still counts toward the cycle guard.
    if (this.#stableTimer !== null) {
      clearTimeout(this.#stableTimer);
      this.#stableTimer = null;
    }
    let fileIndex = this.#activeFileIndex;
    let position =
      this.#videoElement instanceof HTMLVideoElement && Number.isFinite(this.#videoElement.currentTime)
        ? this.#videoElement.currentTime
        : 0;
    if (opening) {
      fileIndex = this.#openingFileIndex;
      position = Number.isFinite(this.#seekPosition.value) ? this.#seekPosition.value : 0;
      this.#logEvt(
        `transport lost during loading — reconnecting (file ${fileIndex}, from ${Math.round(position)}s)`
      );
    }
    const resume = {
      fileIndex,
      positionSeconds: position,
      sessionCurrent: current,
      opening
    };
    this.#resumeState = resume;
    const lostIn = this.#playbackEpoch;
    void this.#runPlaybackTask(async () => {
      this.#isProcessing = true;
      this.#isReconnecting = true;
      const epoch = this.#playbackEpoch;
      this.#reconnectKeepsPlayerIn = opening ? null : epoch;
      const ready = opening ? null : Promise.withResolvers();
      this.#keptPlayerReady = ready;
      ready?.promise.then((end) => { if (end === "adopted") this.#keptPlayer = { from: lostIn, to: epoch }; });
      try { await this.#autoReconnect(resume); }
      finally {
        this.#isProcessing = false;
        this.#isReconnecting = false;
        if (this.#reconnectKeepsPlayerIn === epoch) this.#reconnectKeepsPlayerIn = null;
        this.#releasePlayerNotKept();
      }
      // The player of an opening is not kept: cleared now, its start ends, and with it the task this one waits for.
    }, { preservePlayer: !opening, keepSeek: !opening });
  }

  /**
   * The control association of a connection ended while its media association
   * is open. In a loading flow, an opening or a source flow with no file chosen,
   * the plan or file list request that waited on it was rejected and cannot be
   * replayed, so it is recovered as a loss. Otherwise playback goes on over the
   * media association, and the connection builds the control one again by itself.
   * Not said inside a reconnect: there the connection is lost as a whole.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy} proxy
   * @returns {void}
   */
  #onControlEnded(proxy) {
    if (this.#proxy !== proxy) {
      return;
    }
    const opening = this.#isProcessing && this.#openingFileIndex !== null && Boolean(this.#session.current);
    if (this.#sourceFlowHasNoFile() || opening) {
      this.#logEvt("control association ended during loading");
      this.#onTransportLost(proxy);
      return;
    }
    this.#logEvt("control association ended; playback goes on over the media association");
  }

  /**
   * A connection was lost before the source flow chose a file: close it and run
   * the flow again over a new one, at most {@link RECONNECT_MAX_CYCLES} times
   * in a row. Past that the connection-lost screen comes up, and its Retry runs
   * the flow again (`#onRetryPlayback`).
   *
   * @returns {void}
   */
  #restartSourceFlow() {
    this.#abandonTransportAcquisition();
    this.#proxy?.close();
    this.#proxy = null;
    this.#transport = null;
    this.#sourceFlowCycles += 1;
    if (this.#sourceFlowCycles > RECONNECT_MAX_CYCLES) {
      this.#resumeState = { restartSource: this.#sourceFlow };
      this.#dispatchConnectionLost();
      return;
    }
    const opening = waitTrace.opening;
    const preceding = opening?.capture();
    const recovery = preceding ? opening.op("Recovery", { reason: "connect-failed", demand: preceding }) : undefined;
    recovery?.retry("arm", "connect-failed", { attempt: preceding.attempt.id });
    recovery?.retry("wake", "connect-failed", { attempt: preceding.attempt.id });
    let dispatched = false;
    const observeRestart = recovery ? () => {
      if (!opening.isCurrent(preceding, { sameGeneration: false })) return;
      opening.retry();
      const current = opening.capture();
      if (!current) return;
      dispatched = true;
      recovery.associate(current);
      recovery.retry("dispatch", "connect-failed", { attempt: current.attempt.id });
      recovery.end("success");
    } : undefined;
    this.#logEvt(`transport lost before a file was chosen — reading the torrent again (cycle ${this.#sourceFlowCycles})`);
    const task = this.#startSourceFlow(this.#sourceFlow, observeRestart);
    if (recovery) {
      const retireUnstarted = () => {
        if (dispatched) return;
        recovery.retry("discard", "stale-result", { outcome: "cancelled" });
        recovery.end("cancelled", "stale-result");
      };
      void task.then(retireUnstarted, retireUnstarted);
    }
  }

  /**
   * Automatic recovery ladder (see the auto-reconnect OpenSpec change):
   * - Level 1 (seamless): keep the player running from its buffer, rebuild
   *   the connection to the SAME proxy, swap the transport underneath and
   *   resume fetching — no visible interruption. Never for an opening: its
   *   flow was cancelled, and only the rebuild finishes the start. A proxy
   *   that no longer holds the session (it restarted) is asked to start it
   *   again under the kept player (`#recreateSessionUnderPlayer`); only when
   *   that does not keep the player is it rebuilt, as at Level 2.
   * - Level 2 (rebuild): re-select (possibly a different proxy). With the
   *   player kept, connect into the transport object its loader holds and
   *   start the session again under it first, as above. Otherwise replay
   *   the file-switch flow with a server-side seek to the live playhead: the
   *   kept player plays on from its buffer while the ladder runs, so the
   *   position captured at the loss is only the fallback for an element that
   *   holds nothing (`#livePlayhead`).
   * - Level 3 (manual): the error screen with Retry, only after all attempts
   *   fail. #resumeState stays set so manual Retry still works.
   *
   * Each attempt waits once for the answer to the present seek, before it asks
   * for progress or a session. A loss of its connection fails the attempt.
   *
   * Throws what another attempt cannot mend, a refused seek and a proxy's refusal of the film
   * (`outcome: "no-capacity"`) among it; cancellation ends it silently. Every attempt is logged on the [torrent-tv]
   * channel.
   *
   * @param {{ fileIndex: number, positionSeconds: number, sessionCurrent: object, opening?: boolean }} resume
   *   `opening` is set when the transport was lost while the file was being opened.
   * @returns {Promise<void>}
   */
  async #autoReconnect(resume) {
    this.#reconnectCycles += 1;
    if (this.#reconnectCycles > RECONNECT_MAX_CYCLES) {
      console.debug(`[torrent-tv] reconnect: giving up after ${RECONNECT_MAX_CYCLES} cycles`);
      this.#dispatchConnectionLost();
      return;
    }

    // Freeze fetching but keep the player and its buffer alive (Level 1), and
    // close the dead proxy. The transport OBJECT stays (swap target); the
    // proxy is dropped below only when the player is not kept.
    try {
      this.#hlsPlayer.stopLoad();
    } catch (error) {
      // Fetching was meant to stop here while the player keeps its buffer. If
      // it did not, the player goes on requesting from a proxy that is gone —
      // which reads to the viewer as a stall with no cause.
      console.warn(
        `[torrent-tv] could not stop loading after the transport was lost: ` +
        `${error instanceof Error ? error.message : String(error)}`
      );
    }
    try {
      this.#proxy?.close();
    } catch (error) {
      // A connection that will not close is left holding its channels; the
      // replacement then competes with it. Named, because it decides which of
      // two connections the next request goes to.
      console.warn(
        `[torrent-tv] the lost transport would not close: ` +
        `${error instanceof Error ? error.message : String(error)}`
      );
    }

    // A player that reads its film again has nothing to keep: cleared now, it asks for nothing more.
    if (this.#hlsPlayer.isActive() && !this.#hlsPlayer.hasManifest()) this.#hlsPlayer.clear();
    // A kept player's transport holds the closed connection until a new one is
    // adopted in its place, so `#acquireTransport` connects anew instead of
    // handing back the transport of the dead one.
    if (!this.#keepsPlayer(resume)) {
      this.#proxy = null;
    }
    let overlayShown = false;
    const showOverlay = () => {
      if (!overlayShown) {
        document.dispatchEvent(
          new CustomEvent(LOADING_EVENTS.SHOW, {
            detail: { status: Loading.MESSAGES.reconnecting }
          })
        );
        overlayShown = true;
      }
    };

    // The viewing this reconnect is for. `#resumePlayback` takes a cancel back, so it is asked about this one first.
    const epoch = this.#playbackEpoch;
    const evidence = waitTrace.opening;
    for (let attempt = 1; attempt <= RECONNECT_TOTAL_ATTEMPTS; attempt += 1) {
      if (this.#cancelRequested) {
        this.#logEvt(`reconnect abandoned before attempt ${attempt}: the viewer cancelled`);
        return;
      }
      const preceding = evidence?.capture();
      let wakeReason = "connect-failed";
      let recovery;
      const wakeFields = preceding ? { attempt: preceding.attempt.id } : undefined;
      if (attempt === 2) {
        wakeReason = "retry-timer";
        recovery = preceding ? evidence.op("Recovery", { reason: wakeReason, demand: preceding }) : undefined;
        await this.#sleep(RECONNECT_BACKOFF_MS, recovery, wakeFields);
      }
      if (typeof navigator === "object" && navigator.onLine === false) {
        if (overlayShown) {
          this.setStatus(Loading.MESSAGES.waitingForNetwork);
        }
        // The timer released only its own gate; the online callback releases
        // the connection attempt if the network was still down at that point.
        recovery?.end("success");
        wakeReason = "online";
        recovery = preceding && evidence.isCurrent(preceding)
          ? evidence.op("Recovery", { reason: wakeReason, demand: preceding }) : undefined;
        await this.#waitForOnline(recovery, wakeFields);
        if (this.#cancelRequested) {
          recovery?.retry("discard", "stale-result", { ...wakeFields, outcome: "cancelled" });
          recovery?.end("cancelled", "stale-result");
          this.#logEvt(`reconnect abandoned while waiting for the network: the viewer cancelled (attempt ${attempt})`);
          return;
        }
      }
      // Read again at every attempt: a rebuild that failed may have cleared
      // the player, and a later attempt must not count on its loader any more.
      const playerKept = this.#keepsPlayer(resume);
      // Seamless needs a known proxy to dial back as well.
      const sameProxy =
        playerKept && !!this.#lastProxyDescriptor && attempt <= RECONNECT_SAME_PROXY_ATTEMPTS;
      console.debug(
        `[torrent-tv] reconnect attempt ${attempt}/${RECONNECT_TOTAL_ATTEMPTS} ` +
          (sameProxy ? "(same proxy, seamless)" : "(reselect, rebuild)")
      );
      const observeDispatch = preceding ? reason => {
        if (this.#cancelRequested || !evidence.isCurrent(preceding)) {
          recovery?.retry("discard", "stale-result", { ...wakeFields, outcome: "cancelled" });
          recovery?.end("cancelled", "stale-result");
          recovery = undefined;
          return;
        }
        if (wakeReason === "connect-failed") {
          recovery = evidence.op("Recovery", { demand: preceding, reason: wakeReason });
          recovery?.retry("arm", wakeReason, wakeFields);
          recovery?.retry("wake", wakeReason, wakeFields);
        }
        evidence.retry();
        const next = evidence.capture();
        if (!recovery || !next) return;
        recovery.associate(next);
        recovery.retry("dispatch", reason, { attempt: next.attempt.id });
      } : undefined;
      try {
        if (sameProxy) {
          observeDispatch?.(wakeReason);
          const proxy = await this.#loggedWait("connection", "reconnect", () =>
            this.#proxySelector.reconnectTo(this.#lastProxyDescriptor, {
              connectTimeoutMs: RECONNECT_CONNECT_TIMEOUT_MS,
              signal: this.#session.abortController.signal
            }));
          if (this.#cancelRequested) {
            proxy.close();
            this.#throwIfCancelled();
          }
          this.#adoptProxy(proxy); // swaps the inner proxy under the live player
          // The answer also says that the proxy has read the viewer's soundtrack, before the player asks for a segment.
          await this.#loggedWait("seek-answer", "reconnect", () =>
            this.#viewing.whenAnswered(this.#session.abortController.signal));
          // Liveness + session-exists probe over the NEW channel (routes
          // through the swapped transport). The warm transcode session is still
          // there → resume fetching seamlessly.
          const hasSession = await this.#hasSession("reconnect", (onEnded) =>
            this.#session.fetchActiveTranscodeProgress({ isProbe: true, onEnded }));
          this.#throwIfCancelled();
          if (hasSession) {
            this.#loadUnderKeptPlayer();
            console.debug("[torrent-tv] reconnect: seamless resume");
            this.#armStabilityTimer();
            recovery?.end("success", "no-change");
            return;
          }
          // Channel is good but the transcode session is gone (the proxy
          // restarted). Started again under the kept player on this (already
          // connected) proxy; rebuilt only when that does not keep the player.
          console.debug("[torrent-tv] reconnect: transcode session gone, starting it again on the new channel");
          if (!(await this.#recreateSessionUnderPlayer(resume))) {
            this.#throwIfCancelled(epoch);
            showOverlay();
            await this.#resumePlayback(resume);
          }
          this.#armStabilityTimer();
          recovery?.end("success");
          return;
        }

        // Level 2: acquire a connection (standard two-stage flow — may walk
        // the permission UI). A kept player keeps its transport object, which
        // takes the new connection, and its session is started again under it;
        // otherwise the dead transport is dropped and the file replayed with a
        // server-side seek.
        if (playerKept) {
          // A same-proxy attempt may have adopted a connection that is open
          // but failed (its progress probe rejected). Closed and left in place,
          // so `#acquireTransport` connects anew into the loader's transport
          // object instead of handing that connection back.
          this.#proxy?.close();
        } else {
          showOverlay();
          this.#transport = null;
        }
        observeDispatch?.("route-changed");
        await this.#loggedWait("connection", "restart", () => this.#acquireTransport());
        this.#throwIfCancelled(epoch);
        await this.#loggedWait("seek-answer", "restart", () =>
          this.#viewing.whenAnswered(this.#session.abortController.signal));
        if (!playerKept || !(await this.#recreateSessionUnderPlayer(resume))) {
          this.#throwIfCancelled(epoch);
          showOverlay();
          await this.#resumePlayback(resume);
        }
        this.#armStabilityTimer();
        recovery?.end("success");
        return;
      } catch (error) {
        const abandoned = this.#isAbortError(error) || this.#cancelRequested;
        recovery?.end(abandoned ? "cancelled" : "failed", abandoned ? "stale-result" : "connect-failed");
        if (abandoned) {
          // A reconnect that stops here leaves the viewer looking at whatever
          // was on screen, so it must be findable afterwards: the two reasons
          // need opposite readings — the viewer gave up, or the attempt was
          // superseded by a newer one.
          // What is KNOWN, not a verdict about why. An abort here has several
          // sources — the viewer, a newer attempt, the transport's own signal —
          // and naming one of them is how a log sends the next reader after a
          // race that never happened.
          this.#logEvt(
            `reconnect abandoned: cancelled=${this.#cancelRequested} ` +
            `error=${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
          );
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        console.debug(`[torrent-tv] reconnect attempt ${attempt} failed: ${message}`);
        if (error?.outcome === "no-capacity") {
          this.#logEvt("reconnect ended: the film was refused for want of capacity, which is no lost connection");
          throw error;
        }
        // A connect that failed is one more failed attempt: to the viewer of a film that plays or is being opened, the connection is lost.
        if ((error?.canRetry === false && !error.isWithoutConnection) || error instanceof SeekRefusedError) throw error;
      }
    }

    this.#dispatchConnectionLost();
  }

  /**
   * Run one wait of a way back to loading and write a line at its beginning and one at its end. The first is written also
   * for a wait that ends at once, so a wait that never ends is the last line.
   *
   * @template T
   * @param {"connection" | "seek-answer" | "progress" | "source" | "session-start"} what
   * @param {"reconnect" | "restart" | "second-connection"} path
   * @param {() => Promise<T>} wait
   * @param {() => "done" | "no-session" | "failed"} [outcome] - How a wait that did not reject ended.
   * @returns {Promise<T>}
   */
  async #loggedWait(what, path, wait, outcome = () => "done") {
    const waitsFor = `for=${what} path=${path}`;
    const buffered = () =>
      `buffered=${(this.#videoElement instanceof HTMLVideoElement ? bufferedAheadSeconds(this.#videoElement) : 0).toFixed(1)}s`;
    const startedAt = performance.now();
    this.#logEvt(`loading: waits ${waitsFor} ${buffered()}`);
    let ended = "failed";
    try {
      const result = await wait();
      ended = outcome();
      return result;
    } catch (error) {
      if (this.#isAbortError(error) || this.#cancelRequested) ended = "cancelled";
      throw error;
    } finally {
      this.#logEvt(`loading: wait ${waitsFor} ended=${ended} ms=${Math.round(performance.now() - startedAt)} ${buffered()}`);
    }
  }

  /**
   * Ask the proxy of a way back for the progress of the session on screen, which says whether it has that session.
   *
   * @param {"reconnect" | "second-connection"} path
   * @param {(onEnded: (ended: "done" | "no-session") => void) => Promise<object | null>} read
   * @returns {Promise<boolean>} True also for an answer to an earlier seek, whose figures the page does not get, and for a
   *   refusal for want of capacity: the session is there, and the next wait meets the refusal.
   */
  async #hasSession(path, read) {
    let ended = "failed";
    try {
      await this.#loggedWait("progress", path, () => read((how) => { ended = how; }), () => ended);
      return ended === "done";
    } catch (error) {
      if (error?.outcome === "no-capacity") return true;
      throw error;
    }
  }

  /**
   * Let the player a reconnect kept load again, once. A seek that is still open
   * starts the loading itself, at its place: now if it was answered during the
   * attempt, otherwise at its answer.
   *
   * @returns {void}
   */
  #loadUnderKeptPlayer() {
    this.#renewFrameAttempt();
    if (!this.#seekPosition.restating) this.#hlsPlayer.startLoad();
    this.#keptPlayerReady?.resolve("adopted");
  }

  /**
   * The player is not kept, or no longer: a seek answered meanwhile starts nothing on it.
   *
   * @returns {void}
   */
  #releasePlayerNotKept() {
    this.#keptPlayerReady?.resolve("connection-lost");
    this.#keptPlayerReady = null;
  }

  /**
   * Whether the reconnect ladder keeps the player on screen and resumes it from
   * its buffer. The player plays on only over a live hls.js WebRTC transport,
   * and not for an opening: its flow (the wait for the first segment, the
   * ready signal, the active file) was cancelled by the loss, so resuming the
   * player from its buffer would leave it unfinished.
   *
   * @param {{ opening?: boolean }} resume
   * @returns {boolean}
   */
  #keepsPlayer(resume) {
    return (
      !resume.opening &&
      !!this.#transport &&
      !this.#transport.isHttp &&
      this.#hlsPlayer.hasManifest()
    );
  }

  /**
   * This connection stopped delivering while it still calls itself open.
   *
   * The connection is NOT given up here. A silence can be the association —
   * the usrsctp state of 2026-09-13, cured only by a new one — or the proxy's
   * own thread being busy, 21 s on 2026-10-01, after which the same connection
   * delivered again. From here the two cannot be told apart, so a second
   * connection is raised beside the first and adopted only once it has proved
   * it carries this viewer's session; if the first delivers again before that,
   * the second is closed.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy} proxy
   * @returns {void}
   */
  #onDeliveryStalled(proxy) {
    if (proxy !== this.#proxy || this.#rotation) {
      return;
    }
    if (this.#isProcessing || !this.#session.current || this.#activeFileIndex < 0) {
      // A loading flow has its own failure path; the connection's last resort
      // still declares it lost if the silence lasts.
      this.#logEvt("delivery stalled during loading — left to the loading flow");
      return;
    }
    if (!this.#lastProxyDescriptor || !this.#transport || this.#transport.isHttp) {
      return;
    }
    void this.#rotateTransport(proxy);
  }

  /**
   * The connection delivered again: a second connection still being raised for
   * it is no longer needed.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy} proxy
   * @returns {void}
   */
  #onDeliveryResumed(proxy) {
    if (this.#rotation?.from === proxy && !this.#rotation.cancelled.aborted) {
      this.#rotation.cancel();
      this.#logEvt(
        `delivery resumed on the old connection after ${Math.round(performance.now() - this.#rotation.startedAt)}ms — ` +
          "the second connection is not adopted"
      );
    }
  }

  /**
   * Whether this attempt to replace a silent connection still has a purpose.
   *
   * It ends when the old connection delivers again, when the ladder took over
   * (the old one was declared lost), when the viewer stopped or switched
   * playback — any of which replaces or clears `#proxy` — and when another
   * attempt took its place.
   *
   * @param {{ from: object, cancelled: AbortSignal }} rotation
   * @returns {boolean}
   */
  #rotationLive(rotation) {
    return this.#rotation === rotation && !rotation.cancelled.aborted && this.#proxy === rotation.from && !this.#cancelRequested;
  }

  /**
   * Raise a second connection to the same proxy beside a silent one, prove it,
   * and only then move to it.
   *
   * Proof, in order, all of it over the NEW connection before the player is
   * given it: it answers the present seek; the session on screen answers its
   * progress there; the seek that is then the present one is answered there.
   * The soundtrack reaches the proxy with the viewer's store, before the answer
   * to a seek: on 2026-09-28 a proxy that did not know it sent the sound as a
   * copy, which ended the audio stream for good.
   *
   * Attempts repeat while the silence lasts, one at a time, the ladder's own
   * pause apart. They stop when the old connection delivers again, when the
   * viewer leaves, or when the old connection is declared lost after a whole
   * request bound of silence — then the ladder rebuilds as before.
   *
   * @param {import("../../domain/webrtc-proxy.js").WebRtcProxy} from
   * @returns {Promise<void>}
   */
  async #rotateTransport(from) {
    const cancellation = new AbortController();
    const rotation = { from, cancelled: cancellation.signal, cancel: () => { cancellation.abort(); }, startedAt: performance.now() };
    this.#rotation = rotation;
    this.#logEvt("delivery stalled — raising a second connection beside the first");
    try {
      for (let attempt = 1; this.#rotationLive(rotation); attempt += 1) {
        /** @type {import("../../domain/webrtc-proxy.js").WebRtcProxy | null} */
        let trial = null;
        try {
          // Inside the `try`: leaving during the pause ends it with a rejection, which is this attempt's to take.
          if (attempt > 1) {
            await this.#sleep(RECONNECT_BACKOFF_MS);
            if (!this.#rotationLive(rotation)) {
              break;
            }
          }
          trial = await this.#loggedWait("connection", "second-connection", () =>
            this.#proxySelector.reconnectTo(this.#lastProxyDescriptor, {
              connectTimeoutMs: RECONNECT_CONNECT_TIMEOUT_MS,
              signal: rotation.cancelled,
              beside: true
            }));
          if (!this.#rotationLive(rotation)) {
            break;
          }
          const answered = () => this.#loggedWait("seek-answer", "second-connection", () =>
            this.#viewing.whenAnswered(rotation.cancelled, { connection: trial.viewingConnection }));
          await answered();
          const via = ProxyTransport.fromWebRtc(trial);
          const hasSession = await this.#hasSession("second-connection", (onEnded) =>
            this.#session.fetchActiveTranscodeProgressVia(via, { signal: rotation.cancelled, onEnded }));
          if (!hasSession) {
            throw new Error("the session did not answer on the second connection");
          }
          // Again: the viewer may have sought while the progress was read.
          await answered();
          if (!this.#rotationLive(rotation)) {
            break;
          }
          // Before the old connection goes, or the seek would be without an answer in between.
          this.#viewing.adopted(trial.viewingConnection);
          this.#adoptProxy(trial);
          trial = null;
          this.#logEvt(
            `moved to a second connection ${Math.round(performance.now() - rotation.startedAt)}ms after delivery stopped ` +
              `(attempt ${attempt})`
          );
          return;
        } catch (error) {
          if (rotation.cancelled.aborted) {
            break;
          }
          if (this.#isAbortError(error)) {
            return;
          }
          this.#logEvt(
            `second connection attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`
          );
        } finally {
          // Not adopted: closing it lets the proxy forget it. The viewer stays
          // theirs on the old connection, which still carries them.
          trial?.close();
        }
      }
      this.#logEvt(
        rotation.cancelled.aborted
          ? "second connection not needed any more"
          : "second connection abandoned: playback moved on"
      );
    } finally {
      if (this.#rotation === rotation) {
        this.#rotation = null;
      }
    }
  }

  /**
   * Restore the session snapshot and replay the file-switch flow, seeking to
   * the live playhead (`#livePlayhead`; the seek rides the server-side seek
   * machinery). Shared by the automatic rebuild and the manual Retry so the two
   * paths cannot drift. Rejects on failure so the caller decides how to surface
   * it.
   *
   * @param {{ fileIndex: number, positionSeconds: number, sessionCurrent: object, opening?: boolean }} resume
   * @returns {Promise<void>}
   */
  async #resumePlayback(resume) {
    this.#cancelRequested = false;
    this.#session.current = resume.sessionCurrent;
    const pendingSeek = this.#frameAction?.kind === "seek" && !this.#frameComplete &&
      this.#frameFile === resume.fileIndex && this.#frameReportRequired && this.#frameReportState !== "settled";
    const playhead = pendingSeek ? { seconds: this.#frameAction.targetSeconds, live: false } : this.#livePlayhead(resume);
    this.#logEvt(
      resume.opening
        ? `rebuild resumes the opening at ${playhead.seconds.toFixed(1)}s`
        : `rebuild resumes at ${playhead.seconds.toFixed(1)}s (captured ${resume.positionSeconds.toFixed(1)}s ` +
          `at the loss, element ${playhead.live ? "live" : "holds nothing"})`
    );
    // Announced BEFORE the load, so it travels the same path a resume from the
    // address does: hls.js begins buffering there and the proxy is told to
    // encode from there. Setting `currentTime` after the reveal instead meant
    // loading the film from the beginning, showing it, and only then seeking —
    // a second wait for something the viewer had already waited through.
    this.#pendingCurrentTime = playhead.seconds > 1 ? playhead.seconds : null;
    // The player is rebuilt from here: the element describes the media being
    // torn down, so the address keeps its value until the new start.
    this.#reconnectKeepsPlayerIn = null;
    this.#releasePlayerNotKept();
    await this.#switchToVideoFile(resume.fileIndex);
  }

  /**
   * Where the viewer is now. The media element owns the position, and the
   * player a reconnect keeps plays on from its buffer while the ladder runs
   * (AC-36 run 1: lost at 9 s, at 43 s when the rebuild began). For an element
   * that holds no media any more, and for an opening, whose element still shows
   * the previous file or nothing, it is the place the viewer's store has; the
   * position captured at the loss is only for a file without a store.
   *
   * @param {{ fileIndex: number, positionSeconds: number, opening?: boolean }} resume
   * @returns {{ seconds: number, live: boolean }} `live` when read from the element.
   */
  #livePlayhead(resume) {
    const video = this.#videoElement;
    if (
      !resume.opening &&
      video instanceof HTMLVideoElement &&
      video.readyState > 0 &&
      Number.isFinite(video.currentTime)
    ) {
      return { seconds: video.currentTime, live: true };
    }
    return { seconds: this.#viewing.place(resume.fileIndex) ?? resume.positionSeconds, live: false };
  }

  /**
   * Start the session again under the player the reconnect kept, on a proxy
   * that no longer holds it (AC-36 run 1: an add-on restart; the player held
   * 89 s ahead, and the rebuild cleared it and waited 102 s). The proxy names
   * a session by a hash of its output's key (proxy `OutputSpec.js`), so the
   * same output comes back under the same id, with the same playlist and
   * segment addresses: the player resumes loading after what it holds and the
   * viewer sees no break. The proxy plans its encoder from the place the viewer's
   * store names, which is that of the kept player.
   * Another id is another encode, whose segments do not join the player's;
   * that session is released and the caller rebuilds from the live playhead.
   *
   * @param {{ fileIndex: number, positionSeconds: number, opening?: boolean }} resume
   * @returns {Promise<boolean>} Whether the player was kept. False when there
   *   is no playing element, player with its manifest and session to keep, the id differs, the start
   *   failed on an open connection, or the proxy refused it and another one is
   *   connected in its place. Rejects with that refusal when none can be. Rejects with an abort, with the refusal of
   *   the seek, and with `code` `TRANSPORT_LOST` when the connection was lost:
   *   a rebuild over it could not succeed.
   */
  async #recreateSessionUnderPlayer(resume) {
    const video = this.#videoElement;
    const playerSession = this.#session.currentTranscodeSession?.sessionId ?? null;
    if (
      resume.opening ||
      !playerSession ||
      !this.#hlsPlayer.hasManifest() ||
      !(video instanceof HTMLVideoElement) ||
      !(video.readyState > 0)
    ) {
      return false;
    }
    // The ids are the proxy's answer, untrusted: escaped for a log line.
    const shown = JSON.stringify(playerSession);
    try {
      const sourceKey = await this.#loggedWait("source", "restart", () =>
        this.#session.registerSourceOnProxy(this.#transport));
      const { sessionId } = await this.#loggedWait("session-start", "restart", () =>
        this.#session.startAgain(this.#transport, sourceKey));
      this.#throwIfCancelled();
      if (sessionId !== playerSession) {
        this.#session.releaseActiveTranscodeSessions({ reason: "reconnect-other-output" });
        this.#logEvt(
          `reconnect: new session ${JSON.stringify(sessionId)} differs from the player's ${shown}; ` +
            `rebuilding from ${this.#livePlayhead(resume).seconds.toFixed(1)}s`
        );
        return false;
      }
      this.#loadUnderKeptPlayer();
      // The session is held again: advice for it may have come before it was.
      this.#onViewingAdvice(this.#viewing.advice);
      this.#logEvt(
        `reconnect: session ${shown} recreated under the kept player at ${video.currentTime.toFixed(1)}s, ` +
          `${bufferedAheadSeconds(video).toFixed(1)}s still buffered`
      );
      return true;
    } catch (error) {
      if (this.#isAbortError(error) || this.#cancelRequested || error instanceof SeekRefusedError || error?.code === "TRANSPORT_LOST") {
        throw error;
      }
      // The proxy answered that it cannot take the film: it is left and not asked again, and the rebuild asks another.
      if (error?.outcome === "no-capacity") {
        this.#logEvt(`reconnect: the proxy refused to start session ${shown} again; rebuilding on another one`);
        if (this.#proxy?.proxyId) this.#refusedProxiesForThisOpen.add(this.#proxy.proxyId);
        this.#leaveProxy();
        const tried = [...this.#refusedProxiesForThisOpen].map((id) => ({ id, error: "no-capacity" }));
        try {
          await this.#loggedWait("connection", "restart", () => this.#acquireTransport({ tried }));
        } catch (connectError) {
          if (this.#isAbortError(connectError) || this.#cancelRequested) throw connectError;
          this.#debug("no other proxy could be connected after a refusal", { why: String(connectError?.message ?? connectError) });
          throw this.#armRetryAfterRefusal(resume.fileIndex);
        }
        return false;
      }
      if (this.#transport?.isOpen === false) {
        throw Object.assign(new Error("Proxy connection lost.", { cause: error }), { code: "TRANSPORT_LOST" });
      }
      this.#logEvt(
        `reconnect: the session could not be started again under the kept player: ` +
          `${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  }

  /**
   * Show the recoverable connection-lost error screen (Level 3 fallback).
   * #resumeState and the viewer's store are left intact so the manual Retry
   * can still resume.
   *
   * @returns {void}
   */
  #dispatchConnectionLost() {
    this.#viewing.giveUp();
    document.dispatchEvent(
      new CustomEvent(LOADING_EVENTS.PLAYBACK_FAILED, {
        detail: { description: Loading.MESSAGES.connectionLost, canRetry: true }
      })
    );
    this.#writeFacts({ activeFile: null });
  }

  /**
   * Arm the "playback has stabilised" timer: once playback survives
   * {@link RECONNECT_STABLE_RESET_MS} from the answer to the present seek, reset
   * the consecutive-cycle counter so a later, unrelated loss gets the full set
   * of attempts again.
   *
   * @returns {void}
   */
  #armStabilityTimer() {
    clearTimeout(this.#stableTimer);
    this.#stableTimer = null;
    this.#viewing.whenAnswered().then(() => {
      clearTimeout(this.#stableTimer);
      this.#stableTimer = setTimeout(() => {
        this.#reconnectCycles = 0;
        this.#stableTimer = null;
      }, RECONNECT_STABLE_RESET_MS);
    }, () => {
      // silent-ok: without the answer nothing is stable, and what ended the wait is told by its own reconnect or failure.
    });
  }

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  #sleep(ms, opening, wakeFields) {
    const signal = this.#session.abortController.signal;
    return new Promise((resolve, reject) => {
      const finished = () => {
        opening?.retry("wake", "retry-timer", wakeFields);
        signal.removeEventListener("abort", aborted);
        resolve();
      };
      const scheduledAt = opening ? waitTrace.now() : undefined;
      const timer = setTimeout(finished, ms);
      opening?.retry("arm", "retry-timer", { ...wakeFields, scheduledAt, dueAt: scheduledAt + ms, delayMs: ms });
      const aborted = () => {
        clearTimeout(timer);
        opening?.retry("discard", "stale-result", { ...wakeFields, outcome: "cancelled" });
        opening?.end("cancelled", "stale-result");
        signal.removeEventListener("abort", aborted);
        reject(new DOMException("Playback preparation was cancelled.", "AbortError"));
      };
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }

  /**
   * Resolve when connectivity returns; cancellation rejects the pending wait.
   *
   * @returns {Promise<void>}
   */
  #waitForOnline(opening, wakeFields) {
    const signal = this.#session.abortController.signal;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error) => {
        if (done) return;
        done = true;
        window.removeEventListener("online", online);
        signal.removeEventListener("abort", aborted);
        if (error) reject(error);
        else resolve();
      };
      opening?.retry("arm", "online", wakeFields);
      const online = () => {
        opening?.retry("wake", "online", wakeFields);
        finish();
      };
      const aborted = () => {
        opening?.retry("discard", "stale-result", { ...wakeFields, outcome: "cancelled" });
        opening?.end("cancelled", "stale-result");
        finish(new DOMException("Playback preparation was cancelled.", "AbortError"));
      };
      window.addEventListener("online", online);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted || this.#cancelRequested) aborted();
      else if (typeof navigator !== "object" || navigator.onLine !== false) online();
    });
  }

  /**
   * Retry after a lost connection (manual, from the error screen). Delegates
   * to the shared resume path; the proxy is re-selected by the normal flow.
   */
  #onRetryPlayback = () => {
    const resume = this.#resumeState;
    this.#resumeState = null;
    this.#sourceFlowCycles = 0;
    this.#reconnectCycles = 0;
    if (resume?.restartSource) {
      void this.#startSourceFlow(resume.restartSource);
      return;
    }
    if (!resume || !resume.sessionCurrent) {
      return;
    }
    if (this.#retryFrame?.fileIndex === resume.fileIndex) {
      waitTrace.actual.manualRetry(this.#retryFrame.action);
      this.#frameAction = this.#retryFrame.action;
      this.#frameFile = this.#retryFrame.fileIndex;
      this.#frameComplete = false;
      this.#frameAttemptSuspended = true;
    }
    this.#retryFrame = null;
    document.dispatchEvent(
      new CustomEvent(LOADING_EVENTS.SHOW, {
        detail: { status: Loading.MESSAGES.reconnecting }
      })
    );
    // A manual retry starts a fresh connection — do not reuse the dead one.
    void this.#runPlaybackTask(async () => {
      this.#transport = null;
      await this.#resumePlayback(resume);
    });
  };

  /**
   * @param {number} fileIndex
   * @param {{
   *   transport?: import("../../domain/proxy-transport.js").ProxyTransport,
   *   sourceKey?: string,
   *   transcodeVideo?: boolean,
   *   transcodeAudio?: boolean,
   *   statusMessage?: string
   * }} [options]
   * @returns {Promise<void>}
   */
  async #playWithProxyTranscode(fileIndex, options = {}) {
    this.#throwIfCancelled();
    this.#frameAudioSwitchPending = false;
    this.#renewFrameAttempt();
    // Which tracks this session re-encodes. A copied track has no encoder and
    // therefore no line on the waiting overlay; both copied means no encoder
    // line at all, which is the truth about a direct-play session.
    this.#encodingTracks = {
      video: options.transcodeVideo === true,
      audio: options.transcodeAudio !== false
    };
    let transport = options.transport ?? this.#transport ?? null;
    if (!transport) {
      transport = await this.#acquireTransport();
    }
    if (!transport) {
      throw viewerError(Loading.MESSAGES.noProxyAndNoWebseed);
    }
    this.setStatus(
      typeof options.statusMessage === "string" && options.statusMessage.trim().length > 0
        ? options.statusMessage
        : Loading.MESSAGES.preparingHls
    );

    // For WebRTC transport, HLS.js must route all requests through the data
    // channel. The loader takes the transport (not the raw proxy) so a seamless
    // reconnect (transport.replaceWebRtcProxy) redirects segment loads with no
    // player rebuild.
    const hlsLoader = !transport.isHttp
      ? createWebRtcHlsLoader(transport, this.#session.consumerId, this.#viewing)
      : undefined;
    // What the proxy answers about THIS viewer's output other than bytes. One
    // listener per player: the previous one goes with the player it served.
    this.#stopOutcomes?.();
    this.#stopOutcomes = onProxyOutcome((outcome) => this.#onProxyOutcome(outcome));

    // Resuming: the transcode AND the pre-buffer begin AT the target position,
    // so there is a SINGLE loading at the resume point. Loading from 0 and
    // seeking after the reveal showed a second loading screen.
    //
    // BOTH sides have to be told. hls.js gets it as `startPosition`, and the
    // proxy gets it as the position to encode from — this used to rely on the
    // proxy inferring a seek from a far segment request, which it deliberately
    // no longer does: a request steers nothing, and every restart comes from a
    // position the viewer stated. With only hls.js told, a refresh at 1:17:10
    // asked for segment #446 while the encoder was told to start at #0; the
    // request was held for 45 s, answered 404, and the viewer got "no data
    // arrived from the proxy" (field 2026-08-06).
    // One-shot: consumed here so the post-reveal #applyPendingResume does not
    // seek a second time.
    // Where to begin. The field is filled by whichever path opened this file,
    // and it LOSES A RACE: measured 2026-08-06, the position arrived with an
    // event that fires after the session has been created, so this read saw
    // null, the proxy was told `start=0s`, the film loaded from the beginning,
    // and the position was then applied as an ordinary seek once the player was
    // already on screen — a cold start and an encoder restart for something
    // that was known all along.
    //
    // The address bar does not race. It is written before the load begins, it
    // survives a reload, and it is the state by design, so it is consulted
    // whenever the field is empty.
    const { fromField, fromUrl, position: resumeStartPosition } = this.#resumePositionFor(fileIndex);
    this.#seekPosition.reset(resumeStartPosition ?? 0);
    this.#pendingCurrentTime = null;
    // The address bar's position belongs to the file it was written for, and at
    // this moment it still describes the PREVIOUS one: the address is rewritten
    // from `#activeFileIndex`, which does not become this file until the load
    // finishes. Taking it regardless is why picking the next episode started it
    // wherever the last one had got to — field-reported 2026-08-11, and the
    // further into an episode the viewer was, the further into the next one it
    // began.
    const urlState = readUrlState(location.search);
    const urlIsForThisFile = urlState.fileIndex === fileIndex;
    // Said out loud because the two sides have disagreed about it twice: the
    // position reached hls.js, which duly asked for segment #127, while the
    // proxy was told to start at zero and the viewer waited 45.6 s for a
    // segment nobody was making. Whoever drops it, this line and the proxy's
    // matching `start=` name the moment between them.
    this.#logEvt(
      `starting from ${resumeStartPosition == null ? "the beginning" : `${Math.round(resumeStartPosition)}s`}` +
      ` (field=${fromField == null ? "-" : Math.round(fromField)}` +
      ` url=${fromUrl > 0 ? Math.round(fromUrl) : "-"}` +
      `${urlIsForThisFile ? "" : ` [address bar still describes file ${urlState.fileIndex}, ignored]`})`
    );
    // Held so the `playing` handler can say how far the actual start fell from
    // what was asked for.
    this.#resumeAskedFor = typeof resumeStartPosition === "number" && resumeStartPosition > 0
      ? resumeStartPosition
      : null;

    // The attempt this player belongs to. See `onUnrecoverable` below.
    const playerEpoch = this.#playbackEpoch;
    // This player's own: one it replaced, of this attempt too, no longer ends the wait.
    const playerEnded = new AbortController();
    this.#playerEnded = playerEnded;
    const frameAction = this.#frameAction;
    const allocationPosition = this.#seekPosition.value;
    const allocationSubmission = allocationPosition === frameAction?.targetSeconds &&
      this.#frameReportRequired && this.#frameReportState !== "settled"
      ? this.#beginFrameReport(frameAction, playerEpoch, allocationPosition, this.#viewing.present?.id) : null;
    const openingSeekId = this.#viewing.present?.id;
    try {
      await waitTrace.run("B1-B5.output-and-manifest", () => this.#session.streamFileToVideoWithAudioTranscode(fileIndex, this.#videoElement, {
        transport,
        sourceKey: typeof options.sourceKey === "string" ? options.sourceKey : "",
        transcodeVideo: options.transcodeVideo === true,
        transcodeAudio: options.transcodeAudio === true,
        segmentFormat: typeof options.segmentFormat === "string" ? options.segmentFormat : "",
        audioTrackIndex: this.#selectedAudioTrackIndex,
        startPositionSeconds:
          typeof resumeStartPosition === "number" && resumeStartPosition > 0 ? resumeStartPosition : 0,
        getStartPositionSeconds: () => this.#seekPosition.value,
        // The picture as the viewer sees it, which bounds the height of a
        // re-encoded output (roadmap item 98). Sent with the request that opens
        // the output; a change is written with the next report.
        visiblePicture: options.transcodeVideo === true ? this.#visiblePictureNow() : null,
        ...this.#viewerReadings(),
        playHls: (videoElement, manifestUrl, playOptions = {}) => {
          // This player is the proxy's the attempt is now on; `play` destroys the
          // one being left before it makes it.
          this.#leavingProxy = false;
          return this.#hlsPlayer.play(videoElement, manifestUrl, {
            ...(hlsLoader ? { loader: hlsLoader } : {}),
            startPosition: this.#seekPosition.value ?? 0,
            getStartPositionSeconds: () => this.#seekPosition.value,
            onLevelSwitched: (height) => this.#onHlsLevelSwitched(height),
            onAudioSwitching: () => {
              this.#frameTailSamples = [];
              this.#frameTailCandidate = null;
              this.#frameAudioSwitchPending = true;
              if (!this.#frameAttemptSuspended) this.#renewFrameAttempt();
            },
            onAudioSwitched: (track, selected) => {
              if (track !== this.#hlsPlayer.currentAudioTrack()) return;
              const choice = this.#deliveryAudioChoice;
              if (choice && choice.pick === this.#audioPickSeq && choice.trackIndex === track) {
                if (selected) {
                  choice.observation.finish("success", null, selected);
                  this.#deliveryAudioChoice = null;
                } else {
                  choice.observation.operation.edge("observe", { reason: "missing-identity" });
                }
              }
              this.#frameAudioSwitchPending = false;
              if (!this.#frameAttemptSuspended) this.#renewFrameAttempt();
            },
            onFragmentFar: (report) => this.#reportFragmentFar(report),
            // The epoch this player belongs to, captured now. Read at report time
            // it would always equal the current one, which is the same as having
            // no guard: a fault from an abandoned attempt's player would then be
            // able to kill the live one.
            onUnrecoverable: (details, flags) => this.#onPlayerUnrecoverable(details, playerEpoch, flags, () =>
              playerEnded.abort(this.#armRetryableStall(fileIndex, Loading.MESSAGES.playerCannotContinue))),
            onMediaRebuild: (position) => this.#onMediaRebuild(playerEpoch, position),
            onManifestWait: () => this.#onManifestWait(playerEpoch),
            ...playOptions,
            attemptId: playerEpoch
          });
        },
        onTranscodeProgress: (progress) =>
          this.#showWaitProgress(progress, fileIndex, () => playerEpoch !== this.#playbackEpoch)
      }));
      // The session is held now: advice for it may have come before it was.
      this.#onViewingAdvice(this.#viewing.advice);
      // The loading has started, unless a later seek has stopped it and starts it itself.
      if (this.#viewing.present?.id === openingSeekId) this.#reportedPlace.loadingStarted();
      // The session was started after the answer to the present seek, so an
      // allocation at the seek's target is the evidence that it was adopted.
      this.#settleFrameReport(allocationSubmission,
        this.#seekPosition.value === allocationPosition);
    } catch (error) {
      // THIS MACHINE HAS NO PLACE FOR IT NOW (roadmap item 97, step 14). Found
      // when the output is opened, before a frame is shown, so the viewer is
      // moved to a proxy that says it can serve the file instead of being left
      // on one that would stall — the same question the plan's refusal asks.
      if (error?.outcome === "no-capacity") {
        const result = await this.#moveToAnotherProxy(error);
        this.#throwIfCancelled(playerEpoch);
        if (result === "moved") {
          return await this.#playVideoFile(fileIndex);
        }
        throw this.#armRetryAfterRefusal(fileIndex);
      }
      throw error;
    }
    try {
      await this.#waitForStart(playerEpoch, fileIndex);
    } catch (error) {
      // The proxy took the file and then refused the wait for its start. Another
      // proxy is tried as for a refused opening; with none, the waits go on.
      if (error?.outcome !== "no-capacity") {
        throw error;
      }
      const result = await this.#moveToAnotherProxy(error);
      this.#throwIfCancelled(playerEpoch);
      if (result === "moved") {
        // The player holds the refuser's stream, which is closed.
        this.#hlsPlayer.clear();
        this.#subtitlePlayback.clear();
        return await this.#playVideoFile(fileIndex);
      }
      if (result === "moved on") {
        // The viewer left or the opening was replaced while the server was asked: this one
        // ends silently (an abort), with no error and no Retry.
        const handedOver = new Error("The opening was handed to another recovery.");
        handedOver.name = "AbortError";
        throw handedOver;
      }
      await this.#waitForStart(playerEpoch, fileIndex);
    }
  }

  /**
   * The start's two waits, once the output is open: the first segment's
   * production, then the pre-buffer cushion.
   *
   * @param {number} playerEpoch
   * @param {number} fileIndex The file being opened; `#activeFileIndex` is set only after this wait.
   * @returns {Promise<void>}
   */
  async #waitForStart(playerEpoch, fileIndex) {
    // The proxy may have said the output cannot be made between the manifest
    // reaching the player and this wait: nothing is left to wait for.
    this.#throwIfCancelled(playerEpoch);
    // Transcoded HLS is always browser-compatible (proxy outputs H.264/AAC), so
    // a codec-decodability check is unnecessary. More importantly, waiting for a
    // presented frame here deadlocks on iOS because the player view is still
    // occluded by the modal loading dialog (see #ensureVideoReady).
    //
    // Keep the status moving while the FIRST segment is produced and buffered:
    // waitForHlsPlaylist returns immediately for the synthetic VOD playlist, so
    // its progress polling stops here — poll the session directly until the
    // player is ready.
    // Phase 1 — first segment production: the progress poll writes the loading
    // status ("Preparing first segment… / ETA").
    const preparation = new AbortController();
    this.#preparationAbort = preparation;
    const stopProgressPoll = this.#startTranscodeProgressPoll(error => preparation.abort(error), fileIndex);
    // The poll's progress read still in flight when it stops; the pre-buffer wait takes it as its first read.
    let handedOver = null;
    try {
      await waitTrace.run("B11.metadata", () => this.#ensureVideoReady({ requireDecodedFrame: false,
        signal: AbortSignal.any([this.#session.abortController.signal, preparation.signal, this.#playerEnded?.signal].filter(Boolean)) }));
    } finally {
      // Stop the poll BEFORE pre-buffering, so only #waitForPrebuffer writes the
      // status during the cushion fill. Otherwise both write it (poll every ~1 s,
      // pre-buffer every 250 ms) and the text flickers between "ETA…" and
      // "Buffering…".
      handedOver = stopProgressPoll();
      this.#preparationAbort = null;
    }
    // Phase 2 — pre-buffer: don't reveal the player until a cushion of video is
    // buffered ahead, so a transient production/delivery dip right after start
    // doesn't immediately stall. The video stays paused (player hidden) so hls.js
    // fills the buffer without draining it; #waitForPrebuffer is the only status
    // writer here.
    await waitTrace.run("C1.prebuffer",
      () => this.#waitForPrebuffer(this.#videoElement, playerEpoch, fileIndex, handedOver));
  }

  /**
   * Wait until the proxy's trajectory forecast says playback can reach the end
   * without exhausting the measured client buffer.
   *
   * @param {HTMLVideoElement} videoElement
   * @param {number} [epoch]
   * @param {number} fileIndex - The file being opened; its supply line is read
   *   during the wait.
   * @param {{ read: Promise<object|null>, requestedAt: number, choice: object }|null} [handedOver] - The
   *   progress read the first-segment poll had in flight when it stopped, with
   *   the time (`performance.now()`) it was asked and the subtitle choice of
   *   that moment; the wait's first read, so that read is not asked twice.
   * @returns {Promise<void>}
   */
  async #waitForPrebuffer(videoElement, epoch = this.#playbackEpoch, fileIndex, handedOver = null) {
    if (!(videoElement instanceof HTMLVideoElement)) {
      return;
    }
    // Cold-start: prebuffer entry ≈ "prepare done" (t3). t4 is a successful
    // return below.
    if (this.#coldStart) {
      this.#coldStart.t3 = performance.now();
    }
    // The player is hidden during pre-buffer, so the video MUST stay paused.
    // If it plays here it drains the buffer, so `ahead` never reaches the
    // target — the loading screen sticks while audio is heard. The player starts
    // playback when the machine reaches ADVANCING.
    if (!videoElement.paused) {
      this.#logEvt("player.pause reason=prebuffer");
      // Ours, not the viewer's — see domain/playback-intent.js. Read as the
      // viewer's, this single line ended every cold open stopped on its first
      // frame.
      pauseWithoutIntent(videoElement);
    }
    let loggedReason = "";
    // For the wedge below: what the buffer last read, and when it last grew.
    let lastAhead = -1;
    let lastGrowthAt = Date.now();
    let cachedProgress = null;
    let lastProgressFetchAt = 0;
    // What the page held ahead when the proxy was last asked.
    let aheadAtFetch = -1;
    let saidProxyUnaware = false;
    // Whether the last ask was answered and refused with `subtitles-pending`, by
    // the page or by the proxy.
    let subtitlesPending = false;
    let handed = handedOver;
    let endSubtitleHold = null;
    const finishSubtitleHold = (outcome) => {
      endSubtitleHold?.({ outcome });
      endSubtitleHold = null;
    };
    const frameAction = this.#frameAction;
    this.#subtitlePlayback.observeInheritedSelection?.(frameAction, fileIndex);
    const observation = observeReadiness({ gate: "start", log: line => this.#logEvt(line), trace: waitTrace, action: frameAction });
    const forecastObservation = () => {
      observation.subtitleReport(this.#subtitlePlayback.startSelection());
      const now = performance.now();
      this.#setFrameGate(frameAction, observation.forecast(now), now);
    };
    const endWait = (outcome) => {
      finishSubtitleHold(outcome);
      observation.ended(outcome);
    };
    forecastObservation();
    // The proxy's answer that the output cannot be made is not the viewer's cancel.
    const endedBy = (error) => error?.outcome === "output-failed" ? "output-failed"
      : error?.name === "AbortError" ? "cancelled" : "error";
    while (true) {
      try {
        this.#throwIfCancelled(epoch);
        this.#playerEnded?.signal.throwIfAborted();
      } catch (error) {
        endWait(endedBy(error));
        throw error;
      }
      if (videoElement.error) {
        endWait("video-error");
        return;
      }
      // Re-assert pause in case leftover play-intent resumed it.
      if (!videoElement.paused) {
        pauseWithoutIntent(videoElement);
      }
      const now = Date.now();
      // ASKED AGAIN WHEN A PIECE HAS ARRIVED, not only every 1.5 s. A piece the
      // page appends is what the start waits for, and the answer that lets it
      // start came up to 1.5 s after it: on Home Assistant the last piece a
      // seek needed reached the page at 07:19:56.1 and the start was allowed
      // at the next ask, 07:19:57.4 (r68, torrent-tv/meta#178). The proxy reads
      // what the page holds from its report, so the report goes first.
      const aheadNow = this.#lastBufferedAhead ?? bufferedAheadSeconds(videoElement);
      const grown = aheadAtFetch >= 0 && aheadNow > aheadAtFetch + 0.01;
      const due = now - lastProgressFetchAt >= observation.askEveryMs;
      const choice = this.#subtitlePlayback.startSelection();
      // The page alone refused a ready answer, and the choice is now off or a
      // file: that answer releases below, and nothing is asked.
      const answerReleases = subtitlesPending && cachedProgress.playbackReadiness.ready === true && choice.state === "none";
      // Asked again as well once the choice is another than when an answer
      // refused for subtitles was asked for.
      const choiceWritten = subtitlesPending && observation.choiceWrittenSinceAsk(choice);
      // When the answer read in this pass was received, and what sets the next ask; null while the pass has read none.
      let receivedAt = null;
      let nextAskBy = null;
      if (!answerReleases && (due || grown || choiceWritten)) {
        if (grown) reportNow();
        if (!due) {
          observation.woken({ at: performance.now(), by: grown ? "buffer-grown" : "subtitle-choice-written" });
          forecastObservation();
        }
        subtitlesPending = false;
        lastProgressFetchAt = now;
        aheadAtFetch = aheadNow;
        try {
          // The first read is the poll's own when it had one in flight; used once, a failure included.
          const taken = handed;
          handed = null;
          const requestedAt = taken?.requestedAt ?? performance.now();
          observation.asking();
          observation.sent(requestedAt, taken?.choice ?? choice);
          forecastObservation();
          nextAskBy = "read-retry";
          cachedProgress = await waitTrace.run("C1.1.read-proxy-readiness", () =>
            taken?.read ?? this.#session.fetchActiveTranscodeProgress(), { process: "C1.1" });
          receivedAt = performance.now();
          nextAskBy = "cadence";
          // The supply row is read at the same cadence, from the same call
          // the buffering wait uses. Taken once while the file opened, it
          // stood for the whole wait: "1.7 MB/s • 0 B of 2 B needed" for
          // twelve minutes while the swarm went from 1.7 to 0.6 MB/s and the
          // 2 bytes, a header read, had long been satisfied (Home Assistant
          // 2026-10-26, Despicable Me 3 BDRemux, torrent-tv/meta#239). The
          // reading also stood still because `#activeFileIndex` is set only
          // after this wait, so the stats reader answered null: the index of
          // the file being opened comes from the caller.
          const stats = await this.#fetchBufferingStats(fileIndex, cachedProgress?.playbackReadiness?.operations);
          if (stats) this.#lastDownloadStats = stats;
        } catch (error) {
          // The proxy refuses the wait: the start moves the viewer (`#playVideoFile`).
          if (error?.outcome === "no-capacity" && this.#anotherProxyMayServe) {
            endWait("error");
            throw error;
          }
          // The estimate and the quality menu are built from these readings; a
          // run of failures freezes both at their last value with no sign why.
          // Said on the edge — this poll runs about once a second.
          if (!this.#progressPollFailing) {
            this.#progressPollFailing = true;
            console.warn(
              `[torrent-tv] the transcode progress stopped being readable: ` +
              `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }
      try {
        this.#throwIfCancelled(epoch);
        this.#playerEnded?.signal.throwIfAborted();
      } catch (error) {
        endWait(endedBy(error));
        throw error;
      }
      try {
        this.#assertTranscodeProgress(cachedProgress);
      } catch (error) {
        endWait(endedBy(error));
        throw error;
      }
      // The published reading, not a fresh one of our own — see the listener.
      const { ahead, startSubtitle, subtitleHold, readiness, verdict } = waitTrace.run("C1.2.evaluate-readiness", () => {
        const ahead = this.#lastBufferedAhead ?? bufferedAheadSeconds(videoElement);
        const proxyReadiness = cachedProgress?.playbackReadiness;
        const first = readinessVerdict({ readiness: proxyReadiness });
        if (first.verdict === "fail") {
          if (waitTrace.enabled) waitTrace.actual.readinessEvaluation(cachedProgress, "start", first.verdict, first.reason, performance.now());
          endWait("error");
          throw new Error("Prepared media contains a timestamp gap; playback cannot start.");
        }
        const startSubtitle = this.#subtitlePlayback.startSelection();
        const subtitleHold = first.verdict === "release"
          ? subtitleStartHold(startSubtitle, proxyReadiness)
          : null;
        if (subtitleHold === "proxy-unaware" && !saidProxyUnaware) {
          saidProxyUnaware = true;
          this.#logEvt(
            `prebuffer: this proxy does not state whether subtitle track ${startSubtitle.trackIndex} ` +
              `has been read; starting without waiting for it`
          );
        }
        const verdict = readinessVerdict({ readiness: proxyReadiness, subtitleHold });
        const holdsForSubtitles = verdict.reason === "subtitles-pending";
        if (holdsForSubtitles && !endSubtitleHold) {
          endSubtitleHold = waitTrace.open("C3.subtitle-hold", { process: "C3",
            trackIndex: startSubtitle?.trackIndex ?? null, state: startSubtitle?.state ?? null });
        } else if (!holdsForSubtitles && endSubtitleHold) {
          finishSubtitleHold("released");
        }
        // Only the page's own hold replaces the answer: a proxy that waits for the subtitle itself states its delay.
        const readiness = holdsForSubtitles && proxyReadiness.ready === true
          ? { ...proxyReadiness, ready: false, delaySeconds: null, reason: "subtitles-pending" }
          : proxyReadiness;
        return { ahead, startSubtitle, subtitleHold, readiness, verdict };
      }, { process: "C1.2" });
      const evaluatedReadiness = waitTrace.enabled
        ? waitTrace.actual.readinessEvaluation(cachedProgress, "start", verdict.verdict, verdict.reason, performance.now())
        : undefined;
      if (waitTrace.enabled && verdict.reason === "subtitles-pending" && cachedProgress?.playbackReadiness?.ready === true) {
        this.#subtitlePlayback.observeVeto(frameAction, verdict.reason, evaluatedReadiness?.request);
      }
      if (receivedAt !== null) {
        subtitlesPending = verdict.reason === "subtitles-pending";
        observation.answered({ at: receivedAt, progress: cachedProgress, evaluatedAt: performance.now() });
      }
      waitTrace.event("C1.gate", { ready: readiness?.ready, reason: readiness?.reason,
        subtitleHold, bufferedAhead: ahead });
      waitTrace.run("C1.3.update-browser-readiness", () => this.#waitingModel.update({
        playbackReadiness: readiness,
        bufferedAhead: ahead
      }), { process: "C1.3" });
      if (verdict.verdict === "release") {
        const subtitles = readiness.subtitles;
        this.#logEvt(
          `prebuffer ready delay=${Number(readiness.delaySeconds).toFixed(2)}s ` +
            `ahead=${ahead.toFixed(1)}s reserve=${Number(readiness.reserveSeconds).toFixed(1)}s ` +
            `prepared=${readiness.preparedSegments} reason=${readiness.reason} ` +
            `subtitles=${subtitles ? `${subtitles.fileIndex}:${subtitles.trackIndex ?? "file"}` : String(subtitles)} ` +
            `start=${startSubtitle.state}`
        );
        const releasedAt = performance.now();
        observation.released(releasedAt, evaluatedReadiness);
        this.#setFrameGate(frameAction, null, releasedAt, true);
        this.#logColdStart();
        return;
      }
      const reason = verdict.reason;
      if (reason !== loggedReason) {
        loggedReason = reason;
        this.#logEvt(
          `prebuffer waiting ahead=${ahead.toFixed(1)}s ` +
            `delay=${Number.isFinite(readiness?.delaySeconds) ? `${readiness.delaySeconds.toFixed(2)}s` : "unknown"} ` +
            `reason=${reason}`
        );
      }
      // The loader stops at a segment join while the element is paused, which
      // is the whole of this wait — hls.js computes the buffered run with a
      // hole tolerance of zero whenever `paused` is true, so `maxBufferHole`
      // does not reach it here. Nothing else explains a buffer that stands
      // still while segments sit finished on the proxy. Telling the loader
      // where the media really ends restarts it past the join; harmless when
      // there was no join, since that is where it was already headed.
      if (ahead > 0 && Math.abs(ahead - lastAhead) < 0.01) {
        if (Date.now() - lastGrowthAt >= PREBUFFER_NUDGE_AFTER_MS) {
          lastGrowthAt = Date.now();
          const end = bufferedEndSeconds(videoElement);
          const restarted = waitTrace.run("C1.4.resume-loader-at-buffered-end",
            () => this.#hlsPlayer.resumeLoadAt(end), { process: "C1.4", bufferedEndSeconds: end });
          this.#logEvt(`prebuffer stood still at ${ahead.toFixed(1)}s — ${restarted
            ? `restarting HLS loading at ${end.toFixed(1)}s`
            : "waiting for the active segment request"}`);
        }
      } else {
        lastAhead = ahead;
        lastGrowthAt = Date.now();
      }
      // Renders on its own — its return value must NOT be fed back through
      // setStatus. Doing that stored the finished text as the STEP, and the
      // next render appended the supply, readiness and time rows to it: exactly
      // three rows per pass, measured 2026-08-09 growing 21 rows/771 chars to
      // 24/830 to 27/… until the line ran off the screen.
      // Published, not drawn: the overlay keeps its own model and renders from
      // these facts. This used to call the formatter directly, which is how a
      // component that no longer talks to the overlay went on computing text
      // nobody read.
      waitTrace.run("C1.5.publish-current-readings", () => document.dispatchEvent(new CustomEvent(PROXY_EVENTS.MEASURED, {
        detail: {
          downloadStats: this.#lastDownloadStats,
          transcodeProgress: cachedProgress,
          playbackReadiness: readiness ?? null,
          bufferLimitSeconds: this.#browserBufferLimitSeconds
        }
      })), { process: "C1.5" });
      if (nextAskBy !== null) {
        const passEndsAt = performance.now();
        const dueAt = passEndsAt + lastProgressFetchAt + observation.askEveryMs - Date.now();
        observation.scheduled({ at: observation.nextCheckAt(passEndsAt, dueAt), by: nextAskBy });
        forecastObservation();
      } else if (observation.subtitleReport(startSubtitle)) {
        const now = performance.now();
      this.#setFrameGate(frameAction, observation.forecast(now), now);
      }
      await waitTrace.run("C1.6.wait-for-next-gate-check",
        () => new Promise((resolve) => setTimeout(resolve, observation.checkEveryMs)), { process: "C1.6" });
    }
  }

  /**
   * Log the one-line cold-start summary for the proxy-served flow, then clear
   * the marks. No-op unless all phase marks were captured (a direct/webseed
   * start, or a partially-instrumented path, logs nothing rather than NaN).
   *
   * @returns {void}
   */
  #logColdStart() {
    const c = this.#coldStart;
    this.#coldStart = null;
    if (!c || ![c.t0, c.t1, c.t2, c.t3].every((v) => typeof v === "number")) {
      return;
    }
    const t4 = performance.now();
    const stages = {
      totalMs: t4 - c.t0,
      transportMs: c.t1 - c.t0,
      planMs: c.t2 - c.t1,
      prepareMs: c.t3 - c.t2,
      prebufferMs: t4 - c.t3
    };
    this.#coldStartStages = stages;
    this.#logEvt(
      `cold-start total=${Math.round(stages.totalMs)}ms ` +
        `transport=${Math.round(stages.transportMs)}ms plan=${Math.round(stages.planMs)}ms ` +
        `prepare=${Math.round(stages.prepareMs)}ms prebuffer=${Math.round(stages.prebufferMs)}ms`
    );
  }

  /**
   * Emit a timestamped `[evt]` diagnostic line (UTC, same zone as the proxy
   * logger) for correlation. Temporary.
   *
   * Lines carry values the proxy sent: control characters are escaped, so one
   * message stays one line.
   *
   * @param {string} message
   * @returns {void}
   */
  #logEvt(message) {
    const line = String(message).replace(/\p{Cc}/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    console.debug(`[evt] ${new Date().toISOString().slice(11, 23)} ${line}`);
  }


  /**
   * Poll the active transcode session's progress every second and render it,
   * until the returned stop function is called. Used to keep the loading status
   * moving while the first segment is produced/buffered after the playlist is
   * already available.
   *
   * @param {(error: Error) => void} onFailure
   * @param {number} fileIndex - The file being opened; its supply line is read
   *   with each progress answer.
   * @returns {() => ({ read: Promise<object|null>, requestedAt: number, choice: object }|null)} Stop
   *   function; it returns the progress read still in flight with the time it
   *   was asked (`performance.now()`) and the subtitle choice of that moment,
   *   or null, so the next wait can take that read as its own instead of asking
   *   again.
   */
  #startTranscodeProgressPoll(onFailure, fileIndex) {
    let stopped = false;
    let reading = null;
    const tick = async () => {
      while (!stopped) {
        try {
          let progress;
          try {
            reading = { requestedAt: performance.now(), choice: this.#subtitlePlayback.startSelection(), read: null };
            reading.read = this.#session.fetchActiveTranscodeProgress();
            progress = await reading.read;
          } finally {
            reading = null;
          }
          if (!stopped && progress) await this.#showWaitProgress(progress, fileIndex, () => stopped);
        } catch (error) {
          if (error?.outcome === "output-failed" ||
              (error?.outcome === "no-capacity" && this.#anotherProxyMayServe)) {
            onFailure(error);
            return;
          }
          // Same readings, the other poll. Reported once per run of the
          // condition for the same reason.
          if (!this.#progressPollFailing) {
            this.#progressPollFailing = true;
            console.warn(
              `[torrent-tv] the transcode progress poll failed: ` +
              `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
        if (stopped) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    };
    void tick();
    return () => {
      stopped = true;
      return reading;
    };
  }

  /**
   * Show one transcode progress read of a wait: the supply row follows it, for
   * the file being opened (`#activeFileIndex` is set only after the start
   * wait), then the progress is rendered. Both waits for the output (the
   * playlist and the first segment) use it.
   *
   * @param {object} progress
   * @param {number} fileIndex - The file being opened.
   * @param {() => boolean} [isStopped] - True when the wait ended during the stats read.
   * @returns {Promise<void>}
   */
  async #showWaitProgress(progress, fileIndex, isStopped = () => false) {
    const stats = await this.#fetchBufferingStats(fileIndex, progress.playbackReadiness?.operations);
    if (isStopped()) return;
    if (stats) this.#lastDownloadStats = stats;
    this.#renderTranscodeProgress(progress);
  }

  /**
   * Render the proxy's playback forecast and measured buffer while transcode
   * progress is polled.
   *
   * @param {object | null} progress
   * @returns {void}
   */
  #renderTranscodeProgress(progress) {
    if (!progress || typeof progress !== "object") {
      return;
    }
    this.#assertTranscodeProgress(progress);
    const ageRange = progress.snapshotAgeRangeMs;
    const snapshotAge = ageRange && Number.isFinite(ageRange.minimumAgeMs) && Number.isFinite(ageRange.maximumAgeMs)
      ? `${ageRange.minimumAgeMs.toFixed(1)}-${ageRange.maximumAgeMs.toFixed(1)}ms` : "unknown";
    console.debug(`[progress-snapshot-age] revision=${progress.playbackReadiness?.revision ?? "-"} ` +
      `ageMs=${snapshotAge}`);
    const unified = this.#waitingModel.update({
      bufferedAhead: bufferedAheadSeconds(this.#videoElement),
      playbackReadiness: progress.playbackReadiness
    });
    // Proxy preparation does not measure the browser's playback buffer.
    if ((unified.cushionPercent ?? 0) <= 0) {
      this.setStatus("Preparing playback...");
    }
    this.#publishTranscodeMeasurements(progress);
  }

  /**
   * Publish the current action's estimate and readiness to the waiting overlay.
   * The seek hold uses the same progress endpoint as startup, so its answers
   * must reach the display even though startup polling has already stopped.
   *
   * @param {object} progress
   * @returns {void}
   */
  #publishTranscodeMeasurements(progress) {
    if (progress?.frameForecast) {
      // The response may have waited for a stats read before it reached here.
      // Only the accepted, still-current read may change endpoint diagnostics.
      const current = this.#frameForecastEvidence?.latest();
      if (current?.evidence === progress.frameForecast) this.#refreshFrameEndpoint();
      else {
        const { frameForecast: _obsolete, ...remaining } = progress;
        progress = remaining;
      }
    }
    document.dispatchEvent(new CustomEvent(PROXY_EVENTS.MEASURED, {
      detail: {
        downloadStats: { ...this.#lastDownloadStats },
        transcodeProgress: progress,
        playbackReadiness: progress?.playbackReadiness ?? null
      }
    }));
  }


  /**
   * Ends the preparation when the proxy says the output cannot be made: a
   * progress answer with `state: "failed"` throws the error of
   * `#outputFailedError`.
   *
   * @param {{ state?: string, error?: string } | null} progress
   * @returns {void}
   */
  #assertTranscodeProgress(progress) {
    if (progress?.state !== "failed") return;
    throw this.#outputFailedError(progress.error || "The proxy could not prepare playback.");
  }

  /**
   * The error for an output the proxy says cannot be made. It names the file
   * being opened and offers no Retry; `reason` goes to the log only. Without a
   * name it is a plain error, so the general final message of
   * `viewer-failure.js` is shown.
   *
   * @param {string} reason
   * @returns {Error & { outcome: "output-failed" }}
   */
  #outputFailedError(reason) {
    this.#logEvt(`the proxy cannot make the output: ${reason}`);
    const fileIndex = this.#openingFileIndex ?? this.#activeFileIndex;
    const name = this.#session.current?.files?.find(file => file.index === fileIndex)?.name;
    const error = typeof name === "string" && name.length > 0
      ? viewerError(Loading.MESSAGES.outputCannotBeMade(name))
      : new Error(reason);
    return Object.assign(error, { outcome: "output-failed" });
  }

  /**
   * @param {{ requireDecodedFrame?: boolean, signal?: AbortSignal }} [options]
   *   When `requireDecodedFrame` is false, readiness is satisfied once metadata
   *   is known, without waiting for dimensions or a *presented* video frame.
   *   This is required for the HLS/transcode path on iOS: the
   *   player view is still occluded by the modal loading dialog at this point,
   *   and iOS never presents a frame for an off-screen video, so waiting for
   *   `requestVideoFrameCallback` would deadlock (player won't show until a
   *   frame is decoded; a frame won't present until the player is shown).
   *   The presented-frame wait is only needed for direct-playback probing,
   *   where it doubles as a codec-decodability check.
   * @returns {Promise<void>}
   */
  async #ensureVideoReady(options = {}) {
    const videoElement = this.#videoElement;
    if (!(videoElement instanceof HTMLVideoElement)) {
      throw new Error(Loading.MESSAGES.playerNotReady);
    }
    const tracePlayer = options?.requireDecodedFrame === false ? this.#hlsPlayer.deliveryPlayer?.() : null;
    const metadata = tracePlayer ? waitTrace.delivery?.op("B11", "metadata", undefined, { player: tracePlayer }) : null;
    metadata?.edge("begin", {});
    const signal = options.signal ?? this.#session.abortController.signal;
    await waitForMediaReady(videoElement, {
      signal,
      requirePicture: options?.requireDecodedFrame !== false,
      unsupportedMessage: Loading.MESSAGES.selectedFileUnsupported,
      ...(metadata ? { onObservation: error => {
        if (this.#videoElement !== videoElement || this.#hlsPlayer.deliveryPlayer?.() !== tracePlayer ||
            !sameDeliveryScope(metadata.captured, waitTrace.delivery?.capture())) {
          metadata.edge("discard", { outcome: "superseded", reason: "stale" });
        } else if (error && (signal.aborted || error.name === "AbortError")) {
          metadata.edge("discard", { outcome: "cancelled", reason: "aborted" });
        } else if (error) {
          metadata.edge("end", { outcome: "failed", reason: error.canRetry ? "failed" : "unsupported" });
        } else {
          metadata.edge("end", { outcome: "success", readyState: videoElement.readyState });
        }
      } } : {})
    });
  }

  /**
   * Whether this is the page's own error of a file the browser cannot play.
   *
   * @param {unknown} error
   * @returns {boolean}
   */
  #isUnsupportedError(error) {
    return error?.code === MEDIA_UNSUPPORTED;
  }

  /**
   * @param {unknown} error
   * @returns {boolean}
   */
  #isAbortError(error) {
    if (error instanceof DOMException) {
      return error.name === "AbortError";
    }
    return error instanceof Error && error.name === "AbortError";
  }

  /**
   * Emit a debug line to the browser console.  All playback decisions,
   * fallbacks and failures are mirrored here (in addition to the on-screen
   * status) so issues can be diagnosed from the console.
   *
   * @param {string} message
   * @param {unknown} [data]
   * @returns {void}
   */
  #debug(message, data) {
    if (data === undefined) {
      console.debug(`[torrent-tv] ${message}`);
      return;
    }
    console.debug(`[torrent-tv] ${message}`, data);
  }

  /**
   * @param {{ audioCodec?: string, videoCodec?: string }} codecs
   * @returns {Promise<{ audioSupported: boolean, videoSupported: boolean }>}
   */
  async #predictCodecSupport(codecs, observed) {
    const [audioSupported, videoSupported] = await Promise.all([
      this.#isAudioCodecLikelySupported(codecs.audioCodec, observed),
      this.#isVideoCodecLikelySupported(codecs.videoCodec, observed)
    ]);
    return { audioSupported, videoSupported };
  }

  /**
   * @param {string | undefined} codec
   * @returns {Promise<boolean>}
   */
  async #isAudioCodecLikelySupported(codec, observed) {
    const normalized = typeof codec === "string" ? codec.trim().toLowerCase() : "";
    if (!normalized) {
      return true;
    }
    const mediaCapabilities = await this.#checkMediaCapabilitiesAudioSupport(normalized, observed);
    if (mediaCapabilities != null) {
      return mediaCapabilities;
    }
    const audio = document.createElement("audio");
    const mimeCandidates = AUDIO_CODEC_MIME_CANDIDATES[normalized] ?? [];
    if (mimeCandidates.length === 0) {
      return false;
    }
    for (const mime of mimeCandidates) {
      observed?.mark("dispatch");
      const support = audio.canPlayType(mime);
      if (support === "probably" || support === "maybe") {
        return true;
      }
    }
    return false;
  }

  /**
   * @param {string | undefined} codec
   * @returns {Promise<boolean>}
   */
  async #isVideoCodecLikelySupported(codec, observed) {
    const normalized = typeof codec === "string" ? codec.trim().toLowerCase() : "";
    if (!normalized) {
      // Unknown video codec: do NOT assume it is playable. Copying an
      // undecodable codec (e.g. xvid) yields a black screen, and the WebRTC
      // transport has no direct-playback probe to fall back on. Treat unknown
      // as unsupported so the video track is transcoded to H.264.
      return false;
    }
    const mediaCapabilities = await this.#checkMediaCapabilitiesVideoSupport(normalized, observed);
    if (mediaCapabilities != null) {
      return mediaCapabilities;
    }
    const video = document.createElement("video");
    const mimeCandidates = VIDEO_CODEC_MIME_CANDIDATES[normalized] ?? [];
    if (mimeCandidates.length === 0) {
      return false;
    }
    for (const mime of mimeCandidates) {
      observed?.mark("dispatch");
      const support = video.canPlayType(mime);
      if (support === "probably" || support === "maybe") {
        return true;
      }
    }
    return false;
  }

  /**
   * Start polling `/api/sources/:sourceKey/stats` every 2 s and update the
   * loading status with peer count, speed, and file download progress.
   *
   * Returns a stop function — call it when the metadata wait is over.
   *
   * @param {import("../../domain/proxy-transport.js").ProxyTransport} transport
   * @param {string} sourceKey
   * @param {number} fileIndex
   * @returns {() => void} Stop polling.
   */
  #startTorrentStatsPoll(transport, sourceKey, fileIndex) {
    let stopped = false;
    const opening = waitTrace.opening;
    const polling = opening?.op("A11", { role: "envelope" });

    const poll = async () => {
      while (!stopped) {
        let request = null;
        let observed;
        try {
          const query = new URLSearchParams({
            fileIndex: String(fileIndex),
            consumer: this.#session.consumerId
          });
          const seekId = this.#viewing.present?.id ?? null;
          const epoch = this.#playbackEpoch;
          const isCurrent = () => !stopped && epoch === this.#playbackEpoch && (this.#viewing.present?.id ?? null) === seekId;
          request = this.#frameEvidenceForRead().begin(query, { phase: "source", seekId, sourceKey, fileIndex, current: isCurrent });
          const requestStartedAt = performance.now();
          const sourceWaitContext = waitTrace.current ? { ...waitTrace.current } : null;
          const resp = await transport.fetch(
            `/api/sources/${encodeURIComponent(sourceKey)}/stats?${query}`,
            { cache: "no-store", waitProcess: "A11" }
          );
          observed = opening?.response(resp);
          if (!stopped && resp.ok) {
            const stats = await resp.json();
            const responseReceivedAt = performance.now();
            const timing = stats?.sourceSnapshotTransport;
            const ageRange = hasCaptureClock(timing?.clockEpoch, timing?.snapshotClockEpoch)
              ? requestSnapshotAgeRange({ requestStartedAt, responseReceivedAt,
              requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
              snapshotStartedAtProxy: timing?.snapshotStartedAtProxyMs,
              snapshotCompletedAtProxy: timing?.snapshotCompletedAtProxyMs,
              responsePreparedAtProxy: timing?.responsePreparedAtProxyMs,
              requestClockEpoch: timing?.clockEpoch, snapshotClockEpoch: timing?.snapshotClockEpoch }) : null;
            if (ageRange) {
              stats.sourceSnapshotAgeRangeMs = ageRange;
              waitTrace.event("A5.source-snapshot-age", { process: "A5", phase: "event",
                fileIndex, minimumAgeMs: ageRange.minimumAgeMs, maximumAgeMs: ageRange.maximumAgeMs }, sourceWaitContext);
            }
            const current = isCurrent();
            waitTrace.actual.clock(resp, timing, request, stats.frameForecast,
              { current: current && (!request || this.#frameForecastEvidence.current(request)) });
            if (current && (!request || this.#frameForecastEvidence.current(request))) {
              const frame = request ? this.#frameForecastEvidence.receive(request, stats.frameForecast, ageRange,
                ageRange ? { clockEpoch: timing.clockEpoch, startedAt: timing.snapshotStartedAtProxyMs,
                  completedAt: timing.snapshotCompletedAtProxyMs } : null, resp) : null;
              if (frame) stats.frameForecast = frame;
              else delete stats.frameForecast;
              if (!ageRange) delete stats.sourceSnapshotAgeRangeMs;
              this.#updateMetadataStatus(stats);
              if (observed && opening.isCurrent(observed.demand)) {
                const snapshot = opening.op("A5", { demand: observed.demand });
                snapshot?.end("success");
                observed.finish("success", undefined, "first-progress");
              } else {
                observed?.finish("cancelled", "stale-result");
              }
              document.dispatchEvent(new CustomEvent(PROXY_EVENTS.MEASURED, {
                detail: { downloadStats: stats }
              }));
            } else {
              observed?.finish("cancelled", "stale-result");
            }
          } else {
            observed?.finish(stopped ? "cancelled" : "failed", stopped ? "stale-result" : "invalid-result", undefined, { body: false });
            if (request) this.#frameForecastEvidence.receive(request, null, null);
          }
        } catch (error) {
          if (observed) {
            const aborted = stopped || this.#isAbortError(error) || !opening.isCurrent(observed.demand);
            observed.finish(aborted ? "cancelled" : "failed", aborted ? "stale-result" : "invalid-result", undefined, { body: false });
          }
          if (request) this.#frameForecastEvidence.receive(request, null, null);
          // The file's own metadata line under the waiting interface. Losing it
          // leaves that line empty for the rest of the wait.
          if (!this.#metadataPollFailing) {
            this.#metadataPollFailing = true;
            console.warn(
              `[torrent-tv] the source's metadata could not be read: ` +
              `${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
        if (!stopped) {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
    };

    void poll();
    return () => {
      stopped = true;
      polling?.end("success");
    };
  }

  /**
   * Render the "Fetching file metadata" status line with live torrent stats.
   *
   * Opening a torrent and resuming after a seek are the same wait for the
   * viewer, so they are described by the SAME line, built by the SAME code
   * ({@link #formatBufferingText}) — same metrics, same single end-to-end
   * "time until playback" figure. Previously this screen computed its own
   * narrower "time to next phase", which answered a different question and
   * could disagree with what the seek overlay showed for the same session.
   *
   * The whole-file line stays: during the initial fetch the file is genuinely
   * being downloaded from zero, and its size/progress is real, relevant
   * context that has no equivalent mid-playback.
   *
   * @param {{
   *   numPeers?: number, downloadSpeed?: number,
   *   fileProgress?: number, fileDownloaded?: number, fileLength?: number,
   *   headerBytes?: number, headerDownloadedBytes?: number
   * }} stats
   */
  #updateMetadataStatus(stats) {
    const _fileProgress = typeof stats?.fileProgress === "number" ? stats.fileProgress : null;
    const _fileDownloaded = typeof stats?.fileDownloaded === "number" ? stats.fileDownloaded : null;
    const _fileLength = typeof stats?.fileLength === "number" ? stats.fileLength : null;
    const headerBytes = typeof stats?.headerBytes === "number" ? stats.headerBytes : null;
    const headerDownloadedBytes =
      typeof stats?.headerDownloadedBytes === "number" ? stats.headerDownloadedBytes : null;

    // Until the codec probe can run, "what still has to arrive" is the file
    // header — so it plays the role the resume window plays mid-playback, and
    // feeds the shared formatter through the same fields.
    const statsForShared = {
      ...stats,
      resumeNeededBytes: headerBytes,
      resumeDownloadedBytes: headerDownloadedBytes
    };
    // Retained so the later transcode/pre-buffer screens can keep showing the
    // supply stage instead of dropping it the moment a session appears.
    this.#lastDownloadStats = statsForShared;
    this.setStatus(Loading.MESSAGES.fetchingMetadata);
  }

  /**
   * @param {{
   *  audioCodec: string,
   *  videoCodec: string,
   *  audioSupported: boolean,
   *  videoSupported: boolean,
   *  plannerMode: string,
   *  shouldTranscodeAudio: boolean,
   *  shouldTranscodeVideo: boolean
   * }} details
   * @returns {string}
   */
  #buildTranscodeReason(details) {
    const reasons = [];
    if (details.shouldTranscodeVideo) {
      reasons.push(
        `video codec ${this.#formatCodecName(details.videoCodec)} is not supported by this browser`
      );
    }
    if (details.shouldTranscodeAudio) {
      if (details.plannerMode === "hls") {
        reasons.push(
          `proxy planner requires HLS for audio codec ${this.#formatCodecName(details.audioCodec)}`
        );
      } else if (!details.audioSupported) {
        reasons.push(
          `audio codec ${this.#formatCodecName(details.audioCodec)} is not supported by this browser`
        );
      } else {
        reasons.push("audio transcode was requested by playback planner");
      }
    }
    if (reasons.length === 0) {
      return "Reason: transcode path selected by compatibility checks.";
    }
    return `Reason: ${reasons.join("; ")}.`;
  }

  /**
   * @param {string | undefined} codec
   * @returns {string}
   */
  #formatCodecName(codec) {
    const value = typeof codec === "string" ? codec.trim() : "";
    return value.length > 0 ? value : "unknown";
  }

  /**
   * The picture as the viewer sees it, in physical pixels, or null before it
   * can be measured.
   *
   * It replaced a box made of the window's long and short edges times the
   * pixel ratio times a chosen 0.95: a landscape film on an upright phone
   * fills the width and a strip of the height, and that box asked for a
   * picture about three times taller than the one on screen. The measurement
   * and its reasons are in `domain/visible-picture.js`.
   *
   * @returns {{ width: number, height: number } | null}
   */
  #visiblePictureNow() {
    return this.#visiblePictureWatch?.current() ?? null;
  }

  /**
   * Start following the picture as the viewer sees it. Each change is said to
   * the proxy at once rather than at the next tick of the report: it is the
   * upper bound of the height being made for them.
   *
   * @param {HTMLVideoElement} videoElement
   * @returns {void}
   */
  #watchVisiblePicture(videoElement) {
    this.#visiblePictureWatch?.stop();
    this.#visiblePictureWatch = new VisiblePictureWatch(videoElement, {
      onChange: (size) => {
        this.#logEvt(`visible picture ${size.width}x${size.height} physical pixels`);
        reportNow();
      },
      // Before the element has its metadata, the video's proportions are the
      // source's, which the plan carried.
      fallbackVideoSize: () => (this.#sourceVideoWidth > 0 && this.#sourceVideoHeight > 0
        ? { width: this.#sourceVideoWidth, height: this.#sourceVideoHeight }
        : null)
    });
    this.#visiblePictureWatch.start();
  }

  /**
   * The player finished switching variant: the rung named here is the one on
   * screen, which is not the one that was asked for until the first fragment of
   * the new variant has been appended.
   *
   * @param {number} height
   * @returns {void}
   */
  /**
   * On what the proxy judged the output it gives this viewer: `fits` against
   * their link, `estimated to fit` (an average, not a bound — admitted and not
   * confirmed), or `no measurement`. Logged when it changes.
   *
   * @param {object | null | undefined} verdict
   * @returns {void}
   */
  #noteServingVerdict(verdict) {
    const next = verdict && typeof verdict.verdict === "string" ? verdict : null;
    const before = this.#servingVerdict?.verdict ?? "";
    this.#servingVerdict = next;
    if ((next?.verdict ?? "") !== before) {
      this.#logEvt(`quality: the proxy judged this output "${next?.verdict ?? "unknown"}" ${JSON.stringify(next)}`);
    }
  }

  #onProxyOutcome(outcome) {
    // ONLY AN OUTCOME OF THE VIEWING ON SCREEN is acted on. The channel is one
    // list for the page, and an answer to a request made before a seek, or for
    // the file played before this one, can arrive after the page has moved on;
    // acted on, it would seek and reload the video now playing.
    const belongs = outcomeBelongsTo(outcome, this.#currentViewing());
    if (!belongs.belongs) {
      this.#logEvt(`playback: ${outcome.outcome} for ${outcome.path} is not this viewing's (${belongs.reason}); ignored`);
      return;
    }
    if (outcome.outcome === "assignment-lost") {
      void this.#recoverLostAssignment(outcome);
      return;
    }
    if (outcome.outcome === "output-unavailable") {
      // Keep the current picture playing and record the proxy's answer.
      const height = Number(/\/v\/(\d+)\//.exec(outcome.path)?.[1]) || 0;
      this.#logEvt(`quality: proxy could not prepare ${height || "this"}p — ${outcome.reason}`);
    }
  }

  /**
   * The output the page is playing and the viewing it is in now.
   *
   * @returns {{ sessionId: string | null, seekId: string | null }}
   */
  #currentViewing() {
    return {
      sessionId: this.#session?.currentTranscodeSession?.sessionId ?? null,
      seekId: this.#viewing.present?.id ?? null
    };
  }

  /**
   * A part of the film this viewer was already given came from an output that
   * has gone, and nothing proven to match its header can stand in.
   *
   * WHAT IS DONE: a new viewing, where the picture is. The page writes a seek
   * to where it stands, so every request from its answer on is decided afresh;
   * and the player is made to fetch its headers again, because the one it holds
   * belongs to the output that has gone. Nothing is repeated against the old viewing — the proxy would answer it the same way for ever.
   *
   * One recovery at a time: a burst of refusals for neighbouring parts is one
   * event.
   *
   * @param {{ reason: string, path: string }} outcome
   * @returns {Promise<void>}
   */
  async #recoverLostAssignment(outcome) {
    if (this.#recoveringAssignment) {
      return;
    }
    this.#recoveringAssignment = true;
    const epoch = this.#playbackEpoch;
    try {
      const at = this.#videoElement instanceof HTMLVideoElement
        ? Math.max(0, this.#videoElement.currentTime)
        : 0;
      this.#logEvt(
        `playback: ${outcome.path} can no longer be given as it was (${outcome.reason}); ` +
        `starting a new viewing at ${at.toFixed(1)}s`
      );
      const { sessionId } = this.#currentViewing();
      // The player empties the element when it reads the film again, and then goes on from here, not from the last seek.
      this.#seekPosition.reset(at);
      const { ended } = this.#writeSeek(at);
      reportNow();
      if (await ended !== "adopted") {
        this.#logEvt("playback: the seek of the new viewing ended without an answer; not reloading");
        return;
      }
      // The answer is awaited, and the viewer can change the file meanwhile.
      // The reload is for the output that lost the part, and for no other.
      if (this.#session?.currentTranscodeSession?.sessionId !== sessionId) {
        this.#logEvt("playback: the output changed while the new viewing was being answered; not reloading");
        return;
      }
      if (!this.#hlsPlayer.reloadAt(at)) {
        this.#logEvt("playback: no player to reload for the new viewing");
      }
      this.#reportedPlace.loadingStarted();
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error);
      this.#logEvt(`playback: the seek of the new viewing failed: ${description}`);
      if (epoch !== this.#playbackEpoch) return;
      this.#armRetryOfOpenFile();
      this.#failWith(epoch, error);
    } finally {
      this.#recoveringAssignment = false;
    }
  }

  #onHlsLevelSwitched(height) {
    if (height > 0) {
      const selected = this.#deliveryQualityChoice;
      if (selected?.height === height && selected.pick === this.#qualityPickSeq) {
        const applied = this.#hlsPlayer.deliverySelection?.("main", selected.level);
        selected.observation.finish(applied ? "success" : "failed", applied ? null : "missing-identity", applied);
        this.#deliveryQualityChoice = null;
      }
      if (this.#actualQualityPending?.stoppedAt == null) this.#actualQualityPending = null;
      if (height !== this.#playingHeight) {
        this.#frameTailSamples = [];
        this.#frameTailCandidate = null;
      }
      this.#logEvt(`quality: now playing ${height}p`);
      this.#playingHeight = height;
      this.#refreshFrameEndpoint();
      // A switch is an event, and the proxy decides which rung's encoder is
      // this viewer's from it: said now, not at the next tick of the report.
      reportNow();
    }
  }

  /**
   * The player has reached a state it cannot come back from.
   *
   * There was no channel for this at all: hls.js's own recovery runs on fatal
   * errors, and the one that kills a session — an append refused by an ended
   * MediaSource — arrives non-fatal. So on 2026-08-14 the element sat at
   * `currentTime=0 readyState=0` behind a spinner for the rest of the session
   * while every layer reported success. A viewer looking at a dead player must
   * be told, and given the button that starts it again.
   *
   * Two outcomes. While the page is preparing playback and the proxy's answer
   * says the output cannot be made (`outputTerminal`), the viewer is told at
   * once, naming the file and with no button (waiting or retrying changes
   * nothing), and the waits of the attempt end. That holds only for the proxy
   * the attempt is on: during a move to another proxy (`#leavingProxy`) the
   * answer shows and ends nothing and is held until the move ends
   * (`#endMoveWithoutMoving`). Otherwise, while preparing,
   * the loading flow reports the failure and this only logs it; after playback
   * started, the viewer is offered the button that starts it again.
   *
   * @param {string} details - hls.js's own name for what failed.
   * @param {number} epoch - The attempt the player belongs to.
   * @param {{ outputTerminal?: boolean }} [flags] - `outputTerminal`: the
   *   proxy's answer says this output cannot be made.
   * @param {() => void} [endOpening] - Ends the wait for the start of the opening this player was made for. Absent for
   *   an element no hls.js player feeds: that wait sees the element's own error.
   * @returns {void}
   */
  #onPlayerUnrecoverable(details, epoch, { outputTerminal = false } = {}, endOpening) {
    if (this.#isProcessing && outputTerminal && epoch === this.#playbackEpoch) {
      if (this.#leavingProxy) {
        // The answer is of the proxy being left. Another proxy may serve the
        // file, so the move goes on and the viewer is told nothing yet; the
        // player says it once, so the move's end decides (`#endMoveWithoutMoving`).
        this.#heldTerminalAnswer = details;
        this.#logEvt(`player cannot continue (${details}) — from the proxy being left, held until the move ends`);
        return;
      }
      // Told once: a second fatal, or a failed progress answer that is already
      // being reported by the loading flow, adds nothing.
      if (this.#outputCannotBeMade || this.#preparationAbort?.signal.aborted) {
        return;
      }
      this.#logEvt(`player cannot continue (${details}) — ending the preparation`);
      this.#outputCannotBeMade = true;
      this.#failWith(epoch, this.#outputFailedError(`the player's fatal error ${details}`));
      // The first-segment wait awaits this signal, not `#throwIfCancelled`.
      this.#preparationAbort?.abort(this.#outputCannotBeMadeAbort());
      return;
    }
    // While the loading flow is still running it owns the failure path, and it
    // reports with the context this handler does not have. Same division as
    // `#onTransportLost`. The flow waits for media this player will not bring,
    // so it is told; a player of a replaced attempt has nothing to tell it.
    if (this.#isProcessing) {
      this.#logEvt(`player cannot continue (${details}) — the loading flow will report it`);
      if (epoch === this.#playbackEpoch) endOpening?.();
      return;
    }
    // A file index of -1 means no load has finished yet, and Retry would then
    // ask for a file that does not exist. There is nothing useful to offer.
    if (this.#activeFileIndex < 0) {
      this.#logEvt(`player cannot continue (${details}) — no active file to restart`);
      return;
    }
    this.#logEvt(`player cannot continue (${details}) — offering a restart`);
    const error = this.#armRetryableStall(this.#activeFileIndex, Loading.MESSAGES.playerCannotContinue);
    if (epoch === this.#playbackEpoch) {
      // A rebuild that came before this may have the waiting notice up and its
      // poll running. Both end here, without telling the machine the picture
      // is back: it is not, and the failure below is what it is told.
      this.#playbackLive = false;
      this.#clearBuffering();
    }
    this.#failWith(epoch, error);
  }

  /**
   * The media element failed, whoever owns its source.
   *
   * Its own code and message are the only statement of the cause there is, so
   * they are written down first. Who acts on the failure depends on who feeds
   * the element: an hls.js player rebuilds its media source at the position
   * where it failed (`hls-player.js`, `onElementFailed`) and says so through
   * `onMediaRebuild`; native HLS and a directly played file have nothing that
   * could rebuild them, so the stream is restarted through the same offer as
   * any player that cannot continue.
   *
   * @param {HTMLVideoElement} videoElement
   * @returns {void}
   */
  #onMediaElementFailed(videoElement) {
    const failure = describeMediaFailure(videoElement.error);
    this.#logEvt(
      `media element failed: ${failure.kind} (code ${failure.code ?? "-"}) "${failure.message}" ` +
      `at ${videoElement.currentTime.toFixed(2)}s readyState=${videoElement.readyState} ` +
      `networkState=${videoElement.networkState}`
    );
    // The pause the element makes next is its own, not the viewer's.
    noteElementFailed(videoElement);
    if (!this.#hlsPlayer.isActive()) {
      this.#onPlayerUnrecoverable(`media element ${failure.kind} failure`, this.#playbackEpoch);
    }
  }

  /**
   * The player is rebuilding a failed element's source at the position where
   * it failed. A frame is wanted and is not there, which is a stall: the
   * waiting notice is shown and the machine goes to STALLED. When the picture
   * is back, the ordinary end of a stall starts it again if the viewer had not
   * stopped it — which is why that end carries the viewer's decision and not
   * `!video.paused`.
   *
   * The position it is rebuilt at becomes where the viewer is, and the reports
   * name it until a picture is there: while the new source has no media the
   * element reads zero. Recorded, not reported as a seek — nobody moved.
   *
   * @param {number} epoch - The attempt the player belongs to.
   * @param {number} position - Seconds the player is rebuilt at.
   * @returns {void}
   */
  #onMediaRebuild(epoch, position) {
    if (epoch !== this.#playbackEpoch) return;
    this.#suspendFrameAttempt();
    if (!this.#playbackLive) return;
    if (Number.isFinite(position) && position > 0) {
      this.#seekPosition.reset(position);
      this.#reportedPlace.pin(position);
    }
    this.#logEvt(`player rebuilding its media source at ${Number(position).toFixed(1)}s`);
    void this.#showBuffering();
    // The player empties the element and starts the loading in this same step, after this call.
    this.#reportedPlace.loadingStarted();
  }

  /**
   * The player waits to ask for the manifest of a film it reads again, which the proxy refused for now. The element is
   * empty: the waiting notice is shown, with what the proxy prepares, unless it is up already.
   *
   * @param {number} epoch
   * @returns {void}
   */
  #onManifestWait(epoch) {
    if (epoch !== this.#playbackEpoch || !this.#playbackLive || this.#bufferingShown) return;
    void this.#showBuffering();
  }

  /**
   * The proxy's viewing advice for a session. Ignored for a session this page
   * does not hold; so it is also given the present advice where a session
   * becomes held, which may be older than the advice.
   *
   * @param {{ sessionId: string, requestedHeight: number, requestedUrgent: boolean,
   *   minimumBufferSeconds?: number, servingVerdict?: object } | null} advice
   * @returns {void}
   */
  #onViewingAdvice(advice) {
    if (!this.#session.activeTranscodeSessions.has(advice?.sessionId)) {
      return;
    }
    const { requestedHeight, requestedUrgent, minimumBufferSeconds, servingVerdict } = advice;
    this.#logEvt(`proxy advice: ${JSON.stringify({ requestedHeight, requestedUrgent, minimumBufferSeconds, servingVerdict })}`);
    this.#noteEffectiveQuality(advice);
  }

  /**
   * The proxy no longer has a session this page holds: forget it; the listener
   * of `SESSION_EVENTS.GONE` rebuilds playback.
   *
   * @param {string} sessionId
   * @returns {void}
   */
  #onSessionGone(sessionId) {
    if (!this.#session.activeTranscodeSessions.delete(sessionId)) {
      return;
    }
    this.#logEvt(`transcode-session gone id=${JSON.stringify(sessionId.slice(0, 8))}`);
    document.dispatchEvent(new CustomEvent(SESSION_EVENTS.GONE, { detail: { sessionId } }));
  }

  #noteEffectiveQuality(progress) {
    this.#noteServingVerdict(progress?.servingVerdict);
    const cushion = Number(progress?.minimumBufferSeconds);
    this.#minimumBufferSeconds = Number.isFinite(cushion) && cushion > 0 ? cushion : null;
    this.#followQualityRequest(progress?.requestedHeight, progress?.requestedUrgent === true);
  }

  /**
   * Move to the variant the proxy asked for.
   *
   * The proxy measures what its own machine and the viewer's link can carry,
   * and it used to act on those measurements by rewriting the SIZE of the
   * picture inside the session the player was already decoding. The init
   * segment describing that picture is fetched once, by `#EXT-X-MAP`, and can
   * never be replaced, so every fragment after such a change was decoded
   * against parameter sets for a picture that was no longer being made:
   * measured 2026-08-21, one browser reported `size=1280x720` for three and a
   * half minutes over macroblock garbage, another errored on the first
   * mismatched fragment and sat at `size=0x0` for four and a half.
   *
   * So the proxy asks instead, and the move happens the way a change of
   * variant always does — the player fetches another variant, which has its
   * own init. The quality is always automatic (roadmap item 98), so every
   * request is followed; one the proxy stops asking for is dropped.
   *
   * @param {unknown} requested
   * @param {boolean} [urgent] - The viewer's buffer would run dry before
   *   anything else could arrive, so the switch does not wait for a cushion.
   * @returns {void}
   */
  #followQualityRequest(requested, urgent = false) {
    const height = Math.round(Number(requested));
    // A move being prepared that the proxy no longer asks for is dropped: the
    // conditions it was asked under have gone back (roadmap item 98). Moving
    // the pick on is what makes the waiting switch give up.
    if (this.#autoQualityRequestHeight > 0 && height !== this.#autoQualityRequestHeight) {
      this.#logEvt(`quality: the proxy no longer asks for ${this.#autoQualityRequestHeight}p; dropping the move`);
      this.#autoQualityRequestHeight = 0;
      this.#deliveryQualityChoice?.observation.finish("superseded", "replaced");
      this.#deliveryQualityChoice = null;
      this.#qualityPreparation?.abort();
      this.#qualityPickSeq = (this.#qualityPickSeq ?? 0) + 1;
    }
    if (!Number.isFinite(height) || height <= 0) {
      return; // the proxy is content, or is older than this exchange
    }
    const level = this.#hlsPlayer.levels().find((candidate) => candidate.height === height);
    if (!level) {
      // Nothing to switch to: this stream has no variants, or none at that
      // height. The proxy lets the request run out on its own.
      return;
    }
    if (level.index === this.#hlsPlayer.currentLevel()) {
      return;
    }
    if (this.#autoQualityRequestHeight === height) {
      return; // already acting on this one
    }
    this.#autoQualityRequestHeight = height;
    this.#logEvt(`the proxy asks for ${height}p${urgent ? " before the buffer runs dry" : ""} — moving`);
    void this.#switchQualityLevel(level, height, { urgent })
      .catch(error => {
        if (error?.name === "AbortError") return;
        this.#logEvt(`quality: preparation failed (${error?.code ?? "unknown"}, retry=${error?.canRetry === true}): ${error?.message ?? error}`);
      })
      .finally(() => {
        if (this.#autoQualityRequestHeight === height) {
          this.#autoQualityRequestHeight = 0;
        }
      });
  }


  /**
   * Feed the player's audio menu with the active file's tracks, and which one
   * is playing.
   *
   * One place, because it is published from two moments now: when a file has
   * loaded, and after a track is switched in place through a rendition — where
   * nothing else redraws it, since the session is not rebuilt.
   *
   * @returns {void}
   */
  /**
   * Open this file on the soundtrack the viewer chose in the previous one.
   *
   * Here, and not after the session exists, because here it costs nothing: the
   * track is chosen before the codec decision is made and before the session is
   * created, so the file simply starts in the right language. Applying it later
   * would be a rendition switch, with the picture held while the proxy prepares
   * the track — which is what a viewer does when they change their mind, not
   * what they should meet on opening an episode.
   *
   * Nothing to match means nothing to do: the file's own default plays, exactly
   * as it does when the first episode is opened.
   *
   * @param {{ audioTracks?: object[] }} _prepared - The plan just read; the
   *   tracks are taken from `#audioTracks`, which it has already filled.
   * @returns {void}
   */
  #applyRememberedAudioTrack(_prepared) {
    if (!this.#rememberedAudio) {
      return;
    }
    const tracks = this.#audioTracks;
    const identities = tracks.map((track) => audioTrackIdentity(track));
    // Several tracks can carry one identity, as two of a language with no releaser: the selected one is then kept.
    const selected = tracks.findIndex((track) => track?.index === this.#selectedAudioTrackIndex);
    if (sameTrackIdentity(identities[selected], this.#rememberedAudio)) {
      return;
    }
    const position = findTrackByIdentity(identities, this.#rememberedAudio);
    if (position < 0) {
      this.#logEvt(
        "the soundtrack chosen earlier is not in this file — playing the one it names itself"
      );
      return;
    }
    const index = Number(tracks[position]?.index);
    if (!Number.isInteger(index) || index === this.#selectedAudioTrackIndex) {
      return;
    }
    this.#selectedAudioTrackIndex = index;
    this.#logEvt(`opening on audio track ${index}, chosen in an earlier episode`);
  }

  /**
   * Note the soundtrack the viewer has just chosen, so the next episode opens
   * with it. Called only from the menu handler, which is the viewer by
   * construction — nothing here reads a track this component selected itself.
   *
   * @returns {void}
   */
  #rememberAudioChoice() {
    const track = (this.#audioTracks).find(
      (candidate) => candidate?.index === this.#selectedAudioTrackIndex
    );
    const identity = track ? audioTrackIdentity(track) : null;
    if (!identity) {
      // A track whose language nothing states cannot be looked for in another
      // file. Leaving the previous memory in place would be worse than none:
      // the next episode would open on a track the viewer moved AWAY from.
      this.#rememberedAudio = null;
      return;
    }
    this.#rememberedAudio = identity;
    this.#logEvt(`audio ${JSON.stringify(identity)} remembered for the next episode`);
  }

  #publishAudioTracks() {
    const tracks = (this.#audioTracks)
      // A track the container marks unusable is not offered. It keeps its number
      // — every entry carries its own, and the proxy publishes a rendition for
      // it either way — so leaving it out of the menu changes what the viewer
      // sees and nothing else.
      .filter((track) => track?.isEnabled !== false);
    document.dispatchEvent(
      new CustomEvent(PLAYER_EVENTS.SET_AUDIO_TRACKS, {
        detail: { tracks, activeIndex: this.#selectedAudioTrackIndex }
      })
    );
  }

  async #refreshAudioTrackMetadata({ fileIndex, sourceKey, transport, sequence, inventory }) {
    while (
      sequence === this.#audioMetadataRefreshSeq &&
      this.#session.current &&
      this.#proxy?.isOpen !== false
    ) {
      try {
        const refreshed = await this.#session.refreshProxyAudioTracks(fileIndex, sourceKey, transport);
        if (sequence !== this.#audioMetadataRefreshSeq) {
          inventory?.edge("discard", { outcome: "superseded", reason: "stale" });
          return;
        }
        const currentByIndex = new Map(this.#audioTracks.map((track) => [track?.index, track]));
        let changed = false;
        for (const incoming of refreshed.audioTracks) {
          const current = currentByIndex.get(incoming?.index);
          if (
            !current ||
            current.fileIndex !== incoming.fileIndex ||
            current.sourceTrackIndex !== incoming.sourceTrackIndex ||
            current.kind !== incoming.kind
          ) {
            continue;
          }
          for (const field of [
            "codec", "language", "languageBcp47", "title", "isDefault", "declaresDefault",
            "isOriginal", "isCommentary", "isVisualImpaired", "isEnabled", "channels", "bitrateKbps"
          ]) {
            if (current[field] !== incoming[field]) {
              current[field] = incoming[field];
              changed = true;
            }
          }
        }
        if (changed && fileIndex === this.#activeFileIndex) {
          this.#publishAudioTracks();
          this.#logEvt("audio track labels updated from the sidecar header");
        }
        if (!refreshed.pending) {
          this.#audioInventoryPending = false;
          this.#audioInventoryKnown = true;
          this.#audioRequired = this.#audioTracks.length > 0 || refreshed.audioTracks.length > 0;
          inventory?.edge("end", { audioState: this.#audioRequired ? "unknown" : "absent",
            trackCount: this.#audioRequired ? Math.max(this.#audioTracks.length, refreshed.audioTracks.length) : 0,
            ...(this.#audioRequired ? { reason: "audio-unknown" } : { outcome: "success" }) });
          this.#refreshFrameEndpoint();
          return;
        }
      } catch (error) {
        if (this.#isAbortError(error) || sequence !== this.#audioMetadataRefreshSeq) {
          inventory?.edge("discard", { outcome: "cancelled", reason: "aborted" });
          return;
        }
        inventory?.edge("end", { outcome: "failed", reason: "audio-unknown" });
        // Older proxies do not expose this endpoint. Keep playback and the
        // filename-derived labels; this metadata is optional.
        this.#logEvt(`audio track metadata refresh stopped: ${error?.message ?? error}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }


  /**
   * Whether this browser needs one soundtrack re-encoded, decided as it is for
   * the track a file is opened on: a codec it cannot decode, or one HLS cannot
   * carry to it as it stands.
   *
   * @param {number} trackIndex
   * @returns {Promise<boolean | null>} Null when the plan names no codec for
   *   the track, which leaves the proxy to assume what it needed before.
   */
  async #trackNeedsTranscode(trackIndex) {
    const track = this.#audioTracks.find((one) => one?.index === trackIndex);
    const codec = typeof track?.codec === "string" ? track.codec.trim().toLowerCase() : "";
    if (!codec) {
      return null;
    }
    const supported = await this.#isAudioCodecLikelySupported(codec);
    return !supported || !this.#canCopyAudioCodecForHls(codec);
  }

  /**
   * @param {string} codec
   * @returns {boolean}
   */
  #canCopyAudioCodecForHls(codec) {
    if (!HLS_AUDIO_COPY_COMPATIBLE_CODECS.has(codec)) {
      return false;
    }
    // Being a codec HLS can carry is not enough — it also has to survive the
    // trip into MediaSource, and that depends on the container. MP3 is the case
    // that matters: it cannot be copied into fMP4 at all, but hls.js can carry
    // it in MPEG-TS, so #requiredSegmentFormat asks the proxy for that
    // container instead of giving up on the copy.
    return canAppendCopiedAudio(codec, "fmp4") || canAppendCopiedAudio(codec, "mpegts");
  }

  /**
   * The container this browser needs for the tracks it wants copied, or `""`
   * when it has no preference and the proxy's own setting should stand.
   *
   * fMP4 is the better default and stays it: MediaSource takes Opus, FLAC, AV1
   * and VP9 inside MP4 but has no place for them in MPEG-TS, and an fMP4
   * segment reaches the decoder without hls.js having to rebuild it. The one
   * thing MPEG-TS carries that fMP4 cannot is MP3 — measured in Chromium,
   * `audio/mp4; codecs="mp4a.69"` is refused while `audio/mpeg` is accepted,
   * and hls.js falls back to exactly that buffer when it demuxes MPEG-TS. A
   * copied MP3 track in fMP4 therefore loads forever without ever playing.
   *
   * @param {{ audioCodec?: string, transcodeAudio: boolean }} plan
   * @returns {string}
   */
  #requiredSegmentFormat({ audioCodec, transcodeAudio }) {
    if (transcodeAudio) {
      // The audio is being re-encoded to AAC, which both containers carry.
      return "";
    }
    const codec = typeof audioCodec === "string" ? audioCodec.trim().toLowerCase() : "";
    if (!codec || canAppendCopiedAudio(codec, "fmp4")) {
      return "";
    }
    return canAppendCopiedAudio(codec, "mpegts") ? "mpegts" : "";
  }

  /**
   * @param {string} codec
   * @returns {Promise<boolean | null>}
   */
  async #checkMediaCapabilitiesAudioSupport(codec, observed) {
    if (
      typeof navigator !== "object" ||
      !navigator ||
      typeof navigator.mediaCapabilities !== "object" ||
      typeof navigator.mediaCapabilities.decodingInfo !== "function"
    ) {
      return null;
    }
    const mimeCandidates = AUDIO_CODEC_MIME_CANDIDATES[codec] ?? [];
    for (const contentType of mimeCandidates) {
      try {
        observed?.mark("dispatch");
        const result = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          audio: {
            contentType,
            channels: "2",
            bitrate: 160000,
            samplerate: 48000
          }
        });
        if (result && typeof result.supported === "boolean") {
          return result.supported;
        }
      } catch (error) {
        // Which path decided the answer, and why the better one did not. This
        // choice decides whether a track is copied or re-encoded, i.e. whether
        // someone's home machine runs an encoder for this viewer at all — a
        // silent fall-back to `canPlayType` hides the fact that the precise
        // answer was never available.
        console.debug(
          `[torrent-tv][codec] mediaCapabilities declined to answer for audio ${contentType} ` +
          `(${error instanceof Error ? error.message : String(error)}); falling back to canPlayType`
        );
      }
    }
    return null;
  }

  /**
   * @param {string} codec
   * @returns {Promise<boolean | null>}
   */
  async #checkMediaCapabilitiesVideoSupport(codec, observed) {
    if (
      typeof navigator !== "object" ||
      !navigator ||
      typeof navigator.mediaCapabilities !== "object" ||
      typeof navigator.mediaCapabilities.decodingInfo !== "function"
    ) {
      return null;
    }
    const mimeCandidates = VIDEO_CODEC_MIME_CANDIDATES[codec] ?? [];
    for (const contentType of mimeCandidates) {
      try {
        observed?.mark("dispatch");
        const result = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          video: {
            contentType,
            width: 1920,
            height: 1080,
            bitrate: 5_000_000,
            framerate: 30
          }
        });
        if (result && typeof result.supported === "boolean") {
          return result.supported;
        }
      } catch (error) {
        // Which path decided the answer, and why the better one did not. This
        // choice decides whether a track is copied or re-encoded, i.e. whether
        // someone's home machine runs an encoder for this viewer at all — a
        // silent fall-back to `canPlayType` hides the fact that the precise
        // answer was never available.
        console.debug(
          `[torrent-tv][codec] mediaCapabilities declined to answer for video ${contentType} ` +
          `(${error instanceof Error ? error.message : String(error)}); falling back to canPlayType`
        );
      }
    }
    return null;
  }
}

const AUDIO_CODEC_MIME_CANDIDATES = {
  aac: ['audio/mp4; codecs="mp4a.40.2"'],
  mp3: ['audio/mpeg; codecs="mp3"', 'audio/mpeg'],
  opus: ['audio/webm; codecs="opus"', 'audio/ogg; codecs="opus"'],
  vorbis: ['audio/webm; codecs="vorbis"', 'audio/ogg; codecs="vorbis"'],
  flac: ['audio/flac', 'audio/mp4; codecs="flac"'],
  ac3: ['audio/mp4; codecs="ac-3"'],
  eac3: ['audio/mp4; codecs="ec-3"']
};

const VIDEO_CODEC_MIME_CANDIDATES = {
  h264: ['video/mp4; codecs="avc1.42E01E"'],
  hevc: ['video/mp4; codecs="hvc1.1.6.L93.B0"', 'video/mp4; codecs="hev1.1.6.L93.B0"'],
  av1: ['video/mp4; codecs="av01.0.08M.08"', 'video/webm; codecs="av01.0.08M.08"'],
  vp9: ['video/webm; codecs="vp9"', 'video/mp4; codecs="vp09.00.10.08"'],
  vp8: ['video/webm; codecs="vp8"']
  // mpeg4 (MPEG-4 Part 2: xvid/divx) and mpeg2video are intentionally omitted:
  // mainstream browsers cannot decode them, so an empty candidate list makes
  // #isVideoCodecLikelySupported return false → the video track is transcoded
  // to H.264 instead of being copied (which would play as a black screen).
};

const HLS_AUDIO_COPY_COMPATIBLE_CODECS = new Set(["aac", "mp3", "ac3", "eac3"]);

/**
 * The MediaSource type a copied audio track ends up as, per container.
 *
 * hls.js appends everything through MediaSource, so this — not `canPlayType` —
 * is the question that decides whether a copy plays. Measured in Chromium:
 * `canPlayType('audio/mp4; codecs="mp4a.69"')` answers "probably" for a type
 * `MediaSource.isTypeSupported` refuses.
 *
 * With fMP4 the proxy's segment reaches the decoder untouched, so the codec has
 * to be one MediaSource accepts inside MP4. With MPEG-TS hls.js demuxes and
 * rebuilds the stream itself, which changes the answer in exactly one place:
 * for MP3 it gives up on MP4 and appends to a plain `audio/mpeg` buffer
 * (verified in our own `vendor/hls.min.js`).
 */
const COPIED_AUDIO_MSE_TYPES = {
  fmp4: {
    aac: 'audio/mp4; codecs="mp4a.40.2"',
    mp3: 'audio/mp4; codecs="mp4a.69"',
    ac3: 'audio/mp4; codecs="ac-3"',
    eac3: 'audio/mp4; codecs="ec-3"'
  },
  mpegts: {
    aac: 'audio/mp4; codecs="mp4a.40.2"',
    mp3: "audio/mpeg",
    // hls.js remuxes these into MP4 too, so the container buys nothing.
    ac3: 'audio/mp4; codecs="ac-3"',
    eac3: 'audio/mp4; codecs="ec-3"'
  }
};

/**
 * Whether a copied audio track can be appended when the proxy produces
 * `container`.
 *
 * @param {string} codec - Lower-case codec name from the playback plan.
 * @param {"fmp4" | "mpegts"} container
 * @returns {boolean}
 */
function canAppendCopiedAudio(codec, container) {
  const mime = COPIED_AUDIO_MSE_TYPES[container]?.[codec];
  if (!mime) {
    return false;
  }
  if (typeof MediaSource !== "function" || typeof MediaSource.isTypeSupported !== "function") {
    // No MediaSource to ask (iOS native HLS plays the playlist itself, and it
    // handles every codec HLS defines). Do not block the copy.
    return true;
  }
  const supported = MediaSource.isTypeSupported(mime);
  // Both sides of the answer, because this decision is why a track is copied
  // rather than re-encoded, and a wrong "yes" here is indistinguishable at
  // playback from a file that is simply arriving too slowly — the two need very
  // different fixes and the log could not tell them apart.
  console.debug(`[evt] codec-support audio ${codec}/${container} asked "${mime}" -> ${supported}`);
  return supported;
}
// A scrub emits `seeking` on every pointer move; only where it settles counts.
const SEEK_REPORT_DEBOUNCE_MS = 300;
// How often the playback position may be written to the address bar, so a
// bookmark taken at any moment is at most this far behind the picture.
// `timeupdate` fires about four times a second, which is far too often to
// touch history; one second is sixty writes per thirty seconds, against the
// hundred at which Safari — the strictest, and the same engine on iOS — starts
// refusing. These writes REPLACE, so however long the film, the history does
// not grow by a single entry.
const URL_POSITION_INTERVAL_MS = 1_000;
// The HLS loader can stop at a segment join while the element is paused. If the
// measured browser buffer stays unchanged, request again from its actual end.
const PREBUFFER_NUDGE_AFTER_MS = 4_000;
const DIRECT_PLAYBACK_HINTS_STORAGE_KEY = "torrent-tv-direct-playback-hints-v1";
const DIRECT_PLAYBACK_HINTS_MAX_ENTRIES = 400;
const DIRECT_PLAYBACK_HINT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function bootstrapLoading() {
  new Loading();
}

if (document.readyState !== "loading") {
  bootstrapLoading();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapLoading, { once: true });
}
