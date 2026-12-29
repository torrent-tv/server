/** Bound a proxy snapshot's age at the browser using same-request clock spans. */
export function progressSnapshotAgeRange({ requestStartedAt, responseReceivedAt, requestReceivedAtProxy,
  snapshotAtProxy, responsePreparedAtProxy, requestClockEpoch, snapshotClockEpoch }) {
  return requestSnapshotAgeRange({ requestStartedAt, responseReceivedAt, requestReceivedAtProxy,
    snapshotStartedAtProxy: snapshotAtProxy, snapshotCompletedAtProxy: snapshotAtProxy, responsePreparedAtProxy,
    requestClockEpoch, snapshotClockEpoch });
}

/** Bound a browser-owned capture at response time on the same browser clock. */
export function browserCaptureAgeRange({ requestStartedAt, responseReceivedAt, clockEpoch,
  captureClockEpoch, captureStartedAt, captureCompletedAt }) {
  if (![requestStartedAt, responseReceivedAt, clockEpoch, captureClockEpoch, captureStartedAt,
    captureCompletedAt].every(Number.isFinite) || responseReceivedAt < requestStartedAt ||
      clockEpoch !== captureClockEpoch || captureCompletedAt < captureStartedAt ||
      captureCompletedAt > responseReceivedAt) return null;
  return {
    minimumAgeMs: responseReceivedAt - captureCompletedAt,
    maximumAgeMs: responseReceivedAt - captureStartedAt,
    measuredAtBrowser: responseReceivedAt
  };
}

/** Bound a proxy-owned input through this request's asymmetric transit bounds. */
export function proxyInputAgeRange({ requestStartedAt, responseReceivedAt, requestReceivedAtProxy,
  responsePreparedAtProxy, requestClockEpoch, captureClockEpoch, captureStartedAt, captureCompletedAt }) {
  if (![requestStartedAt, responseReceivedAt, requestReceivedAtProxy, responsePreparedAtProxy,
    requestClockEpoch, captureClockEpoch, captureStartedAt, captureCompletedAt].every(Number.isFinite) ||
      responseReceivedAt < requestStartedAt || responsePreparedAtProxy < requestReceivedAtProxy ||
      requestClockEpoch !== captureClockEpoch || captureCompletedAt < captureStartedAt ||
      captureCompletedAt > responsePreparedAtProxy) return null;
  const roundTripMs = responseReceivedAt - requestStartedAt;
  const minimumAgeMs = responsePreparedAtProxy - captureCompletedAt;
  const maximumAgeMs = roundTripMs - (captureStartedAt - requestReceivedAtProxy);
  if (minimumAgeMs < 0 || maximumAgeMs < minimumAgeMs) return null;
  return { minimumAgeMs, maximumAgeMs, measuredAtBrowser: responseReceivedAt };
}

/** Bound the age of work sampled somewhere inside a proxy-clocked request interval. */
export function requestSnapshotAgeRange({ requestStartedAt, responseReceivedAt, requestReceivedAtProxy,
  snapshotStartedAtProxy, snapshotCompletedAtProxy, responsePreparedAtProxy, requestClockEpoch, snapshotClockEpoch }) {
  if (![requestStartedAt, responseReceivedAt, requestReceivedAtProxy, snapshotStartedAtProxy,
    snapshotCompletedAtProxy, responsePreparedAtProxy].every(Number.isFinite) || responseReceivedAt < requestStartedAt ||
      snapshotStartedAtProxy < requestReceivedAtProxy || snapshotCompletedAtProxy < snapshotStartedAtProxy ||
      responsePreparedAtProxy < snapshotCompletedAtProxy ||
      Number.isFinite(requestClockEpoch) && Number.isFinite(snapshotClockEpoch) && requestClockEpoch !== snapshotClockEpoch) return null;

  const roundTripMs = responseReceivedAt - requestStartedAt;
  const minimumAgeMs = responsePreparedAtProxy - snapshotCompletedAtProxy;
  const maximumAgeMs = roundTripMs - (snapshotStartedAtProxy - requestReceivedAtProxy);
  if (maximumAgeMs < minimumAgeMs) return null;
  return { minimumAgeMs, maximumAgeMs, measuredAtBrowser: responseReceivedAt };
}

/** A transport capture can price a forecast only with two known matching clock identities. */
export function hasCaptureClock(requestClockEpoch, snapshotClockEpoch) {
  return Number.isFinite(requestClockEpoch) && Number.isFinite(snapshotClockEpoch) &&
    requestClockEpoch === snapshotClockEpoch;
}

/** An observation is joinable only by the captured request, revision and clock. */
export function actualSnapshotAge(input) {
  const { requestId, snapshotRequestId, revision, snapshotRevision, requestClockEpoch, snapshotClockEpoch } = input;
  if (requestId == null || snapshotRequestId !== requestId) return { reason: "request-mismatch" };
  if (!Number.isSafeInteger(revision) || revision !== snapshotRevision) return { reason: "revision-mismatch" };
  if (!hasCaptureClock(requestClockEpoch, snapshotClockEpoch)) return { reason: "clock-epoch" };
  if (input.workerRequired && !input.workerBracket) return { reason: "worker-bracket-unavailable" };
  if (![input.requestStartedAt, input.responseReceivedAt, input.requestReceivedAtProxy, input.snapshotStartedAtProxy,
    input.snapshotCompletedAtProxy, input.responsePreparedAtProxy].every(value => Number.isFinite(value) && value >= 0)) return { reason: "invalid-interval" };
  return requestSnapshotAgeRange(input) ?? { reason: "invalid-interval" };
}
