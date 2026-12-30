/**
 * @file WebRTC data channel transport to a proxy.
 *
 * Establishes a peer-to-peer connection through the server's signalling
 * endpoint (see `transport/signalling-session.js`) and exposes a fetch-like API so that all
 * proxy calls — API requests and HLS video segments — travel over the data
 * channel without passing through the server.
 *
 * ## Connection flow
 *
 * 1. `connect()` opens a signalling WebSocket to the server.
 * 2. The server responds with `{ type: "session", sessionId }`.
 * 3. The browser creates an `RTCPeerConnection` with an ordered data channel,
 *    generates an SDP offer, and sends it through the WebSocket.
 * 4. The server forwards the offer to the proxy via the proxy tunnel.
 * 5. The proxy generates an SDP answer; the server forwards it back.
 * 6. ICE candidates are exchanged the same way until the P2P path is found.
 * 7. Capability version 2 adds a control-only peer through its own signalling
 *    socket. `connect()` resolves when both required channels are open.
 * 8. `fetch()` routes media and control separately; `ping()` uses control.
 */

import { deliveryId, observeDelivery, replicaReportKey } from "./delivery-trace.js";
import { createDropLog, FRAME_EVENT, FRAME_LAST, logText, read, sourceOf, write } from "@torrent-tv/contract/envelope.js";
import { CONNECT_TIMEOUT_MS } from "./connect-deadline.js";
import { createFramedEvents } from "./framed-events.js";
import { VIEWER_ID } from "./viewer-id.js";
import { waitTrace } from "./wait-trace.js";
import { ControlConnection } from "./transport/control-connection.js";
import { SignallingSession } from "./transport/signalling-session.js";
import {
  deliveryDueWithinMs,
  emptyArrivalEstimate,
  noteProbeGap,
  RECONNECT_BACKOFF_MS,
  silenceVerdict
} from "./transport/delivery-deadline.js";

/**
 * A minimal `Response`-like object assembled from data channel chunks.
 *
 * @typedef {Object} DataChannelResponse
 * @property {boolean} ok     - `true` when `status` is in the 2xx range.
 * @property {number}  status - HTTP status code forwarded from the proxy.
 * @property {{ get: (name: string) => string | null }} headers
 *   Header accessor; names are lower-cased.
 * @property {() => Promise<ArrayBuffer>} arrayBuffer
 * @property {() => Promise<string>}      text
 * @property {() => Promise<any>}         json
 */

/**
 * A pending fetch or ping entry tracked in `#pending`.
 *
 * @typedef {Object} PendingEntry
 * @property {(result: any) => void}   resolve
 * @property {(error: Error) => void}  reject
 * @property {Uint8Array[]}  chunks  - Accumulated response body byte chunks.
 * @property {number}    status  - HTTP status received in `http.response`.
 * @property {object}    headers - Headers received in `http.response`.
 * @property {boolean}  [isPing] - Waits for a `link.echo` and for nothing of a request.
 */

/** The page's own `source`, the same on every connection to every proxy. */
const SOURCE = sourceOf("viewers", VIEWER_ID);
/** The events a proxy sends to the page. */
const PROXY_EVENTS = ["link.probe", "link.echo", "http.response", "http.cancel", "viewer.sync", "viewing.sync", "material.sync"];
/** The events of a store: given to the page's store, in the order of arrival. */
const STORE_EVENTS = ["viewer.sync", "viewing.sync", "material.sync"];
/** Those a proxy sends in frames when one is longer than a message. */
const FRAMED_EVENTS = ["material.sync"];

// How often the browser writes its transport counters to the log. The proxy
// samples its own on the same cadence, so the two lines can be subtracted.
const TRANSPORT_SAMPLE_MS = 5_000;
/**
 * How often this side reports what it has seen back to the proxy.
 *
 * The proxy numbers a probe every half second on every channel; this echo is
 * what turns those numbers into a reading, because it travels browser to proxy
 * — the direction that goes on working through a delivery freeze (measured
 * 2026-08-24: requests arrived and were answered for 88 minutes while nothing
 * came back the other way). Same period as the probe, so the proxy's gap
 * measurement is never stale by more than one interval.
 */
const PROBE_ECHO_MS = 500;
/** How often the event loop is asked how late it is running. */
const LOOP_LAG_PROBE_MS = 200;

/** Reused decoder for ASCII requestIds in binary response frames. */
const ASCII_DECODER = new TextDecoder();

/** @type {Array<{ urls: string }>} */
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];
const TRANSPORT_SILENCE_WINDOW_MS = 60_000;
const PING_TIMEOUT_MS = 5_000;

// Request bodies. A request is one `http.request` event and, when it has a
// body, binary body frames behind it (the response-frame layout), so a large
// body (e.g. a multi-season .torrent source registration) is never one
// oversized data-channel message. The proxy reassembles the frames (see the
// proxy's data-channel-handler); bodies are measured in UTF-8 bytes, not
// string length.
const REQUEST_CHUNK_BYTES = 64 * 1024;
const REQUEST_CHUNK_THRESHOLD_BYTES = 128 * 1024; // a longer body goes on the media channel
const REQUEST_BUFFERED_HIGH_BYTES = 1 * 1024 * 1024; // pause sending above this

// The answer a held picture waits for, the start forecast, is logged on arrival
// with its request id.
const HELD_ANSWER_PATH = /\/api\/transcode-sessions\/[^/?]+\/progress(?:\?|$)/u;
// A source's download statistics, logged too so a field check can count them
// against the progress requests.
const STATS_PATH = /\/api\/sources\/[^/?]+\/stats(?:\?|$)/u;
const MEDIA_TRANSFER_PATH = /\/transcode\//u;
const REQUEST_BUFFERED_LOW_BYTES = 256 * 1024; // resume once drained to this
const REQUEST_BUFFER_DRAIN_TIMEOUT_MS = 5_000; // fallback so a missed drain event cannot deadlock

/** Bulk responses must not share the association reserved for control answers. */
function isBulkPath(path, method) {
  return path.startsWith("/transcode/") || path.startsWith("/stream") || path === "/media" ||
    path === "/api/link-probe" || path === "/api/delivery-sink" ||
    (method === "GET" && path === "/api/subtitles") ||
    (path.startsWith("/api/sources/") && path.endsWith("/cover"));
}

// Release an interval on the same host that created its handle.
function connectionInterval(callback, period) {
  const host = window;
  const timer = host.setInterval(callback, period);
  return () => host.clearInterval(timer);
}

export class WebRtcProxy {
  /** @type {string} */
  #proxyId;
  /** The lines about dropped messages of the media peer, `null` without one. */
  #drops = null;
  /** The same of the control peer, which is replaced on its own. */
  #controlDrops = null;
  /** The unfinished framed event of the control channel, made and let go of with `#controlDrops`. */
  #controlFramed = null;
  /** @type {number | null} HTTP port of the proxy's LAN server (for #lanProbeUrl). */
  #proxyLocalPort;
  /** @type {boolean} Whether the proxy's LOCAL-address candidates are used (see constructor). */
  #allowPrivateCandidates;
  /** @type {string | null} `http://<proxy-lan-ip>:<port>/healthz` once a private candidate was seen. */
  #lanProbeUrl = null;
  /** @type {RTCPeerConnection | null} */
  #pc = null;
  #deliveryLanes;
  #deliveryAssociations;
  // Cancelled wire attempts can still be carrying bytes. Keep identities, not
  // response bodies, with a bounded diagnostic-only tail.
  #deliveryCancelled;

  /** @type {RTCDataChannel | null} */
  #channel = null;
  /** Handle of the transport-counter sampler; see #startTransportSampling. */
  #stopSamplerInterval = null;

  /**
   * Reliable control messages. This channel lives on an
   * independent SCTP association: different streams on one association still
   * share its send buffer and congestion window (r69, torrent-tv/meta#189).
   */
  #controlChannel = null;
  #controlLink = null;
  #controlNegotiated = false;
  #controlCounters = {};
  #controlTransportIn = null;
  /**
   * The viewer's store of the page (`viewing-store.js`), or null when nothing
   * is to be told to the proxy and no seek waits for it.
   */
  #viewing;
  /** Whether a reconnect of the page is running on this connection; see the constructor. */
  #insideAttempt;
  /** Whether this connection is raised beside the one the page plays over. */
  #beside;
  /** The store's end of the present control channel, null while there is none. */
  #viewingConnection = null;
  /** The last one the store was given; the end of the whole connection is told by it, also after its channel has ended. */
  #givenViewingConnection = null;
  /** The pause before the next attempt at the control connection. */
  #controlRetryTimer = null;
  /** Resolved when the attempt that `#controlRetryTimer` holds back starts, or will never start. @type {PromiseWithResolvers<void> | null} */
  #controlHeld = null;
  /** The id of the seek for which the control association was built again while it waited. */
  #controlRebuiltFor = null;
  /**
   * The last round trip measured to this proxy, in milliseconds, or null
   * before any ping has answered. What a held request's answer takes to come
   * back, and therefore how much earlier than this page's own deadline the
   * proxy has to answer it.
   *
   * @type {number | null}
   */
  #lastRoundTripMs = null;
  /**
   * A third channel, opened UNORDERED and with no retransmission.
   *
   * It carries nothing but the proxy's numbered probes, and it exists to answer
   * one question no counter on either side can answer alone. SCTP orders and
   * retransmits per STREAM: a probe that keeps arriving here while the ordered
   * channels have gone silent means a retransmission is stuck in one of them,
   * and a probe that stops here too means the association stopped transmitting
   * — a receive window shut, or the sender halted. Both ordered channels froze
   * together in the 2026-08-24 episode, which already points at the second, and
   * this is what settles it.
   *
   * Null on a proxy that only accepts what it is offered — nothing depends on
   * it, so an old proxy simply yields one fewer reading.
   *
   * @type {RTCDataChannel | null}
   */
  #fastChannel = null;
  /**
   * The highest probe number seen on each channel, by label.
   * @type {Map<string, number>}
   */
  #probeSeen = new Map();

