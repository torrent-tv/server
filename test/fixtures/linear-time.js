/**
 * @file What the tests of the server's work on text from outside share: the rule
 * for "the time grows in proportion to the input" and generated input from a
 * fixed seed.
 *
 * An operation is timed at `16n` and at `n`. A linear one takes 16 times as
 * long and a quadratic one 256 times; it passes below 64, their geometric mean.
 * The time is measured by `thread-time.js`.
 */

import assert from "node:assert/strict";
import { GROWTH, LIMIT, timeOf } from "./thread-time.js";

/** Chosen: the least of this many runs is taken at each size. */
const RUNS = 5;

/**
 * @template T
 * @param {(input: T) => unknown} operation
 * @param {(size: number) => T} inputOf
 * @param {number} n
 */
export function assertLinearTime(operation, inputOf, n) {
  const small = inputOf(n);
  const large = inputOf(GROWTH * n);
  let smallMs = Infinity;
  let largeMs = Infinity;
  for (let run = 0; run < RUNS; run += 1) {
    // The long input goes first: the short one is then timed on compiled code.
    largeMs = Math.min(largeMs, timeOf(() => operation(large)));
    smallMs = Math.min(smallMs, timeOf(() => operation(small)));
  }
  assert.ok(largeMs < LIMIT * smallMs,
    `${smallMs.toFixed(4)} ms at ${n} and ${largeMs.toFixed(4)} ms at ${GROWTH * n}: ratio ${(largeMs / smallMs).toFixed(0)}`);
}

/** The same choices on every run (mulberry32). */
export function seededRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit) => Math.floor(next() * limit);
  const pick = (list) => list[below(list.length)];
  const text = (parts, most) => Array.from({ length: below(most + 1) }, () => pick(parts)).join("");
  return { below, pick, text };
}
