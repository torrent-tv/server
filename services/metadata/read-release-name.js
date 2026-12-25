/**
 * @file Release names read for requests: one per turn of the event loop, over
 * all requests.
 *
 * `parseReleaseName` is synchronous and its time grows faster than the length
 * of the name, so a list of names read in one go holds every viewer. One queue
 * for the whole process: waiting for the next turn alone would let every
 * request read a name in the same turn.
 */

import { setImmediate as nextTurn } from "node:timers/promises";
import { parseReleaseName } from "./release-name.js";
import { MAX_NAME_LENGTH } from "./title.js";

let previous = Promise.resolve();
let longestMs = 0;

/** Reads one name, and logs a reading longer than every one before it. */
function timedReading(name) {
  const started = performance.now();
  const reading = parseReleaseName(name);
  const elapsedMs = performance.now() - started;
  if (elapsedMs > longestMs) {
    longestMs = elapsedMs;
    console.log(`[metadata] release name read in ${elapsedMs.toFixed(1)} ms (${name.length} characters), the longest since start`);
  }
  return reading;
}

/**
 * One release name, read in a turn of its own. A name longer than
 * `MAX_NAME_LENGTH` is read as an empty one.
 *
 * @param {unknown} raw
 * @returns {Promise<import("./release-name.js").ReleaseName>}
 */
export function readReleaseName(raw) {
  const name = String(raw ?? "");
  const reading = previous.then(() => nextTurn()).then(() => timedReading(name.length > MAX_NAME_LENGTH ? "" : name));
  previous = reading.catch(() => {});
  return reading;
}

/**
 * Names read one after another, so that concurrent requests take turns name by
 * name.
 *
 * @param {unknown[]} raws
 * @returns {Promise<import("./release-name.js").ReleaseName[]>}
 */
export async function readReleaseNames(raws) {
  const readings = [];
  for (const raw of raws) readings.push(await readReleaseName(raw));
  return readings;
}
