import { carriesForecast } from "./readiness-gate.js";

/** Present measured playback readiness and buffer facts. */
export class WaitingModel {
  #readiness = null;
  #bufferedAhead = null;
  #frameEndpoint = null;
  #frameOrder = null;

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
      const previous = this.#frameOrder;
      const same = next?.action?.id === previous?.action?.id;
      const valid = next?.action && typeof next.action.id === "string" && Number.isFinite(next.action.startedAt) &&
        Number.isSafeInteger(next.action.revision) && next.action.revision >= 0 &&
        Number.isSafeInteger(next.forecastRevision) && next.forecastRevision >= 0 && Number.isFinite(next.at);
      const laterAction = !same && previous && /^frame-\d+$/.test(next?.action?.id ?? "") &&
        /^frame-\d+$/.test(previous.action.id)
        ? Number(next.action.id.slice(6)) > Number(previous.action.id.slice(6))
        : !same && next?.action?.startedAt > previous?.action?.startedAt;
      if (next === null || (valid && (!previous || laterAction ||
          (same && (next.action.revision > previous.action.revision ||
            (next.action.revision === previous.action.revision && previous.state !== "observed" &&
              previous.state !== "cancelled" && next.forecastRevision > previous.forecastRevision)))))) {
        this.#frameEndpoint = next;
        if (next) this.#frameOrder = next;
        else if (previous) this.#frameOrder = { ...previous, state: "cancelled" };
      }
    }
    const readiness = this.#readiness;
    const reserve = Number(readiness?.reserveSeconds);
    const proxyBuffer = Number(readiness?.bufferedSeconds);
    const ahead = this.#bufferedAhead ?? (Number.isFinite(proxyBuffer) ? proxyBuffer : null);
    const ready = readiness?.ready === true;
    // The full endpoint owns its original browser mark. A repeated answer or
    // a rendering tick neither extends it nor turns an unobserved expiry into zero.
    const endpoint = this.#frameEndpoint;
    const point = endpoint?.state === "pending" && endpoint.forecast?.state === "forecast"
      ? endpoint.forecast.pointMs : null;
    const deadline = Number.isFinite(point) && point > 0 && Number.isFinite(endpoint?.at) && endpoint.at <= performance.now()
      ? endpoint.at + point : null;
    const remaining = deadline === null ? null : deadline - performance.now();
    const etaSeconds = Number.isFinite(remaining) && remaining > 0 ? remaining / 1000 : null;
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
      deadline: etaSeconds === null ? null : deadline,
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
    if (!retainFrameEndpoint) {
      this.#frameEndpoint = null;
    }
  }
}
