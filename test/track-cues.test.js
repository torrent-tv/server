/**
 * @file The lines of one text track, changed by what differs (torrent-tv/meta#574, stage 4), over a track whose list of cues
 * cannot be read, as a browser's while the track is off.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { line } from "./fixtures/material-stores.js";

const module = await import("../public/domain/track-cues.js").catch((missing) => ({ missing }));

/** The lines of one track and what it holds. `refuses` names a text the browser takes no cue of. */
function trackOf({ refuses = null } = {}) {
  assert.equal(module.missing, undefined, `public/domain/track-cues.js does not load: ${module.missing?.message}`);
  globalThis.VTTCue = class {
    constructor(startTime, endTime, text) {
      if (text === refuses) throw new TypeError("refused");
      Object.assign(this, { startTime, endTime, text });
    }
  };
  const held = [];
  const track = {
    get cues() { return null; },
    addCue: (cue) => { held.push(cue); },
    removeCue: (cue) => {
      assert.ok(held.includes(cue), "only a cue of the track is taken out");
      held.splice(held.indexOf(cue), 1);
    }
  };
  return { lines: new module.TrackCues(track), held, shown: () => held.map(({ startTime, endTime, text }) => [startTime, endTime, text]) };
}

test("the lines are in the track with their times and texts (AC 4.1)", () => {
  const { lines, shown } = trackOf();
  assert.deepEqual(lines.show([line(1, "One"), line(4.25, "Two\nrows", 6)]), { added: 2, removed: 0, changed: 0 });
  assert.deepEqual(shown(), [[1, 3, "One"], [4.25, 6, "Two\nrows"]]);
});

test("the same lines shown again change nothing (AC 4.1)", () => {
  const { lines, held } = trackOf();
  lines.show([line(1, "One"), line(4, "Two")]);
  const before = [...held];
  assert.deepEqual(lines.show([line(4, "Two"), line(1, "One")]), { added: 0, removed: 0, changed: 0 });
  assert.equal(held.length, 2);
  held.forEach((cue, at) => { assert.equal(cue, before[at], "the cue is the one that was there"); });
});

test("only what differs changes: a line gone, a line with another end and a new one (AC 4.1)", () => {
  const { lines, held, shown } = trackOf();
  lines.show([line(1, "Stays"), line(4, "Longer"), line(7, "Goes")]);
  const [stays, longer] = held;
  assert.deepEqual(lines.show([line(1, "Stays"), line(4, "Longer", 6.5), line(9, "Comes")]), { added: 1, removed: 1, changed: 1 });
  assert.deepEqual(shown(), [[1, 3, "Stays"], [4, 6.5, "Longer"], [9, 11, "Comes"]]);
  assert.equal(held[0], stays);
  assert.equal(held[1], longer, "a line on screen is not taken off for its end");
});

test("a line that went and comes back is shown again (AC 4.1)", () => {
  const { lines, shown } = trackOf();
  lines.show([line(1, "One")]);
  assert.deepEqual(lines.show([]), { added: 0, removed: 1, changed: 0 });
  assert.deepEqual(shown(), []);
  assert.deepEqual(lines.show([line(1, "One")]), { added: 1, removed: 0, changed: 0 });
  assert.deepEqual(shown(), [[1, 3, "One"]]);
});

test("lines that differ in the text alone, or in a millisecond of their start, are two (AC 4.1)", () => {
  const { lines, held } = trackOf();
  lines.show([line(10, "Who is there?"), line(10, "SIGN: EXIT"), line(10.001, "SIGN: EXIT", 12)]);
  assert.equal(held.length, 3);
});

test("a line whose start differs by less than a millisecond is the same one (AC 4.1)", () => {
  const { lines, held } = trackOf();
  lines.show([line(10.0001, "One", 12)]);
  assert.deepEqual(lines.show([line(10.0002, "One", 12)]), { added: 0, removed: 0, changed: 0 });
  assert.equal(held.length, 1);
});

test("a line the browser refuses is left out and counted as nothing added, and the others are shown (AC 4.1)", () => {
  const { lines, shown } = trackOf({ refuses: "bad" });
  assert.equal(lines.show([line(1, "bad"), line(4, "good")]).added, 1);
  assert.deepEqual(shown(), [[4, 6, "good"]]);
  assert.deepEqual(lines.show([line(4, "good")]), { added: 0, removed: 0, changed: 0 }, "and is not taken out later");
});
