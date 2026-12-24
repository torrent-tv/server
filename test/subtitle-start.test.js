import test from "node:test";
import assert from "node:assert/strict";

import {
  embeddedStartTrackIndex,
  subtitleStartChoice,
  subtitleStartHold
} from "../public/domain/subtitle-start.js";
import { formatWaitingText } from "../public/domain/waiting-text.js";

const track = (index, extra = {}) => ({ index, textBased: true, isDefault: false, ...extra });

test("the track the container marks is the one the file opens with", () => {
  const tracks = [track(0, { language: "eng" }), track(1, { language: "rus", isDefault: true })];
  assert.deepEqual(subtitleStartChoice({ tracks }), { planIndex: 1 });
  assert.equal(embeddedStartTrackIndex({ tracks }), 1);
});

test("a default the file itself marks unusable is not waited for", () => {
  const tracks = [track(0), track(1, { isDefault: true, isEnabled: false })];
  assert.equal(embeddedStartTrackIndex({ tracks }), null);
});

test("subtitles turned off in the previous episode open nothing", () => {
  const tracks = [track(0), track(1, { isDefault: true })];
  assert.deepEqual(subtitleStartChoice({ tracks, remembered: { off: true } }), { off: true });
  assert.equal(embeddedStartTrackIndex({ tracks, remembered: { off: true } }), null);
});

test("the previous episode's choice outranks the container's default when this file carries it", () => {
  const tracks = [track(0, { language: "eng", isDefault: true }), track(1, { language: "rus" }), track(2)];
  const remembered = { code: "ru", releaser: null };
  assert.equal(embeddedStartTrackIndex({ tracks, remembered }), 1);
});

test("a remembered subtitle FILE is not an embedded track to wait for", () => {
  const tracks = [track(0, { language: "eng", isDefault: true }), track(1)];
  const sidecars = [{ fileIndex: 5, naming: { code: "ru", releaser: "Team" } }];
  const remembered = { code: "ru", releaser: "team" };
  assert.deepEqual(subtitleStartChoice({ tracks, sidecars, remembered }), { fileIndexes: [5] });
  assert.equal(embeddedStartTrackIndex({ tracks, sidecars, remembered }), null);
});

const ENGLISH = { code: "en", releaser: null };

test("of several embedded tracks alike the file opens with the first, whichever the container marks", () => {
  const tracks = [track(0, { language: "rus" }), track(1, { language: "eng" }), track(2, { language: "eng", isDefault: true })];
  assert.deepEqual(subtitleStartChoice({ tracks, remembered: ENGLISH }), { planIndex: 1 });
});

test("a track of the remembered language with another title is no counterpart of the remembered choice", () => {
  const tracks = [track(0, { language: "eng", title: "Commentary" }), track(1, { language: "eng", title: "Dialogue" })];
  assert.deepEqual(subtitleStartChoice({ tracks, remembered: { code: "en", releaser: "dialogue" } }), { planIndex: 1 });
});

test("a track that is not offered is no counterpart of the remembered choice", () => {
  const tracks = [track(0, { language: "eng", textBased: false }), track(1, { language: "eng", isEnabled: false }),
    track(2, { language: "eng" }), track(3, { language: "eng" })];
  assert.deepEqual(subtitleStartChoice({ tracks, remembered: ENGLISH }), { planIndex: 2 });
});

test("an embedded track comes before a subtitle file alike", () => {
  const tracks = [track(0, { language: "rus" }), track(1, { language: "eng" })];
  const sidecars = [{ fileIndex: 5, naming: { code: "en" } }];
  assert.deepEqual(subtitleStartChoice({ tracks, sidecars, remembered: ENGLISH }), { planIndex: 1 });
});

test("every subtitle file alike is named, in the plan's order", () => {
  const tracks = [track(0, { language: "rus", isDefault: true })];
  const sidecars = [[7, "en"], [5, "ru"], [6, "en"]].map(([fileIndex, code]) => ({ fileIndex, naming: { code } }));
  assert.deepEqual(subtitleStartChoice({ tracks, sidecars, remembered: ENGLISH }), { fileIndexes: [7, 6] });
});

test("a file whose subtitle files are not known opens with the container's default", () => {
  const tracks = [track(0, { language: "ger" }), track(1, { language: "rus", isDefault: true })];
  assert.deepEqual(subtitleStartChoice({ tracks, sidecars: null, remembered: ENGLISH }), { planIndex: 1 });
});

test("a subtitle file with no naming is passed over", () => {
  const sidecars = [null, { fileIndex: 5 }, { fileIndex: 6, naming: { code: "en" } }];
  assert.deepEqual(subtitleStartChoice({ sidecars, remembered: ENGLISH }), { fileIndexes: [6] });
});

test("a remembered choice with no counterpart here falls back to the container", () => {
  const tracks = [track(0, { language: "eng" }), track(1, { language: "rus", isDefault: true })];
  assert.equal(embeddedStartTrackIndex({ tracks, remembered: { code: "de", releaser: null } }), 1);
});

const ready = { version: 1, ready: true, subtitles: { fileIndex: 0, trackIndex: 1, ready: true } };

test("the start waits while the page's report of the track is still on its way", () => {
  assert.equal(subtitleStartHold({ state: "reporting" }, ready, 10), "subtitles-pending");
});

test("a forecast requested before the report was answered cannot have weighed it", () => {
  const start = { state: "reported", reportedAt: 100 };
  assert.equal(subtitleStartHold(start, ready, 99), "subtitles-pending");
  assert.equal(subtitleStartHold(start, ready, 100), null);
});

test("nothing to report, or a report the proxy refused, holds nothing", () => {
  assert.equal(subtitleStartHold({ state: "none" }, ready, 0), null);
  assert.equal(subtitleStartHold({ state: "refused" }, ready, 0), null);
});

test("a proxy that predates the term is named as such and does not hold the start", () => {
  const start = { state: "reported", reportedAt: 100 };
  assert.equal(subtitleStartHold(start, { version: 1, ready: true }, 200), "proxy-unaware");
});

test("the overlay says what the start is waiting for", () => {
  assert.match(formatWaitingText({ readinessReason: "subtitles-pending" }), /The selected subtitles are being read/);
});
