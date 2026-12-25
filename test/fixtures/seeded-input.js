/** @file Generated input with a fixed seed, so that a failing comparison can be run again. */

/**
 * @param {number} seed
 * @returns {{ int: (below: number) => number, chance: (share: number) => boolean, pick: <T>(list: T[]) => T,
 *   list: <T>(longest: number, make: (index: number) => T) => T[],
 *   text: (longest: number, pieces: string[]) => string }}
 */
export function seeded(seed) {
  let state = seed >>> 0;
  // mulberry32
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below) => Math.floor(next() * below);
  const chance = (share) => next() < share;
  const pick = (list) => list[int(list.length)];
  const list = (longest, make) => Array.from({ length: int(longest + 1) }, (_value, index) => make(index));
  const text = (longest, pieces) => list(longest, () => pick(pieces)).join("");
  return { int, chance, pick, list, text };
}