  /**
   * When the highest probe on each channel arrived here, by this machine's
   * clock.
   *
   * Sent back with the report. Proxies from 2.89.9 on no longer read it: they
   * judge delivery by the age of the newest probe seen, because the one-way
   * time of a probe that arrived says nothing about one that did not. Older
   * proxies in the pool still turn it into a one-way delay, so it keeps being
   * sent.
   *
   * @type {Map<string, number>}
   */
  #probeSeenAt = new Map();
  /** Handle of the echo timer; see #startProbeEcho. */
  #stopProbeEchoInterval = null;
  /**
   * The longest a single channel-message handler has run since the last report.
   * A page that stops draining the channel is one of the two candidate causes
   * of a delivery freeze, and this is what would show it.
   */
  #handlerMaxMs = 0;
  /** Event-loop lag, measured by a timer that knows when it should have fired. */
  #loopLagMs = 0;
  /** Handle of the loop-lag probe. */
  #stopLoopLagInterval = null;
  /** When the loop-lag probe was due to fire next. */
  #loopLagExpectedAt = null;
  /**
   * Per-channel receive counters from the last `getStats` sample.
   * @type {Record<string, { messages: number | null, bytes: number | null }>}
   */
  #lastChannelCounters = {};
  /** Transport bytes received at the last sample, so the trend is available here too. */
  #lastTransportIn = null;
  /**
   * When anything last arrived on any channel of this connection, by
   * `performance.now()`. A message of any kind ends a silence.
   */
  #lastArrivalAt = 0;
  /** Messages handled here, on every channel, compared with what the transport says it received. */
  #messagesHandled = 0;
  /**
   * The rhythm of this connection's deliveries: gaps between consecutive probe
   * NUMBERS, each number counted once whichever channel brought it first. See
   * `transport/delivery-deadline.js`.
   */
  #arrivalEstimate = emptyArrivalEstimate();
  /** The newest probe number counted into the estimate, and when it arrived. @type {{ seq: number, at: number } | null} */
  #lastCountedProbe = null;
  /** The one pending check of this connection's silence, and when it is due. */
  #deliveryCheck = null;
  #deliveryCheckDueAt = 0;
  /** True from a stall being called until the next message arrives. */
  #stalled = false;
  /** @type {SignallingSession | null} */
  #signalling = null;
  /**
   * How many remote candidates this connection has refused. Only the count is
   * kept: the lines themselves are capped, because one bad `sdpMid` refuses
   * every candidate that follows.
   */
  #candidateRefusals = 0;
  /** How many refusals are written before only the count is kept. */
  static #MAX_CANDIDATE_REFUSAL_LINES = 3;
  /**
   * Pending fetch and ping entries keyed by the id of the event that was sent.
   * @type {Map<string, PendingEntry>}
   */
  #pending = new Map();
  /** @type {boolean} True once the data channel opened successfully. */
  #connected = false;
  #connectSettler = null;
  /** @type {boolean} True when close() was called by the app itself. */
  #closedByUser = false;
  /** @type {boolean} Guards onConnectionLost against double-firing. */
  #lostFired = false;
  /** @type {string | null} Signalling session id assigned by the server (== the proxy's `[webrtc] Session <id>`). */
  #signalSessionId = null;
  #traceContext = null;
  #traceSignalEnd = null;
  #traceSessionEnd = null;
  #traceOfferEnd = null;
  #traceAnswerEnd = null;
  #traceGatherEnd = null;
  #traceMediaEnd = null;
  #traceControlEnd = null;
  #traceJoinEnd = null;

  /**
   * Called once when an ESTABLISHED connection is lost, and the loss was not
   * initiated by our own close(): its media association ended (channel closed,
   * peer failed, delivery silence verdict), its control association ended while
   * the media association was closed or inside a reconnect, or could not be
   * built again while a seek waits, or the viewer's store gave it up. Not called
   * for close(). Every
   * channel and peer of the connection is closed when it runs. Assign a handler
   * to react to mid-playback proxy loss.
   *
   * @type {(() => void) | null}
   */
  onConnectionLost = null;

  /**
   * Called once per control association that ended after it opened, on an
   * established connection whose media association is open and outside a
   * reconnect: the control association is rebuilt alone and the connection is
   * kept. Not called for our own close() or after a loss. It runs before the requests that end rejects
   * are handled; they reject with `code` `CONTROL_ENDED`. Its argument is the
   * error of the end.
   *
   * @type {((error: Error) => void) | null}
   */
  onControlEnded = null;

  /**
   * Called once when this connection's next delivery is overdue while requests
   * are waiting — the moment to raise a second connection beside it. Not a
   * loss: the connection is kept, because the silence may end (the proxy's own
   * thread was blocked for 21 s on 2026-10-01 while the association was fine).
   *
   * @type {(() => void) | null}
   */
  onDeliveryStalled = null;

  /**
   * Called once when a message arrives after a stall was called.
   *
   * @type {(() => void) | null}
   */
  onDeliveryResumed = null;


