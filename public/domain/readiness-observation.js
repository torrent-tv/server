/**
 * @file When a readiness gate will see that playback is ready (torrent-tv/meta#261).
 *
 * The proxy states when the media and the chosen subtitle are ready; the page learns it only from the answer to a
 * request it sends. This works out which request that will be and when its answer is read, from the request in flight or
 * the next scheduled ask and the time the last answer took. It decides nothing: `readinessVerdict` releases the gates.
 *
 * Pure: every moment is a `performance.now()` value the caller passes in. One object belongs to one gate run, so nothing
 * of a run reaches the next.
 */

import { nextSeekHoldAsk } from "./picture-holds.js";
import { carriesForecast } from "./readiness-gate.js";
import { isSameChoice, namesChoice } from "./subtitle-start.js";

/** How often a gate asks the proxy when nothing brings an ask forward. */
const ASK_EVERY_MS = 1500;
/** How long the start gate waits between two of its passes. */
const CHECK_EVERY_MS = 250;

const TRACE_EVENTS = { start: "C1.observation", seek: "S2.observation" };

/**
 * @typedef {{ earliestMs: number | null, latestMs: number | null, path: string | null, unknown: string | null }} Observation
 *   Milliseconds from the moment of the forecast. `path` is the ask that is forecast to see readiness: `in-flight`,
 *   `event`, `cadence`, `stated-delay` or `read-retry`. With a missing fact `unknown` names it and the rest is null.
 */

/**
 * @param {{ gate: "start" | "seek", log: (line: string) => void,
 *   trace: { event: (name: string, fields: object) => void } }} options
 */
