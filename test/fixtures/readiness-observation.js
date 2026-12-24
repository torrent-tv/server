/**
 * @file What the tests of the readiness observation share (torrent-tv/meta#261): the module's two exports for the tests
 * that run the page's methods from their text, an answer of the progress request with its timing, and the two log lines
 * read back.
 */

const MODULE = "../../public/domain/readiness-observation.js";

/** The module itself: a test that is about it awaits this and fails there when the module is missing. */
export const loadObservation = () => import(MODULE);

// Undefined while the page has no such module: the methods that do not name them run without them.
export const { observeReadiness, seekFramePrerequisites } = await loadObservation().catch(error => {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});

/**
 * One answer of the progress request as `fetchTranscodeProgress` gives it. The request takes `proxyMs` at the proxy and
 * the rest of its round trip in transit; the proxy states the delay `statedAfterMs` after it received the request.
 *
 * @param {{ requestedAt: number, receivedAt: number, proxyMs: number, statedAfterMs?: number, readiness?: object }} answer
 *   `readiness` is laid over a forecast of a fresh run that is not ready yet.
 */
export function progressAnswer({ requestedAt, receivedAt, proxyMs, statedAfterMs = 0, readiness = {} }) {
  return {
    state: "running",
    playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 30, reserveSeconds: 6,
      subtitles: null, ...readiness },
    readinessTiming: { requestedAtMs: requestedAt, receivedAtMs: receivedAt, proxyMs,
      statedAgeRangeMs: { minimumAgeMs: proxyMs - statedAfterMs, maximumAgeMs: receivedAt - requestedAt - statedAfterMs,
        measuredAtBrowser: receivedAt } }
  };
}

const NUMBER = "(-?\\d+(?:\\.\\d+)?)";

/** The `readiness observation` line, or null for any other line. */
export function observationLine(line) {
  const [, gate, path, unknown] = /readiness observation (start|seek): path=(\S+) .*unknown=(\S+)/.exec(line) ?? [];
  if (gate === undefined) return null;
  const [, earliestMs, latestMs] = new RegExp(` in ${NUMBER}\\.\\.${NUMBER}ms`).exec(line) ?? [];
  return { gate, path, unknown, earliestMs: Number(earliestMs ?? Number.NaN), latestMs: Number(latestMs ?? Number.NaN) };
}

/** The `readiness observed` line of a release, or null for any other line. */
export function observedLine(line) {
  const match = new RegExp(`readiness observed (start|seek): path=(\\S+) forecast ${NUMBER}\\.\\.${NUMBER}ms ` +
    `actual ${NUMBER}ms \\(proxy ${NUMBER}, transit ${NUMBER}, page ${NUMBER}\\)`).exec(line);
  if (match === null) return null;
  const [earliestMs, latestMs, actualMs, proxyMs, transitMs, pageMs] = match.slice(3).map(Number);
  return { gate: match[1], path: match[2], earliestMs, latestMs, actualMs, proxyMs, transitMs, pageMs };
}
