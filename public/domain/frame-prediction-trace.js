import { sameFrameScope } from "./first-advancing-frame.js";

const prerequisites = ["video", "audio", "metadata", "gate", "report", "holds", "permission"];
const operations = [...prerequisites, "presentation"];
// Readiness may carry a proxy model reason. Keep only the bounded codes; a
// source, job or other identifier in a reason is not part of this evidence.
const startupReasons = new Set([
  "startup-work-records-unavailable", "startup-work-identity-invalid", "startup-work-action-mismatch",
  "startup-work-predecessor-unknown", "startup-work-predecessor-unavailable", "startup-work-remaining-unknown",
  "startup-work-service-unknown", "startup-work-service-mismatch", "startup-work-service-lane-unavailable",
  "startup-work-time-unrepresentable", "startup-work-order-invalid", "startup-work-coverage-incomplete", "startup-external-wait"
]);
const modelReasons = new Set([
  ...startupReasons,
  "first-required-media-ranges-unavailable", "source-input-ranges-unavailable", "source-measurement-unavailable",
  "source-arrival-unknown", "download-rate-unavailable", "encoder-input-path-unknown", "encoder-memory-admission-pending",
  "encoder-memory-charge-unavailable", "copy-service-unavailable", "run-open-unavailable", "init-size-unavailable",
  "segment-size-unavailable", "link-rate-unavailable", "fragment-load-to-parse-distribution-unavailable",
  "append-request-to-ack-distribution-unavailable", "video-range-unavailable", "audio-range-unavailable",
  "audio-inventory-unavailable", "metadata-unavailable", "readiness-observation-unavailable", "seek-report-unavailable",
  "hold-release-unavailable", "play-permission-unavailable", "audio-decoder-evidence-unavailable",
  "decode-presentation-service-unavailable", "decode-presentation-forecast-expired", "service-not-advancing"
]);

function modelReason(reason) {
  if (modelReasons.has(reason)) return reason;
  const prefix = typeof reason === "string" ? reason.slice(0, 64).split(":", 1)[0] : null;
  return startupReasons.has(prefix) ? prefix : "model-unavailable";
}

const unavailable = reason => ({ state: "unknown", reason });
const inapplicable = reason => ({ state: "inapplicable", reason });
const known = at => ({ state: "known", at });
const bounded = (minAt, maxAt) => ({ state: "bounded", minAt, maxAt });
const paused = () => ({ state: "external", reason: "externally-paused" });

function endpointAt(at, forecast) {
  const { earliestAt, latestAt, pointMs, releaseEarliestAt, releaseLatestAt, support } = forecast;
  return {
    ...(earliestAt != null ? { earliestAt, latestAt } : {}),
    ...(forecast.state === "forecast" && Number.isFinite(pointMs) ? { pointAt: at + pointMs } : {}),
    ...(releaseEarliestAt != null ? { releaseEarliestAt, releaseLatestAt } : {}),
    ...(support ? { support: { startedAt: support.startedAt, samples: support.samples,
      immediateProbability: support.immediateProbability, minimumMs: support.minimumMs, maximumMs: support.maximumMs } } : {})
  };
}

function factFinish(fact, operation, action, at, forecast) {
  if (!sameFrameScope(action, fact?.scope)) return unavailable("scope-mismatch");
  if (fact.state === "not-required") return inapplicable("not-required");
  if (fact.state === "external") return paused();
  if (fact.state === "done" && Number.isFinite(fact.at) && fact.at >= action.startedAt && fact.at <= at) return known(fact.at);
  if (fact.state === "forecast" && Number.isFinite(fact.earliestAt) && Number.isFinite(fact.latestAt) &&
      fact.earliestAt >= at && fact.latestAt >= fact.earliestAt) {
    return bounded(fact.earliestAt, fact.latestAt);
  }
  if (operation === "presentation" && fact.state === "empirical" && forecast.support) {
    return forecast.state === "forecast" ? bounded(forecast.earliestAt, forecast.latestAt) : unavailable(modelReason(forecast.reason));
  }
  return unavailable(modelReason(fact.reason));
}

function atom(cut, ordinal, operation, fact, action, at, forecast) {
  const presentation = operation === "presentation";
  const finish = factFinish(fact, operation, action, at, forecast);
  const absent = finish.state === "inapplicable";
  const held = finish.state === "known";
  const nonWork = inapplicable(absent ? finish.reason : held ? "already-held" : "not-required");
  // The model joins these facts, not a local work queue or a typed physical
  // service. The empirical presentation clock is the only represented start.
  const start = presentation && fact.state === "empirical" && forecast.support
    ? known(forecast.support.startedAt) : finish.state === "external" || absent ? finish : unavailable("not-observed");
  return {
    cut, ordinal, atom: operation, operation, role: presentation ? "envelope" : "dependency",
    predecessors: { state: "known", atoms: presentation ? [...prerequisites] : [] },
    resource: nonWork, work: nonWork,
    service: presentation && !absent ? unavailable("unsupported-schedule") : nonWork,
    release: finish.state === "external" || absent ? finish : unavailable("not-observed"),
    start, finish,
    binding: absent || held ? nonWork : { state: "unmapped", reason: "missing-identity" }
  };
}

/** Project only the changed publication's existing values, not the player or samples. */
export function writeFramePrediction(stream, { scope, epoch, action, forecastRevision, at, forecast, report,
  required, permission, presentation }) {
  const cut = crypto.randomUUID();
  const facts = { ...required, permission, presentation };
  const rows = operations.map((operation, i) => atom(cut, i + 1, operation, facts[operation], action, at, forecast));
  const state = forecast.state === "forecast" ? "known" : forecast.state;
  const begin = {
    cut, phase: "begin", kind: "browser-frame", scope, epoch,
    captureAt: at, originAt: at, actionOriginAt: action.startedAt, forecastRevision, atoms: rows.length, state,
    ...(state !== "known" ? { reason: state === "external" ? "externally-paused" : modelReason(forecast.reason) } : {}),
    report: { state: report.state, required: report.required,
      ...(report.remainingMs != null ? { remainingMs: report.remainingMs } : {}) },
    endpoint: endpointAt(at, forecast)
  };
  let submitted = 0;
  if (stream.write("prediction-cut", begin)) {
    for (const row of rows) {
      if (!stream.write("prediction-atom", row)) break;
      submitted++;
    }
    if (submitted === rows.length &&
        stream.write("prediction-cut", { phase: "seal", cut, atoms: submitted, state: "complete" })) return;
  }
  stream.write("loss", { reason: "capture-gap", count: Math.max(1, rows.length - submitted) });
  stream.write("prediction-cut", { phase: "seal", cut, atoms: submitted, state: "incomplete", reason: "capture-gap" });
}
