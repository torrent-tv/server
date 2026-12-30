/**
 * @file Reading WebVTT into cues.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { parseVttCues } from "../public/domain/vtt-cues.js";

const SAMPLE = `WEBVTT

1
00:00:01.500 --> 00:00:03.000
First line

2
00:00:04.250 --> 00:00:06.000
Second line
over two rows
`;

test("cues are read with their times and their text", () => {
  const cues = parseVttCues(SAMPLE);

  assert.equal(cues.length, 2);
  assert.deepEqual(cues[0], { startSeconds: 1.5, endSeconds: 3, text: "First line", id: "1" }, "the identifier line is the cue's id");
  assert.equal(cues[1].startSeconds, 4.25);
  assert.equal(cues[1].text, "Second line\nover two rows", "a cue keeps the rows it was written with");
});

test("an hour-long film's timestamps are read as hours", () => {
  const cues = parseVttCues("WEBVTT\n\n01:02:03.400 --> 01:02:05.000\nLate in the film\n");

  assert.equal(cues[0].startSeconds, 3723.4);
});

test("anything that is not WebVTT gives no cues rather than throwing", () => {
  assert.deepEqual(parseVttCues("<html>not this</html>"), []);
  assert.deepEqual(parseVttCues(""), []);
  assert.deepEqual(parseVttCues(null), []);
});

test("a cue that ends before it starts is dropped, because the player refuses it", () => {
  const cues = parseVttCues("WEBVTT\n\n00:00:05.000 --> 00:00:04.000\nBackwards\n");

  assert.deepEqual(cues, []);
});
