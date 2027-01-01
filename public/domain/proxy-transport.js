/**
 * @file Transport abstraction for proxy API calls.
 *
 * Decouples `TorrentSession` (and `waitForHlsPlaylist`) from the underlying
 * network layer so the same session logic works whether the proxy is reached
 * via a direct HTTP connection or a WebRTC data channel.
 *
 * Both transports expose a `fetch(path, options)` method that mirrors the
 * browser Fetch API, but accepts a **path relative to the proxy root** rather
 * than a full URL.
 *
 * ## Creating transports
 *
 * ```js
 * // Direct HTTP (proxy reachable on the local network):
 * const t = ProxyTransport.fromHttp("http://192.168.1.5:9090");
 *
 * // WebRTC data channel (proxy behind NAT):
 * const t = ProxyTransport.fromWebRtc(webRtcProxy);
 * ```
 *
 * ## Fake base URL for WebRTC
 *
 * WebRTC transports use `http://webrtc-proxy/` as their `baseUrl`.
 * This value is purely nominal — it is never fetched directly.
 * `url(path)` still works and produces a string that the HLS custom loader
 * parses to extract the path, then routes through the data channel.
 * Use `transport.isHttp` to distinguish the two kinds.
 */

import { deliveryObservationForResponse, observeDelivery, observeDeliveryRequest, rememberDeliveryResponse } from "./delivery-trace.js";
import { requestDemand } from "./request-demand.js";
import { waitTrace } from "./wait-trace.js";
import { ACTUAL_TRACE_HEADER, OPENING_GENERATION_HEADER, readActualContext, readCaptureCheckpointRequest, readOpeningGeneration } from "@torrent-tv/contract/envelope.js";
import { captureTokenValid, exactCaptureReceipt, parseCaptureReceiptJson } from "./capture-checkpoint-control.js";
/** @import { WebRtcProxy } from './webrtc-proxy.js' */

/**
 * A function that performs a fetch-like operation against the proxy.
 *
 * @callback ProxyFetchFn
 * @param {string}  path    - Absolute path on the proxy, e.g. `"/api/sources"`.
 * @param {object}  [options] - Fetch options forwarded to the underlying transport.
 * @returns {Promise<Response>}
 */

/**
 * Construction parameters for a {@link ProxyTransport}.
 *
 * @typedef {Object} ProxyTransportInit
 * @property {ProxyFetchFn} fetchFn - Transport-specific fetch implementation.
 * @property {string}       baseUrl - Base URL used by `url()` for path expansion.
 */

function noteLedgerDisposition(operation, outcome) {
  const reason = { cancelled: "aborted", failed: "failed", replaced: "transport-lost" }[outcome];
  operation.edge(outcome === "completed" ? "end" : "discard", {
    outcome: { completed: "success", replaced: "superseded" }[outcome] ?? outcome,
    ...(reason ? { reason } : {})
  });
}

function reissuedDeliveryContext(actual, deliveryRequest) {
  const original = deliveryRequest?.reissuedFrom?.scope;
  const current = deliveryRequest?.captured?.scope;
  const previous = actual?.context;
  if (!original || !current || !previous || !["page", "action", "revision", "consumer", "seekId"]
      .every(key => original[key] === previous[key]) || current.page !== original.page || current.consumer !== original.consumer ||
      current.seekId === original.seekId || readOpeningGeneration(JSON.stringify(current.generation)) === null) return null;
  const { page, action, revision, consumer, seekId } = current;
  return readActualContext({ page, action, revision, consumer, seekId, request: previous.request });
}

export class ProxyTransport {
  /** @type {ProxyFetchFn} */
  #fetchFn;
  /** @type {string} */
  #baseUrl;
  /**
   * The backing WebRtcProxy for WebRTC transports (null for HTTP). Held so it
   * can be hot-swapped on reconnect without recreating the transport object —
   * everything downstream (torrent-session, the HLS loader) keeps its
   * reference and transparently uses the new connection.
   * @type {WebRtcProxy | null}
   */
  #webRtcProxy = null;
  #captureConnectionGeneration = 0;

  /**
   * @param {ProxyTransportInit} params
   */
  constructor({ fetchFn, baseUrl }) {
    this.#fetchFn = fetchFn;
    this.#baseUrl = baseUrl;
  }

  /**
   * Swap the backing WebRTC proxy in place (seamless reconnect). Subsequent
   * `fetch()` calls — API requests and HLS manifest/segment loads — route
   * through `newProxy`. Only valid for WebRTC transports.
   *
   * @param {WebRtcProxy} newProxy - A freshly connected `WebRtcProxy`.
   * @returns {void}
   */
  replaceWebRtcProxy(newProxy) {
    if (this.#webRtcProxy === null) {
      throw new Error("replaceWebRtcProxy is only valid for WebRTC transports.");
    }
    this.#webRtcProxy = newProxy;
    this.#captureConnectionGeneration++;
  }

