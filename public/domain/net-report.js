/**
 * @file Viewer net reporter (client side of adaptive bitrate).
 *
 * The HLS loader records how fast each media segment actually crossed the
 * data channel; this module keeps a short rolling window of those samples
 * and, while a transcode session is active, posts the newest raw transfer
 * measurement and its sample time alongside the existing link estimate and
 * the player's buffer state every 1.5 s
 * (`POST /api/transcode-sessions/:id/net-report`). The proxy's realtime
 * budget uses the report as its viewer-link downshift trigger.
 * The same report carries cumulative bytes and elapsed
 * BUFFER_APPENDING-to-BUFFER_APPENDED acknowledgements, plus per-operation
 * samples from the latest 30 s, grouped by stream and init/media data. It also
 * carries media-fragment bytes, media start time, and load-to-parse elapsed samples.
 * HLS.js load, parse and buffering boundaries are reported as ages on the
 * browser monotonic clock so their overlap remains recoverable.
 *
 * Best-effort telemetry: send failures are ignored, sending stops with the
 * session. The smoothed estimate remains for the quality budget; the playback
 * forecast uses the timestamped transfer samples. Module-level singleton —
 * one playback at a time.
 */

import { FIRST_PROBE_BYTES, nextProbeBytes } from "./transport/link-probe.js";
import { timed } from "./page-timings.js";
import { appendService } from "./append-service.js";
import { fragmentService } from "./fragment-service.js";
import { requestDemand } from "./request-demand.js";

const SAMPLE_WINDOW_MS = 30_000;
const REPORT_INTERVAL_MS = 1_500;
// Keep the existing smoothed estimate for the quality budget. The playback
// forecast receives every positive-duration transfer sample separately.
const MIN_SAMPLE_MS = 50;
const MIN_SAMPLES = 2;
const browserNow = () => performance.timeOrigin + performance.now();

/** @type {Array<{ mbps: number, at: number }>} */
let samples = [];
/** @type {{ timer: ReturnType<typeof setInterval>, send: () => void, abortController: AbortController } | null} */
let active = null;
/** Last smoothed estimate retained for the existing quality report. @type {number | null} */
let lastLinkMbps = null;

/**
 * Newest raw transfer sample. Repeated reports keep its timestamp so the proxy
 * can distinguish a repeated value from a new measurement.
 */
/** @type {{ mbps: number, at: number, startedAt: number, completedAt: number,
 * clockEpoch: number, revision: number, actionId: string | null, generation: number | null } | null} Newest measured transfer. */
let lastLinkReading = null;
let linkSampleRevision = 0;
let reportRevision = 0;

/**
 * Record one completed segment transfer (called by the HLS loader).
 *
 * @param {number} bytes
 * @param {number} ms - TRANSFER time only. Not the round trip: the time the
 *   proxy spent producing the segment belongs to the encoder and describes
 *   nothing about the link. Passing the round trip made a 22 s wait for one
 *   segment read as a 0.11 Mbit/s link on 2026-08-14, minutes after the same
 *   link had carried 8 MB at 38 Mbit/s.
 * @returns {void}
 */
