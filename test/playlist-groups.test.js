/**
 * @file Which pictures the playlist folds into a group of their folder, and what
 * each row is called.
 *
 * The shapes are the three the test torrents actually have (2026-09-30, 148
 * torrents): a folder per season, a folder per performer where many folders
 * hold one picture, and everything flat.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { initialOpenSeason, playlistRows } from "../public/domain/playlist-groups.js";
import { MEDIA_INFO_EVENTS, PLAYER_EVENTS } from "../public/shared/events.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion, withinBackstop } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

/**
 * @param {string[]} paths - Pictures, in the order the proxy gave them.
 * @returns {object[]} Entries as `SET_MEDIA_FILES` carries them.
 */
function filesOf(paths) {
  return paths.map((relativePath, index) => ({
    index,
    relativePath,
    displayName: relativePath.replace(/\.[a-z0-9]{2,4}$/i, "")
  }));
}

/** @param {ReturnType<typeof playlistRows>} rows */
function shapeOf(rows) {
  return rows.map((row) =>
    row.kind === "group" ? { group: row.label, files: row.files.map((member) => member.label) } : row.label
  );
}

test("a folder per season becomes a group per season, in the order given", () => {
  const rows = playlistRows(
    filesOf([
      "Season_01/s01e01_The.Adventure.of.the.Clapham.Cook.avi",
      "Season_01/s01e02_Murder.in.the.Mews.avi",
      "Season_02/s02e01_Peril.at.End.House_Part.1.avi",
      "Season_02/s02e02_Peril.at.End.House_Part.2.avi"
    ])
  );
  assert.deepEqual(shapeOf(rows), [
    { group: "Season_01", files: ["s01e01_The.Adventure.of.the.Clapham.Cook", "s01e02_Murder.in.the.Mews"] },
    { group: "Season_02", files: ["s02e01_Peril.at.End.House_Part.1", "s02e02_Peril.at.End.House_Part.2"] }
  ]);
});

test("the first season is initially open only when no file is selected", () => {
  const files = filesOf(["S01/a.mkv", "S01/b.mkv", "S02/c.mkv", "S02/d.mkv"]).map((file, index) => ({
    ...file,
    season: index < 2 ? 1 : 2
  }));
  const rows = playlistRows(files, { groupKey: (file) => `season:${file.season}` });
  assert.equal(initialOpenSeason(rows, -1), "season:1");
  assert.equal(initialOpenSeason(rows, 2), null);
});

test("a playlist without season groups has no initially open season", () => {
  const rows = playlistRows(filesOf(["e01.mkv", "e02.mkv"]));
  assert.equal(initialOpenSeason(rows, -1), null);
});

test("a single season keeps its existing always-visible layout", () => {
  const files = filesOf(["S01/a.mkv", "S01/b.mkv"]);
  const rows = playlistRows(files, { groupKey: () => "season:1" });
  assert.equal(initialOpenSeason(rows, -1), null);
});

test("each row keeps its own file number", () => {
  const rows = playlistRows(filesOf(["S01/a.mkv", "S01/b.mkv", "S02/c.mkv", "S02/d.mkv"]));
  const indexes = rows.flatMap((row) => row.files.map((member) => member.file.index));
  assert.deepEqual(indexes, [0, 1, 2, 3]);
});

test("a folder holding one picture stays a plain row with its full name", () => {
  const rows = playlistRows(filesOf(["alen/one.mp4", "allie/one.mp4", "allie/two.mp4", "zoe/one.mp4"]));
  assert.deepEqual(shapeOf(rows), ["alen/one", { group: "allie", files: ["one", "two"] }, "zoe/one"]);
});

test("a folder holding every picture hides nothing, so the list stays flat", () => {
  const rows = playlistRows(filesOf(["Show/e01.mkv", "Show/e02.mkv", "Show/e03.mkv"]));
  assert.deepEqual(shapeOf(rows), ["Show/e01", "Show/e02", "Show/e03"]);
});

test("pictures at the root stay rows beside the groups", () => {
  const rows = playlistRows(filesOf(["Movie.mkv", "Extras/a.mkv", "Extras/b.mkv"]));
  assert.deepEqual(shapeOf(rows), ["Movie", { group: "Extras", files: ["a", "b"] }]);
});

test("a flat torrent is shown exactly as before", () => {
  const rows = playlistRows(filesOf(["e01.mkv", "e02.mkv"]));
  assert.deepEqual(shapeOf(rows), ["e01", "e02"]);
});

