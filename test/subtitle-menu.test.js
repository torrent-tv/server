/**
 * @file The subtitle menu names tracks by key; labels are only what is shown.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { isTypingTarget, subtitleMenuItems, subtitleToggleKey } from "../public/domain/subtitle-menu.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion, withinBackstop } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

test("a language with one subtitle is itself the selectable row", () => {
  const items = subtitleMenuItems([{
    key: "1:embedded:0", language: "ru", source: "In container", showing: true,
    variant: "release-name", details: ["ASS", "25 fps", "Version unverified"]
  }]);
  assert.deepEqual(items.map(({ key, text, kind, depth }) => [key, text, kind, depth]), [
    ["1:embedded:0", "Russian", "radio", 0]
  ]);
  assert.equal(items[0].accessibleText, "Russian");
  assert.equal(items[0].checked, true);
});

test("local source headings are hidden and provider alternatives retain useful differences", () => {
  const items = subtitleMenuItems([
    { key: "local", language: "en", source: "In container" },
    { key: "a", language: "en", source: "OpenSubtitles", trackTitle: "Forced | Team A", forced: true },
    { key: "b", language: "en", source: "OpenSubtitles", trackTitle: "SDH | Team B", hearingImpaired: true, showing: true },
    { key: "c", language: "en", source: "OpenSubtitles", team: "Standard", trackTitle: "Subtitle (1)" }
  ]);
  assert.deepEqual(items.map(({ text, kind, level, key, depth }) => [text, kind, level, key, depth]), [
    ["English", "heading", "language", "language:en", 0],
    ["English", "radio", undefined, "local", 1],
    ["OpenSubtitles", "heading", "source", "source:en:OpenSubtitles", 1],
    ["Signs and foreign dialogue · Team A", "radio", undefined, "a", 2],
    ["Dialogue and sound descriptions · Team B", "radio", undefined, "b", 2],
    ["English", "radio", undefined, "c", 2]
  ]);
  assert.equal(items[1].depth, 1);
  assert.equal(items[3].depth, 2);
  assert.equal(items[3].accessibleText, "English, OpenSubtitles, Signs and foreign dialogue · Team A");
});

test("Moana-style container titles become useful labels without exposing the source or format", () => {
  const items = subtitleMenuItems([
    { key: "ru-forced", language: "ru", source: "In container", trackTitle: "Forced", forced: true },
    { key: "ru-jaskier", language: "ru", source: "In container", trackTitle: "Forced | Jaskier", forced: true },
    { key: "ru-focs", language: "ru", source: "In container", trackTitle: "Full | FOCS" },
    { key: "en-full", language: "en", source: "In container", trackTitle: "Full" },
    { key: "en-sdh", language: "en", source: "In container", trackTitle: "SDH", hearingImpaired: true }
  ]);
  assert.deepEqual(items.map(({ text, kind, key }) => [text, kind, key]), [
    ["English", "heading", "language:en"],
    ["Full dialogue", "radio", "en-full"],
    ["Dialogue and sound descriptions", "radio", "en-sdh"],
    ["Russian", "heading", "language:ru"],
    ["Signs and foreign dialogue", "radio", "ru-forced"],
    ["Signs and foreign dialogue · Jaskier", "radio", "ru-jaskier"],
    ["Full dialogue · FOCS", "radio", "ru-focs"]
  ]);
  assert.equal(items.some(item => /release|\.ass|srt|fps|unverified/iu.test(item.text)), false);
  assert.equal(items.some(item => item.text === "In container"), false);
});

test("provider differences use edition, uploader and date, never filename or arbitrary comments", () => {
  const items = subtitleMenuItems([
    { key: "a", language: "en", source: "OpenSubtitles", release: "VisionQuest S01E02 WEB-DL DDP5.1", uploaderName: "oakislandtk", uploadDate: "2025-03-13T00:50:01Z", filename: "VisionQuest.S01E02.eng.srt" },
    { key: "b", language: "en", source: "OpenSubtitles", release: "VisionQuest S01E02 WEB-DL DDP5.1", uploaderName: "other-uploader", uploadDate: "2025-03-13T00:50:02Z", filename: "VisionQuest.S01E02.eng.sdh.srt" }
  ]);
  assert.deepEqual(items.map(item => item.text), ["English", "Uploaded by oakislandtk", "Uploaded by other-uploader"]);
  assert.equal(items.some(item => /VisionQuest|\.srt|OpenSubtitles/iu.test(item.text)), false);
  assert.equal(items[1].key, "a");
  assert.equal(items[2].key, "b");
  const sameUploader = subtitleMenuItems([
    { key: "c", language: "en", source: "OpenSubtitles", uploaderName: "same", uploadDate: "2025-03-13T00:50:01Z" },
    { key: "d", language: "en", source: "OpenSubtitles", uploaderName: "same", uploadDate: "2025-03-13T00:50:02Z" }
  ]);
  assert.match(sameUploader[1].text, /^Uploaded /u);
  assert.match(sameUploader[2].text, /^Uploaded /u);
  const downloads = subtitleMenuItems([
    { key: "e", language: "en", source: "OpenSubtitles", downloads: 444 },
    { key: "f", language: "en", source: "OpenSubtitles", downloads: 38 }
  ]);
  assert.deepEqual(downloads.map(item => item.text), ["English", "444 downloads", "38 downloads"]);
});

test("cue counts are shown only when every alternative has a complete count", () => {
  const entries = [
    { key: "a", language: "en", source: "OpenSubtitles", cueCount: 120 },
    { key: "b", language: "en", source: "OpenSubtitles", cueCount: 160 }
  ];
  assert.deepEqual(subtitleMenuItems(entries).map(item => item.text), ["English", "120 cues", "160 cues"]);
  assert.deepEqual(subtitleMenuItems([{ ...entries[0] }, { ...entries[1], cueCount: null }]).map(item => item.text), ["English", "English", "English"]);
});

test("a cut track says so beside its name, also when it is the only one (AC 4.1)", () => {
  const [item] = subtitleMenuItems([{ key: "a", language: "en", source: "In container", cut: true }]);
  assert.deepEqual([item.key, item.text], ["a", "English (incomplete)"]);
  assert.match(item.accessibleText, /incomplete/);
});

test("a track that is not cut says nothing of it", () => {
  for (const cut of [false, undefined]) {
    assert.deepEqual(subtitleMenuItems([{ key: "a", language: "en", source: "In container", cut }]).map(({ text }) => text), ["English"]);
  }
});

test("of several tracks only the cut ones say so, after what tells them apart (AC 4.1)", () => {
  const items = subtitleMenuItems([
    { key: "full", language: "en", source: "In container", trackTitle: "Full", cut: true },
    { key: "sdh", language: "en", source: "In container", trackTitle: "SDH" },
    { key: "forced", language: "en", source: "In container", trackTitle: "Forced", cut: true }
  ]);
  assert.deepEqual(items.map(({ text }) => text),
    ["English", "Full dialogue · incomplete", "Dialogue and sound descriptions", "Signs and foreign dialogue · incomplete"]);
});

test("two cut tracks both say so, and a cut one does not stand for a difference between two (AC 4.1)", () => {
  const entries = [{ key: "a", language: "en", source: "OpenSubtitles", uploaderName: "one", cut: true },
    { key: "b", language: "en", source: "OpenSubtitles", uploaderName: "other" }];
  assert.deepEqual(subtitleMenuItems(entries).map(({ text }) => text), ["English", "Uploaded by one · incomplete", "Uploaded by other"]);
  assert.deepEqual(subtitleMenuItems(entries.map((entry) => ({ ...entry, cut: true }))).map(({ text }) => text),
    ["English", "Uploaded by one · incomplete", "Uploaded by other · incomplete"]);
});

test("a cut track that nothing tells from its language says so beside the language's name (AC 4.1)", () => {
  const items = subtitleMenuItems([{ key: "plain", language: "en", source: "In container", cut: true },
    { key: "sdh", language: "en", source: "In container", trackTitle: "SDH" }]);
  assert.deepEqual(items.map(({ text }) => text), ["English", "English (incomplete)", "Dialogue and sound descriptions"]);
});

test("language variants remain separate and a sole provider heading is hidden", () => {
  const items = subtitleMenuItems([
    { key: "pt-br", language: "pt-BR", source: "OpenSubtitles", forced: true },
    { key: "pt", language: "pt", source: "OpenSubtitles", hearingImpaired: true }
  ]);
  assert.deepEqual(items.map(({ text, kind, depth }) => [text, kind, depth]), [
    ["Portuguese", "radio", 0],
    ["Portuguese (Brazil)", "radio", 0]
  ]);
});

test("script and region variants retain their own language rows", () => {
  const items = subtitleMenuItems([
    { key: "simplified", language: "zh-CN", source: "In container" },
    { key: "traditional", language: "zh-TW", source: "In container" },
    { key: "english", language: "en-US", source: "In container" },
    { key: "english-default", language: "en", source: "OpenSubtitles", provider: "opensubtitles" }
  ]);
  assert.deepEqual(items.map(({ key, text }) => [key, text]), [
    ["simplified", "Chinese (China)"],
    ["traditional", "Chinese (Taiwan)"],
    ["english-default", "English"],
    ["english", "English (United States)"]
  ]);
});

test("OpenSubtitles aliases display their language names without false country labels", () => {
  const items = subtitleMenuItems([
    { key: "ea", language: "ea", source: "OpenSubtitles", provider: "opensubtitles" },
    { key: "zh-ca", language: "zh-ca", source: "OpenSubtitles", provider: "opensubtitles" },
    { key: "ze", language: "ze", source: "OpenSubtitles", provider: "opensubtitles" }
  ]);
  assert.deepEqual(items.map(({ text }) => text), ["Chinese (Bilingual)", "Chinese (Cantonese)", "Spanish (Latin America)"]);
});

test("container and torrent subtitles precede provider results", () => {
  const items = subtitleMenuItems([
    { key: "provider", language: "en", source: "OpenSubtitles" },
    { key: "sidecar", language: "en", source: "In torrent" },
    { key: "embedded", language: "en", source: "In container" }
  ]);
  assert.deepEqual(items.map(item => item.text), [
    "English", "English", "English", "OpenSubtitles"
  ]);
  assert.deepEqual(items.slice(1).map(item => item.key), ["embedded", "sidecar", "provider"]);
  assert.equal(items.some(item => item.kind === "heading" && ["In container", "In torrent"].includes(item.text)), false);
});

test("one option stays addressable while a language changes from singleton to alternatives and back", () => {
  const one = [{ key: "container", language: "ru", source: "In container" }];
  assert.deepEqual(subtitleMenuItems(one).map(item => [item.key, item.text, item.kind]), [
    ["container", "Russian", "radio"]
  ]);
  assert.deepEqual(subtitleMenuItems([...one, { key: "provider", language: "ru", source: "OpenSubtitles" }]).map(item => [item.key, item.text]), [
    ["language:ru", "Russian"],
    ["container", "Russian"],
    ["provider", "OpenSubtitles"]
  ]);
  assert.deepEqual(subtitleMenuItems(one).map(item => [item.key, item.text, item.kind]), [
    ["container", "Russian", "radio"]
  ]);
});

test("the subtitles key turns off what is on, and otherwise the last choice, the file's own, or the first", () => {
  const entries = (showing) => [
    { key: "a", label: "A", showing: showing === "a" },
    { key: "b", label: "B", showing: showing === "b" }
  ];
  assert.equal(subtitleToggleKey({ entries: entries("b") }), "", "something is on: off");
  assert.equal(subtitleToggleKey({ entries: entries(null), lastChosenKey: "b", preferredKey: "a" }), "b");
  assert.equal(subtitleToggleKey({ entries: entries(null), preferredKey: "a" }), "a");
  assert.equal(subtitleToggleKey({ entries: entries(null), lastChosenKey: "gone" }), "a", "a key from another file is not used");
  assert.equal(subtitleToggleKey({ entries: [] }), "");
});

test("a key pressed while typing is not the page's", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT" }), true);
  assert.equal(isTypingTarget({ tagName: "textarea" }), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: "MEDIA-CONTROLLER" }), false);
  assert.equal(isTypingTarget(null), false);
});

// The work on many tracks stays in proportion to their number (torrent-tv/meta#584).

/** @param {(index: number) => object} differ - What one track states that the others do not. */
const tracksOf = (count, differ = () => ({})) => Array.from({ length: count }, (_value, index) =>
  ({ key: String(index), language: "en", source: "OpenSubtitles", ...differ(index) }));