export function observeReadiness({ gate, log, trace, action = null }) {
  const scope = trace.enabled ? trace.actual.observationScope(action) : null;
  const mark = (phase, fields, at) => {
    if (scope) trace.actual.observeCaptured("readiness-observation", phase, { gate, ...fields }, scope, at);
  };
  /** The ask in hand: the request in flight, the scheduled one, or the one already answered (`answered`). */
  let ask = null;
  let waitsForTurn = false;
  let choice = { state: "none" };
  /** The choice when the last request left. */
  let askedChoice = choice;
  /** What the last forecast stated; null once an answer had none, undefined before the first. */
  let stated;
  /** The last measured parts of an answer, null until measured. `proxyMs` is that of a fresh forecast run. */
  let proxyMs = null;
  let transitMs = null;
  let pageMs = null;
  /** The parts of the last answer itself, for the release line. */
  let lastAnswer = { proxyMs: null, transitMs: null, pageMs: null };
  let lastForecast = null;
  let forecastBeforeRequest = null;
  let said = null;
  let over = false;

  /** The first pass of the start gate at or after `dueAt`, when its last pass ended at `from`. */
  function nextCheckAt(from, dueAt) {
    return from + Math.max(1, Math.ceil((dueAt - from) / CHECK_EVERY_MS)) * CHECK_EVERY_MS;
  }

  /** Whether the last forecast was made with another subtitle choice, or waits for a subtitle no longer chosen. */
  function statedForAnotherChoice() {
    return choice.state === "chosen" ? !namesChoice(choice, stated.subtitles) : isPending(stated.subtitles);
  }

  /** @returns {string | null} The first missing fact. */
  function missingFact() {
    if (stated === null) return "readiness-not-stated";
    if (stated && statedForAnotherChoice()) return "subtitle-choice-not-weighed";
    if (waitsForTurn) return "progress-read-ahead";
    if (stated?.unknown) return stated.unknown;
    if (stated && stated.readyAt === null) return "answer-age-unknown";
    if (!stated || ask === null || proxyMs === null || transitMs === null || pageMs === null) return "forecast-run-unmeasured";
    return null;
  }

  /**
   * The ask that sees a ready moment, by the gate's own rule of asking again.
   *
   * @param {number} sentAt - When the ask in hand was or will be sent.
   * @param {number} readyAt
   * @param {number} reachesProxyMs - How long after an ask is sent the proxy's snapshot is taken.
   * @returns {{ sentAt: number, by: string }}
   */
  function askThatSees(sentAt, readyAt, reachesProxyMs) {
    const remainingMs = readyAt - (sentAt + reachesProxyMs);
    if (!ask.answered && remainingMs <= 0) return { sentAt, by: ask.by };
    if (gate === "start") {
      const periodMs = nextCheckAt(sentAt + proxyMs + transitMs + pageMs, sentAt + ASK_EVERY_MS) - sentAt;
      return { sentAt: sentAt + Math.max(1, Math.ceil(remainingMs / periodMs)) * periodMs, by: "cadence" };
    }
    // Each answer that still states a cadence or more is followed by an ask one cadence after it. They are counted, not
    // walked through: the delay comes from the proxy and has no upper bound.
    const periodMs = proxyMs + transitMs + ASK_EVERY_MS;
    const cadences = remainingMs < ASK_EVERY_MS ? 0 : Math.floor((remainingMs - ASK_EVERY_MS) / periodMs) + 1;
    const lastSentAt = sentAt + cadences * periodMs;
    const leftMs = remainingMs - cadences * periodMs;
    if (cadences > 0 && leftMs <= 0) return { sentAt: lastSentAt, by: "cadence" };
    const waitMs = nextSeekHoldAsk({ delaySeconds: leftMs / 1000 }, ASK_EVERY_MS);
    return { sentAt: lastSentAt + proxyMs + transitMs + waitMs, by: leftMs > 0 ? "stated-delay" : "cadence" };
  }

  /** @param {number} now @returns {Observation} */
  function workOut(now) {
    const unknown = missingFact();
    if (unknown !== null) return { earliestMs: null, latestMs: null, path: null, unknown };
    // An ask that is due and not yet sent is sent now at the earliest.
    const sentAt = ask.by === "in-flight" || ask.answered ? ask.at : Math.max(ask.at, now);
    // The snapshot is taken somewhere in the transit, which is not split: the latest finish takes its start, the
    // earliest its end.
    const earliest = askThatSees(sentAt, stated.readyAt.earliest, transitMs);
    const latest = askThatSees(sentAt, stated.readyAt.latest, 0);
    // An answer that takes longer than the last one did is still to come: no finish is before now.
    const finishMs = seen => Math.max(0, seen.sentAt + proxyMs + transitMs + pageMs - now);
    return { earliestMs: finishMs(earliest), latestMs: finishMs(latest), path: latest.by, unknown: null };
  }

  return {
    askEveryMs: ASK_EVERY_MS,
    checkEveryMs: CHECK_EVERY_MS,
    nextCheckAt,

    /** The gate wants an answer; an earlier read may still hold the turn. */
    asking() {
      waitsForTurn = true;
    },

    /**
     * The request left.
     *
     * @param {number} at
     * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} [choiceThen] - The subtitle
     *   choice at that moment, for a request made before this gate.
     */
    sent(at, choiceThen = choice) {
      waitsForTurn = false;
      askedChoice = choiceThen;
      ask = { at, by: "in-flight", answered: false };
      forecastBeforeRequest = lastForecast;
    },

    /**
     * The verdict on an answer was formed.
     *
     * @param {{ at: number, progress: object | null, evaluatedAt: number }} answer - `at` is its receipt.
     */
    answered({ at, progress, evaluatedAt }) {
      if (ask !== null) ask = { ...ask, answered: true };
      const readiness = progress?.playbackReadiness;
      const timing = progress?.readinessTiming;
      const ownProxyMs = Number.isFinite(timing?.proxyMs) ? timing.proxyMs : null;
      const ownTransitMs = ownProxyMs === null ? null : timing.receivedAtMs - timing.requestedAtMs - ownProxyMs;
      lastAnswer = { proxyMs: ownProxyMs, transitMs: ownTransitMs, pageMs: evaluatedAt - at };
      pageMs = lastAnswer.pageMs;
      if (ownTransitMs !== null && ownTransitMs >= 0) transitMs = ownTransitMs;
      if (readiness === null || typeof readiness !== "object") {
        stated = null;
        return;
      }
      // An answer without a forecast leaves the forecast held, as `WaitingModel` does.
      if (!carriesForecast(readiness)) return;
      // The answer that sees readiness is never a kept one, so only a fresh run's time at the proxy describes it.
      if (!readiness.stored && ownProxyMs !== null) proxyMs = ownProxyMs;
      stated = { ...statedReadiness(readiness, timing?.statedAgeRangeMs), subtitles: readiness.subtitles };
    },

    /** The next ask. @param {{ at: number, by: "cadence" | "stated-delay" | "read-retry" }} next */
    scheduled({ at, by }) {
      ask = { at, by, answered: false };
      mark("scheduled", { dueAt: at, reason: by });
    },

    /** An event brought the ask forward. @param {{ at: number, by: "media-arrived" | "buffer-grown" | "subtitle-choice-written" }} event */
    woken({ at, by }) {
      ask = { at, by: "event", answered: false };
      if (!over) {
        trace.event(TRACE_EVENTS[gate], { wokenBy: by });
        mark("woken", { reason: by }, at);
      }
    },

    /**
     * The current subtitle choice (`SubtitlePlayback.startSelection`).
     *
     * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} next
     * @returns {boolean} Whether it is another than when last said.
     */
    subtitleReport(next) {
      const changed = !isSameChoice(next, choice);
      choice = next;
      return changed;
    },

    /**
     * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} next - The current choice.
     * @returns {boolean} Whether it is another than when the last request left, so that the next answer can differ.
     */
    choiceWrittenSinceAsk(next) {
      return !isSameChoice(next, askedChoice);
    },

    /** @param {number} now @returns {Observation} */
    forecast(now) {
      const result = workOut(now);
      if (over) return result;
      lastForecast = { at: now, result };
      if (said === null || said.path !== result.path || said.unknown !== result.unknown) {
        said = result;
        log(`readiness observation ${gate}: path=${result.path ?? "none"} in ${bounds(result) ?? "unknown"} ` +
          `unknown=${result.unknown ?? "none"}`);
        trace.event(TRACE_EVENTS[gate], { ...result });
      }
      return result;
    },

    /** The gate released on its last answer: the forecast made before that request, beside what happened. @param {number} at */
    released(at, evaluation) {
      if (over) return;
      over = true;
      const forecast = forecastBeforeRequest?.result ?? null;
      const actualMs = forecastBeforeRequest === null ? null : at - forecastBeforeRequest.at;
      const stood = (forecast && bounds(forecast)) ?? `unknown=${forecast?.unknown ?? "not-made"}`;
      log(`readiness observed ${gate}: path=${forecast?.path ?? "none"} forecast ${stood} actual ${milliseconds(actualMs)} ` +
        `(proxy ${rounded(lastAnswer.proxyMs)}, transit ${rounded(lastAnswer.transitMs)}, page ${rounded(lastAnswer.pageMs)})`);
      // The gate owns its scheduled work, but the release belongs to the exact evaluated response.
      if (evaluation) trace.actual.observeCaptured("readiness-observation", "released",
        { gate, outcome: "released", request: evaluation.request }, evaluation, at);
      else mark("released", { outcome: "released" }, at);
      trace.event(TRACE_EVENTS[gate], { outcome: "released", ...forecast, actualMs, ...lastAnswer });
    },

    /** The gate ended without observing readiness. @param {string} outcome */
    ended(outcome) {
      if (over) return;
      over = true;
      mark("ended", { outcome });
      trace.event(TRACE_EVENTS[gate], { outcome });
    }
  };
}

