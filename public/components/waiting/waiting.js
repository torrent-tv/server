import { waitTrace } from "../../domain/wait-trace.js";
import { LOADING_EVENTS, PLAYER_EVENTS, PROXY_EVENTS, WAITING_EVENTS } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";
import { APP_STATE, isWaiting } from "../../domain/app-state.js";
import { formatWaitingText, hasReasonText, UNCONFIRMED_TEXT } from "../../domain/waiting-text.js";
import { WaitingModel } from "../../domain/waiting-model.js";
import { carriesForecast, readinessVerdict } from "../../domain/readiness-gate.js";

/**
 * The waiting overlay's text.
 *
 * **Nobody tells this component what to display.** It subscribes to facts —
 * measurements as they are taken, and the name of the step the pipeline is on —
 * accumulates them, and rebuilds its own text from them. That is the whole
 * design, and it is not a matter of taste: the previous shape, where callers
 * handed it finished text, produced the same defect three times. A caller took
 * what the overlay had just rendered and passed it back as the step; every
 * later render appended its own rows to that; the line grew by two or three
 * rows a pass until it ran off the screen. Measured 2026-08-09 at 53 rows.
 *
 * Removing the render's return value would have stopped that one path. Removing
 * the ABILITY to hand it text stops the class: there is no longer any way to
 * say "display this". There is only "this was measured" and "this step began",
 * and what those add up to on screen is this component's business alone.
 *
 * The words themselves are made by `domain/waiting-text.js`, which is pure and
 * tested; this class is the subscription and the element, nothing more.
 */
export class WaitingOverlay {
  static SELECTOR = {
    text: "#player__buffering-peers",
    overlay: "#player__buffering",
    player: "#player"
  };

  #text;
  #overlay;
  #player;
  #facts = pageFacts();
  #lastVisibleEstimate = null;

  /**
   * Everything measured so far about the current wait. Fields arrive
   * independently and at different rates — peers every second and a half, the
   * cushion four times a second — so they accumulate here rather than each
   * event having to carry the whole picture.
   *
   * @type {import("../../domain/waiting-text.js").WaitingMeasurements}
   */
  #measurements = {};

  /** Presents the proxy's forecast; it does not make a playback decision. @type {WaitingModel} */
  #model = new WaitingModel();

  /** @type {number | null} Latest reading from the component that owns the element. */
  #bufferedAhead = null;
  #timer = null;
  #waitSequence = 0;
  #waitStartedAt = null;
  #waitFileIndex = null;
  #wasWaiting = false;
  #awaitingFirstPresentedFrame = false;
  #lastRenderedText = null;
  /** Reasons already said in the current wait to have no text of their own. @type {Set<string>} */
  #unmappedReasonsSaid = new Set();
  /** @type {number | null} When the last forecast of the current wait arrived. */
  #forecastHeldAt = null;
  /** True once the current run of answers without a forecast has been said. */
  #noForecastSaid = false;

  /**
   * The step the pipeline named, if it named one. A seek runs no pipeline step,
   * so on a seek this stays empty and the step is worked out from the numbers
   * instead — otherwise three different waits (pieces, the encoder being moved,
   * the first segment out of it) look identical on screen.
   *
   * @type {string}
   */
  #pipelineStep = "";

