import { sameFrameScope } from "./first-advancing-frame.js";

const phases = ["file", "source", "active"];

function validScope(scope) {
  return /^frame-[1-9]\d*$/.test(scope?.action?.id ?? "") &&
    Number.isSafeInteger(scope.action.revision) && scope.action.revision >= 0 &&
    typeof scope.sourceKey === "string" && scope.sourceKey.length > 0 &&
    Number.isSafeInteger(scope.fileIndex) && scope.fileIndex >= 0 &&
    Number.isSafeInteger(scope.playbackEpoch) && scope.playbackEpoch >= 0;
}

function sameScope(left, right) {
  return validScope(left) && validScope(right) && sameFrameScope(left.action, right.action) &&
    left.sourceKey === right.sourceKey && left.fileIndex === right.fileIndex &&
    left.playbackEpoch === right.playbackEpoch &&
    left.transport === right.transport && left.connection === right.connection;
}

/** The present seek's id, or null while no file is open. */
function validSeekId(seekId) {
  return seekId === null || (typeof seekId === "string" && seekId.length > 0);
}

/** One browser-owned request sequence and current evidence across the three read phases. */
export class FrameForecastEvidence {
  #sequence = 0;
  #getScope;
  #onChange;
  #predictionContext;
  #latest = null;

  constructor(getScope, onChange = () => {}, predictionContext = null) {
    this.#getScope = getScope;
    this.#onChange = onChange;
    this.#predictionContext = predictionContext;
  }

  begin(query, { phase, seekId, sourceKey, fileIndex, current = () => true }) {
    const scope = this.#getScope();
    if (!validScope(scope) || !validSeekId(seekId) ||
        !phases.includes(phase) || !current() ||
        (sourceKey !== undefined && scope.sourceKey !== sourceKey) || (fileIndex !== undefined && scope.fileIndex !== fileIndex)) return null;
    const request = { ...scope, action: { ...scope.action }, seekId, phase,
      requestRevision: ++this.#sequence, current };
    query.set("frameAction", request.action.id);
    query.set("frameRevision", String(request.action.revision));
    query.set("frameRequest", String(request.requestRevision));
    return request;
  }

  current(request) {
    return request != null && request.current() && sameScope(request, this.#getScope());
  }

  /** Accept only an answer belonging to the request that made it, never one relabelled on receipt. */
  receive(request, answer, age, capture = null, response = null) {
    if (!this.current(request)) return null;
    const previous = this.#latest?.request;
    if (sameScope(request, previous) && (request.requestRevision <= previous.requestRevision ||
        phases.indexOf(request.phase) < phases.indexOf(previous.phase))) return null;
    const matches = sameFrameScope(request.action, answer?.action) &&
      answer.endpoint === "first-advancing-audio-ready-frame" &&
      answer.requestRevision === request.requestRevision &&
      answer.sourceKey === request.sourceKey && answer.fileIndex === request.fileIndex &&
      answer.seekId === request.seekId && answer.phase === request.phase &&
      answer.pointMs === null && ["unknown", "available"].includes(answer.state);
    const available = matches && answer.state === "available" && age !== null;
    // A replay of an older measurement in a newly answered request is not a
    // new observation on this connection and phase.
    const priorCapture = this.#latest?.capture;
    if (available && sameScope(request, previous) && previous.phase === request.phase &&
        priorCapture?.clockEpoch === capture?.clockEpoch &&
        Number.isFinite(priorCapture?.completedAt) && Number.isFinite(capture?.completedAt) &&
        capture.completedAt < priorCapture.completedAt) return null;
    // A newer unavailable contribution supersedes the older one. Never adopt a
    // partial duration or an unmatched response under the current identity.
    const evidence = { endpoint: "first-advancing-audio-ready-frame",
      action: { id: request.action.id, revision: request.action.revision },
      requestRevision: request.requestRevision, sourceKey: request.sourceKey, fileIndex: request.fileIndex,
      seekId: request.seekId, phase: request.phase, state: available ? "available" : "unknown",
      reason: available ? null : matches && answer.state === "unknown" && typeof answer.reason === "string"
        ? answer.reason : matches ? "proxy-capture-age-unavailable" : "proxy-frame-evidence-unavailable",
      pointMs: null };
    // Keep only the trace's typed receipt, captured here before onChange can
    // publish synchronously. An unmatched replacement carries no provenance.
    // Timing determines whether the prediction input is available. It does
    // not erase the identity of an otherwise matched admitted response.
    const receipt = matches && response
      ? this.#predictionContext?.(response, request) : null;
    this.#latest = { request, evidence, age, capture, ...(receipt ? { receipt } : {}) };
    this.#onChange();
    return evidence;
  }

  latest() {
    return this.#latest && this.current(this.#latest.request) ? this.#latest : null;
  }
}