  /**
   * Fire onConnectionLost once, only for losses of an established connection.
   * The whole connection is closed first: after a reported loss no channel or
   * peer of it is open.
   *
   * @param {string} reason - What ended, written to the log line.
   */
  #fireConnectionLost(reason) {
    if (!this.#connected || this.#closedByUser || this.#lostFired) {
      return;
    }
    this.#lostFired = true;
    console.warn(`[dc] connection lost: ${reason}`);
    const error = WebRtcProxy.#lostError();
    for (const entry of this.#pending.values()) {
      entry.reject(error);
    }
    this.#pending.clear();
    this.#teardown();
    try {
      this.onConnectionLost?.();
    } catch (error) {
      console.warn("[webrtc-proxy] onConnectionLost handler failed:", error);
    }
  }

  /** What a request on a lost connection rejects with. */
  static #lostError() {
    return Object.assign(new Error("Proxy connection lost."), { code: "TRANSPORT_LOST" });
  }

  /**
   * @param {string} proxyId
   * @param {number | null} [proxyLocalPort] - HTTP port of the proxy's LAN
   *   server (from the health API baseUrl). Used to build {@link lanProbeUrl}.
   * @param {boolean} [allowPrivateCandidates=true] - When false, the proxy's
   *   LOCAL-address candidates (192.168.x etc.) are dropped, so the browser
   *   never touches the local network and never asks for the local-network
   *   permission. Same-LAN viewers then connect through the router's public
   *   address (hairpin) when it supports that; the caller retries with
   *   `true` (after obtaining the permission) when it does not.
   * @param {{ viewing?: object | null, insideAttempt?: (proxy: WebRtcProxy) => boolean, beside?: boolean }} [page]
   *   `viewing`: the viewer's store of the page, which each control channel of
   *   this connection is given. `insideAttempt`: whether a reconnect of the page
   *   is running on this connection, or the page has not moved to it yet; the
   *   end of the control connection is then the loss of the whole. `beside`: the
   *   connection is raised beside the one the page plays over.
   */
  constructor(proxyId, proxyLocalPort = null, allowPrivateCandidates = true,
    { viewing = null, insideAttempt = () => false, beside = false } = {}) {
    this.#viewing = viewing;
    this.#insideAttempt = insideAttempt;
    this.#beside = beside;
    this.#proxyId = proxyId;
    this.#proxyLocalPort = proxyLocalPort ?? null;
    this.#allowPrivateCandidates = allowPrivateCandidates !== false;
  }

  /** @returns {boolean} */
  get isOpen() {
    return this.#channel?.readyState === "open";
  }

  /**
   * The proxy id this connection targets. Exposed so the app can rebuild the
   * same connection on reconnect (see the auto-reconnect flow).
   * @returns {string}
   */
  get proxyId() {
    return this.#proxyId;
  }

  /**
   * The proxy's LAN HTTP port (or null). Part of the reconnect descriptor.
   * @returns {number | null}
   */
  get proxyLocalPort() {
    return this.#proxyLocalPort;
  }

  /**
   * The signalling session id the proxy knows this connection by.
   *
   * Exposed so the log forwarder can be told about the connection that is
   * actually CARRYING the session rather than about every connection that ever
   * reached "connected" — see {@link setSignalSession}'s caller.
   *
   * @returns {string | null}
   */
  get signalSessionId() {
    return this.#signalSessionId;
  }

  #deliveryLane(channel) {
    if (!channel) return;
    let lane = this.#deliveryLanes?.get(channel);
    if (!lane) {
      const peer = channel === this.#controlChannel && this.#controlLink ? this.#controlLink.peer : this.#pc;
      if (!peer) return;
      let association = this.#deliveryAssociations?.get(peer);
      if (!association) {
        association = deliveryId();
        (this.#deliveryAssociations ??= new WeakMap()).set(peer, association);
      }
      lane = { association, lane: deliveryId() };
      (this.#deliveryLanes ??= new WeakMap()).set(channel, lane);
    }
    return lane;
  }

  #retireDelivery(id, observation, channel, reason) {
    if (!observation) return;
    observeDelivery(() => observation.cancel(reason));
    const tail = this.#deliveryCancelled ??= new Map();
    if (tail.size === 128) {
      const oldest = tail.keys().next().value;
      observeDelivery(() => tail.get(oldest).deliveryObservation.lose());
      tail.delete(oldest);
    }
    tail.set(id, { deliveryObservation: observation, channel });
  }

  /**
   * The present control channel as the viewer's store knows it, or null.
   *
   * @returns {import("./viewing-store.js").ViewingConnection | null}
   */
  get viewingConnection() {
    return this.#viewingConnection;
  }

  /**
   * Whether this connection was built allowing the proxy's local-address
   * candidates. Reused on reconnect so the same candidate policy (and thus no
   * permission question on the same-proxy path) is applied.
   * @returns {boolean}
   */
  get allowsPrivateCandidates() {
    return this.#allowPrivateCandidates;
  }

  /**
   * `http://<proxy-lan-ip>:<port>/healthz` — the URL whose fetch (with
   * `targetAddressSpace: "local"`) makes the browser ask for the local-network
   * permission. Null until a private candidate has been seen.
   *
   * @returns {string | null}
   */
  get lanProbeUrl() {
    return this.#lanProbeUrl;
  }

  /**
   * Open the signalling WebSocket, complete the SDP handshake, and wait for
   * the data channel to become open.
   *
   * @param {number} [timeoutMs=CONNECT_TIMEOUT_MS]
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<void>}
   */
  #opening;
  #openingResource;
  #openingPeer;
  #openingJoin;
  #openingGatherCount = 0;
  #openingJoinReplaced = false;
  #openingReconnect;

  get openingReconnect() { return this.#openingReconnect; }

  get openingChannelsHeld() {
    return this.#channel?.readyState === "open" && this.#controlChannel?.readyState === "open";
  }

  get openingControlChannel() { return this.#controlChannel; }

  observeOpeningReconnect(owner, operation) {
    this.#openingReconnect = { owner, operation };
  }

  #observeOpening(row, dimensions) {
    return this.#opening?.op(row, { resource: this.#openingResource, demand: null,
      peer: this.#openingPeer, ...dimensions });
  }

  async connect(timeoutMs = CONNECT_TIMEOUT_MS, { signal, openingResource } = {}) {
    if (signal?.aborted) throw new DOMException("Proxy connection was cancelled.", "AbortError");
    this.#opening = waitTrace.opening;
    if (this.#opening) {
      this.#openingResource = openingResource ?? crypto.randomUUID();
      this.#openingPeer = crypto.randomUUID();
      this.#openingJoin = this.#observeOpening("A2.J");
    }
    this.#traceContext = waitTrace.contextForOperation("A2");
    const finishConnect = waitTrace.open("A2.connection-attempt", { proxyId: this.#proxyId }, this.#traceContext);
    this.#traceSessionEnd = waitTrace.open("A2.2.websocket-session", {
      process: "A2.2.1", proxyId: this.#proxyId
    }, this.#traceContext);
    this.#signalling = this.#createSignalling();
    try {
      this.#signalling.open();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#openingJoin?.end("failed", "connect-failed");
      this.#traceSessionEnd?.({ outcome: "error", error: message });
      this.#traceSessionEnd = null;
      finishConnect({ outcome: "error", error: message });
      throw error;
    }

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(new Error("WebRTC connection timed out."));
        this.close();
        // Never longer than CONNECT_TIMEOUT_MS: the server counts on it when it
        // hands over (connect-deadline.js).
      }, Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, CONNECT_TIMEOUT_MS) : CONNECT_TIMEOUT_MS);

      // Store settler so the data channel open / error events can resolve/reject the outer promise.
      let settled = false;
      const settle = (err) => {
        if (settled) return;
        if (err) this.#openingJoin?.end("failed", "connect-failed");
        const traceResult = { outcome: err ? "error" : "ready", error: err?.message };
        this.#traceSignalEnd?.(traceResult);
        this.#traceSessionEnd?.(traceResult);
        this.#traceOfferEnd?.(traceResult);
        this.#traceAnswerEnd?.(traceResult);
        this.#traceGatherEnd?.(traceResult);
        this.#traceMediaEnd?.(traceResult);
        this.#traceControlEnd?.(traceResult);
        this.#traceJoinEnd?.(traceResult);
        this.#traceSignalEnd = this.#traceSessionEnd = this.#traceOfferEnd = this.#traceAnswerEnd =
          this.#traceGatherEnd = this.#traceMediaEnd = this.#traceControlEnd = this.#traceJoinEnd = null;
        finishConnect({ outcome: err ? "error" : "connected", error: err?.message });
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        this.#connectSettler = null;
        if (err) reject(err); else resolve();
      };
      const aborted = () => this.close();
      this.#connectSettler = settle;
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) { aborted(); return; }

    });
  }

  /**
   * The media peer's signalling session. The settler is looked up when it is
   * needed: it only exists while `connect()` is waiting.
   */
  #createSignalling() {
    const settle = (error) => this.#connectSettler?.(error);
    const session = new SignallingSession({
      proxyId: this.#proxyId,
      opening: this.#opening, openingPeer: this.#openingPeer, openingResource: this.#openingResource,
      createPeer: (sessionId) => {
        this.#traceSessionEnd?.({ outcome: "session-received", connection: sessionId });
        this.#traceSessionEnd = null;
        this.#traceSignalEnd = waitTrace.open("A2.2.signalling", { connection: sessionId }, this.#traceContext);
        // Record the session id and hand it to the log forwarder so browser logs
        // can be joined to the proxy's `[webrtc] Session <id>` lines.
        //
        // Announced here AND again when the connection is adopted as the
        // transport, last writer wins. Here, because the forwarder stamps whole
        // batches every two seconds and the connect itself takes seconds — the
        // signalling, ICE, DTLS and local-network phase is the part most often
        // being diagnosed, and a connect that FAILS never reaches adoption at
        // all, so leaving it to adoption alone left exactly those lines
        // unstamped. Again at adoption, because with more than one connection
        // this one may not be the one that carries the session.
        this.#signalSessionId = typeof sessionId === "string" ? sessionId : null;
        if (this.#signalSessionId) {
          console.debug(`[ice] signalling session ${this.#signalSessionId}`);
          try {
            window.__ttvClientLogger?.setSignalSession?.(this.#signalSessionId);
          } catch {
            // silent-ok: the log forwarder is a debugging aid, and signalling must
            // not fail because a diagnostic could not be tagged. Nothing is
            // abandoned here — the session continues either way.
          }
        }
        return this.#createPeerConnection(settle);
      },
      acceptCandidate: (candidate, disposition) => {
        console.debug(`[ice] remote ${WebRtcProxy.#describeCandidate(candidate.candidate)}`);
        waitTrace.event("A2.2.remote-candidate-received", { process: "A2.2.4", connection: this.#signalSessionId,
          disposition }, this.#traceContext);
        // Track the proxy's LAN address (for the local-network permission probe)
        // and, in public-only mode, drop local-address candidates so the browser
        // never touches the local network — and never asks for the permission.
        const ip = WebRtcProxy.#extractCandidateIp(candidate.candidate);
        if (ip && WebRtcProxy.#isLocalAddress(ip)) {
          if (this.#lanProbeUrl === null && this.#proxyLocalPort && WebRtcProxy.#isPrivateIpv4(ip)) {
            this.#lanProbeUrl = `http://${ip}:${this.#proxyLocalPort}/healthz`;
          }
          if (!this.#allowPrivateCandidates) {
            console.debug("[ice] remote local candidate skipped (public-only attempt)");
            return false;
          }
        }
        return true;
      },
      trace: (step, info) => this.#traceHandshake(step, info),
      onCandidateRefused: (error, candidate, disposition) => {
        const message = error instanceof Error ? error.message : String(error);
        if (disposition === "buffered") {
          console.debug(`[torrent-tv][ice] buffered remote candidate refused (${message})`);
          return;
        }
        // Usually stale or duplicate — but that is a guess, and a candidate
        // refused for some other reason is a path to the proxy that was never
        // tried. Name what was refused instead of asserting why.
        //
        // Through the same privacy-safe summary every other candidate line
        // uses: the raw string carries the proxy owner's home IP and port, and
        // these lines are forwarded to the server and kept in its log. In a
        // pool of strangers' machines that is not ours to record.
        //
        // A refusal is rarely alone — a mismatched mid or a closed connection
        // refuses every candidate that follows, and with predicted ports there
        // can be eighteen of them — so only the first few are written, and the
        // rest are counted. The forwarder's buffer is 500 lines; a burst that
        // fills it discards the lines saying why the connect failed.
        this.#candidateRefusals += 1;
        if (this.#candidateRefusals <= WebRtcProxy.#MAX_CANDIDATE_REFUSAL_LINES) {
          console.debug(
            `[torrent-tv][ice] candidate refused (${message}): ` +
            `${WebRtcProxy.#describeCandidate(candidate.candidate)}`
          );
        } else if (this.#candidateRefusals === WebRtcProxy.#MAX_CANDIDATE_REFUSAL_LINES + 1) {
          console.debug("[torrent-tv][ice] further candidate refusals on this connection are not being written");
        }
      },
      onUnreadable: (error, raw) => {
        // A signalling message that cannot be read is a step of the connect that
        // silently did not happen, and the viewer meets it later as "no proxy
        // answered". Say what arrived — truncated, because a malformed frame can
        // be any size at all.
        console.warn(
          `[torrent-tv][signal] a signalling message could not be parsed (${error instanceof Error ? error.message : String(error)}): ` +
          `${String(raw).slice(0, 200)}`
        );
      },
      onProxyTunnel: report => this.#logProxyTunnel(report),
      onFail: settle,
      onSocketClosed: () => settle(new Error("WebSocket closed before data channel was established.")),
      onSocketError: () => settle(new Error("WebSocket error during WebRTC signalling."))
    });
    void session.answered.then(() => {
      waitTrace.event("A2.media-answer-applied", { connection: this.#signalSessionId }, this.#traceContext);
      this.#traceSignalEnd?.({ outcome: "answer-applied" });
      this.#traceSignalEnd = null;
      this.#traceJoinEnd = waitTrace.open("A2.J.ready-join", { connection: this.#signalSessionId }, this.#traceContext);
      this.#openSeparateControl(settle);
      this.#controlNegotiated = true;
      this.#settleConnected(settle);
    });
    return session;
  }

  /**
   * Write what the server said about the proxy's tunnel while the offer waits
   * (torrent-tv/meta#247, item 11 step 6). The proxy id is the viewer's input
   * and goes through `JSON.stringify`, so one id gives one line.
   */
  #logProxyTunnel(report) {
    const id = JSON.stringify(this.#proxyId.slice(0, 8));
    if (report.state === "offline") {
      console.debug(`[signal] proxy ${id} has no tunnel yet (waiting: ${report.waiting})`);
    } else if (report.state === "connected") {
      const after = report.waitedMs === null
        ? "(no report before that it had no tunnel)"
        : `${report.waitedMs} ms after it had no tunnel`;
      console.debug(`[signal] proxy ${id} connected, offer and ${report.resent - 1} candidate(s) sent again ${after}`);
    } else {
      console.debug(`[signal] proxy ${id} connected but the signalling socket is closed; the attempt ends when the socket closes`);
    }
  }

  /** Record a handshake step in the wait trace; spans return their end function. */
  #traceHandshake(step, info) {
    const connection = this.#signalSessionId;
    if (step === "offer") {
      this.#traceOfferEnd = waitTrace.open("A2.2.offer-create-and-send", { process: "A2.2.2", connection }, this.#traceContext);
      return result => { this.#traceOfferEnd?.(result); this.#traceOfferEnd = null; };
    }
    if (step === "answer") {
      this.#traceAnswerEnd = waitTrace.open("A2.2.remote-description", { process: "A2.2.3", connection }, this.#traceContext);
      waitTrace.event("A2.media-answer", { connection }, this.#traceContext);
      return result => { this.#traceAnswerEnd?.(result); this.#traceAnswerEnd = null; };
    }
    return waitTrace.open("A2.2.remote-candidate-application", { process: "A2.2.4", connection, ...info }, this.#traceContext);
  }

  /**
   * Create the RTCPeerConnection and attach the data channels. The signalling
   * session sends the offer.
   *
   * @param {(err?: Error) => void} settle
   * @returns {RTCPeerConnection}
   */
  #createPeerConnection(settle) {
    const media = this.#observeOpening("A2.2m");
    const gathering = this.#opening ? { operation: null, done: false } : null;
    this.#traceMediaEnd = waitTrace.open("A2.2m.media-transport", { connection: this.#signalSessionId }, this.#traceContext);
    this.#traceGatherEnd = waitTrace.open("A2.2.ice-gathering", {
      process: "A2.2.5", connection: this.#signalSessionId
    }, this.#traceContext);
    this.#pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.#drops = this.#createDropLog();
    this.#channel = this.#pc.createDataChannel("proxy", { ordered: true });

    // The unordered, non-retransmitting channel. It carries probes only, so a
    // failure to open it costs one reading and nothing else.
    try {
      this.#fastChannel = this.#pc.createDataChannel("proxy-fast", {
        ordered: false,
        maxRetransmits: 0
      });
      this.#fastChannel.binaryType = "arraybuffer";
      this.#fastChannel.addEventListener("message", (event) => {
        this.#onChannelMessage(event.data, "proxy-fast", event.currentTarget);
      });
      this.#fastChannel.addEventListener("close", () => {
        this.#fastChannel = null;
      });
      this.#fastChannel.addEventListener("error", () => {
        this.#fastChannel = null;
      });
    } catch (error) {
      console.debug(
        `[dc] the unordered probe channel could not be created (${error instanceof Error ? error.message : String(error)})`
      );
      this.#fastChannel = null;
    }
    // Response bodies arrive as binary frames; receive them as ArrayBuffer
    // rather than Blob so they can be parsed synchronously.
    this.#channel.binaryType = "arraybuffer";
    // Low-water mark for the backpressure of request bodies (see fetch()).
    this.#channel.bufferedAmountLowThreshold = REQUEST_BUFFERED_LOW_BYTES;

    this.#channel.addEventListener("open", () => {
      if (!this.#closedByUser) {
        media?.mark("milestone", { mark: "media-open" });
        media?.end("success");
      }
      waitTrace.event("A2.media-open", { connection: this.#signalSessionId }, this.#traceContext);
      this.#traceMediaEnd?.({ outcome: "open" });
      this.#traceMediaEnd = null;
      // A silence is counted from the moment there was something to deliver on.
      this.#lastArrivalAt = performance.now();
      this.#settleConnected(settle);
    });

    this.#channel.addEventListener("error", (event) => {
      media?.end("failed", "connect-failed");
      settle(new Error(`Data channel error: ${event.message ?? "unknown"}`));
    });

    this.#channel.addEventListener("message", (event) => {
      this.#onChannelMessage(event.data, "proxy", event.currentTarget);
    });

    this.#channel.addEventListener("close", () => {
      media?.end("cancelled", "stale-result");
      gathering?.operation?.end("cancelled", "stale-result");
      this.#fireConnectionLost("media channel closed");
    });

    this.#pc.addEventListener("icecandidate", (event) => {
      console.debug(`[ice] local ${WebRtcProxy.#describeCandidate(event.candidate?.candidate)}`);
      waitTrace.event("A2.2.local-candidate", { connection: this.#signalSessionId,
        disposition: event.candidate ? "sent" : "complete" }, this.#traceContext);
      if (gathering && event.candidate && !gathering.done) {
        this.#beginOpeningGathering(gathering);
        ++this.#openingGatherCount;
      }
      if (!event.candidate) {
        if (gathering) this.#finishOpeningGathering(gathering);
        this.#traceGatherEnd?.({ outcome: "complete" });
        this.#traceGatherEnd = null;
      }
      if (event.candidate) this.#signalling?.sendCandidate(event.candidate);
    });

    // Diagnostics (temporary): ICE state transitions + the selected pair, so a
    // failed connection in the field shows which candidate types were tried and
    // whether the Local Network Access gate is the blocker.
    this.#pc.addEventListener("iceconnectionstatechange", () => {
      console.debug(`[ice] iceConnectionState=${this.#pc?.iceConnectionState}`);
    });
    this.#pc.addEventListener("icegatheringstatechange", () => {
      console.debug(`[ice] iceGatheringState=${this.#pc?.iceGatheringState}`);
      waitTrace.event("A2.2.ice-gathering-state", { connection: this.#signalSessionId,
        state: this.#pc?.iceGatheringState }, this.#traceContext);
      if (gathering && this.#pc?.iceGatheringState === "gathering") this.#beginOpeningGathering(gathering);
      if (this.#pc?.iceGatheringState === "complete") {
        if (gathering) this.#finishOpeningGathering(gathering);
        this.#traceGatherEnd?.({ outcome: "complete" });
        this.#traceGatherEnd = null;
      }
    });

    this.#pc.addEventListener("connectionstatechange", () => {
      const state = this.#pc?.connectionState;
      console.debug(`[ice] connectionState=${state}`);
      if (state === "connected" || state === "failed") {
        void this.#logSelectedPair();
        this.#startTransportSampling();
      }
      if (state === "failed") {
        settle(new Error("WebRTC connection failed."));
        this.#fireConnectionLost("media peer failed");
      }
    });

    return this.#pc;
  }

  #beginOpeningGathering(gathering) {
    if (gathering.operation || gathering.done) return;
    gathering.operation = this.#observeOpening("A2.2.5");
    gathering.operation?.mark("milestone", { mark: "gathering-start" });
  }

  #finishOpeningGathering(gathering) {
    if (gathering.done) return;
    gathering.operation ??= this.#observeOpening("A2.2.5", { phase: "milestone", reason: "before-opt-in" });
    gathering.operation?.mark("milestone", { mark: "gathering-end", count: this.#openingGatherCount });
    gathering.operation?.end("success");
    gathering.done = true;
  }

  #settleConnected(settle) {
    if (!this.#controlNegotiated) return;
    if (this.#channel?.readyState !== "open") return;
    if (this.#controlLink && this.#controlChannel?.readyState !== "open") return;
    if (!this.#connected) {
      this.#openingJoin?.mark("milestone", { mark: "both-open" });
      this.#openingJoin?.end("success");
      this.#traceJoinEnd?.({ outcome: "ready", mediaOpen: true, controlReady: true });
      this.#traceJoinEnd = null;
      waitTrace.event("A2.both-open", { process: "A2.J", phase: "end", connection: this.#signalSessionId }, this.#traceContext);
    } else if (this.#opening && this.#openingJoinReplaced) {
      this.#openingJoinReplaced = false;
      const renewed = this.#observeOpening("A2.J", { phase: "milestone" });
      renewed?.mark("milestone", { mark: "both-open" });
      renewed?.end("success");
    }
    const isFirst = !this.#connected;
    this.#connected = true;
    if (isFirst) {
      this.#giveToViewing({ mediaReplaced: !this.#beside, beside: this.#beside });
      this.#armDeliveryCheck();
    }
    settle();
  }

  /**
   * The present control channel as the viewer's store uses it. A send that
   * fails ends the channel, as `replica.js` expects of a connection. Events that
   * arrive before the store has it are kept in `early`.
   *
   * @param {RTCDataChannel} channel
   */
  #createViewingConnection(channel) {
    return {
      early: [],
      send: ({ type, subject, data }) => {
        if (channel.readyState !== "open") return;
        let packet;
        try {
          packet = write(type, SOURCE, data, { subject });
          channel.send(packet.text);
        } catch (error) {
          console.warn(`[dc-control] could not send ${type}: ${error instanceof Error ? error.message : String(error)}`);
          channel.close();
          return;
        }
        const trace = type === "viewer.sync" && waitTrace.delivery;
        if (trace) observeDelivery(() => {
          const key = replicaReportKey(data);
          const lane = this.#deliveryLane(channel);
          if (key && lane) observeDelivery(() => trace.wireReport(key, {
            ...lane, wire: packet.id, direction: "up", traffic: "report", replicaOwner: subject
          }));
          if (lane) trace.write("delivery-counter", { ...lane, counter: deliveryId(), traffic: key ? "report" : "control",
            direction: "up", layer: "application-admitted", mark: "terminal", bytes: new TextEncoder().encode(packet.text).byteLength });
        });
      },
      close: () => { channel.close(); },
      messagesWaiting: () => this.#controlLink.messagesWaiting(channel),
      lose: reason => { this.#fireConnectionLost(reason); }
    };
  }

  /** Give the present control channel to the viewer's store, and then what arrived on it before. */
  #giveToViewing(options) {
    const connection = this.#viewingConnection;
    if (!connection) return;
    this.#givenViewingConnection = connection;
    this.#viewing.connected(connection, options);
    const { early } = connection;
    connection.early = null;
    for (const event of early) this.#viewing.receive(connection, event);
  }

  #openSeparateControl(settle) {
    if (this.#controlLink) return;
    this.#traceControlEnd = waitTrace.open("A2.2c.control-transport", { connection: this.#signalSessionId,
      mode: "separate" }, this.#traceContext);
    waitTrace.event("A2.control-start", { connection: this.#signalSessionId }, this.#traceContext);
    this.#controlLink = new ControlConnection({
      proxyId: this.#proxyId,
      opening: this.#opening, openingResource: this.#openingResource,
      iceServers: ICE_SERVERS,
      silenceWindowMs: TRANSPORT_SILENCE_WINDOW_MS,
      acceptCandidate: candidate => {
        console.debug(`[ice-control] remote ${WebRtcProxy.#describeCandidate(candidate.candidate)}`);
        const ip = WebRtcProxy.#extractCandidateIp(candidate.candidate);
        return this.#allowPrivateCandidates || !ip || !WebRtcProxy.#isLocalAddress(ip);
      },
      onMessage: (raw, channel) => this.#onChannelMessage(raw, "proxy-control", channel),
      onOpen: channel => {
        waitTrace.event("A2.control-open", { connection: this.#signalSessionId }, this.#traceContext);
        this.#traceControlEnd?.({ outcome: "open" });
        this.#traceControlEnd = null;
        this.#controlChannel = channel;
        this.#controlDrops = this.#createDropLog();
        this.#controlFramed = createFramedEvents({
          onText: text => this.#dispatchText(text, "proxy-control", { types: FRAMED_EVENTS, framed: true }),
          onDropped: refusal => this.#controlDrops?.dropped(refusal)
        });
        // A body of up to REQUEST_CHUNK_THRESHOLD_BYTES waits for this channel's buffer.
        channel.bufferedAmountLowThreshold = REQUEST_BUFFERED_LOW_BYTES;
        this.#dropControlHold();
        if (this.#connected && this.#viewing?.present?.state === "waiting") this.#controlRebuiltFor = this.#viewing.present.id;
        this.#viewingConnection = this.#viewing ? this.#createViewingConnection(channel) : null;
        if (this.#connected) this.#giveToViewing({ mediaReplaced: false });
        this.#settleConnected(settle);
      },
      onOpenFailed: error => this.#onControlAttemptFailed(error),
      onClosed: (channel, error, opened) => {
        if (this.#opening && opened) this.#openingJoinReplaced = true;
        if (this.#controlChannel === channel) this.#controlChannel = null;
        this.#controlDrops?.close();
        this.#controlDrops = null;
        this.#controlFramed = null;
        this.#probeSeen.delete("proxy-control");
        this.#probeSeenAt.delete("proxy-control");
        this.#controlCounters = {};
        this.#controlTransportIn = null;
        const viewingConnection = this.#viewingConnection;
        this.#viewingConnection = null;
        if (!opened || !this.#connected || this.#closedByUser || this.#lostFired) {
          this.#rejectChannel(channel, error);
          if (!opened) this.#onControlAttemptFailed(error);
          return;
        }
        if (!this.isOpen) {
          this.#fireConnectionLost(`control association ended: ${error.message}`);
          return;
        }
        if (this.#insideAttempt(this)) {
          this.#fireConnectionLost("control association ended inside a reconnect");
          return;
        }
        // A waiting seek has one rebuild, however the association that rebuild made ends.
        const seek = this.#viewing?.present;
        if (seek?.state === "waiting" && seek.id === this.#controlRebuiltFor) {
          this.#fireConnectionLost("control association ended while a seek waits");
          return;
        }
        console.warn(`[dc] control association ended: ${error.message}; rebuilding it beside the open media association`);
        if (viewingConnection) this.#viewing.disconnected(viewingConnection, { whole: false });
        try {
          this.onControlEnded?.(error);
        } catch (handlerError) {
          console.warn("[webrtc-proxy] onControlEnded handler failed:", handlerError);
        }
        const ended = new Error(error.message);
        ended.code = "CONTROL_ENDED";
        this.#rejectChannel(channel, ended);
        // Rebuild control independently. Requests already sent are rejected,
        // never replayed.
        this.#rebuildControl();
      }
    });
    void this.#controlLink.open().then(() => this.#settleConnected(settle), error => settle(error));
  }

  /**
   * Start an attempt at the control connection now, unless one is open or under
   * way. A seek does so: it is told to the proxy over that connection alone.
   *
   * @returns {void}
   */
  reopenControl() {
    if (!this.#controlLink || !this.#connected || this.#closedByUser || this.#lostFired) return;
    if (this.#controlRetryTimer !== null && !this.#controlLink.channel) {
      console.debug("[dc-control] the seek ends the wait for the next attempt");
    }
    this.#startControlAttempt();
  }

  #startControlAttempt() {
    this.#dropControlHold();
    this.#controlLink.open().catch(() => {
      // silent-ok: `#onControlAttemptFailed` hears of every attempt that fails, whoever started it.
    });
  }

  /** Build the control connection again, at once or, if the last attempt to do so started less than 2 s ago, at the end of those 2 s. */
  #rebuildControl() {
    if (!this.#controlLink || !this.#connected || this.#closedByUser || this.#lostFired) return;
    this.#dropControlHold();
    const inMs = this.#controlLink.rebuildStartedAt + RECONNECT_BACKOFF_MS - performance.now();
    if (inMs <= 0) {
      this.#startControlAttempt();
      return;
    }
    console.debug(`[dc-control] waiting ${Math.round(inMs)}ms for the next attempt: attempts start ${RECONNECT_BACKOFF_MS}ms apart`);
    this.#controlHeld = Promise.withResolvers();
    this.#controlRetryTimer = setTimeout(() => this.#startControlAttempt(), inMs);
  }

  /** No attempt is held back any more: one starts now, or none is to. */
  #dropControlHold() {
    clearTimeout(this.#controlRetryTimer);
    this.#controlRetryTimer = null;
    const held = this.#controlHeld;
    this.#controlHeld = null;
    held?.resolve();
  }

  /**
   * The wait of a control request. With no seek waiting it starts the next
   * attempt at once; while one waits it starts none before its time.
   *
   * @param {AbortSignal} [signal]
   */
  #waitForControl(signal) {
    return this.#controlLink.wait(signal, this.#viewing?.present?.state === "waiting" ? this.#controlHeld?.promise : null);
  }

  /**
   * An attempt to build the control connection again has failed. While a seek
   * waits that is the loss of the whole connection, as the answer can only come
   * over it; otherwise the next attempt follows after the pause, as long as the
   * media association is open.
   *
   * @param {Error} error
   */
  #onControlAttemptFailed(error) {
    if (!this.#connected || this.#closedByUser || this.#lostFired) return;
    console.warn(`[dc-control] rebuild failed: ${error.message}`);
    if (this.#viewing?.present?.state === "waiting") {
      this.#fireConnectionLost("control association ended while a seek waits");
      return;
    }
    this.#rebuildControl();
  }

  #pendingOn(channel) {
    let count = 0;
    for (const entry of this.#pending.values()) if (entry.channel === channel) count++;
    return count;
  }

  #mediaPending() {
    return this.#controlLink ? this.#pendingOn(this.#channel) : this.#pending.size;
  }

  #rejectChannel(channel, error) {
    for (const [id, entry] of this.#pending) {
      if (entry.channel === channel) {
        this.#pending.delete(id);
        entry.reject(error);
      }
    }
  }

  /** One log of dropped messages, for one peer connection. */
  #createDropLog() {
    return createDropLog({ from: logText(this.#proxyId.slice(0, 8)), warn: line => console.warn(line) });
  }

  /**
   * Handle an incoming data channel message.
   *
   * @param {string | ArrayBuffer} raw
   * @param {string} label - The channel it arrived on.
   * @param {RTCDataChannel} channel - The actual native receiver, even after replacement.
   */
  #onChannelMessage(raw, label = "proxy", channel) {
    // How long this side spends handling one message. A page that has stopped
    // draining the channel is one of the two candidate causes of a delivery
    // freeze, and the proxy cannot see it at all; this is the reading that can.
    const handlerStartedAt = performance.now();
    if (this.#controlLink && label === "proxy-control") {
      this.#dispatchChannelMessage(raw, label, channel);
      return;
    }
    // A delivery, whatever it carries: it ends any silence.
    this.#messagesHandled += 1;
    this.#lastArrivalAt = handlerStartedAt;
    if (this.#stalled) {
      this.#stalled = false;
      console.debug(`[dc-stall] delivery resumed on ${label} at=${new Date().toISOString()}`);
      try {
        this.onDeliveryResumed?.();
      } catch (error) {
        console.warn("[webrtc-proxy] onDeliveryResumed handler failed:", error);
      }
    }
    try {
      this.#dispatchChannelMessage(raw, label, channel);
    } finally {
      const elapsed = performance.now() - handlerStartedAt;
      if (elapsed > this.#handlerMaxMs) {
        this.#handlerMaxMs = elapsed;
      }
      this.#armDeliveryCheck();
    }
  }

  /**
   * Count one probe number into this connection's rhythm, once, whichever
   * channel brought it first.
   *
   * @param {number} seq
   * @returns {void}
   */
  #countProbe(seq) {
    const at = performance.now();
    const previous = this.#lastCountedProbe;
    if (previous !== null && seq <= previous.seq) {
      return;
    }
    if (previous !== null) {
      this.#arrivalEstimate = noteProbeGap(this.#arrivalEstimate, at - previous.at);
    }
    this.#lastCountedProbe = { seq, at };
  }

  /**
   * Make sure one check of this connection's silence is pending: due when the
   * next delivery is overdue while a request waits and the rhythm is known, and
   * otherwise, a stall that was called included, when the silence reaches the
   * bound a request is given.
   *
   * Armed at the opening, after every message and whenever a request starts
   * waiting: a check armed only by arrivals would never run after the last one.
   * A check that runs early, because something arrived after it was armed, only
   * arms the next one; one that a new request needs earlier takes the place of
   * the pending one.
   *
   * @returns {void}
   */
  #armDeliveryCheck() {
    if (!this.#connected || this.#closedByUser || this.#lostFired) {
      return;
    }
    const rhythm = this.#mediaPending() > 0 && !this.#stalled ? deliveryDueWithinMs(this.#arrivalEstimate) : null;
    const dueAt = this.#lastArrivalAt + (rhythm ?? TRANSPORT_SILENCE_WINDOW_MS);
    if (this.#deliveryCheck !== null) {
      if (this.#deliveryCheckDueAt <= dueAt) return;
      clearTimeout(this.#deliveryCheck);
    }
    this.#deliveryCheckDueAt = dueAt;
    this.#deliveryCheck = setTimeout(() => {
      this.#deliveryCheck = null;
      void this.#checkDelivery();
    }, Math.max(0, dueAt - performance.now()) + 1);
  }

  /**
   * Read the silence, after asking the transport whether messages are already
   * received and only waiting to be handled — a timer that fires late finds
   * exactly those, and they are deliveries.
   *
   * @returns {Promise<void>}
   */
  async #checkDelivery() {
    if (!this.isOpen || this.#closedByUser) {
      return;
    }
    let received = null;
    try {
      const stats = await this.#pc?.getStats();
      stats?.forEach((report) => {
        if (report.type === "data-channel" && Number.isFinite(report.messagesReceived)) {
          received = (received ?? 0) + report.messagesReceived;
        }
      });
    } catch {
      // silent-ok: without the counter the check stands on the silence alone.
    }
    if (!this.isOpen || this.#closedByUser) {
      return;
    }
    const silentMs = performance.now() - this.#lastArrivalAt;
    const due = deliveryDueWithinMs(this.#arrivalEstimate);
    const messagesWaiting = received !== null && received > this.#messagesHandled;
    const verdict = silenceVerdict({
      silentMs,
      dueWithinMs: due,
      outstanding: this.#mediaPending(),
      channelOpen: this.isOpen,
      messagesWaiting,
      stalledAlready: this.#stalled,
      requestTimeoutMs: TRANSPORT_SILENCE_WINDOW_MS
    });
    if (verdict.state === "lost") {
      console.warn(`[dc-stall] ${verdict.reason}; declaring the connection lost at=${new Date().toISOString()}`);
      this.#fireConnectionLost(`media delivery lost: ${verdict.reason}`);
      return;
    }
    if (verdict.state === "stalled" && !this.#stalled) {
      this.#stalled = true;
      console.warn(
        `[dc-stall] ${verdict.reason}; ` +
          `state=${this.#pc?.connectionState} ice=${this.#pc?.iceConnectionState} ` +
          `probes=[${[...this.#probeSeen.entries()].map(([name, seq]) => `${name}:${seq}`).join(" ")}] ` +
          `received=${received ?? "?"} handled=${this.#messagesHandled} at=${new Date().toISOString()}`
      );
      try {
        this.onDeliveryStalled?.();
      } catch (error) {
        console.warn("[webrtc-proxy] onDeliveryStalled handler failed:", error);
      }
    }
    // The next of the waiting messages arms the check as it is handled.
    if (!messagesWaiting) this.#armDeliveryCheck();
  }

  /**
   * Close this connection because another has taken its place.
   *
   * Every request still waiting on it is answered at once with
   * `TransportReplacedError` instead of sitting out its own timeout: a request
   * sent on a connection that stopped delivering will never be answered, and the
   * requests after the replacement go to the new one. A late answer on this
   * connection finds nothing to answer — its waits are gone.
   *
   * @returns {void}
   */
  retire() {
    const error = new Error("Data channel replaced by another connection.");
    error.name = "TransportReplacedError";
    const waiting = [...this.#pending];
    this.#pending.clear();
    for (const [id, entry] of waiting) {
      this.#retireDelivery(id, entry.deliveryObservation, entry.channel, "transport-lost");
      entry.reject(error);
    }
    this.close();
  }

  /**
   * Check an incoming data channel message and act on it: the one reader of
   * every channel. A message that is not of the contract is dropped with a line
   * and changes nothing.
   *
   * @param {string | ArrayBuffer} raw
   * @param {string} label - The channel it arrived on.
   * @param {RTCDataChannel} channel - The actual native receiver.
   */
  #dispatchChannelMessage(raw, label, channel) {
    // Binary messages carry frames of response bodies and of long events (see wire protocol).
    if (raw instanceof ArrayBuffer) {
      this.#onResponseBinaryChunk(new Uint8Array(raw), label, channel);
      return;
    }
    this.#dispatchText(raw, label, { types: PROXY_EVENTS }, channel);
  }

  /**
   * Check the text of a message, or of an event joined from frames, and act on it.
   *
   * @param {string} raw
   * @param {string} label - The channel it arrived on.
   * @param {{ types: string[], framed?: boolean }} expected - As `read` of the contract takes it.
   * @param {RTCDataChannel} [channel] - The native receiver of an HTTP response header.
   */
  #dispatchText(raw, label, expected, channel) {
    const result = read(raw, { source: sourceOf("proxies", this.#proxyId), ...expected });
    if (result.reason) {
      const drops = label === "proxy-control" ? this.#controlDrops : this.#drops;
      drops?.dropped(result);
      return;
    }
    const { event } = result;
    if (event.type === "link.probe") {
      // A numbered probe from the proxy. Recorded per channel; the echo timer
      // reports the highest number seen on each, and the gap between what the
      // proxy sent and what arrived here is what names the fault.
      const { seq } = event.data;
      if (seq !== undefined) {
        if (!this.#controlLink || label !== "proxy-control") this.#countProbe(seq);
        const previous = this.#probeSeen.get(label);
        if (previous === undefined || seq > previous) {
          this.#probeSeen.set(label, seq);
          // WHEN it arrived, on this machine's clock. With the time the proxy
          // stamped into the probe, this is the second of the four timestamps
          // that separate the two directions: without it the proxy can only
          // measure how old the newest probe it has HEARD ABOUT is, which
          // includes this page's own reporting cadence and the way back.
          this.#probeSeenAt.set(label, Date.now());
        }
      }
      return;
    }

    if (STORE_EVENTS.includes(event.type)) {
      const connection = label === "proxy-control" ? this.#viewingConnection : null;
      if (connection?.early) connection.early.push(event);
      else if (connection) this.#viewing.receive(connection, event);
      return;
    }

    // The others answer a message of the page. One that names nothing waiting,
    // or a ping where a request is meant or the reverse, is ignored.
    const id = event.causationid;
    const entry = this.#pending.get(id);
    if (channel && event.type === "http.response") {
      const candidate = entry ?? this.#deliveryCancelled?.get(id);
      if (candidate?.channel === channel && candidate.deliveryObservation) {
        observeDelivery(() => candidate.deliveryObservation.headers(new TextEncoder().encode(raw).byteLength, event.data.status));
      }
    }
    if (!entry || Boolean(entry.isPing) !== (event.type === "link.echo")) return;
    if (event.type === "link.echo") {
      this.#pending.delete(id);
      entry.resolve(null);
    } else if (event.type === "http.response") {
      entry.status = event.data.status;
      entry.headers = event.data.headers;
    } else {
      this.#pending.delete(id);
      entry.reject(new Error(event.data.reason ?? "Proxy cancelled the response."));
    }
  }

  /**
   * Handle a binary frame: of a response body, or of an event.
   * Layout: [flags(1)][idLen(1)][id(ASCII)][payload]; flags bit 0 = last
   * frame, bit 1 = a frame of an event, which only the control channel
   * carries.
   *
   * @param {Uint8Array} bytes
   * @param {string} label - The channel it arrived on.
   */
  #onResponseBinaryChunk(bytes, label, channel) {
    const [flags, idLen] = bytes;
    const isOfEvent = (flags & FRAME_EVENT) !== 0;
    if (bytes.length < 2 || flags > (FRAME_LAST | FRAME_EVENT) || bytes.length < 2 + idLen ||
        (isOfEvent && label !== "proxy-control")) {
      const drops = label === "proxy-control" ? this.#controlDrops : this.#drops;
      drops?.dropped({ reason: "frame", type: "", path: "" });
      return;
    }
    const requestId = ASCII_DECODER.decode(bytes.subarray(2, 2 + idLen));
    const payload = bytes.subarray(2 + idLen);
    if (isOfEvent) {
      this.#controlFramed?.take(requestId, payload, (flags & FRAME_LAST) !== 0);
      return;
    }

    const entry = this.#pending.get(requestId);
    const candidate = entry ?? this.#deliveryCancelled?.get(requestId);
    if (channel && candidate?.channel === channel) {
      if (candidate.deliveryObservation) {
        observeDelivery(() => candidate.deliveryObservation.bytes(payload.length, bytes.length, flags === FRAME_LAST));
      }
      if (!entry && flags === FRAME_LAST) this.#deliveryCancelled?.delete(requestId);
    }
    if (!entry || entry.isPing) return;

    if (payload.length > 0) {
      // First body byte: everything before it is the proxy producing/reading
      // the response, everything after is transfer. Without the split a slow
      // response cannot be attributed to either side.
      if (entry.firstByteAt === undefined) {
        entry.firstByteAt = performance.now();
      }
      entry.chunks.push(payload);
      if (entry.demand) entry.demand.bytes += payload.length;
    }
    if (flags === FRAME_LAST) {
      this.#pending.delete(requestId);
      const finishedAt = performance.now();
      const totalBytes = entry.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const waitMs = typeof entry.startedAt === "number"
        ? (entry.firstByteAt ?? finishedAt) - entry.startedAt
        : null;
      const transferMs = typeof entry.startedAt === "number"
        ? finishedAt - (entry.firstByteAt ?? finishedAt)
        : null;
      this.#logDataChannelLoad(entry, requestId, totalBytes, waitMs, transferMs);
      entry.resolve(this.#buildResponse(entry.status, entry.headers, entry.chunks, { waitMs, transferMs }));
    }
  }

  #logDataChannelLoad(entry, requestId, totalBytes, waitMs, transferMs) {
    if (waitMs === null || transferMs === null) return;
    const path = entry.path ?? "";
    if (HELD_ANSWER_PATH.test(path) || STATS_PATH.test(path) || MEDIA_TRANSFER_PATH.test(path)) {
      console.debug(`[dc-load] ${entry.path} requestId=${requestId} bytes=${totalBytes} ` +
        `waitMs=${waitMs.toFixed(0)} transferMs=${transferMs.toFixed(0)}`);
    } else if (totalBytes > 65536) {
      const mbps = transferMs > 0 ? (totalBytes * 8) / (transferMs * 1000) : 0;
      console.debug(`[dc-load] ${entry.path ?? "?"} requestId=${requestId} bytes=${totalBytes} ` +
        `waitMs=${waitMs.toFixed(0)} transferMs=${transferMs.toFixed(0)} ` +
        `chunks=${entry.chunks.length} rate=${mbps.toFixed(1)}Mbps`);
    }
  }

  /**
   * Assemble body byte chunks into a minimal Response-like object.
   *
   * Carries the two halves of the round trip. They must not be added together
   * and called a network measurement: `waitMs` is the proxy producing the
   * response — an encoder that has not reached this segment yet — and only
   * `transferMs` says anything about the link. Measured 2026-08-14: a segment
   * took 22 161 ms of which 21 951 ms was the proxy holding the file, and the
   * viewer's link was reported at 0.11 Mbit/s having just moved 8 MB at 38.
   *
   * @param {number} status
   * @param {object} headers
   * @param {Uint8Array[]} chunks
   * @param {{ waitMs: number | null, transferMs: number | null }} [timing]
   */
  #buildResponse(status, headers, chunks, timing) {
    const assemble = () => {
      const total = chunks.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const p of chunks) { out.set(p, offset); offset += p.length; }
      return out;
    };

    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      waitMs: timing?.waitMs ?? null,
      transferMs: timing?.transferMs ?? null,
      arrayBuffer: async () => assemble().buffer,
      text: async () => new TextDecoder().decode(assemble()),
      json: async () => JSON.parse(new TextDecoder().decode(assemble()))
    };
  }

  /**
   * Send a request over the data channel and return a `Response`-like object.
   *
   * @param {string} path - Absolute path on the proxy, e.g. `"/api/sources"`.
   * @param {{ method?: string, headers?: object, body?: string | null, signal?: AbortSignal }} [options]
   *   Requests wait for a response, cancellation or connection loss. A healthy
   *   connection may legitimately wait while its proxy prepares media.
   * @returns {Promise<DataChannelResponse>}
   */
  async fetch(path, options = {}) {
    const url = new URL(path, "http://proxy");
    const signal = options.signal instanceof AbortSignal ? options.signal : null;
    const method = (options.method ?? "GET").toUpperCase();
    // Route large request bodies by their encoded size, not character count.
    const payload = new TextEncoder().encode(options.body ?? "");
    const largeBody = payload.length > REQUEST_CHUNK_THRESHOLD_BYTES;
    const isMedia = isBulkPath(url.pathname, method) || largeBody;
    // The page's request ledger (`request-demand.js`) reads these two facts.
    const demand = options.demand ?? null;
    if (demand) demand.link = isMedia ? "media" : "control";
    if (!this.isOpen) {
      return Promise.reject(new Error("Data channel is not open."));
    }
    if (!isMedia && this.#controlLink) {
      await this.#waitForControl(signal).catch(error => { throw this.#lostFired && !signal?.aborted ? WebRtcProxy.#lostError() : error; });
    }
    if (!this.isOpen) throw new Error("Data channel is not open.");
    const channel = isMedia ? this.#channel : this.#controlChannelFor();

    // Keep settlement available if channel.send() throws.
    let pendingResolve;
    let pendingReject;
    const responsePromise = new Promise((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
    });

    // Remove the abort listener whichever event settles the request.
    let onAbort = null;
    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
    };

    // An already-aborted signal: reject without ever touching the channel.
    if (signal && signal.aborted) {
      const err = new Error("Data channel request aborted.");
      err.name = "AbortError";
      pendingReject(err);
      return responsePromise;
    }

    const { id: requestId, text: request } = write("http.request", SOURCE, {
      method,
      path: url.pathname,
      query: url.search.slice(1),
      headers: { ...(options.headers ?? {}) },
      bodyBytes: payload.length
    });
    // Observation-only relation to the actual CloudEvents request which the proxy uses to answer or cancel.
    options.actualTraceWire?.(requestId);
    this.#pending.set(requestId, {
      resolve: (result) => { cleanup(); pendingResolve(result); },
      reject: (err) => { cleanup(); pendingReject(err); },
      chunks: [],
      status: 200,
      headers: {},
      // For the [dc-load] timing line: when the request left, and what it was
      // for. `firstByteAt` is filled when the first body byte arrives.
      startedAt: performance.now(),
      path,
      firstByteAt: undefined,
      channel,
      demand,
      deliveryObservation: options.deliveryObservation
    });
    // Somebody is waiting now: a silence from here on means something.
    this.#armDeliveryCheck();

    if (signal) {
      onAbort = () => {
        this.#pending.delete(requestId);
        this.#retireDelivery(requestId, options.deliveryObservation, channel);
        cleanup();
        try {
          channel.send(write("http.cancel", SOURCE, {}, { causationid: requestId }).text);
        } catch {
          // silent-ok: a closed connection already ends its outstanding proxy requests.
        }
        const err = new Error("Data channel request aborted.");
        err.name = "AbortError";
        pendingReject(err);
      };
      signal.addEventListener("abort", onAbort);
    }

    const opening = options.actualTraceOpening;
    try {
      channel.send(request);
      if (options.deliveryObservation) observeDelivery(() => {
        const lane = this.#deliveryLane(channel);
        options.deliveryObservation.dispatch(lane && { ...lane, wire: requestId },
          new TextEncoder().encode(request).byteLength, payload.length > 0);
      });
      if (opening) observeDelivery(() => opening.dispatch("transport"));
      if (payload.length > 0 && payload.length <= REQUEST_CHUNK_BYTES) {
        const body = WebRtcProxy.#buildBodyFrame(true, requestId, payload);
        channel.send(body);
        if (options.deliveryObservation) observeDelivery(() => options.deliveryObservation.upload(body.byteLength, true));
        if (opening?.bodyAccepted) observeDelivery(() => opening.bodyAccepted(payload.length, payload.length));
      }
    } catch (err) {
      // channel.send() can throw if the channel transitions to closing/closed
      // between the isOpen check and the send.  Remove the pending entry, cancel
      // its listener, and convert to a rejected promise so callers always receive a
      // Promise, never a synchronous exception.
      this.#pending.delete(requestId);
      cleanup();
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }

    // A longer body: stream its frames with backpressure. Errors reject through
    // the pending entry (the response arrives normally).
    if (payload.length > REQUEST_CHUNK_BYTES) {
      const frames = Math.ceil(payload.length / REQUEST_CHUNK_BYTES);
      console.debug(`[dc] request chunked ${method} ${url.pathname} body=${payload.length}B frames=${frames}`);
      void this.#sendBody(channel, requestId, payload, opening?.bodyAccepted, options.deliveryObservation);
    }

    return responsePromise;
  }

  /**
   * Which channel a request goes down.
   *
   * Media paths use the original association. Other requests use independent
   * control when supported; fetch waits for it to reconnect rather than sending
   * control back through a media queue.
   *
   * @returns {RTCDataChannel}
   */
  #controlChannelFor() {
    if (this.#controlLink) return this.#controlChannel;
    if (this.#controlChannel?.readyState !== "open") {
      return this.#channel;
    }
    return this.#controlChannel;
  }

  /**
   * Stream a request body of more than one frame to the proxy behind its
   * `http.request` (see fetch()). Applies backpressure via the channel's
   * buffered amount. Stops as soon as the request has ended: by an abort, by
   * the proxy or with the connection. Send failures reject through the pending
   * entry.
   *
   * @param {RTCDataChannel} channel - The one the request was sent on.
   * @param {string} requestId
   * @param {Uint8Array} payload
   * @param {(done: number, total: number) => void} [bodyAccepted]
   * @returns {Promise<void>}
   */
  async #sendBody(channel, requestId, payload, bodyAccepted, delivery) {
    try {
      for (let offset = 0; offset < payload.length; offset += REQUEST_CHUNK_BYTES) {
        await this.#waitForRequestBufferDrain(channel, delivery);
        if (!this.#pending.has(requestId)) return;
        const end = offset + REQUEST_CHUNK_BYTES;
        const final = end >= payload.length;
        const body = WebRtcProxy.#buildBodyFrame(final, requestId, payload.subarray(offset, end));
        channel.send(body);
        if (delivery) observeDelivery(() => delivery.upload(body.byteLength, final));
        if (bodyAccepted) observeDelivery(() => bodyAccepted(Math.min(end, payload.length), payload.length));
      }
    } catch (err) {
      // Send failed mid-body (channel closing, etc.). Reject the pending entry
      // if it is still around (a channel-close may already have cleared it).
      const entry = this.#pending.get(requestId);
      if (entry) {
        this.#pending.delete(requestId);
        entry.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  /**
   * Resolve once the channel's outgoing buffer drains below the low-water
   * mark, so the body loop does not balloon the SCTP send buffer.
   * Resolves immediately when already below the high-water mark; a timeout
   * fallback guards against a missed `bufferedamountlow` event.
   *
   * @param {RTCDataChannel} channel
   * @returns {Promise<void>}
   */
  #waitForRequestBufferDrain(channel, delivery) {
    return new Promise((resolve) => {
      if (channel.bufferedAmount <= REQUEST_BUFFERED_HIGH_BYTES) {
        resolve();
        return;
      }
      if (delivery) observeDelivery(() => delivery.edge("block", { reason: "library-backpressure", direction: "up" }, "backpressure", "Drain"));
      let settled = false;
      const done = event => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        channel.removeEventListener("bufferedamountlow", done);
        if (event && channel.bufferedAmount <= REQUEST_BUFFERED_HIGH_BYTES) {
          if (delivery) observeDelivery(() => delivery.edge("release", { reason: "low-water", direction: "up" }, "low-water", "Drain"));
        } else {
          if (delivery) observeDelivery(() => delivery.edge("release", { reason: "generic-notification", direction: "up" }, "backpressure", "Drain"));
        }
        resolve();
      };
      const timer = setTimeout(done, REQUEST_BUFFER_DRAIN_TIMEOUT_MS);
      channel.addEventListener("bufferedamountlow", done);
    });
  }

  /**
   * Build a request-body frame: `[flags(1)][idLen(1)][requestId(ASCII)][payload]`,
   * the layout of the response frames; flags bit 0 = last frame.
   *
   * @param {boolean} last
   * @param {string} requestId
   * @param {Uint8Array} chunk
   * @returns {ArrayBuffer}
   */
  static #buildBodyFrame(last, requestId, chunk) {
    const idBytes = new TextEncoder().encode(requestId);
    const frame = new Uint8Array(2 + idBytes.length + chunk.length);
    frame[0] = last ? 1 : 0;
    frame[1] = idBytes.length;
    frame.set(idBytes, 2);
    frame.set(chunk, 2 + idBytes.length);
    return frame.buffer;
  }

  /**
   * Measure the round-trip time to the proxy over the data channel.
   *
   * @returns {Promise<number>} RTT in milliseconds.
   */
  async ping() {
    const opening = this.#observeOpening("A2.3");
    const endTrace = waitTrace.open("A2.3.ping", {}, this.#traceContext);
    if (!this.isOpen) {
      const error = new Error("Data channel is not open.");
      endTrace({ outcome: "error", error: error.message });
      opening?.end("failed", "liveness-failed");
      throw error;
    }
    try {
      if (this.#controlLink) await this.#waitForControl();
      if (!this.isOpen) throw new Error("Data channel is not open.");
      const channel = this.#controlChannelFor();

    const { id, text } = write("link.ping", SOURCE, {});
    const sentAt = performance.now();

    const rttPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("Ping timed out."));
      }, PING_TIMEOUT_MS);

      this.#pending.set(id, {
        isPing: true,
        resolve: () => {
          clearTimeout(timer);
          const roundTripMs = Math.round(performance.now() - sentAt);
          this.#lastRoundTripMs = roundTripMs;
          resolve(roundTripMs);
        },
        reject: (err) => { clearTimeout(timer); reject(err); },
        chunks: [],
        status: 0,
        headers: {},
        channel
      });
    });

      try {
        channel.send(text);
      } catch (error) {
        const entry = this.#pending.get(id);
        this.#pending.delete(id);
        entry?.reject(error);
      }
      const rtt = await rttPromise;
      opening?.end("success");
      endTrace({ outcome: "echo", rttMs: rtt });
      return rtt;
    } catch (error) {
      endTrace({ outcome: error?.name === "AbortError" ? "cancelled" : "error",
        error: String(error?.message ?? error) });
      opening?.end("failed", "liveness-failed");
      throw error;
    }
  }

  /**
   * Tell the proxy that the server does not list it (torrent-tv/meta#541).
   *
   * One `link.tunnel-unseen` on the control channel if it is open, nothing
   * awaited: the proxy verifies by itself. It makes no pending request and arms
   * no timer.
   *
   * @returns {void}
   */
  reportTunnelUnseen() {
    const channel = this.#controlChannelFor();
    if (channel?.readyState !== "open") return;
    try {
      channel.send(write("link.tunnel-unseen", SOURCE, {}).text);
    } catch (error) {
      console.debug(`[dc] could not tell the proxy it is unseen: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Tell the proxy of one measured transfer, once. Without an open control
   * channel it is neither sent nor kept: the next transfer says more of the link.
   *
   * @param {{ clockEpoch: number, startedAt: number, completedAt: number, mbps: number, medianMbps: number }} sample
   * @returns {void}
   */
  sendLinkSample(sample) {
    const channel = this.#controlChannelFor();
    if (channel?.readyState !== "open") return;
    try {
      channel.send(write("link.sample", SOURCE, sample).text);
    } catch (error) {
      console.debug(`[dc] could not send a link sample: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Extract the host address from a raw ICE candidate string.
   * Handles both "candidate:..." and "a=candidate:..." prefixes.
   * Format: <prefix> <component> <transport> <priority> <address> <port> typ <type>
   *
   * @param {string} candidate
   * @returns {string | null}
   */
  static #extractCandidateIp(candidate) {
    const parts = candidate.split(" ");
    return parts.length >= 6 ? parts[4] : null;
  }

  /**
   * Return true for private IPv4 addresses (RFC 1918). Used to classify a
   * candidate's scope in the diagnostic log.
   *
   * @param {string} ip
   * @returns {boolean}
   */
  static #isPrivateIpv4(ip) {
    return /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
  }

  /**
   * Return true for any LOCAL (non-internet-routable) address: private IPv4,
   * IPv4 link-local, IPv6 ULA (fc00::/7), IPv6 link-local (fe80::/10), and
   * loopback. Chromium's local-network permission applies to these; global
   * IPv4/IPv6 addresses pass without it.
   *
   * @param {string} ip
   * @returns {boolean}
   */
  static #isLocalAddress(ip) {
    if (ip.includes(":")) {
      return /^(f[cd]|fe[89ab])/i.test(ip) || ip === "::1";
    }
    return WebRtcProxy.#isPrivateIpv4(ip) || ip.startsWith("169.254.") || ip.startsWith("127.");
  }

  /**
   * Compact, privacy-safe summary of an ICE candidate for diagnostics:
   * `type/protocol/scope` (no raw IP). Scope = v4-private | v4-public | v6.
   *
   * @param {string | undefined | null} candidateStr
   * @returns {string}
   */
  static #describeCandidate(candidateStr) {
    if (typeof candidateStr !== "string" || candidateStr.length === 0) {
      return "(end-of-candidates)";
    }
    const typ = candidateStr.match(/ typ (\w+)/)?.[1] ?? "?";
    const parts = candidateStr.split(" ");
    const proto = parts.length >= 3 ? parts[2] : "?";
    const ip = WebRtcProxy.#extractCandidateIp(candidateStr);
    let scope = "?";
    if (ip) {
      scope = ip.includes(":") ? "v6" : WebRtcProxy.#isPrivateIpv4(ip) ? "v4-private" : "v4-public";
    }
    return `${typ}/${proto}/${scope}`;
  }

  /**
   * Log the nominated/succeeded ICE candidate pair (types + protocols) once the
   * connection settles, so the winning path (or the absence of one) is visible
   * in the field logs. Diagnostics only.
   *
   * @returns {Promise<void>}
   */
  async #logSelectedPair() {
    if (!this.#pc) {
      return;
    }
    try {
      const stats = await this.#pc.getStats();
      const byId = new Map();
      stats.forEach((r) => byId.set(r.id, r));
      let logged = false;
      stats.forEach((r) => {
        if (r.type === "candidate-pair" && (r.nominated || r.state === "succeeded")) {
          const l = byId.get(r.localCandidateId);
          const rem = byId.get(r.remoteCandidateId);
          console.debug(
            `[ice] pair state=${r.state} nominated=${r.nominated} ` +
              `local=${l?.candidateType ?? "?"}/${l?.protocol ?? "?"} ` +
              `remote=${rem?.candidateType ?? "?"}/${rem?.protocol ?? "?"}`
          );
          logged = true;
        }
      });
      if (!logged) {
        console.debug("[ice] no nominated/succeeded candidate pair");
      }
    } catch (e) {
      console.debug(`[ice] getStats failed: ${e instanceof Error ? e.name : e}`);
    }
  }

  /**
   * Write the transport's own counters to the log, for as long as the
   * connection lives.
   *
   * This side had none. The proxy could say how much it handed to its
   * transport; nothing said how much arrived here, and without both numbers a
   * loss cannot be placed. Field 2026-08-06: the proxy reported a 9.26 MB
   * segment fully sent at 274 Mbit/s with an empty send queue, the browser
   * never saw it, and everything sent afterwards vanished the same way while
   * requests in the other direction kept working. Whether those bytes reached
   * this machine at all decides between three quite different faults — lost on
   * the path, never actually transmitted, or received but not delivered by
   * SCTP — and only this counter can tell them apart.
   *
   * @returns {void}
   */
  #startTransportSampling() {
    this.#stopTransportSampling();
    this.#startProbeEcho();
    let previous = null;
    this.#stopSamplerInterval = connectionInterval(() => {
      if (!this.#pc) {
        return;
      }
      const controlPc = this.#controlLink?.peer;
      if (controlPc) void controlPc.getStats().then(stats => {
        if (this.#controlLink?.peer !== controlPc) return;
        let transport = null;
        const channels = {};
        stats.forEach(report => {
          if (report.type === "transport") transport = report;
          if (report.type === "data-channel" && report.label) channels[report.label] = {
            messages: report.messagesReceived ?? null, bytes: report.bytesReceived ?? null
          };
        });
        this.#controlCounters = channels;
        this.#controlTransportIn = transport?.bytesReceived ?? null;
        console.debug(`[dc-control-transport] session=${this.#controlLink.signalSessionId} connectionId=${this.#controlLink.connectionId} ` +
          `received=${this.#controlTransportIn ?? "?"} sent=${transport?.bytesSent ?? "?"} ` +
          `state=${controlPc.connectionState} channels=${JSON.stringify(channels)} at=${new Date().toISOString()}`);
      }).catch(() => {});
      void this.#pc.getStats().then((stats) => {
        let transport = null;
        let pair = null;
        let channel = null;
        /** @type {Record<string, { messages: number | null, bytes: number | null }>} */
        const channels = {};
        stats.forEach((report) => {
          if (report.type === "transport") {
            transport = report;
          } else if (report.type === "candidate-pair" && (report.nominated || report.state === "succeeded")) {
            pair = report;
          } else if (report.type === "data-channel") {
            // Every channel, not just the media one. Two of the three are
            // ordered and one is not, and the whole point of the comparison is
            // lost if only one is counted. One the browser does not name is left
            // out: `link.report` has no place for it.
            if (report.label) channels[report.label] = {
              messages: report.messagesReceived ?? null,
              bytes: report.bytesReceived ?? null
            };
            if (report.label === "proxy") {
              channel = report;
            }
          }
        });
        const received = transport?.bytesReceived ?? pair?.bytesReceived ?? null;
        const sent = transport?.bytesSent ?? pair?.bytesSent ?? null;
        const delta = previous !== null && received !== null ? received - previous : null;
        previous = received;
        this.#lastTransportIn = received;
        this.#lastChannelCounters = channels;
        const perChannel = Object.entries(channels)
          .map(([name, counters]) => `${name}=${counters.messages ?? "?"}msg/${counters.bytes ?? "?"}B`)
          .join(" ");
        console.debug(
          `[dc-transport] received=${received ?? "?"}${delta === null ? "" : ` (+${delta})`} ` +
            `sent=${sent ?? "?"} chMsgs=${channel?.messagesReceived ?? "?"} ` +
            `chBytes=${channel?.bytesReceived ?? "?"} state=${this.#pc.connectionState} ` +
            `ice=${this.#pc.iceConnectionState} rtt=${
              pair?.currentRoundTripTime === undefined
                ? "?"
                : Math.round(pair.currentRoundTripTime * 1000)
            }ms pair=${pair?.state ?? "?"} ` +
            // Everything below is the receiving end's own account of itself:
            // the two candidate causes of a freeze differ here and nowhere else.
            `visibility=${typeof document === "undefined" ? "?" : document.visibilityState} ` +
            `loopLag=${Math.round(this.#loopLagMs)}ms handlerMax=${Math.round(this.#handlerMaxMs * 10) / 10}ms ` +
            `pending=${this.#pending.size} probes=[${[...this.#probeSeen.entries()].map(([name, seq]) => `${name}:${seq}`).join(" ")}] ` +
            `${perChannel} at=${new Date().toISOString()}`
        );
      }).catch(() => {});
    }, TRANSPORT_SAMPLE_MS);
  }

  /**
   * Report to the proxy what has arrived here, twice a second.
   *
   * Two things travel: the highest probe number seen on each channel, which is
   * what the proxy turns into a per-channel gap, and what this side can see of
   * its own receiving — whether the tab is hidden, how late the event loop is
   * running, how long the channel's own message handler took, and the counters
   * the transport keeps. The last group is what separates "the sender stopped"
   * from "this page stopped draining and the window closed", which is the
   * question the field episodes could not answer because only the sender was
   * ever read.
   *
   * @returns {void}
   */
  #startProbeEcho() {
    this.#stopProbeEcho();
    this.#stopLoopLagInterval = connectionInterval(() => {
      const expectedAt = this.#loopLagExpectedAt;
      const now = performance.now();
      if (typeof expectedAt === "number") {
        const lag = now - expectedAt;
        this.#loopLagMs = lag > 0 ? lag : 0;
      }
      this.#loopLagExpectedAt = now + LOOP_LAG_PROBE_MS;
    }, LOOP_LAG_PROBE_MS);

    this.#stopProbeEchoInterval = connectionInterval(() => {
      const mediaChannel =
        this.#channel?.readyState === "open"
          ? this.#channel
          : !this.#controlLink && this.#controlChannel?.readyState === "open"
            ? this.#controlChannel
            : null;
      const handlerMaxMs = Math.round(this.#handlerMaxMs * 10) / 10;
      this.#handlerMaxMs = 0;
      const reports = this.#controlLink
        ? [[mediaChannel, false], [this.#controlChannel, true]]
        : [[mediaChannel, false]];
      for (const [channel, control] of reports) {
        if (channel?.readyState !== "open") continue;
        const belongs = ([label]) => !this.#controlLink || (label === "proxy-control") === control;
        try {
          channel.send(
            write("link.report", SOURCE, {
              seen: Object.fromEntries([...this.#probeSeen].filter(belongs)),
              // Both timestamps use this machine's clock; the proxy estimates
              // the offset rather than assuming the clocks agree.
              seenAt: Object.fromEntries([...this.#probeSeenAt].filter(belongs)),
              sentAt: Date.now(),
              report: {
                visibility: typeof document === "undefined" ? "?" : document.visibilityState,
                loopLagMs: Math.round(this.#loopLagMs),
                handlerMaxMs,
                transportBytesReceived: control ? this.#controlTransportIn : this.#lastTransportIn,
                channels: control ? this.#controlCounters : this.#lastChannelCounters,
                pending: this.#controlLink ? this.#pendingOn(channel) : this.#pending.size
              }
            }).text
          );
        } catch {
          // silent-ok: a closed channel stops reporting; the proxy observes that silence.
        }
      }
    }, PROBE_ECHO_MS);
  }

  /** @returns {void} */
  #stopProbeEcho() {
    if (this.#stopProbeEchoInterval !== null) {
      this.#stopProbeEchoInterval();
      this.#stopProbeEchoInterval = null;
    }
    if (this.#stopLoopLagInterval !== null) {
      this.#stopLoopLagInterval();
      this.#stopLoopLagInterval = null;
    }
  }

  /** @returns {void} */
  #stopTransportSampling() {
    this.#stopProbeEcho();
    if (this.#stopSamplerInterval !== null) {
      this.#stopSamplerInterval();
      this.#stopSamplerInterval = null;
    }
  }

  /**
   * Close the data channel, peer connection, and signalling WebSocket.
   */
  close() {
    this.#openingReconnect?.owner.retire();
    this.#openingReconnect = undefined;
    // Deliberate close — must not be reported as a lost connection.
    this.#closedByUser = true;
    this.#connectSettler?.(new DOMException("Proxy connection was cancelled.", "AbortError"));
    for (const entry of this.#pending.values()) {
      entry.reject(new DOMException("Proxy connection closed.", "AbortError"));
    }
    this.#pending.clear();
    this.#teardown();
  }

  /**
   * Close every channel, peer and socket of this connection and stop what runs
   * for it. The part of close() after it rejects the pending requests; a
   * reported loss closes the connection the same way.
   */
  #teardown() {
    if (this.#openingPeer) this.#opening?.retirePeer(this.#openingResource, this.#openingPeer);
    if (this.#deliveryCheck !== null) {
      clearTimeout(this.#deliveryCheck);
      this.#deliveryCheck = null;
    }
    this.#dropControlHold();
    this.#signalling?.close();
    this.#controlLink?.close();
    this.#controlChannel?.close();
    this.#controlChannel = null;
    this.#fastChannel?.close();
    this.#fastChannel = null;
    this.#stopTransportSampling();
    this.#channel?.close();
    this.#pc?.close();
    this.#signalling = null;
    this.#channel = null;
    this.#pc = null;
    this.#drops?.close();
    this.#drops = null;
    const given = this.#givenViewingConnection;
    this.#givenViewingConnection = null;
    if (given) this.#viewing.disconnected(given, { whole: true });
  }
}