test("a folder name is shown as the release wrote it", () => {
  const rows = playlistRows(filesOf(["S.W.A.T/a.mkv", "S.W.A.T/b.mkv", "Other/c.mkv", "Other/d.mkv"]));
  assert.deepEqual(
    rows.map((row) => row.label),
    ["S.W.A.T", "Other"]
  );
});

// The work on a long list of files stays in proportion to it (torrent-tv/meta#584).

test("the rows of many files in one folder are made in time proportional to them", async () => {
  await assertTimeInProportion({
    n: 1000,
    prepare: (n) => {
      const files = filesOf(Array.from({ length: n }, (_value, index) => `Show/e${index}.mkv`));
      return () => playlistRows(files);
    }
  });
});

test("generated files are laid out in the rows they had before", () => {
  const random = seeded(584_006);
  const folders = ["", "A", "B", "A/C", "Season 1", "/x", "season:2"];
  for (let round = 0; round < 5_000; round += 1) {
    const files = random.list(8, (index) => ({
      index,
      relativePath: random.pick([`${random.pick(folders)}/e${index}.mkv`, `e${index}.mkv`, undefined]),
      displayName: random.pick([undefined, "", `A/e${index}`, `e${index}`]),
      name: random.pick([undefined, `e${index}.mkv`]),
      season: random.pick([null, 1, 2])
    }));
    const naming = random.pick([undefined, {}, {
      groupKey: (file) => file.season === null ? null : `season:${file.season}`,
      groupLabel: (folder, members) => members.length > 1 ? `${folder} (${members.length})` : null,
      fileLabel: (file, { grouped }) => grouped && file.index % 2 === 0 ? `Episode ${file.index}` : null
    }]);
    assert.deepEqual(playlistRows(files, naming), before.playlistRows(files, naming), JSON.stringify(files));
  }
});

/** As much of an element as the playlist touches. */
class ListElement {
  dataset = {};
  children = [];
  append(...children) { for (const child of children) this.children.push(child); }
  addEventListener() {}
  querySelectorAll() { return []; }
}

/** A `document` whose listeners are called straight from `dispatchEvent`, so that what one throws reaches the test. */
function playlistPage() {
  const listeners = new Map();
  const root = new ListElement();
  return {
    readyState: "complete",
    querySelector: () => root,
    createElement: () => new ListElement(),
    addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    dispatchEvent: (event) => {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    }
  };
}

/** The page the playlist module made its one playlist on. */
let drawnPage = null;

async function playlistModulePage() {
  if (!drawnPage) {
    drawnPage = playlistPage();
    globalThis.document = drawnPage;
    await import("../public/components/playlist/playlist.js");
  }
  globalThis.document = drawnPage;
  return drawnPage;
}

test("the names of the files of the season that starts open are asked for", async () => {
  const page = await playlistModulePage();
  let wanted = [];
  page.addEventListener(MEDIA_INFO_EVENTS.WANT_FILES, (event) => { wanted = event.detail.fileIndexes; });
  const video = [0, 1, 2, 3].map((index) => ({ index, relativePath: `Show/e${index}.mkv` }));
  const markers = Object.fromEntries(video.map(({ index }) =>
    [index, { season: index < 2 ? 1 : 2, episodes: [index + 1], part: null, special: false }]));
  page.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHANGED,
    { detail: { markers, episodes: {}, seasons: {}, pictures: {}, containers: {} } }));

  page.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_MEDIA_FILES, { detail: { video } }));

  assert.deepEqual(wanted, [0, 1]);
});

test("a folder of 200,000 files is drawn without throwing", async () => {
  const count = 200_000;
  const page = await playlistModulePage();
  let wanted = [];
  page.addEventListener(MEDIA_INFO_EVENTS.WANT_FILES, (event) => { wanted = event.detail.fileIndexes; });
  const video = Array.from({ length: count }, (_value, index) => ({ index, relativePath: `Show/e${index}.mkv` }));
  const markers = Object.fromEntries(video.map(({ index }) =>
    [index, { season: 1, episodes: [index + 1], part: null, special: false }]));
  page.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHANGED,
    { detail: { markers, episodes: {}, seasons: {}, pictures: {}, containers: {} } }));

  withinBackstop(() => page.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SET_MEDIA_FILES, { detail: { video } })));

  assert.equal(wanted.length, count, "the names of every file of the one season, which is in view, are asked for");
});
