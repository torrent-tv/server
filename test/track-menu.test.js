import test from "node:test";
import assert from "node:assert/strict";
import { audioMenuItems } from "../public/domain/audio-menu.js";
import { mediaTrackLanguageInfo } from "../public/domain/track-language.js";
import { trackMenuState } from "../public/domain/track-menu.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

test("an unknown audio language uses a delimited title code and removes it from the title", () => {
  assert.deepEqual(mediaTrackLanguageInfo({ language: "und", title: "RUS | Jaskier" }), {
    code: "ru", name: "Russian", title: "Jaskier", rawTitle: "RUS | Jaskier", unknown: false
  });
  assert.deepEqual(mediaTrackLanguageInfo({ language: "und", title: "ENG" }), {
    code: "en", name: "English", title: "", rawTitle: "ENG", unknown: false
  });
});

test("explicit audio language wins over a conflicting title code", () => {
  assert.deepEqual(mediaTrackLanguageInfo({ language: "de", title: "RUS | Commentary" }), {
    code: "de", name: "German", title: "RUS | Commentary", rawTitle: "RUS | Commentary", unknown: false
  });
});

test("matching title codes are removed as whole tokens while language regions remain", () => {
  assert.deepEqual(mediaTrackLanguageInfo({ language: "pt-BR", title: "(POR) Commentary" }), {
    code: "pt-BR", name: "Portuguese (Brazil)", title: "Commentary", rawTitle: "(POR) Commentary", unknown: false
  });
  assert.equal(mediaTrackLanguageInfo({ language: "en", title: "French commentary" }).title, "French commentary");
});

test("audio labels use the shared language names and keep selectable track indices", () => {
  const items = audioMenuItems([
    { index: 0, language: "und", title: "RUS", channels: 2 },
    { index: 1, language: "und", title: "ENG", channels: 2 },
    { index: 2, language: "ru", title: "Commentary", channels: 6, isCommentary: true }
  ], 0);
  assert.deepEqual(items.map(({ key, text, kind, depth, checked }) => [key, text, kind, depth, checked]), [
    ["1", "English · (Stereo)", "radio", 0, false],
    ["audio-language:ru", "Russian", "heading", 0, false],
    ["0", "(Stereo)", "radio", 0, true],
    ["2", "(Commentary · 5.1)", "radio", 0, false]
  ]);
  assert.deepEqual(trackMenuState(items).map(({ key }) => key), items.map(({ key }) => key));
});

test("one audio choice is represented by its language and useful supported details", () => {
  assert.deepEqual(audioMenuItems([
    { index: 4, language: "pt-BR", channels: 2, isVisualImpaired: true }
  ]).map(({ key, text, checked }) => [key, text, checked]), [
    ["4", "Portuguese (Brazil) · (Audio description · Stereo)", false]
  ]);
});

test("audio alternatives with identical available metadata remain identifiable", () => {
  assert.deepEqual(audioMenuItems([
    { index: 0, language: "en", channels: 2 },
    { index: 1, language: "en", channels: 2 }
  ]).map(({ text }) => text), [
    "English",
    "(Stereo) · Track 1",
    "(Stereo) · Track 2"
  ]);
});

// The work on a stated title and on stated tracks stays in proportion to them (torrent-tv/meta#584).

test("a long title with separators after its language code is read in time proportional to it", async () => {
  await assertTimeInProportion({
    n: 500,
    prepare: (n) => {
      const track = { title: `rus x${"-".repeat(n)}x` };
      return () => mediaTrackLanguageInfo(track);
    }
  });
});

test("audio tracks of one language with equal labels are listed in time proportional to them", async () => {
  await assertTimeInProportion({
    n: 1000,
    prepare: (n) => {
      const tracks = Array.from({ length: n }, (_value, index) => ({ index, language: "eng", channels: 2 }));
      return () => audioMenuItems(tracks);
    }
  });
});

test("audio tracks that state one index, or none, are numbered from the first track of that index", () => {
  const stereo = { language: "en", channels: 2 };
  assert.deepEqual(audioMenuItems([
    { ...stereo, index: 1 },
    { ...stereo, index: 1 },
    stereo,
    { ...stereo, index: "0" }
  ]).map(({ key, text }) => [key, text]), [
    ["audio-language:en", "English"],
    ["1", "(Stereo) · Track 2"],
    ["1", "(Stereo) · Track 2"],
    ["0", "(Stereo) · Track 1"],
    ["0", "(Stereo) · Track 1"]
  ]);
});

test("generated titles lose their language code as before", () => {
  const random = seeded(584_004);
  const fill = ["(", ")", "[", "]", " ", "\t", "|", "·", "—", "_", "-", "1", "  ", "()", "[ ]"];
  const precedes = [" ", "(", "[", "|", "·", "—", "_", "-"];
  const after = [" ", ")", "]", "|", "·", "—", "_", "-"];
  for (let round = 0; round < 20_000; round += 1) {
    const head = random.chance(0.3) ? "" : `${random.text(8, fill)}${random.pick(precedes)}`;
    const tail = random.chance(0.3) ? "" : `${random.pick(after)}${random.text(8, fill)}`;
    const title = `${head}RUS${tail}`;
    assert.equal(mediaTrackLanguageInfo({ title }).title, before.removeLanguageToken(title.trim(), "RUS"), JSON.stringify(title));
  }
});

test("generated audio tracks are listed as before", () => {
  const random = seeded(584_011);
  const track = () => ({
    index: random.pick([0, 1, 2, 3, 4, "1", 1.5, undefined]),
    language: random.pick(["eng", "rus", "ger", "und", undefined]),
    title: random.pick(["", "Commentary", "Original", "eng", "Team", "Audio description"]),
    naming: random.pick([undefined, { releaser: "Team" }, { releaser: "Studio", code: "rus" }]),
    channels: random.pick([undefined, 1, 2, 3, 6, 8]),
    isCommentary: random.chance(0.2),
    isVisualImpaired: random.chance(0.1),
    isOriginal: random.chance(0.2)
  });
  for (let round = 0; round < 3_000; round += 1) {
    const tracks = random.list(8, track);
    const active = random.int(5);
    assert.deepEqual(audioMenuItems(tracks, active), before.audioMenuItems(tracks, active), JSON.stringify(tracks));
  }
});