  /**
   * Whether a request can be sent now. An HTTP transport has no connection to
   * lose; a WebRTC one is as open as the connection it holds at this moment,
   * which a reconnect replaces.
   *
   * @returns {boolean}
   */
  get isOpen() {
    return this.#webRtcProxy === null || this.#webRtcProxy.isOpen;
  }

  /**
   * The connection requests go over now: the `WebRtcProxy` a WebRTC transport holds at this moment, which a reconnect
   * replaces, and the base URL for an HTTP transport, which has no connection to replace. Every WebRTC transport has the
   * same `baseUrl`, so a fact the proxy process holds in memory (a registered source) is told apart by this value, not by
   * the base URL.
   *
   * @returns {WebRtcProxy | string}
   */
  get connection() {
    return this.#webRtcProxy ?? this.#baseUrl;
  }

  get captureConnectionGeneration() { return this.#captureConnectionGeneration; }

  async captureCheckpoint(input, token, { signal } = {}) {
    const request = readCaptureCheckpointRequest(input);
    if (!request || !captureTokenValid(token) || !waitTrace.enabled || !this.isOpen || signal?.aborted) return;
    const connection = this.connection;
    const generation = this.#captureConnectionGeneration;
    const current = () => !signal?.aborted && waitTrace.enabled && this.isOpen &&
      this.connection === connection && this.#captureConnectionGeneration === generation;
    let reader, response;
    try {
      response = await this.#fetchFn("/api/trace-checkpoint", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, request }),
        redirect: "error", signal, ...(this.#webRtcProxy ? { maxResponseBytes: 2048 } : {})
      });
      if (!current() || response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) return;
      const decoder = new TextDecoder("utf-8", { fatal: true });
      // WebRtcProxy has no ReadableStream; its native receiver already
      // enforces the per-request byte cap before admitting each frame.
      if (this.#webRtcProxy && !response.body && typeof response.arrayBuffer === "function") {
        const bytes = await response.arrayBuffer();
        if (!current() || bytes.byteLength > 2048) return;
        return exactCaptureReceipt(request, parseCaptureReceiptJson(decoder.decode(bytes)));
      }
      reader = response.body?.getReader();
      if (!reader) return;
      let text = "", bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (!current()) return;
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 2048) return;
        text += decoder.decode(value, { stream: true });
      }
      return exactCaptureReceipt(request, parseCaptureReceiptJson(text + decoder.decode()));
    } catch {
      // silent-ok: never log a diagnostic credential or the raw reply.
      return undefined;
    } finally {
      if (reader) void reader.cancel().catch(() => undefined);
      else if (response?.body) void response.body.cancel().catch(() => undefined);
    }
  }

  /**
   * Fetch a path on the proxy.
   *
   * @param {string} path    - Absolute path on the proxy, e.g. `"/api/sources"`.
   * @param {object} [options] - Fetch options (method, headers, body, signal, …).
   * @returns {Promise<Response>}
   */
  fetch(path, options = {}) {
    const { waitProcess = null, actualTraceScope = undefined, openingDemand = undefined, onOpeningDispatch, deliveryRequest, ...fetchOptions } = options;
    const method = options.method ?? "GET";
    // The log sender's request is in the ledger (it takes the control link) but writes no
    // line: the client logger copies the line into this request, which would log itself.
    const logLine = waitTrace.enabled && !path.startsWith("/api/client-logs");
    const handle = requestDemand.open({ method, path, now: performance.now() });
    const { id, attempt, demand } = handle;
    if (logLine) console.debug(`[torrent-tv][demand] opened ${id}`);
    const { signal } = fetchOptions;
    let isClosed = false;
    const ledgerTrace = this.#webRtcProxy && logLine && waitTrace.delivery ? {} : null;
    const close = (outcome) => {
      if (isClosed) return;
      isClosed = true;
      signal?.removeEventListener("abort", cancel);
      if (requestDemand.close(handle, outcome, performance.now()) && ledgerTrace) {
        ledgerTrace.outcome = outcome;
        if (ledgerTrace.operation) observeDelivery(() => noteLedgerDisposition(ledgerTrace.operation, outcome));
      }
      if (logLine) console.debug(`[torrent-tv][demand] closed ${id} ${outcome}`);
    };
    // The request is closed in the step that cancels it: its rejection is heard later, after the report of a new seek.
    const cancel = () => { close("cancelled"); };
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    let request;
    try {
      request = this.#fetchWithTrace(path, { ...fetchOptions, demand }, options, waitProcess, actualTraceScope, openingDemand, onOpeningDispatch, deliveryRequest, attempt, ledgerTrace);
    } catch (error) {
      close("failed");
      throw error;
    }
    return request.then(response => {
      close("completed"); // an HTTP error status is still a completed transfer
      return response;
    }, error => {
      close(error?.name === "AbortError" ? "cancelled" : error?.name === "TransportReplacedError" ? "replaced" : "failed");
      throw error;
    });
  }

  #fetchWithTrace(path, fetchOptions, options, waitProcess, actualTraceScope, openingDemand, onOpeningDispatch, deliveryRequest, attempt, ledgerTrace) {
    if (!waitTrace.enabled || path.startsWith("/api/client-logs")) return this.#fetchFn(path, fetchOptions);
    const recorder = waitTrace.delivery;
    // An explicitly unobserved demand (null) cannot borrow the current action.
    const captured = deliveryRequest?.captured === undefined ? recorder?.capture() : deliveryRequest.captured;
    const trace = waitTrace.request(path, options.method ?? "GET", waitProcess,
      actualTraceScope === undefined && captured && !waitTrace.actual.capture() ? captured.scope : actualTraceScope, openingDemand);
    const progress = /\/api\/session-progress(?:[/?]|$)|\/api\/transcode-sessions\/[^/]+\/progress(?:[/?]|$)/.test(path);
    const describe = deliveryRequest?.describe ?? (progress
      ? { row: "B2", kind: "progress-poll", traffic: "progress" }
      : { row: "Drain", kind: "request-dispatch", traffic: "control" });
    // The original legacy job keeps its own action and dependency. Only an
    // actual adopted replacement gate can independently scope this physical
    // request's wire witness; a mismatched or absent original locator cannot.
    const physical = observeDelivery(() => reissuedDeliveryContext(trace.actual, deliveryRequest));
    const observation = recorder && observeDelivery(() => observeDeliveryRequest(
      recorder, physical ? { context: physical } : trace.actual, captured, { ...describe, attempt }, deliveryRequest?.dispatch));
    if (observation && ledgerTrace) observeDelivery(() => {
      const op = recorder.op("Demand", "demand-release", captured, { request: observation.request, attempt });
      if (!op) return;
      ledgerTrace.operation = op;
      op.edge("release");
      if (ledgerTrace.outcome) noteLedgerDisposition(op, ledgerTrace.outcome);
    });
    if (deliveryRequest) observeDelivery(() => deliveryRequest.observe(observation));
    const opening = trace.actual?.opening;
    const actualTraceOpening = opening ? {
      dispatch: lane => {
        if (opening.dispatch(lane)) {
          if (!physical && Object.hasOwn(headers, OPENING_GENERATION_HEADER)) trace.actual?.admitCheckpoint();
          onOpeningDispatch?.(opening);
        }
      },
      bodyAccepted: opening.bodyAccepted
    } : undefined;
    const headers = Object.fromEntries(new Headers(fetchOptions.headers ?? {}).entries());
    Object.assign(headers, trace.headers);
    if (physical) headers[ACTUAL_TRACE_HEADER] = JSON.stringify(physical);
    // Only the existing same-proxy path carries this optional observation.
    // Native Fetch and generic registry fetches do not receive private hooks.
    const generation = physical ? captured.scope.generation : trace.actual?.openingGeneration;
    if (generation !== undefined && /^\/(?![/\\])/.test(path)) {
      try {
        if (new URL(path, this.#baseUrl).origin === new URL(this.#baseUrl).origin) {
          headers[OPENING_GENERATION_HEADER] = JSON.stringify(generation);
        }
      } catch {
        // silent-ok: an unreadable destination has no opening bridge; the ordinary request still reaches its transport.
      }
    }
    try {
      if (observation && !this.#webRtcProxy && !fetchOptions.signal?.aborted) observeDelivery(() => observation.dispatch());
      return this.#fetchFn(path, { ...fetchOptions, headers,
        ...(observation && this.#webRtcProxy ? { deliveryObservation: observation } : {}),
        ...(trace.actual && !this.isHttp ? { actualTraceWire: trace.actual.wire } : {}),
        ...(actualTraceOpening ? { actualTraceOpening } : {}) }).then(response => {
        if (progress) observation?.edge("receive");
        if (observation && !deliveryObservationForResponse(response)) rememberDeliveryResponse(response, observation);
        trace.end({ outcome: "response", status: response.status, bodyComplete: !this.isHttp });
        trace.actual?.end("success", response);
        return response;
      }, error => {
        const aborted = error?.name === "AbortError" || error?.name === "TransportReplacedError";
        if (aborted) observation?.cancel(error?.name === "AbortError" ? "aborted" : "transport-lost");
        trace.actual?.end(aborted ? "cancelled" : "failed");
        trace.end({ outcome: error?.name === "AbortError" ? "cancelled" : "error", error: String(error?.message ?? error) });
        throw error;
      });
    } catch (error) {
      trace.actual?.end("failed");
      trace.end({ outcome: "error", error: String(error?.message ?? error) });
      throw error;
    }
  }

  /**
   * The page's open and recently closed requests for the net report. An HTTP
   * transport has no channel to attribute bytes and link to, so it says so.
   *
   * @param {number} now - `performance.now()` moment of the snapshot.
   * @returns {object}
   */
  requestDemandSnapshot(now) {
    return this.isHttp ? { available: false, reason: "http-transport" } : requestDemand.snapshot(now);
  }

  /**
   * Tell the proxy of one measured transfer. An HTTP transport has no channel for it.
   *
   * @param {Parameters<WebRtcProxy["sendLinkSample"]>[0]} sample
   * @returns {void}
   */
  sendLinkSample(sample) {
    this.#webRtcProxy?.sendLinkSample?.(sample);
  }

  /**
   * Build a full URL string for a path on this proxy.
   *
   * For WebRTC transports the returned URL has a fake hostname and is used only
   * as an opaque string — the HLS.js custom loader extracts the path from it and
   * routes the request through the data channel.  Do not pass this URL to the
   * global `fetch()` directly.
   *
   * @param {string} path - e.g. `"/transcode/abc123/index.m3u8"`
   * @returns {string}
   */
  url(path) {
    const base = this.#baseUrl.endsWith("/") ? this.#baseUrl : `${this.#baseUrl}/`;
    return new URL(path.replace(/^\/+/, ""), base).toString();
  }

  /**
   * The proxy's base URL.
   * May be the nominal `"http://webrtc-proxy/"` for WebRTC transports.
   *
   * @returns {string}
   */
  get baseUrl() {
    return this.#baseUrl;
  }

  /**
   * `true` when backed by a real HTTP connection.
   * Use to decide whether to attempt `navigator.sendBeacon` on page unload,
   * or to skip direct-URL probing (WebRTC uses a fake URL that the `<video>`
   * element cannot play).
   *
   * @returns {boolean}
   */
  get isHttp() {
    return this.#baseUrl !== "http://webrtc-proxy/";
  }

  /**
   * Create a transport backed by a direct HTTP connection to the proxy.
   *
   * `signal` is the fallback `AbortSignal` used when the caller does not
   * supply one per-call.  A per-call `options.signal` always takes priority.
   *
   * @param {string}       baseUrl
   * @param {AbortSignal}  [signal] - Optional transport-level abort signal.
   * @returns {ProxyTransport}
   */
  static fromHttp(baseUrl, signal) {
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    return new ProxyTransport({
      baseUrl,
      fetchFn: (path, { demand: _demand, actualTraceOpening, ...options } = {}) => {
        // `demand` is the page ledger's handle for a data channel; the browser's fetch has no use for it.
        const url = new URL(path.replace(/^\/+/, ""), base);
        // Per-call signal takes priority; fall back to transport-level signal.
        const effectiveSignal = options.signal !== undefined ? options.signal : signal;
        const observingHandoff = actualTraceOpening && !effectiveSignal?.aborted;
        const response = fetch(url.toString(), { ...options, signal: effectiveSignal });
        if (observingHandoff) observeDelivery(() => actualTraceOpening.dispatch("direct"));
        return response;
      }
    });
  }

  /**
   * Create a transport backed by a WebRTC data channel.
   *
   * A fixed fake base URL (`http://webrtc-proxy/`) is used for `url()` — the
   * data channel handler on the proxy side ignores the host and routes by path
   * only.
   *
   * @param {WebRtcProxy} proxy - An open `WebRtcProxy` instance.
   * @returns {ProxyTransport}
   */
  static fromWebRtc(proxy) {
    const transport = new ProxyTransport({
      baseUrl: "http://webrtc-proxy/",
      // Route through whatever proxy is currently bound, so replaceWebRtcProxy
      // redirects in-flight consumers (HLS loader, torrent-session) to a
      // reconnected channel without any of them changing their reference.
      fetchFn: (path, options) => transport.#webRtcProxy.fetch(path, options)
    });
    transport.#webRtcProxy = proxy;
    return transport;
  }
}
