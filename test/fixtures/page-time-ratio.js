/**
 * @file The time test of torrent-tv/meta#584: how much longer a call takes on an input 16 times larger. Linear work
 * gives about 16 and quadratic about 256; the bound is their geometric mean.
 *
 * The time is measured by `thread-time.js`.
 */

import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { GROWTH, LIMIT, timeOfArranged } from "./thread-time.js";

// chosen: how many runs "the least of several runs" takes.
const RUNS = 5;
// chosen: a backstop only, so that a call that would take minutes fails instead of holding the run.
const BACKSTOP_MS = 10_000;

/**
 * Passes when the least time at `16n` is below 64 times the least time at `n`.
 *
 * @param {{ n: number, prepare: (size: number) => (() => unknown) | Promise<() => unknown>, runs?: number }} timing -
 *   `prepare` builds the input of one call, outside the timed part, and returns the timed call.
 */
export async function assertTimeInProportion({ n, prepare, runs = RUNS }) {
  const timed = (size) => timeOfArranged(async () => prepare(size));
  let large = Infinity;
  let small = Infinity;
  for (let run = 0; run < runs; run += 1) {
    // The long input goes first: the short one is then timed on compiled code.
    large = Math.min(large, await timed(n * GROWTH));
    small = Math.min(small, await timed(n));
  }
  assert.ok(large < LIMIT * small,
    `${n * GROWTH} took ${large.toFixed(3)} ms and ${n} took ${small.toFixed(3)} ms: ratio ` +
    `${(large / small).toFixed(0)}, bound ${LIMIT}`);
}

/**
 * Makes a synchronous call and stops it after the backstop, which the runner's own `timeout` cannot do.
 *
 * @template T
 * @param {() => T} call
 * @returns {T}
 */
export function withinBackstop(call) {
  return runInNewContext("call()", { call }, { timeout: BACKSTOP_MS });
}
