import { observeDelivery, reportKey } from "./delivery-trace.js";
import { waitTrace } from "./wait-trace.js";
/**
 * @file Viewer net reporter: what the page says of the viewer and of the link.
 *
 * From the opening of a file to its closing, connected or not, the reporter
 * writes the fact `report` into the viewer's store (`viewing-store.js`) every
 * 1.5 s and at the events `reportNow` is called for: where the viewer is under
 * which seek, whether the picture moves, what the buffer holds, and the demand
 * of the player's requests. It carries cumulative bytes and elapsed
 * BUFFER_APPENDING-to-BUFFER_APPENDED acknowledgements, plus per-operation
 * samples from the latest 30 s, grouped by stream and init/media data. It also
 * carries media-fragment bytes, media start time, and load-to-parse elapsed samples.
 * HLS.js load, parse and buffering boundaries are reported as ages on the
 * browser monotonic clock so their overlap remains recoverable. The size of the
 * picture is a fact of its own, `picture`.
 *
 * How fast the link carries is no part of a report: each measured transfer, a
 * segment of the HLS loader or a probe, is told to the proxy once, when it ends
 * (`ProxyTransport.sendLinkSample`).
 *
 * Module-level singleton — one playback at a time.
 */

import { FIRST_PROBE_BYTES, nextProbeBytes } from "./transport/link-probe.js";
import { timed } from "./page-timings.js";
import { appendService } from "./append-service.js";
import { fragmentService } from "./fragment-service.js";
import { requestDemand } from "./request-demand.js";

const SAMPLE_WINDOW_MS = 30_000;
const REPORT_INTERVAL_MS = 1_500;
// chosen: bounds the size of a report; the totals beside a list count every operation.
const MAX_SERVICE_SAMPLES = 128;
// A shorter transfer is told to the proxy and left out of the page's median.
const MIN_SAMPLE_MS = 50;
const MIN_SAMPLES = 2;
const browserNow = () => performance.timeOrigin + performance.now();

/** @type {Array<{ mbps: number, at: number }>} */
let samples = [];
/** @type {{ timer: ReturnType<typeof setInterval>, send: () => void, abortController: AbortController } | null} */
let active = null;
/** The newest measured transfer. @type {{ mbps: number, at: number } | null} */
let lastLinkReading = null;

/**
 * Record one completed segment transfer (called by the HLS loader).
 *
 * @param {number} bytes
 * @param {number} ms - TRANSFER time only. Not the round trip: the time the
 *   proxy spent producing the segment belongs to the encoder and describes
 *   nothing about the link. Passing the round trip made a 22 s wait for one
 *   segment read as a 0.11 Mbit/s link on 2026-08-14, minutes after the same
 *   link had carried 8 MB at 38 Mbit/s.
 * @param {import("./proxy-transport.js").ProxyTransport} [transport] - The proxy the transfer came from, which is told of it.
 * @returns {void}
 */
export function recordNetSample(bytes, ms, transport) {
  if (!Number.isFinite(bytes) || bytes <= 0 || !Number.isFinite(ms) || ms <= 0) {
    return;
  }
  const now = browserNow();
  const sample = { mbps: (bytes * 8) / (ms / 1000) / 1e6, at: now };
  lastLinkReading = sample;
  if (ms >= MIN_SAMPLE_MS) {
    samples.push(sample);
  }
  transport?.sendLinkSample?.({ clockEpoch: performance.timeOrigin, startedAt: now - ms, completedAt: now,
    mbps: sample.mbps, medianMbps: medianLinkMbps() ?? sample.mbps });
  if (samples.length > 64) {
    prune(now);
  }
}

/**
 * @param {number} now
 * @returns {void}
 */
function prune(now) {
  const cutoff = now - SAMPLE_WINDOW_MS;
  samples = samples.filter((s) => s.at >= cutoff);
}

/**
 * Median link throughput over the sample window, or null when there is not
 * enough recent material to estimate.
 *
 * @returns {number | null}
 */
