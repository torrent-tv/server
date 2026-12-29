/**
 * @file The viewer's picture as the fact `picture`: the quality is always the automatic choice, which step the player is
 * playing, and the picture as the viewer sees it.
 *
 * The page has no manual quality (roadmap item 98), and the mode is a required part of the fact, so it is said each time.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";

/** What a reporter writes about a viewer at 123 s, from its start to its stop. */
function written(options) {
  const facts = { picture: [], report: [] };
  startNetReporter({
    viewing: { present: { id: "seek-1" }, set: (fact, value) => { facts[fact]?.push(value); return true; } },
    transport: { fetch: async () => {}, requestDemandSnapshot: () => ({ available: false, reason: "http-transport" }) },
    getBufferedAheadSec: () => 8,
    getPositionSeconds: () => 123,
    ...options
  });
  reportNow();
  stopNetReporter();
  reportNow();
  return facts;
}

test("the picture says the automatic choice, the step the player is playing and the size the viewer sees", () => {
  // The proxy used to infer the step from which segments were requested, which
  // is the player fetching, not the picture having moved.
  const { picture } = written({ getPlayingHeight: () => 540, getVisiblePicture: () => ({ width: 1280, height: 720 }) });
  assert.deepEqual(picture.at(-1), { mode: "auto", height: 540, visible: { width: 1280, height: 720 } });
});

for (const { name, getVisiblePicture } of [
  { name: "no size", getVisiblePicture: () => null },
  { name: "a width of zero", getVisiblePicture: () => ({ width: 0, height: 720 }) },
  { name: "nothing that measures it", getVisiblePicture: undefined }
]) {
  test(`a picture with ${name} is written without a visible size`, () => {
    assert.deepEqual(written({ getPlayingHeight: () => 540, getVisiblePicture }).picture.at(-1), { mode: "auto", height: 540 });
  });
}

for (const { name, getPlayingHeight } of [
  { name: "is zero", getPlayingHeight: () => 0 },
  { name: "is not a number", getPlayingHeight: () => Number.NaN },
  { name: "has no source", getPlayingHeight: undefined }
]) {
  test(`a step on screen that ${name} is left out of the picture`, () => {
    assert.deepEqual(written({ getPlayingHeight }).picture.at(-1), { mode: "auto" });
  });
}

test("the report says nothing of the picture", () => {
  const { report } = written({ getPlayingHeight: () => 540, getVisiblePicture: () => ({ width: 1280, height: 720 }) });
  assert.ok(report.length > 0, "a report is written");
  for (const name of ["qualityMode", "playingHeight", "visiblePicture"]) assert.equal(name in report.at(-1), false, name);
});

test("a file played without an output is reported without a session, and nothing is written after the stop", () => {
  const { report } = written({ getPlaying: () => false, getWaiting: () => false });
  assert.equal(report.length, 2, "one report at the start and one at the event");
  const { seekId, positionSeconds, playing, waiting } = report.at(-1);
  assert.deepEqual({ seekId, positionSeconds, playing, waiting }, { seekId: "seek-1", positionSeconds: 123, playing: false, waiting: false });
  assert.equal("sessionId" in report.at(-1), false);
});