const menuInProportion = (n, differ) => assertTimeInProportion({
  n,
  prepare: (size) => {
    const entries = tracksOf(size, differ);
    return () => subtitleMenuItems(entries);
  }
});

test("the menu of many tracks alike is made in time proportional to them", async () => {
  await menuInProportion(150);
});

test("the menu of many tracks, each of its own team, is made in time proportional to them", async () => {
  await menuInProportion(50, (index) => ({ team: `Team ${index}`, downloads: index }));
});

test("the menu of many tracks, each of its own source, is made in time proportional to them", async () => {
  await menuInProportion(50, (index) => ({ source: `Source ${index}` }));
});

test("the menu of many tracks that their cue counts tell apart is made in time proportional to them", async () => {
  await menuInProportion(500, (index) => ({ cueCount: index }));
});

test("the menu of many tracks, all but two told apart, is made in time proportional to them", async () => {
  // The two alike make the further fields be tried; no uploader tells them apart.
  await menuInProportion(500, (index) => index < 2 ? { cueCount: 0 } : { cueCount: index, uploaderName: `u${index}` });
});

test("tracks that no field tells apart keep equal labels, in the order given", () => {
  const items = subtitleMenuItems([
    { key: "z", language: "en", source: "OpenSubtitles" },
    { key: "a", language: "en", source: "OpenSubtitles" },
    { key: "m", language: "en", source: "OpenSubtitles" }
  ]);
  assert.deepEqual(items.map(({ key, text }) => [key, text]), [
    ["language:en", "English"],
    ["z", "English"],
    ["a", "English"],
    ["m", "English"]
  ]);
});

