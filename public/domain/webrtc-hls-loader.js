/**
 * @file Custom HLS.js loader that routes all requests (manifests + segments)
 * through a WebRTC data channel instead of XHR/Fetch.
 *
 * HLS.js expects a loader class with three methods:
 *   `load(context, config, callbacks)` — start the request
 *   `abort()`                          — cancel an in-flight request
 *   `destroy()`                        — tear down (same as abort)
 *
 * The `context.url` contains the full URL, which will be the fake
 * `"http://webrtc-proxy/…"` value produced by `ProxyTransport.url()`.
 * We extract only the path+query and forward them over the data channel.
 *
 * HLS.js signals the expected response format via `context.responseType`:
 *   `"text"`        — manifest / playlist (M3U8), expects `data: string`
 *   `"arraybuffer"` — media segment (TS/fMP4), expects `data: ArrayBuffer`
 */

/** @import { ProxyTransport } from './proxy-transport.js' */

import { recordNetSample } from "./net-report.js";
import { clearProxyRefusal, noteProxyRefusal } from "./proxy-refusal.js";
import { fragmentRefusal } from "./proxy-fragment.js";
import { noteProxyOutcome, outcomeOf } from "./proxy-outcome.js";
import { playlistRefusal } from "./proxy-playlist.js";
import { deliveryId, fragmentCoordinates, reference, sameDeliveryScope } from "./delivery-trace.js";
import { waitTrace } from "./wait-trace.js";

/**
 * The loader context object passed by HLS.js to `load()`.
 *
 * @typedef {Object} HlsLoaderContext
 * @property {string}  url          - Full URL of the resource (may be fake for WebRTC).
 * @property {string}  responseType - `"text"` for playlists, `"arraybuffer"` for segments.
 */

/**
 * Timing/progress statistics passed to the `onSuccess` callback.
 *
 * @typedef {Object} HlsLoadStats
 * @property {{ start: number, first: number, end: number }} loading
 * @property {number} loaded  - Number of bytes/characters received.
 * @property {number} total   - Same as `loaded` (streaming — no Content-Length).
 */

/**
 * The callbacks object supplied by HLS.js to `load()`.
 *
 * @typedef {Object} HlsLoaderCallbacks
 * @property {(response: { data: string | ArrayBuffer, url: string }, stats: HlsLoadStats, context: HlsLoaderContext, networkDetails: null) => void} onSuccess
 * @property {(error: { code: number, text: string }, context: HlsLoaderContext, networkDetails: null) => void} onError
 * @property {(stats: HlsLoadStats, context: HlsLoaderContext, networkDetails: null) => void} onTimeout
 */

/**
 * The minimal interface that HLS.js expects from a custom loader constructor.
 *
 * @typedef {new () => { load: (context: HlsLoaderContext, config: object, callbacks: HlsLoaderCallbacks) => void, abort: () => void, destroy: () => void }} HlsLoaderClass
 */

/**
 * Create a custom HLS.js loader class backed by a WebRTC proxy data channel.
 *
 * Takes the {@link ProxyTransport} (not the raw `WebRtcProxy`) so that a
 * seamless reconnect — `transport.replaceWebRtcProxy(next)` — transparently
 * redirects this loader's fetches to the new channel: the running HLS.js
 * instance keeps its loader, and the next manifest/segment load goes over the
 * reconnected proxy with no player rebuild.
 *
 * Pass the returned class as `{ loader: class }` in the HLS.js config:
 * ```js
 * const Hls = new HlsClass({ loader: createWebRtcHlsLoader(transport) });
 * ```
 *
 * @param {ProxyTransport} transport - The WebRTC-backed proxy transport.
 * @param {string} [consumerId] - Which viewer these loads belong to. One proxy
 *   session serves everyone watching a copied picture, so without it their
 *   positions collapse into one and a seek by the viewer in front releases the
 *   requests being held for the viewer behind.
 * @param {ReturnType<typeof import("./viewing-store.js").createViewingStore> | null} [viewing] - The
 *   viewer's store. A load is sent once the proxy has answered the present seek,
 *   whatever started it; without a store there is nothing to wait for.
 * @returns {HlsLoaderClass}
 */
