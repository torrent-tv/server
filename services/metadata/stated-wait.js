/**
 * @file How long a metadata or subtitle provider is left alone when it states
 * a wait: what it states, up to {@link LONGEST_STATED_WAIT_MS}.
 */

import { providerOutcome } from "./provider-diagnostics.js";

/**
 * Longest wait applied to a provider, in milliseconds: the one the server
 * already applies to a used-up download quota that names no reset.
 */
export const LONGEST_STATED_WAIT_MS = 24 * 60 * 60_000;

/**
 * One stated value as a moment.
 *
 * @param {unknown} stated - A number of seconds or a date as text, or a moment in ms.
 * @param {number} now
 * @returns {number | null} `null` when it is empty, negative, infinite or unreadable.
 */
function momentOf(stated, now) {
  let moment = stated;
  if (typeof stated === "string") {
    const text = stated.trim();
    if (!text) return null;
    const seconds = Number(text);
    // A negative number is checked here: `Date.parse` reads some as a year.
    if (seconds < 0) return null;
    moment = Number.isNaN(seconds) ? Date.parse(text) : now + seconds * 1000;
  }
  return Number.isFinite(moment) && moment >= 0 ? moment : null;
}

/**
 * The moment a stated wait ends.
 *
 * @param {unknown} stated - One value of {@link momentOf}, or our own list of them
 *   for an answer with several headers, of which the latest end counts. A value
 *   a provider sent is passed inside a list, so that an array is not read as one.
 * @param {number} now
 * @param {string} [provider] - Named in the log line of a shortened wait.
 * @returns {number | null} In ms, at most {@link LONGEST_STATED_WAIT_MS} after
 *   `now`; `null` when no wait is stated.
 */
export function statedWaitEnd(stated, now, provider) {
  const moments = [stated].flat().map(value => momentOf(value, now)).filter(moment => moment !== null);
  if (!moments.length) return null;
  const end = moments.reduce((latest, moment) => Math.max(latest, moment));
  const longest = now + LONGEST_STATED_WAIT_MS;
  if (end <= longest) return end;
  providerOutcome(provider, "pause", { statedWaitSeconds: (end - now) / 1000, waitSeconds: LONGEST_STATED_WAIT_MS / 1000 });
  return longest;
}