/**
 * What a forecast states: the range of its ready moment on the page's clock, null when the age of its delay is not
 * known, or the name of the fact the proxy misses.
 */
function statedReadiness(readiness, age) {
  const { subtitles, delaySeconds, reason } = readiness;
  if (isPending(subtitles) && subtitles.unknown) return { unknown: String(subtitles.unknown), readyAt: null };
  if (!Number.isFinite(delaySeconds)) return { unknown: String(reason ?? "forecast-unavailable"), readyAt: null };
  if (!age) return { unknown: null, readyAt: null };
  const countedFrom = age.measuredAtBrowser + delaySeconds * 1000;
  return { unknown: null, readyAt: { earliest: countedFrom - age.maximumAgeMs, latest: countedFrom - age.minimumAgeMs } };
}

/** Whether the proxy still has to read the chosen subtitle. @param {{ ready?: boolean } | null | undefined} subtitles */
function isPending(subtitles) {
  return Boolean(subtitles) && subtitles.ready !== true;
}

/** @param {Observation} observation */
function bounds({ earliestMs, latestMs }) {
  return earliestMs === null ? null : `${Math.round(earliestMs)}..${Math.round(latestMs)}ms`;
}

/** @param {number | null} value */
function rounded(value) {
  return value === null ? "unknown" : String(Math.round(value));
}

/** @param {number | null} value */
function milliseconds(value) {
  return value === null ? "unknown" : `${Math.round(value)}ms`;
}

/**
 * What the frame of a native seek waits for. A frame that is already buffered is shown while the seek report is still
 * due; without it the media is asked for only after the report.
 *
 * @param {{ targetHeld: boolean, holdTaken: boolean, reportDueAt: number | null, now: number }} seek - `targetHeld`:
 *   the media at the target is buffered; `holdTaken`: the picture is held.
 * @returns {{ waitsFor: "seek-hold" | "nothing" | "seek-report", remainingMs: number | null, reportRemainingMs: number | null }}
 *   `remainingMs` is null for `seek-hold`, whose time is the gate's own forecast; `reportRemainingMs` is null when no
 *   report is due.
 */
export function seekFramePrerequisites({ targetHeld, holdTaken, reportDueAt, now }) {
  const reportRemainingMs = reportDueAt === null ? null : Math.max(0, reportDueAt - now);
  if (holdTaken) return { waitsFor: "seek-hold", remainingMs: null, reportRemainingMs };
  if (targetHeld) return { waitsFor: "nothing", remainingMs: 0, reportRemainingMs };
  return { waitsFor: "seek-report", remainingMs: reportRemainingMs, reportRemainingMs };
}
