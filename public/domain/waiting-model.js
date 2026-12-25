import { carriesForecast } from "./readiness-gate.js";

/** Present measured playback readiness and buffer facts. */
export class WaitingModel {
  #readiness = null;
  #bufferedAhead = null;
  #frameEndpoint = null;

  /**
   * @param {object} facts
   * @returns {{ etaSeconds: number | null, cushionPercent: number | null,
   *   cushionRemainingSeconds: number | null, encodeSpeedText: null }}
   */
  update(facts = {}) {
    if (Object.hasOwn(facts, "playbackReadiness")) {
      const next = facts.playbackReadiness && typeof facts.playbackReadiness === "object"
        ? facts.playbackReadiness
        : null;
      // An answer that carries no forecast leaves the forecast held; `null`
      // (a superseded action) still replaces it, as the held one describes the
      // old action.
      if (next === null || carriesForecast(next)) {
        this.#readiness = next;
      }
    }
    if (typeof facts.bufferedAhead === "number" && Number.isFinite(facts.bufferedAhead) && facts.bufferedAhead >= 0) {
      this.#bufferedAhead = facts.bufferedAhead;
    }
    if (Object.hasOwn(facts, "frameEndpoint")) {
      const next = facts.frameEndpoint;
      const previous = this.#frameEndpoint;
      const same = next?.action?.id === previous?.action?.id;
      if (!next || !previous || (!same && next.action.startedAt >= previous.action.startedAt) ||
          (same && (next.action.revision > previous.action.revision ||
            (next.action.revision === previous.action.revision && previous.state !== "observed" &&
              previous.state !== "cancelled" && next.at >= previous.at)))) this.#frameEndpoint = next;
    }
    const readiness = this.#readiness;
    const reserve = Number(readiness?.reserveSeconds);
    const proxyBuffer = Number(readiness?.bufferedSeconds);
    const ahead = this.#bufferedAhead ?? (Number.isFinite(proxyBuffer) ? proxyBuffer : null);
    const ready = readiness?.ready === true;
    // Partial proxy estimates do not cover the complete path to an advancing,
    // audio-ready frame. Keep the time unknown until that model exists.
    const point = this.#frameEndpoint?.state === "pending" &&
      this.#frameEndpoint.forecast?.state === "forecast" ? this.#frameEndpoint.forecast.pointMs : null;
    const etaSeconds = Number.isFinite(point) && point >= 0 ? point / 1000 : null;
    const cushionRemainingSeconds = Number.isFinite(reserve) && reserve > 0 && ahead !== null
      ? Math.max(0, reserve - ahead)
      : null;
    const cushionPercent = ready
      ? 100
      : Number.isFinite(reserve) && reserve > 0 && ahead !== null
        ? Math.max(0, Math.min(100, (ahead / reserve) * 100))
        : null;

    return {
      etaSeconds,
      frameEndpoint: this.#frameEndpoint,
      reason: readiness?.reason ?? "forecast-not-received",
      cushionPercent,
      cushionRemainingSeconds,
      encodeSpeedText: null
    };
  }

  /** The old client-side readiness calculation has been removed. */
  reset({ retainFrameEndpoint = false } = {}) {
    this.#readiness = null;
    this.#bufferedAhead = null;
    if (!retainFrameEndpoint) this.#frameEndpoint = null;
  }
}