export function createWebRtcHlsLoader(transport, consumerId = "", viewing = null) {
  return class WebRtcHlsLoader {
    constructor() {
      this._aborted = false;
      /**
       * Public stats object required by HLS.js internals (e.g. ABR controller
       * `_abandonRulesCheck`). HLS.js assigns `frag.stats = loader.stats` before
       * calling `load()`, so this must be a plain object with the full
       * LoaderStats shape (not a class field, to avoid initialisation ordering
       * issues with class-in-function patterns).
       */
      this.stats = {
        aborted: false,
        retry: 0,
        total: 0,
        loaded: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading:   { start: 0, first: 0, end: 0 },
        parsing:   { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 }
      };
    }

    /**
     * @param {object} context - HLS.js loader context ({ url, responseType, … }).
     * @param {object} _config  - HLS.js loader config (unused).
     * @param {{ onSuccess: Function, onError: Function, onTimeout: Function }} callbacks
     */
    async load(context, _config, callbacks, actualTraceScope, retryOf) {
      this._deliveryCancel?.("replaced");
      this._traceEnd?.({ outcome: "cancelled", reason: "replaced" });
      this._abortController?.abort();
      const controller = new AbortController();
      this._abortController = controller;
      const cancelled = () => controller.signal.aborted || this._abortController !== controller;
      this._aborted = false;
      this.stats.aborted = false;
      const recorder = waitTrace.delivery;
      const owner = this.deliveryPlayer;
      const reissued = retryOf !== undefined;
      const delivery = recorder && (reissued ? retryOf?.delivery : deliveryLoad(context, owner));
      const gateScope = recorder?.capture();
      // A replacement connection retries the same demand. Its actual seek
      // gate can wait again, but another action's gate cannot own that demand.
      const gate = viewing && delivery && (!reissued || sameDeliveryScope(gateScope, retryOf?.captured))
        ? recorder.op(delivery.row, "loader-gate", gateScope, delivery.coordinates) : null;
      const held = gate?.edge("block", { reason: "seek-answer" });
      let transfer, finished = false;
      this._deliveryCancel = recorder && (reason => {
        if (finished) return;
        finished = true;
        const fields = { outcome: reason === "replaced" ? "superseded" : "cancelled", reason };
        if (transfer) {
          transfer.cancel(reason);
          transfer.edge("discard", fields, "loader-cancel", "HlsCancel");
        } else {
          gate?.edge("discard", { ...fields, ...(held ? { predecessor: reference(held) } : {}) }, "loader-cancel", "HlsCancel");
        }
      });
      if (viewing) {
        try {
          await viewing.untilAnswered(controller.signal);
        } catch (error) {
          if (cancelled()) return; // silent-ok: the player dropped the load and waits for no answer.
          throw error;
        }
        if (cancelled()) return;
      }
      // An answer is about the place this load was sent for, however long it is under way.
      const present = viewing?.present;
      const seekId = present?.id ?? null;
      // Capture after the first actual wait. A reissue retains the original
      // logical observation, including null (no action was observed).
      const liveScope = recorder?.capture();
      const original = reissued ? retryOf?.captured ?? null : liveScope ?? null;
      let captured = original;
      if (actualTraceScope === undefined) actualTraceScope = waitTrace.actual.capture() ?? original?.scope ?? null;
      // The wait for the seek is not the link's time.
      const released = gate?.edge("release", { reason: "seek-answer" });
      const changed = released && captured && !sameDeliveryScope(captured, released);
      let dispatchGate = reissued ? (sameDeliveryScope(liveScope, captured) ? released : null)
        : changed ? recorder.op(delivery.row, "loader-gate", captured, delivery.coordinates)
          ?.edge("release", { reason: "seek-changed" }) : released;
      // The actual viewing-store gate may adopt a different seek before the
      // same item is dispatched again. Witness that new physical occurrence,
      // independently of the immutable legacy action attached to the demand.
      let reissuedFrom;
      if (reissued && original && liveScope && present?.state === "answered" && seekId !== original.scope.seekId &&
          seekId === liveScope.scope.seekId && original.scope.page === liveScope.scope.page &&
          original.scope.consumer === liveScope.scope.consumer) {
        const adopted = recorder.op(delivery.row, "loader-gate", liveScope, delivery.coordinates)
          ?.edge("release", { reason: "seek-changed" });
        if (adopted) {
          captured = liveScope;
          dispatchGate = adopted;
          reissuedFrom = original;
        }
      }
      const deliveryRequest = delivery ? {
        captured, ...(reissuedFrom ? { reissuedFrom } : {}), describe: { row: delivery.row, kind: delivery.kind, traffic: delivery.playlist ? "playlist" : delivery.init ? "init" : "media",
          ...(dispatchGate ? { predecessor: reference(dispatchGate) } : {}), ...delivery.coordinates },
        observe: value => { transfer = value; }
      } : undefined;
      const startedAt = performance.now();
      this.stats.loading.start = startedAt;
      this.stats.loading.first = startedAt;
      const parsed = new URL(context.url);
      if (consumerId) {
        parsed.searchParams.set("consumer", consumerId);
      }
      const path = parsed.pathname + parsed.search;
      this._traceEnd = waitTrace.open(hlsRequestName(context, path), {
        process: hlsRequestProcess(context, path), path, method: "GET", type: context.type ?? null,
        segment: context.frag?.sn ?? null
      });

      // proxy.fetch() is expected to return a Promise, but wrap the call in
      // try-catch for defense-in-depth: if it somehow throws synchronously
      // (e.g. before the channel.send() guard in WebRtcProxy), propagate the
      // error via callbacks.onError so HLS.js handles it gracefully instead of
      // the exception escaping the loader and causing an internalException.
      let fetchPromise;
      try {
        fetchPromise = transport.fetch(path, { signal: controller.signal, actualTraceScope, deliveryRequest });
      } catch (syncErr) {
        finished = true;
        transfer?.edge("discard", { outcome: "failed", reason: "refused" }, "loader-refusal", "HlsCancel");
        this._traceEnd?.({ outcome: "error", error: String(syncErr?.message ?? syncErr) });
        this._traceEnd = null;
        // After the abort check, not before it: a load the player itself
        // abandoned is not a failure to report, and reporting it would put a
        // warning in the log for every ordinary cancellation.
        if (!cancelled()) {
          console.warn(
            `[torrent-tv][hls-loader] the request for ${path} could not be issued: ${syncErr?.message ?? String(syncErr)}`
          );
          callbacks.onError(
            { code: 0, text: syncErr?.message ?? String(syncErr) },
            context,
            transportFailure(syncErr)
          );
        }
        return;
      }

      // Track whether onSuccess was called so the .catch() below does not
      // mistakenly turn an exception thrown *inside* callbacks.onSuccess() into
      // a callbacks.onError() call.  HLS.js wraps its own event handlers in a
      // try-catch and reports internal exceptions via its own error pipeline
      // (ErrorDetails.INTERNAL_EXCEPTION); converting them to onError here
      // would produce a spurious manifestLoadError instead.
      let successCalled = false;

      fetchPromise
        .then(async (response) => {
          if (cancelled()) return;

          if (!response.ok) {
            // WHAT THE PROXY SAID, kept for the viewer. A refusal states its
            // reason — which segment, and what the priority map thinks of it —
            // and until 2026-09-14 that reason reached nobody: the page told
            // the viewer it did not know why and pointed at a log they cannot
            // read, while the proxy had answered the question sixty seconds
            // earlier.
            let said = "";
            let outcome = null;
            let refusal = null;
            try {
              const body = await response.text();
              const parsed = JSON.parse(body);
              refusal = parsed;
              said = typeof parsed?.reason === "string" ? parsed.reason : "";
              outcome = outcomeOf(parsed, path, seekId);
            } catch {
              // silent-ok: a body that is not our own JSON says nothing, and
              // the status alone still reaches the player.
            }
            if (cancelled()) return;
            finished = true;
            const retryable = typeof refusal?.canRetry === "boolean" ? refusal.canRetry : response.status === 503;
            transfer?.edge("end", { outcome: "refused", status: response.status,
              reason: retryable ? "retryable-response" : "terminal-response" }, "loader-refusal", "HlsCancel");
            this._traceEnd?.({ outcome: "http-error", status: response.status });
            this._traceEnd = null;
            if (said) {
              noteProxyRefusal(said);
            }
            // An answer about THIS viewer's output — nothing suits their link,
            // or a part they were given can no longer be given again — is the
            // page's to act on, and it is told before the player hears of the
            // failure, so the player's own recovery does not act first.
            if (outcome) {
              noteProxyOutcome(outcome);
            }
            callbacks.onError(
              { code: response.status, text: said || `HTTP ${response.status}` },
              context,
              { canRetry: typeof refusal?.canRetry === "boolean" ? refusal.canRetry : response.status === 503,
                reason: said || `HTTP ${response.status}`, status: response.status }
            );
            return;
          }
          clearProxyRefusal();

          let data;
          if (context.responseType === "arraybuffer") {
            data = await response.arrayBuffer();
          } else {
            data = await response.text();
          }

          if (cancelled()) return;

          // The numbers the body states decide how long hls.js loops, how much it allocates and when it asks again, so
          // a body whose numbers do not fit its own bytes never reaches it (torrent-tv/meta#588). The same request
          // would bring the same body: hls.js is told not to repeat it.
          const refusal = typeof data === "string" ? playlistRefusal(data) : fragmentRefusal(new Uint8Array(data));
          if (refusal !== null) {
            finished = true;
            transfer?.edge("end", { outcome: "refused", status: response.status, reason: "malformed" },
              "loader-refusal", "HlsCancel");
            this._traceEnd?.({ outcome: "refused", status: response.status });
            this._traceEnd = null;
            console.warn(`[torrent-tv][hls-loader] refused ${path}: ${refusal}`);
            noteProxyRefusal(refusal);
            callbacks.onError({ code: 0, text: refusal }, context,
              { canRetry: false, reason: refusal, status: response.status });
            return;
          }

          const endedAt = performance.now();
          const byteLength = typeof data === "string" ? data.length : data.byteLength;
          this._traceEnd?.({ outcome: "body-complete", status: response.status, bytes: byteLength });
          this._traceEnd = null;

          // [net-debug] TEMPORARY: measure data-channel transfer time/throughput
          // per resource to locate the slow-start bottleneck.
          const ms = endedAt - startedAt;
          // The half of the round trip that the LINK is responsible for. The
          // other half is the proxy producing the response, and adding them
          // together does not measure a network: on 2026-08-14 a segment took
          // 22 161 ms of which 21 951 ms was the proxy holding the file, and
          // the viewer's link — which had just carried 8 MB at 38 Mbit/s — was
          // reported at 0.11 Mbit/s. Null on a transport that cannot split the
          // two (plain HTTP), where the total is the only figure there is.
          const transferMs = typeof response.transferMs === "number" ? response.transferMs : null;
          const waitMs = typeof response.waitMs === "number" ? response.waitMs : null;
          // Throughput over the transfer, not over the round trip — the figure
          // beside `waitMs` in this line has to be the one that can be compared
          // with a link speed, or the log itself argues for the wrong diagnosis.
          const rateMs = transferMs ?? ms;
          const mbps = rateMs > 0 ? ((byteLength * 8) / (rateMs / 1000) / 1e6) : 0;
          console.debug("[net-debug] dc-load", {
            t: new Date().toISOString().slice(11, 23), // UTC HH:MM:SS.mmm — matches proxy logs
            path,
            type: context.responseType,
            bytes: byteLength,
            ms: Math.round(ms),
            waitMs: waitMs === null ? null : Math.round(waitMs),
            transferMs: transferMs === null ? null : Math.round(transferMs),
            mbps: Number(mbps.toFixed(2))
          });

          // Feed the viewer net reporter (adaptive bitrate): media segments
          // only — playlists are tiny and would skew the link estimate.
          if (context.responseType === "arraybuffer") {
            recordNetSample(byteLength, transferMs ?? ms, transport);
          }

          // Update the public stats so ABR controller sees accurate timings.
          //
          // `first` is when the first BYTE arrived, which is what hls.js's own
          // bandwidth estimator measures against: it reads `end - first` as the
          // transfer duration. Reporting the moment of the request instead put
          // the proxy's production time inside hls.js's idea of the link, the
          // same error this file's own sample had.
          const firstByteAt = waitMs === null ? startedAt : startedAt + waitMs;
          this.stats.loaded = byteLength;
          this.stats.total = byteLength;
          this.stats.loading.first = firstByteAt;
          this.stats.loading.end = endedAt;

          successCalled = true;
          const stats = {
              aborted: false,
              retry: 0,
              chunkCount: 0,
              bwEstimate: 0,
              loaded: byteLength,
              total: byteLength,
              loading: { start: startedAt, first: firstByteAt, end: endedAt },
              parsing: { start: 0, end: 0 },
              buffering: { start: 0, first: 0, end: 0 }
          };
          if (transfer) {
            const { coordinates, playlist, init } = delivery;
            finished = true;
            const sizeBytes = typeof data === "string" ? new TextEncoder().encode(data).byteLength : byteLength;
            const admission = transfer.accept(sizeBytes, response.status);
            const accepted = transfer.edge("end", { outcome: "success", sizeBytes,
              ...(!coordinates.player && !playlist && !init ? { reason: "missing-identity" } : {}) }, "body-validated");
            // Late receipts still name their request, but cannot locate a cut
            // in the action that has already replaced their captured scope.
            if (admission && accepted && sameDeliveryScope(transfer.captured, recorder.capture())) {
              transfer.cut("body-accepted", { item: coordinates.item,
                ...(coordinates.player ? { player: coordinates.player, selection: coordinates.selection } : {}), request: transfer.request });
            }
            owner?.accept(context, stats, transfer, accepted, coordinates);
          }
          callbacks.onSuccess({ data, url: context.url }, stats, context, null);
        })
        .catch((error) => {
          if (cancelled()) return;
          // If onSuccess was already called, the exception originated inside
          // HLS.js internals — do not report it as a load error; HLS.js handles
          // it through its own error pipeline.
          if (successCalled) return;
          finished = true;
          transfer?.edge("discard", { outcome: "failed", reason: error?.name === "TransportReplacedError" ? "transport-lost" : "failed" },
            "loader-refusal", "HlsCancel");
          // The connection this went out on was replaced by one that delivers.
          // Nothing failed that the player should hear of: the same request is
          // made again, and the transport now routes it to the new connection.
          if (error?.name === "TransportReplacedError") {
            this._traceEnd?.({ outcome: "cancelled", reason: "transport-replaced" });
            this._traceEnd = null;
            console.debug(`[torrent-tv][hls-loader] ${path} asked again on the replacement connection`);
            // The gate and physical request run again; the logical demand
            // keeps its original captures and item, even if the page changed.
            void this.load(context, _config, callbacks, actualTraceScope, delivery ? { delivery, captured: original } : null);
            return;
          }
          this._traceEnd?.({ outcome: error?.name === "AbortError" ? "cancelled" : "error",
            error: String(error?.message ?? error) });
          this._traceEnd = null;
          callbacks.onError(
            { code: 0, text: error?.message ?? String(error) },
            context,
            transportFailure(error)
          );
        });
    }

    abort() {
      this._deliveryCancel?.("aborted");
      this._aborted = true;
      this._traceEnd?.({ outcome: "cancelled", reason: "aborted" });
      this._traceEnd = null;
      this._abortController?.abort();
      this.stats.aborted = true;
    }

    destroy() {
      this.abort();
    }
  };
}