test("generated tracks are listed in the menu as before", () => {
  const random = seeded(584_010);
  const track = (index) => ({
    key: String(index),
    language: random.pick(["en", "en", "en", "ru", "zh-CN", "und", "", undefined]),
    provider: random.pick(["", "opensubtitles", undefined]),
    source: random.pick(["In container", "In torrent", "OpenSubtitles", "Jimaku", "", undefined]),
    team: random.pick([undefined, null, "Team A", "Team B", "Standard"]),
    trackTitle: random.pick(["", "Forced", "Full", "SDH | Team B", "Full|FOCS", "Team A", "rus | Jaskier", undefined]),
    release: random.pick(["", "Film.BluRay", "Film.WEB-DL", "Film.UHD.BDRip", undefined]),
    uploaderName: random.pick(["", "ann", "bob", undefined]),
    uploadDate: random.pick(["", "2024-01-02T03:04:05Z", "2025-01-02T03:04:05Z", "x"]),
    cueCount: random.pick([null, 1, 2000, undefined]),
    downloads: random.pick([null, 0, 5, 7000]),
    aiTranslated: random.chance(0.15),
    machineTranslated: random.chance(0.15),
    forced: random.chance(0.15),
    hearingImpaired: random.chance(0.15),
    showing: random.chance(0.1),
    disabled: random.chance(0.1)
  });
  for (let round = 0; round < 5_000; round += 1) {
    const entries = random.list(7, track);
    const statuses = random.chance(0.1) ? [{ key: "a:status:b", text: "Retry", disabled: true }] : undefined;
    assert.deepEqual(subtitleMenuItems(entries, statuses), before.subtitleMenuItems(entries, statuses),
      JSON.stringify(entries));
  }
});