function medianLinkMbps() {
  prune(browserNow());
  if (samples.length < MIN_SAMPLES) {
    return null;
  }
  const sorted = samples.map((sample) => sample.mbps).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * The place a report gives. The element reads 0 s while it is empty, and the
 * place before until a seek shows its picture; a report of either would put the
 * viewer there when the next proxy takes them over. So the place of an opening,
 * a seek or a rebuild of the media source is pinned until the picture is there.
 */
export class ReportedPlace {
  #pinned = null;
  #isLoading = false;
  #last = null;

  /** @param {number} positionSeconds */
  pin(positionSeconds) {
    this.#pinned = positionSeconds;
    this.#last = positionSeconds;
    this.#isLoading = false;
  }

  /** The loading at the pinned place has started; before that the element shows what it held. */
  loadingStarted() {
    this.#isLoading = true;
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {boolean} isSeekAnswered - Also false while a position waits to be set on the element.
   * @returns {number | null}
   */
  read(video, isSeekAnswered) {
    if (this.#isLoading && isSeekAnswered && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      this.#pinned = null;
    }
    if (this.#pinned === null && video.readyState > 0 && Number.isFinite(video.currentTime)) this.#last = video.currentTime;
    return this.#pinned ?? this.#last;
  }
}

/** A service snapshot with each list of samples cut to its newest ones. */
function newestSamples(tracks) {
  return Object.fromEntries(Object.entries(tracks).map(([track, kinds]) => [track,
    Object.fromEntries(Object.entries(kinds).map(([kind, values]) => [kind,
      { ...values, samples: values.samples.slice(-MAX_SERVICE_SAMPLES) }]))]));
}

/**
 * The `requestDemand` of a report: unavailable as the transport or the player
 * says, otherwise the moment, the streams and the ledger.
 *
 * @param {object | null} requestStreams - `null` for native HLS.
 * @param {{ requestDemandSnapshot: (now: number) => object }} transport
 * @param {number} snapshotNow
 * @returns {object}
 */
function requestDemandOf(requestStreams, transport, snapshotNow) {
  if (requestStreams === null) return { available: false, reason: "no-player" };
  const ledger = transport.requestDemandSnapshot(snapshotNow);
  if (ledger.available === false) return ledger;
  return { available: true, snapshotAt: performance.timeOrigin + snapshotNow, ...requestStreams, ...ledger };
}

/**
 * Start reporting. Stops any previous reporter (one playback at a time) and
 * resets the sample window: at the opening of a file, and again once its
 * session exists, with the session's id and readings.
 *
 * @param {{ viewing: object, transport: { fetch: (path: string, options?: object) => Promise<unknown>, requestDemandSnapshot: (now: number) => object }, sessionId?: string, getSessionId?: () => string, getBufferedAheadSec: () => number, getBufferLimitSeconds?: () => number | null, getBufferedRanges?: () => object, getRequestStreams?: (now: number) => object | null, getPositionSeconds: () => number | null, getPlaying?: () => boolean, getWaiting?: () => boolean, getPlayingHeight?: () => number, getVisiblePicture?: () => { width: number, height: number } | null }} params
 *   `viewing`: the viewer's store (`viewing-store.js`). `transport`: for the
 *   probe of the link and the ledger of requests. `getSessionId`: in place of
 *   `sessionId`, for a session that ends before its reporter.
 * @returns {void}
 */
export function startNetReporter({
  viewing,
  transport,
  sessionId = "",
  getSessionId = () => sessionId,
  getBufferedAheadSec,
  getBufferLimitSeconds,
  getBufferedRanges,
  getRequestStreams,
  getPositionSeconds,
  getPlaying,
  getWaiting,
  getPlayingHeight,
  getVisiblePicture
}) {
  stopNetReporter();
  samples = [];
  appendService.reset();
  fragmentService.reset();
  requestDemand.reset();
  const appendEpoch = crypto.randomUUID();
  const abortController = new AbortController();
  let probing = false;
  let lastProbeAt = 0;
  // Timed whole and in parts — the line it logs, its body, the write into the
  // store — so a long frame of the page can be matched to them
  // (`page-timings.js`, torrent-tv/meta#178).
  const send = () => timed("net-report:send", sendNow);
  const sendNow = () => {
    const captureStartedAtBrowser = browserNow();
    const { present } = viewing;
    if (!present) return;
    let bufferedAheadSec = 0;
    try {
      const value = getBufferedAheadSec();
      bufferedAheadSec = Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
      // silent-ok: the buffered figure is one field of the report, and zero is a
      // truthful reading of a buffer that cannot be read. The report still goes.
    }
    let bufferLimitSeconds = null;
    try {
      const value = typeof getBufferLimitSeconds === "function" ? getBufferLimitSeconds() : null;
      bufferLimitSeconds = Number.isFinite(value) && value > 0 ? value : null;
    } catch (error) {
      // A capacity that cannot be read does not invalidate the other viewer
      // measurements, so the report still goes, without it.
      console.warn("[torrent-tv][net-report] buffer limit unreadable:", error);
    }
    // Where the viewer is. Said outright: a session is shared by every viewer
    // of a copied stream, so the proxy cannot work it out from the requests.
    let positionSeconds = null;
    try {
      const value = getPositionSeconds();
      positionSeconds = Number.isFinite(value) && value >= 0 ? value : null;
    } catch {
      // silent-ok: an element that cannot be read has no place; handled below.
    }
    // The place is what a report is for: without one the last report stands.
    if (positionSeconds === null) return;
    // Whether the picture is moving. A stopped viewer consumes nothing, so
    // nothing in front of them ever falls due and the proxy gives the work to
    // whoever is watching. The page knows this exactly; working it out from a
    // position that has not moved takes two reports and is wrong whenever a
    // full cushion makes a playing browser go quiet between segments.
    let playing = false;
    try {
      playing = typeof getPlaying === "function" ? Boolean(getPlaying()) : false;
    } catch {
      // silent-ok: same as the two readings above — the report still goes, and
      // an element that cannot be read has not been seen to advance.
    }
    // WHETHER THIS VIEWER IS BLOCKED ON MATERIAL WE OWE THEM, which is the
    // third state and not the negation of the second. A picture that is not
    // advancing was stopped either by the viewer — who then consumes nothing
    // and can wait — or by us having delivered nothing, and that viewer is the
    // most urgent there is. One boolean held only two of the three and read the
    // second case as the first.
    let waiting = false;
    try {
      waiting = typeof getWaiting === "function" ? Boolean(getWaiting()) : false;
    } catch {
      // silent-ok: an element that cannot be read has not been seen to be
      // blocked either, and the report still goes with everything else in it.
    }
    // WHETHER THIS PAGE IS ON SCREEN AT ALL, and if not, whether the picture was
    // pulled out of it. The browser knows both exactly and the proxy could not
    // tell them apart: a hidden tab has its timers throttled — measured
    // `loopLag=800ms` in the field — so it asks for nothing and looks precisely
    // like a viewer holding a full cushion. Field 2026-09-08: delivery stood
    // still for the last six minutes of a session and nothing anywhere said
    // that the tab had gone away.
    //
    // Picture-in-picture is the case that makes the distinction necessary rather
    // than merely tidy: the tab is hidden and the viewer is watching.
    // WHICH RUNG THE PLAYER IS PLAYING, by its height. The proxy used to infer
    // it from the first segment requested of a rung, which is the player
    // FETCHING rather than the picture having moved; the page knows the moment
    // the switch has happened. Left out when the page cannot say.
    let playingHeight = 0;
    try {
      const value = typeof getPlayingHeight === "function" ? Number(getPlayingHeight()) : 0;
      playingHeight = Number.isInteger(value) && value > 0 ? value : 0;
    } catch {
      // silent-ok: same as the readings above — the report still goes, and the
      // proxy keeps the rung it had.
    }
    // THE PICTURE AS THE VIEWER SEES IT, in physical pixels: the size of the
    // frame that would be shown without being enlarged. The proxy takes it as
    // the upper bound of a re-encoded output's height. Left out when the page
    // cannot measure it yet.
    let visiblePicture = null;
    try {
      const value = typeof getVisiblePicture === "function" ? getVisiblePicture() : null;
      const width = Math.round(Number(value?.width));
      const height = Math.round(Number(value?.height));
      visiblePicture = width > 0 && height > 0 ? { width, height } : null;
    } catch {
      // silent-ok: same as the readings above — the report still goes, and the
      // proxy keeps the size it had.
    }
    let onScreen = true;
    let inPictureInPicture = false;
    try {
      inPictureInPicture = Boolean(document.pictureInPictureElement);
      onScreen = document.visibilityState !== "hidden" || inPictureInPicture;
    } catch {
      // silent-ok: same as the readings above — an environment that cannot
      // answer counts as on screen, which is what every page meant before it
      // could say otherwise.
    }
    const linkMbps = medianLinkMbps() ?? lastLinkReading?.mbps ?? null;
    timed("net-report:log", () => console.debug(
      `[torrent-tv] net-report link=${linkMbps === null ? "?" : `${linkMbps.toFixed(2)}Mbps`} buffer=${bufferedAheadSec.toFixed(1)}s` +
        ` at=${positionSeconds.toFixed(1)}s` +
        (playing ? "" : waiting ? " waiting" : " paused") +
        (onScreen ? "" : " off-screen") +
        (inPictureInPicture ? " in-pip" : "")
    ));
    // A paused loader can stop delivering at a segment join. Keep measuring
    // the existing channel while startup waits, rather than extrapolating an
    // old transfer indefinitely. One probe at a time, at the existing sample
    // window cadence, and stop it with this report's session.
    const now = browserNow();
    if (waiting && !playing && lastLinkReading !== null && now - lastLinkReading.at >= SAMPLE_WINDOW_MS &&
      now - lastProbeAt >= SAMPLE_WINDOW_MS && !probing) {
      probing = true;
      lastProbeAt = now;
      void measureLink(transport, { signal: abortController.signal }).finally(() => {
        probing = false;
      });
    }
    const appendSnapshotNow = performance.now();
    const captureCompletedAtBrowser = browserNow();
    // Native HLS has no hls.js streams to report; the proxy then reads no demand, not an idle one.
    const requestStreams = getRequestStreams?.(appendSnapshotNow) ?? null;
    const report = {
      seekId: present.id,
      positionSeconds,
      playing,
      waiting,
      ...(getSessionId() ? { sessionId: getSessionId() } : {}),
      onScreen,
      inPictureInPicture,
      bufferedAheadSec,
      ...(bufferLimitSeconds === null ? {} : { bufferLimitSeconds }),
      ...(getBufferedRanges ? { bufferedRanges: getBufferedRanges() } : {}),
      captureClockEpoch: performance.timeOrigin,
      captureStartedAtBrowser,
      captureCompletedAtBrowser,
      appendSnapshotAt: performance.timeOrigin + appendSnapshotNow,
      appendEpoch
    };
    const whole = timed("net-report:body", () => ({
      ...report,
      appendService: newestSamples(appendService.snapshot(appendSnapshotNow)),
      fragmentService: newestSamples(fragmentService.snapshot(appendSnapshotNow)),
      requestDemand: requestDemandOf(requestStreams, transport, appendSnapshotNow)
    }));
    const delivery = waitTrace.delivery;
    const deliveryScope = delivery?.capture();
    const capture = deliveryScope?.scope.seekId === report.seekId
      ? delivery.op("C2", "report-capture", deliveryScope) : null;
    capture?.edge("begin", {});
    capture?.edge("begin", whole.requestDemand?.available === true ? {} : { reason: "demand-unavailable" },
      "demand-snapshot", "Demand");
    const owner = capture && viewing.reportReplicaOwner;
    const publish = (value, mode) => {
      const key = capture && observeDelivery(() => reportKey(value));
      const unstage = key && observeDelivery(() => delivery.stageReport(owner, key, capture, mode));
      try {
        const written = viewing.set("report", value);
        if (written && key) observeDelivery(() => delivery.publishReport(owner, key, capture, mode, value.requestDemand));
        return written;
      } finally {
        if (unstage) observeDelivery(unstage);
      }
    };
    timed("net-report:write", () => {
      // The store leaves out a fact above its bound. The place must not age for
      // the sake of the lists beside it, so it is written again without them.
      const published = publish(whole, "full") || publish(report, "reduced");
      if (!published) capture?.edge("discard", { outcome: "refused", reason: "refused" }, "report-published");
      // The quality is always the automatic choice (roadmap item 98): the page has no manual one.
      viewing.set("picture", { mode: "auto", ...(playingHeight > 0 ? { height: playingHeight } : {}),
        ...(visiblePicture ? { visible: visiblePicture } : {}) });
    });
  };
  const timer = setInterval(send, REPORT_INTERVAL_MS);
  active = { timer, send, viewing, abortController };
  send();
}

/**
 * Say it now rather than at the next tick.
 *
 * For the facts that are EVENTS: the viewer stopped the picture, or started it
 * again. Waiting up to ten seconds to mention either would leave the proxy
 * working for somebody who is not watching, or not working for somebody who is.
 *
 * @param {{ paused?: boolean }} [change] - `paused`: whether the viewer has stopped the picture, written with the report
 *   as one change, so no reader sees one without the other.
 * @returns {void}
 */
export function reportNow({ paused } = {}) {
  if (!active) return;
  const { send, viewing } = active;
  if (paused === undefined) {
    send();
    return;
  }
  viewing.together(() => {
    viewing.set("paused", paused);
    send();
  });
}

/**
 * Stop reporting (no-op when idle).
 *
 * @returns {void}
 */
export function stopNetReporter() {
  if (active) {
    clearInterval(active.timer);
    active.abortController.abort();
    active = null;
  }
}

/**
 * Measure this link now, without waiting for a film.
 *
 * Runs once per transport, the moment it is up: the proxy is asked for a
 * stated number of bytes and the transfer is recorded as an ordinary sample,
 * in the same units and the same window as every segment. See
 * `transport/link-probe.js` for why the size is what it is.
 *
 * Best-effort throughout: a proxy one release behind has no such route and
 * answers 404, which is the same as not having measured — the estimate then
 * fills from segments as it always did. The newest reading outlives the sample
 * window, so it stands until something newer is measured.
 *
 * It cannot get in a viewer's way for long even if they pick a film at once:
 * the size only grows on a link that has just proved it can carry it, so a thin
 * link is measured by one ask of 64 KiB and a fast one moves the largest ask
 * this makes in tens of milliseconds.
 *
 * @param {{ fetch: (path: string, options?: object) => Promise<{ arrayBuffer?: () => Promise<ArrayBuffer>, ok?: boolean } | unknown> }} transport
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<void>}
 */
export async function measureLink(transport, { signal, opening, openingResource } = {}) {
  let bytes = FIRST_PROBE_BYTES;
  let measurable = 0;
  for (let ask = 0; ask < 8 && bytes !== null; ask += 1) {
    const startedAt = performance.now();
    const observed = opening?.op("A2.5", { resource: openingResource, role: "competing", demand: null });
    observed?.work("bytes", { provenance: "measured", total: bytes, reason: "workload-unknown" });
    let received = 0;
    let ms = 0;
    try {
      if (signal?.aborted) {
        observed?.end("cancelled");
        return;
      }
      const response = await transport.fetch(`/api/link-probe?bytes=${bytes}`, { signal });
      if (response?.ok === false) {
        observed?.end("failed", "unsupported");
        return; // a proxy one release behind has no such route
      }
      received = await asBytes(response);
      // The TRANSFER, never the round trip. The other half is the proxy
      // answering, and adding the two together measures this proxy rather than
      // this link — the error that reported a link which had just carried 8 MB
      // at 38 Mbit/s as 0.11 Mbit/s.
      ms =
        typeof (/** @type {{ transferMs?: number }} */ (response)?.transferMs) === "number"
          ? /** @type {{ transferMs: number }} */ (response).transferMs
          : performance.now() - startedAt;
    } catch {
      observed?.end("failed", "connect-failed");
      // silent-ok: a proxy one release behind has no such route and a channel
      // that is not up cannot be measured. Both mean the same thing — no
      // figure — and the estimate fills from segments as it always did.
      return;
    }
    if (received <= 0 || signal?.aborted) {
      observed?.end(signal?.aborted ? "cancelled" : "failed", "invalid-result");
      return;
    }
    observed?.work("bytes", { provenance: "measured", done: received, reason: "workload-unknown" });
    observed?.end("success");
    recordNetSample(received, ms, transport);
    if (ms >= MIN_SAMPLE_MS) {
      measurable += 1;
    }
    bytes = nextProbeBytes({
      lastBytes: bytes,
      lastMs: ms,
      measurableSoFar: measurable,
      minSampleMs: MIN_SAMPLE_MS
    });
  }
}

/**
 * How many bytes a transport answer carried.
 *
 * @param {unknown} response
 * @returns {Promise<number>}
 */
async function asBytes(response) {
  if (response instanceof ArrayBuffer) {
    return response.byteLength;
  }
  if (ArrayBuffer.isView(response)) {
    return response.byteLength;
  }
  const buffer = await /** @type {{ arrayBuffer?: () => Promise<ArrayBuffer> }} */ (response)
    ?.arrayBuffer?.();
  return buffer instanceof ArrayBuffer ? buffer.byteLength : 0;
}