  constructor() {
    this.#text = document.querySelector(WaitingOverlay.SELECTOR.text);
    this.#overlay = document.querySelector(WaitingOverlay.SELECTOR.overlay);
    this.#player = document.querySelector(WaitingOverlay.SELECTOR.player);
    if (!this.#text) {
      return;
    }
    document.addEventListener(PROXY_EVENTS.MEASURED, this.#onProxyMeasured);
    document.addEventListener(LOADING_EVENTS.FILE_CHOSEN, this.#onFileChosen);
    document.addEventListener(PLAYER_EVENTS.BUFFER, this.#onBuffer);
    document.addEventListener(PLAYER_EVENTS.FRAME_ENDPOINT, this.#onFrameEndpoint);
    document.addEventListener(WAITING_EVENTS.STEP, this.#onStep);
    this.#facts.listen(["state"], () => {
      this.#onStateChanged();
      this.#render();
    });
  }

  get #state() {
    return this.#facts.get("state");
  }

  /**
   * New measurements. Only the fields present are touched; a field explicitly
   * set to `undefined` is forgotten, which is how a measurement that stops
   * applying (the download window closing) leaves the screen.
   *
   * @param {CustomEvent} event
   */
  /**
   * The proxy answered with its forecast and the current source measurements.
   *
   * @param {CustomEvent} event
   */
  #onProxyMeasured = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const downloadStats = detail?.downloadStats ?? null;
    const transcodeProgress = detail?.transcodeProgress ?? null;
    const readiness = detail?.playbackReadiness;
    // The proxy says an answer carries no forecast (`forecast-running`,
    // `viewer-not-waiting`): the overlay keeps the forecast it holds, with its
    // reason, cushion and output paths, rather than reading the stub as one.
    const noForecast = readiness !== null && typeof readiness === "object" && !carriesForecast(readiness);
    const forecastGiven = detail !== null && Object.hasOwn(detail, "playbackReadiness") && !noForecast;
    const unified = this.#model.update({
      ...(forecastGiven ? { playbackReadiness: readiness } : {}),
      bufferedAhead: this.#bufferedAhead ?? undefined
    });
    const needed = downloadStats?.resumeNeededBytes;
    const got = downloadStats?.resumeDownloadedBytes;
    const usable = transcodeProgress && transcodeProgress.state !== "failed";
    const readinessUnavailable = usable &&
      readinessVerdict({ readiness }).reason === "forecast-version-unsupported";
    // Download and processing can be active concurrently.
    const downloading = typeof needed === "number" && typeof got === "number"
      ? got < needed
      : readiness?.ready !== true;
    Object.assign(this.#measurements, {
      peers: downloading ? downloadStats?.numPeers : undefined,
      seeders: downloading ? downloadStats?.trackerSeeders : undefined,
      neededBytes: downloading ? needed : undefined,
      downloadedBytes: downloading ? got : undefined,
      operations: forecastGiven ? readiness?.operations : this.#measurements.operations,
      downloadBytesPerSecond: downloading ? downloadStats?.downloadSpeed : undefined,
      remainingBytes: downloading && typeof needed === "number" && typeof got === "number"
        ? Math.max(0, needed - got)
        : undefined,
      cushionPercent: usable ? unified.cushionPercent ?? undefined : undefined,
      cushionRemainingSeconds: usable ? unified.cushionRemainingSeconds ?? undefined : undefined,
      etaSeconds: unified.etaSeconds ?? undefined,
      frameDeadline: unified.deadline,
      frameAction: unified.frameEndpoint?.action,
      forecastRevision: unified.frameEndpoint?.forecastRevision,
      readinessReason: unified.reason,
      readinessUnavailable
    });
    if (forecastGiven) {
      // `null` is a superseded action: the model holds nothing after it.
      this.#forecastHeldAt = carriesForecast(readiness) ? performance.now() : null;
      this.#noForecastSaid = false;
    } else if (noForecast && !this.#noForecastSaid) {
      this.#noForecastSaid = true;
      console.debug(this.#forecastHeldAt === null
        ? `[wait-text] no forecast held: the answer carries none (${readiness.reason})`
        : `[wait-text] kept the forecast held for ${((performance.now() - this.#forecastHeldAt) / 1000).toFixed(1)}s: ` +
          `the answer carries none (${readiness.reason})`);
    }
    // The line is said only for an answer that keeps the wait and whose line is
    // the unconfirmed text: a ready answer releases the wait (its text is not a
    // wait the overlay explains), and the update text, an estimate or a text of
    // the reason's own take the line otherwise.
    const showsUnconfirmed = readiness?.ready !== true && !readinessUnavailable && typeof unified.etaSeconds !== "number" &&
      !hasReasonText(unified.reason);
    if (showsUnconfirmed && !this.#unmappedReasonsSaid.has(unified.reason)) {
      this.#unmappedReasonsSaid.add(unified.reason);
      console.debug(`[wait-text] reason ${unified.reason} has no text of its own; shown as "${UNCONFIRMED_TEXT}"`);
    }
    this.#applyStep();
    this.#render();
  };

  /**
   * The player measured its own element.
   *
   * @param {CustomEvent} event
   */
  #onBuffer = (event) => {
    const ahead = event instanceof CustomEvent ? event.detail?.bufferedAhead : null;
    if (typeof ahead !== "number") {
      return;
    }
    this.#bufferedAhead = ahead;
    this.#measurements.bufferedSeconds = ahead;
    const unified = this.#model.update({ bufferedAhead: ahead });
    this.#measurements.cushionPercent = unified.cushionPercent ?? undefined;
    this.#measurements.cushionRemainingSeconds = unified.cushionRemainingSeconds ?? undefined;
    this.#measurements.etaSeconds = unified.etaSeconds ?? undefined;
    this.#measurements.readinessReason = unified.reason;
    this.#applyStep();
    this.#render();
  };

  /**
   * The pipeline moved to a named step.
   *
   * @param {CustomEvent} event
   */
  #onStep = (event) => {
    const value = event instanceof CustomEvent ? event.detail?.value : "";
    this.#pipelineStep = typeof value === "string" ? value : "";
    this.#applyStep();
    this.#render();
  };

  /**
   * A wait that has ended takes its measurements with it. Otherwise the next
   * one opens showing the last one's peers and the last one's estimate for a
   * second and a half, until its own first poll answers.
   */
  #onStateChanged = () => {
    const state = this.#state;
    const waiting = isWaiting(state);
    if (waiting && !this.#wasWaiting && !this.#awaitingFirstPresentedFrame) {
      this.#waitSequence += 1;
      waitTrace.actual.overlay(this.#waitSequence);
      this.#unmappedReasonsSaid.clear();
      this.#forecastHeldAt = null;
      this.#noForecastSaid = false;
      this.#waitStartedAt = performance.now();
      this.#waitFileIndex = null;
      this.#awaitingFirstPresentedFrame = true;
      this.#lastRenderedText = null;
      console.debug(`[wait-start] wait=${this.#waitSequence} startedAt=${this.#waitStartedAt.toFixed(3)}ms state=${state}`);
    }
    if (!waiting && state !== APP_STATE.ADVANCING) {
      this.#awaitingFirstPresentedFrame = false;
      this.#waitFileIndex = null;
    }
    this.#wasWaiting = waiting;
    if (isWaiting(state) || state === APP_STATE.PAUSED) {
      return;
    }
    this.#model.reset({ retainFrameEndpoint: state === APP_STATE.ADVANCING });
    this.#forecastHeldAt = null;
    this.#noForecastSaid = false;
    this.#bufferedAhead = null;
    this.#measurements = {};
    if (state === APP_STATE.ADVANCING && this.#awaitingFirstPresentedFrame) {
      const current = this.#model.update();
      this.#measurements.etaSeconds = current.etaSeconds ?? undefined;
      this.#measurements.frameDeadline = current.deadline;
      this.#measurements.frameAction = current.frameEndpoint?.action;
      this.#measurements.forecastRevision = current.frameEndpoint?.forecastRevision;
    }
    this.#pipelineStep = "";
    this.#render();
  };

  /** @param {CustomEvent} event */
  #onFileChosen = (event) => {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const fileIndex = Number.isSafeInteger(detail?.fileIndex) ? detail.fileIndex : null;
    if (detail?.originalOpen !== true && this.#awaitingFirstPresentedFrame && this.#waitFileIndex === fileIndex) {
      return;
    }
    this.#model.reset({ retainFrameEndpoint: true });
    this.#bufferedAhead = null;
    this.#measurements = {};
    this.#pipelineStep = "";
    this.#waitSequence += 1;
    waitTrace.actual.overlay(this.#waitSequence);
    this.#unmappedReasonsSaid.clear();
    this.#forecastHeldAt = null;
    this.#noForecastSaid = false;
    this.#waitStartedAt = Number.isFinite(detail?.startedAt) ? detail.startedAt : performance.now();
    this.#waitFileIndex = fileIndex;
    this.#awaitingFirstPresentedFrame = true;
    this.#lastRenderedText = null;
    console.debug(`[wait-start] wait=${this.#waitSequence} startedAt=${this.#waitStartedAt.toFixed(3)}ms ` +
      `fileIndex=${fileIndex ?? "-"}${detail?.originalOpen === true ? " originalOpen=true" : ""}`);
  };

  #traceDisplay = null;
  #lastTraceRender = null;

  #observeDisplay(current, visible, estimate, label) {
    if (!waitTrace.enabled) return;
    const endpoint = current.frameEndpoint;
    const action = endpoint?.action;
    const prior = this.#traceDisplay;
    const at = waitTrace.now();
    const same = mark => mark != null && action != null && mark.action.id === action.id && mark.action.revision === action.revision;
    const write = (phase, mark, fields) => waitTrace.actual.observeCaptured("display-observation", phase,
      { forecastRevision: mark.forecastRevision, deadline: mark.deadline, ...fields,
        overlaySequence: mark.overlaySequence, paintObserved: false }, mark.scope, at);

    if (endpoint?.state === "observed" && same(this.#lastTraceRender) &&
        this.#lastTraceRender.at > endpoint.observed?.frameAt) {
      write("miss", this.#lastTraceRender, { frameAt: endpoint.observed.frameAt, reason: "render-after-frame" });
      this.#lastTraceRender = null;
    }
    const positive = Number.isFinite(estimate) && estimate > 0;
    const phase = visible ? "rendered" : "unshown";
    if (prior?.phase === "rendered" && (!visible || !same(prior) || prior.forecastRevision !== endpoint?.forecastRevision ||
        prior.overlaySequence !== this.#waitSequence)) {
      write("cleared", prior, { visible: false, reason: at >= prior.deadline ? "expired" :
        endpoint?.state === "observed" ? "frame-observed" : visible ? "superseded" : "hidden" });
    }
    if (!action || endpoint.state === "observed" || endpoint.state === "cancelled") {
      this.#traceDisplay = null;
      if (!same(this.#lastTraceRender)) this.#lastTraceRender = null;
      return;
    }
    const reason = positive ? (visible ? null : label ? "overlay-hidden" : "numeric-line-replaced") :
      endpoint.forecast?.reason ?? (Number.isFinite(prior?.deadline) && at >= prior.deadline ? "expired" : "no-number");
    const mark = { action, scope: waitTrace.actual.observationScope(action), overlaySequence: this.#waitSequence, phase, at, forecastRevision: endpoint.forecastRevision, deadline: current.deadline,
      label: positive ? label : null, reason };
    if (same(prior) && prior.phase === phase && prior.forecastRevision === mark.forecastRevision && prior.overlaySequence === mark.overlaySequence &&
        prior.label === mark.label && prior.reason === reason) return;
    this.#traceDisplay = mark;
    if (visible) this.#lastTraceRender = mark;
    write(phase, mark, { rawSeconds: positive ? estimate : null, label: mark.label, reason, visible: Boolean(visible) });
  }

  #onFrameEndpoint = (event) => {
    const endpoint = event.detail;
    const unified = this.#model.update({ frameEndpoint: endpoint });
    this.#measurements.etaSeconds = unified.etaSeconds ?? undefined;
    this.#measurements.frameDeadline = unified.deadline;
    this.#measurements.frameAction = unified.frameEndpoint?.action;
    this.#measurements.forecastRevision = unified.frameEndpoint?.forecastRevision;
    if (unified.frameEndpoint === endpoint && (endpoint?.state === "observed" || endpoint?.state === "cancelled")) {
      this.#awaitingFirstPresentedFrame = false;
      this.#waitStartedAt = null;
      this.#waitFileIndex = null;
    }
    this.#render();
  };

  /**
   * The pipeline step, or the proxy readiness model's state.
   *
   * @returns {void}
   */
  #applyStep() {
    const step = this.#pipelineStep.length > 0
      ? this.#pipelineStep
      : undefined;
    if (typeof step === "string" && step.length > 0) {
      this.#measurements.stage = step;
    } else {
      delete this.#measurements.stage;
    }
  }

  #refreshWhileVisible(counting, estimate) {
    // One timer belongs to the currently rendered state, never to an action
    // or to the response that supplied its estimate. A prepared native seek
    // can start an advancing tail without entering any waiting state.
    if (!counting) {
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = null;
      return;
    }
    if (this.#timer !== null) return;
    // Spend at most four percent of the predicted remaining time on stale text.
    const delay = typeof estimate === "number" && estimate > 0
      ? Math.min(100, Math.max(1, estimate * 40)) : 100;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#render();
    }, delay);
  }

  #render() {
    const current = this.#model.update();
    this.#measurements.etaSeconds = current.etaSeconds ?? undefined;
    this.#measurements.frameDeadline = current.deadline;
    this.#measurements.frameAction = current.frameEndpoint?.action;
    this.#measurements.forecastRevision = current.frameEndpoint?.forecastRevision;
    const text = formatWaitingText(this.#measurements);
    const estimate = this.#measurements.etaSeconds;
    const numeric = typeof estimate === "number" && Number.isFinite(estimate) && estimate > 0;
    // In a waiting state the existing gate owns the spinner. In ADVANCING the
    // only reason to keep the overlay visible is a supported pending endpoint;
    // it has no influence on the player's permission to play. Convey that
    // presentation fact to the player, whose state listener may run after ours.
    const tail = this.#state === APP_STATE.ADVANCING && numeric;
    this.#refreshWhileVisible(isWaiting(this.#state) || tail, estimate);
    if (this.#overlay) {
      this.#overlay.toggleAttribute("data-frame-countdown", tail);
      this.#overlay.hidden = !(isWaiting(this.#state) || tail);
    }
    if (text !== this.#lastRenderedText) {
      // `replaceChildren` avoids accumulating the previously rendered rows.
      this.#text.replaceChildren(text);
      this.#text.style.visibility = text.length > 0 ? "visible" : "hidden";
      this.#lastRenderedText = text;
    }
    const visible = numeric && this.#overlay && !this.#overlay.hidden && this.#player && !this.#player.hidden &&
      this.#text.style.visibility !== "hidden";
    if (waitTrace.enabled) {
      const label = numeric && !this.#measurements.readinessUnavailable ? text.split("\n").at(-1) : null;
      this.#observeDisplay(current, visible && label !== null, estimate, label);
    }
    if (!visible) {
      this.#lastVisibleEstimate = null;
      return;
    }
    const estimateKey = `${this.#waitSequence}:${current.frameEndpoint?.action.id}:${current.frameEndpoint?.action.revision}:` +
      `${current.frameEndpoint?.forecastRevision}:${current.deadline}:${text}`;
    if (estimateKey !== this.#lastVisibleEstimate) {
      this.#lastVisibleEstimate = estimateKey;
      console.debug(`[wait-estimate] wait=${this.#waitSequence} renderedAt=${performance.now().toFixed(3)}ms ` +
        `elapsedMs=${this.#waitStartedAt === null ? "?" : (performance.now() - this.#waitStartedAt).toFixed(3)} ` +
        `seconds=${estimate.toFixed(6)} reason=${this.#measurements.readinessReason ?? "unknown"} ` +
        `action=${this.#measurements.frameAction?.id ?? "-"} attempt=${this.#measurements.frameAction?.revision ?? "-"} ` +
        `forecastRevision=${this.#measurements.forecastRevision ?? "-"} deadline=${this.#measurements.frameDeadline ?? "unknown"} ` +
        `label=${JSON.stringify(text.split("\n").at(-1))}`);
    }
  }
}

function bootstrapWaitingOverlay() {
  new WaitingOverlay();
}

if (document.readyState !== "loading") {
  bootstrapWaitingOverlay();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapWaitingOverlay, { once: true });
}