// A list of 200,000 rows cannot be passed as the arguments of one call.
const LONG = 200_000;
const rowsOf = (entries) => withinBackstop(() => subtitleMenuItems(entries).length);

test("the menu of 200,000 tracks of one source, two to a team, is made without throwing", () => {
  const entries = tracksOf(LONG, (index) => ({ team: `Team ${index >> 1}` }));
  assert.equal(rowsOf(entries), 1 + LONG / 2 + LONG, "the language, a heading for each team and each track");
});

test("the menu of a team of nearly 200,000 tracks is made without throwing", () => {
  const entries = tracksOf(LONG, (index) => ({ team: index === 0 ? "Other" : "Team" }));
  assert.equal(rowsOf(entries), 1 + 1 + LONG, "the language, the heading of the large team and each track");
});

test("the menu of 200,000 tracks that name no team is made without throwing", () => {
  assert.equal(rowsOf(tracksOf(LONG)), 1 + LONG, "the language and each track");
});

test("a team named as a flag is labelled is not taken for that flag when labels are compared", () => {
  const entries = [
    { key: "a", team: "Machine-translated", uploaderName: "ann" },
    { key: "b", machineTranslated: true, uploaderName: "bob" },
    { key: "c" },
    { key: "d" }
  ].map((entry) => ({ language: "en", source: "OpenSubtitles", ...entry }));
  const texts = subtitleMenuItems(entries).filter(({ kind }) => kind === "radio").map(({ text }) => text);
  // The first is compared by team with all four, where its labels differ from those of the flagged one.
  assert.equal(texts[0], "Machine-translated", JSON.stringify(texts));
});