export function recordNetSample(bytes, ms) {
  if (!Number.isFinite(bytes) || bytes <= 0 || !Number.isFinite(ms) || ms <= 0) {
    return;
  }
  const now = browserNow();
  const sample = {
    mbps: (bytes * 8) / (ms / 1000) / 1e6,
    at: now,
    startedAt: now - ms,
    completedAt: now,
    clockEpoch: performance.timeOrigin,
    revision: ++linkSampleRevision,
    actionId: active?.sessionId ?? null,
    generation: typeof active?.getGeneration === "function" ? active.getGeneration() : null
  };
  lastLinkReading = sample;
  if (ms >= MIN_SAMPLE_MS) {
    samples.push(sample);
  }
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
 * Median link throughput (Mbit/s) over the sample window, or null when there
 * is not enough recent material to estimate. Public so callers other than the
 * reporter itself (e.g. the unified download/transcode/delivery ETA in
 * loading.js) can read the CLIENT's own observed delivery speed without a
 * round trip to the proxy — this is the exact figure already posted to it.
 *
 * @returns {number | null}
 */
export function getEstimatedLinkMbps() {
  return medianLinkMbps();
}

/**
 * Newest measured delivery sample, including its age source timestamp, for the
 * proxy's first playback forecast before session reporting can begin.
 *
 * @returns {{ mbps: number, at: number, startedAt: number, completedAt: number,
 * clockEpoch: number, revision: number, actionId: string | null, generation: number | null } | null}
 */
export function getLatestLinkReading() {
  return lastLinkReading ? { ...lastLinkReading } : null;
}

/**
 * The client link measurements needed before a transcode session exists.
 *
 * @returns {{ linkMbps: number, linkSampleAgeMs: number } | null}
 */
export function getEarlyLinkEstimate() {
  const latest = getLatestLinkReading();
  const linkMbps = getEstimatedLinkMbps() ?? latest?.mbps ?? null;
  if (!Number.isFinite(linkMbps) || linkMbps <= 0 || !Number.isFinite(latest?.at)) return null;
  const now = performance.timeOrigin + performance.now();
  return { linkMbps, linkSampleAgeMs: Math.max(0, now - latest.at) };
}

/**
 * Median link throughput over the sample window, or null when there is not
 * enough recent material to estimate.
 *
 * @returns {number | null}
 */
function medianLinkMbps() {
  return medianLinkReading()?.mbps ?? null;
}

/**
 * Current link estimate and the timestamp of its newest contributing sample.
 *
 * @returns {{ mbps: number, at: number } | null}
 */
function medianLinkReading() {
  prune(browserNow());
  if (samples.length < MIN_SAMPLES) {
    return null;
  }
  const sorted = samples.map((sample) => sample.mbps).sort((a, b) => a - b);
  return {
    mbps: sorted[Math.floor(sorted.length / 2)],
    at: Math.max(...samples.map((sample) => sample.at))
  };
}

/**
 * The `requestDemand` of a report: unavailable as the transport or the player
 * says, otherwise the epoch, the moment, the streams and the ledger.
 *
 * @param {object | null} requestStreams - `null` for native HLS.
 * @param {{ requestDemandSnapshot: (now: number) => object }} transport
 * @param {string} epoch
 * @param {number} snapshotNow
 * @returns {object}
 */
function requestDemandOf(requestStreams, transport, epoch, snapshotNow) {
  if (requestStreams === null) return { available: false, reason: "no-player" };
  const ledger = transport.requestDemandSnapshot(snapshotNow);
  if (ledger.available === false) return ledger;
  return { available: true, epoch, snapshotAt: performance.timeOrigin + snapshotNow, ...requestStreams, ...ledger };
}

/**
 * Start reporting for a transcode session. Stops any previous reporter (one
 * playback at a time) and resets the sample window.
 *
 * @param {{ transport: { fetch: (path: string, options?: object) => Promise<unknown> }, sessionId: string, consumerId?: string, getBufferedAheadSec: () => number, getBufferLimitSeconds?: () => number | null, getRequestStreams?: (now: number) => object | null, getPositionSeconds?: () => number | null, getPlaying?: () => boolean, getWaiting?: () => boolean, getPlayingHeight?: () => number, getVisiblePicture?: () => { width: number, height: number } | null }} params
 * @returns {void}
 */
export function startNetReporter({
  transport,
  sessionId,
  reportPath,
  consumerId = "",
  getBufferedAheadSec,
  getBufferLimitSeconds,
  getBufferedRanges,
  getRequestStreams,
  getPositionSeconds,
  getGeneration,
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
  const appendEpochStartedAt = performance.timeOrigin + performance.now();
  reportRevision = 0;
  const abortController = new AbortController();
  let probing = false;
  let lastProbeAt = 0;
  const path = reportPath ?? `/api/transcode-sessions/${encodeURIComponent(sessionId)}/net-report`;
  // Timed whole and in parts — the line it logs, its body, the synchronous part
  // of the send — so a long frame of the page can be matched to them
  // (`page-timings.js`, torrent-tv/meta#178).
  const send = () => timed("net-report:send", sendNow);
  const sendNow = () => {
    const captureStartedAtBrowser = browserNow();
    // The last figure stands when nothing has been measured recently. A viewer
    // who has stopped the picture measures nothing by construction, and their
    // stopping is the fact this report exists to carry — skipping the report
    // for want of a link reading would lose exactly the case that matters.
    const measured = medianLinkMbps();
    if (measured !== null) {
      lastLinkMbps = measured;
    }
    const linkMbps = lastLinkMbps;
    const linkSampleMbps = lastLinkReading?.mbps ?? null;
    const linkSampleAt = lastLinkReading?.at ?? null;
    // THE LINK FIGURE IS ONE FIELD OF THIS REPORT, NOT ITS TICKET. Everything
    // else in it is a fact about the VIEWER — where they are, how much they
    // hold, whether the picture is moving, whether they are blocked on us,
    // whether the page is on screen — and none of it depends on anything having
    // been measured. A page measures its link from completed transfers, so a
    // page that has not yet been delivered a segment has no figure at all; at a
    // cold open that is every page.
    //
    // Skipped for want of it, as it was until 2026-09-14, the page said nothing
    // whatsoever in exactly the phase where its position matters most. Field
    // that day: one transfer completed in the whole session, the median needs
    // two, so every `reportNow()` — the pauses, the starvation, the tab going
    // hidden — returned on this line. The proxy filled the silence by assuming
    // the film was running and placed a viewer who had not seen a frame 146
    // seconds into it.
    let bufferedAheadSec = 0;
    try {
      const value = getBufferedAheadSec();
      bufferedAheadSec = Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
      // silent-ok: the buffered figure is one field of a report whose point is
      // the link speed beside it, and zero is a truthful reading of a buffer
      // that cannot be read. The report still goes.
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
    // Where the picture is. A session is shared by every viewer of a copied
    // stream, and the proxy used to work this out by subtracting the buffer
    // above from its own read head — which is the furthest request of ANY
    // viewer, so with two of them the answer belonged to neither. Saying it
    // outright costs one field.
    let positionSeconds = null;
    try {
      const value = typeof getPositionSeconds === "function" ? getPositionSeconds() : NaN;
      positionSeconds = Number.isFinite(value) && value >= 0 ? value : null;
    } catch {
      // silent-ok: same reasoning as the buffer above — the report still goes,
      // and the proxy falls back to the subtraction for a viewer who states
      // nothing.
    }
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
    // THE QUALITY IS ALWAYS THE AUTOMATIC CHOICE (roadmap item 98): the page
    // has no manual quality. Said on every report, because a proxy treats a page
    // that says nothing as one that picked its size by hand.
    const qualityMode = "auto";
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
    timed("net-report:log", () => console.debug(
      `[torrent-tv] net-report link=${linkMbps === null ? "?" : `${linkMbps.toFixed(2)}Mbps`} buffer=${bufferedAheadSec.toFixed(1)}s` +
        (positionSeconds === null ? "" : ` at=${positionSeconds.toFixed(1)}s`) +
        (playing ? "" : waiting ? " waiting" : " paused") +
        (onScreen ? "" : " off-screen") +
        (inPictureInPicture ? " in-pip" : "")
    ));
    // A paused loader can stop delivering at a segment join. Keep measuring
    // the existing channel while startup waits, rather than extrapolating an
    // old transfer indefinitely. One probe at a time, at the existing sample
    // window cadence, and stop it with this report's session.
    const now = browserNow();
    const sampleAgeMs = Number.isFinite(linkSampleAt) && linkSampleAt <= now ? now - linkSampleAt : null;
    if (waiting && !playing && sampleAgeMs >= SAMPLE_WINDOW_MS &&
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
    const body = timed("net-report:body", () => JSON.stringify({
      bufferedAheadSec,
      ...(getBufferedRanges ? { bufferedRanges: getBufferedRanges() } : {}),
      ...(bufferLimitSeconds === null ? {} : { bufferLimitSeconds }),
      playing,
      waiting,
      onScreen,
      inPictureInPicture,
      qualityMode,
      ...(playingHeight > 0 ? { playingHeight } : {}),
      ...(visiblePicture ? { visiblePicture } : {}),
      ...(consumerId ? { consumerId } : {}),
      ...(getGeneration ? { generation: getGeneration() } : {}),
      captureClockEpoch: performance.timeOrigin,
      captureEpoch: appendEpoch,
      captureEpochStartedAtBrowser: appendEpochStartedAt,
      captureRevision: ++reportRevision,
      captureStartedAtBrowser,
      captureCompletedAtBrowser,
      ...(linkMbps === null ? {} : { linkMbps }),
      ...(linkSampleMbps === null ? {} : { linkSampleMbps }),
      ...(linkSampleAt === null ? {} : { linkSampleAt }),
      ...(linkSampleAt === null ? {} : { linkSampleAgeMs: sampleAgeMs }),
      ...(lastLinkReading ? { linkSampleStartedAtBrowser: lastLinkReading.startedAt,
        linkSampleCompletedAtBrowser: lastLinkReading.completedAt,
        linkSampleActionId: lastLinkReading.actionId,
        linkSampleGeneration: lastLinkReading.generation } : {}),
      ...(lastLinkReading ? { linkSampleClockEpoch: lastLinkReading.clockEpoch,
        linkSampleRevision: lastLinkReading.revision } : {}),
      appendEpoch,
      appendEpochStartedAt,
      appendSnapshotAt: performance.timeOrigin + appendSnapshotNow,
      appendService: appendService.snapshot(appendSnapshotNow),
      fragmentService: fragmentService.snapshot(appendSnapshotNow),
      requestDemand: requestDemandOf(requestStreams, transport, appendEpoch, appendSnapshotNow),
      ...(positionSeconds === null ? {} : { positionSeconds })

    }));
    const sent = timed("net-report:fetch", () => transport.fetch(path, {
      signal: abortController.signal,
      method: "POST",
      waitProcess: "B2",
      headers: { "Content-Type": "application/json" },
      body
    }));
    void Promise.resolve(sent).catch(() => undefined); // best-effort — next tick simply tries again
  };
  const timer = setInterval(send, REPORT_INTERVAL_MS);
  active = { timer, send, abortController, sessionId, getGeneration };
  send();
}

/**
 * Say it now rather than at the next tick.
 *
 * For the facts that are EVENTS: the viewer stopped the picture, or started it
 * again. Waiting up to ten seconds to mention either would leave the proxy
 * working for somebody who is not watching, or not working for somebody who is.
 *
 * @returns {void}
 */
export function reportNow() {
  active?.send?.();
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
 * fills from segments as it always did.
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
export async function measureLink(transport, { signal } = {}) {
  try {
    let bytes = FIRST_PROBE_BYTES;
    let measurable = 0;
    for (let ask = 0; ask < 8 && bytes !== null; ask += 1) {
      const startedAt = performance.now();
      let received = 0;
      let ms = 0;
      try {
        if (signal?.aborted) {
          return;
        }
        const response = await transport.fetch(`/api/link-probe?bytes=${bytes}`, { signal });
        if (response?.ok === false) {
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
        // silent-ok: a proxy one release behind has no such route and a channel
        // that is not up cannot be measured. Both mean the same thing — no
        // figure — and the estimate fills from segments as it always did.
        return;
      }
      if (received <= 0 || signal?.aborted) {
        return;
      }
      recordNetSample(received, ms);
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
  } finally {
    // THE FIGURE IS KEPT, not only its samples. The reporter starts each
    // session with an empty sample window, and the window drops anything older
    // than thirty seconds — so a link measured while the person was still
    // choosing a film was gone by the first report, which said `link=?` until
    // segments arrived (field 2026-10-03). The last figure is what stands while
    // nothing newer has been measured; this is where it is first measured.
    const measured = medianLinkMbps();
    if (measured !== null) {
      lastLinkMbps = measured;
    }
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