function hlsRequestName(context, path) {
  if (/\.m3u8(?:\?|$)/.test(path) && context.type === "manifest") return "B5.manifest-request";
  if (/\.m3u8(?:\?|$)/.test(path) && context.type === "audioTrack") return "B6.a.p.request";
  if (/\.m3u8(?:\?|$)/.test(path)) return "B5.level-playlist-request";
  const audio = context.type === "audio" || context.frag?.type === "audio";
  if (context.frag?.sn === "initSegment") return audio
    ? "B6.a.i.request" : "B6.v.request";
  return audio ? "B7.a.request" : "B7.v.request";
}

function hlsRequestProcess(context, path) {
  const name = hlsRequestName(context, path).replace(/\.request$/, "");
  return name.startsWith("B5.") ? "B5" : name;
}

function deliveryLoad(context, owner, retryOf) {
  const audio = context.type === "audio" || context.frag?.type === "audio" || context.type === "audioTrack";
  const init = context.frag?.sn === "initSegment";
  const playlist = context.responseType === "text";
  const [row, kind] = playlist
    ? context.type === "manifest" ? ["B5", "manifest"] : audio ? ["B6.a.p", "audio-playlist"] : ["B5", "level-playlist"]
    : init ? [audio ? "B6.a.i" : "B6.v", "init-map"] : [audio ? "B7.a" : "B7.v", "fragment"];
  const coordinates = {
    ...fragmentCoordinates(context.frag, context.part),
    ...(owner?.load(context, audio, retryOf) ?? { item: retryOf?.item ?? deliveryId(), stream: audio ? "alt-audio" : "main" })
  };
  return { row, kind, playlist, init, coordinates };
}

function transportFailure(error) {
  const waitingTransport = error?.code === "TRANSPORT_LOST";
  return { canRetry: waitingTransport || error?.canRetry === true || error?.name === "TypeError",
    waitingTransport, reason: error?.message ?? String(error), code: error?.code ?? null };
}
