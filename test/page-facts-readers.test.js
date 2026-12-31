/**
 * @file What the viewer is shown of the page's facts (torrent-tv/meta#574, stage 7): the list of files, the file that plays, the
 * media information and the page's state, on the whole page over fakes of the browser, the server and a proxy, and in the player
 * over a fake document. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_EVENT } from "../public/domain/app-state.js";
import { APP_EVENTS, LOADING_EVENTS, MEDIA_INFO_EVENTS, PLAYER_EVENTS, signalApp } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { onFact, setFacts } from "./fixtures/page-facts.js";
import { playerPage } from "./fixtures/player-page.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { problemAnswer } from "./fixtures/problems.js";
import { settled } from "./fixtures/turns.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const PLAN = /^POST \/api\/playback-plan$/;
const CONTENTS = /^GET \/api\/sources\/[^/]+\/files$/;
const NOTHING_SHOWN = { rows: [], groups: [], highlighted: [], tab: "Torrent TV", system: null, neighbours: [false, false] };

/** What is shown but for `aria-current`, which has a test of its own. */
const shownBy = (page) => {
  const { current: _current, ...shown } = page.shown;
  return shown;
};
const plays = (page) => page.viewing.until(() => page.viewing.state === "ADVANCING", "the film plays");
const selections = () => {
  const chosen = [];
  document.addEventListener(PLAYER_EVENTS.SELECT_MEDIA_FILE, ({ detail }) => { chosen.push(detail.fileIndex); });
  return chosen;
};

/** A release of two seasons with two episodes each, the first season's files numbered 2 and 3. */
const SEASONS = [2, 3, 4, 5].map((fileIndex) => ({ fileIndex, season: fileIndex < 4 ? 1 : 2, number: fileIndex % 2 + 1 }));
function seriesProcess({ isSeasonStated = true } = {}) {
  const process = new ProxyProcess();
  process.answerWith(CONTENTS, () => ({ status: 200, body: JSON.stringify({ name: "Show", infoHash: "a".repeat(40), shape: "series",
    files: SEASONS.map(({ fileIndex, season, number }) => ({ fileIndex, name: `Show.S0${season}E0${number}.mkv`, kind: "video", length: 1e9 })),
    items: SEASONS.map(({ fileIndex, season, number }) => ({ fileIndex, episode: { season: isSeasonStated ? season : null, episodes: [number], part: null, special: false } })) }) }));
  return process;
}
const SERIES = { status: "identified", work: { kind: "tv", tmdbId: 7, title: "The Show", seasons: [{ number: 1 }, { number: 2 }] } };
const episodesOf = ({ season, files }) => ({ status: "matched-season", season: { number: season, name: `Season ${season}` },
  files: files.map(({ key, episodes }) => ({ key, status: "matched", episodes: episodes.map((number) => ({ number, name: `Part ${season}.${number}` })) })) });

// --- opening, choosing, going back, closing ----------------------------------------------------------------------------

test("a film of several files is shown from its list to the file that plays, and closing it leaves nothing of it", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  const rows = ["Film.E02", "Film.E03"];
  const listed = { ...NOTHING_SHOWN, rows, tab: "Torrent TV | Film" };
  assert.deepEqual(shownBy(page), listed);
  page.click(2);
  assert.deepEqual(shownBy(page), { ...listed, highlighted: [2] }, "the row moves at once");
  await plays(page);
  assert.deepEqual(shownBy(page), { ...listed, highlighted: [2], system: "Film.E02.mkv", neighbours: [false, true] });
  assert.match(location.search, /fileIndex=2/);
  await page.viewing.leave();
  assert.deepEqual(shownBy(page), NOTHING_SHOWN);
  assert.equal(page.viewing.state, "IDLE");
});

test("another file chosen from the list is highlighted at once and named by the system's controls once it plays", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page);
  const chosen = selections();
  page.process.hold(PLAN);
  page.click(3);
  const asked = { highlighted: [3], system: "Film.E02.mkv", neighbours: [false, true] };
  const now = () => Object.fromEntries(Object.keys(asked).map((name) => [name, page.shown[name]]));
  assert.deepEqual([now(), chosen], [asked, [3]]);
  await page.viewing.pass(2_000);
  assert.deepEqual(now(), asked, "while it is being opened");
  page.process.release();
  await plays(page);
  const after = page.shown;
  assert.deepEqual([after.highlighted, after.system, after.neighbours], [[3], "Film.E03.mkv", [true, false]]);
});

test("a row is current when its file plays and not when it is clicked", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.click(2);
  assert.deepEqual([page.shown.current, page.shown.highlighted], [[], [2]], "asked for");
  await plays(page);
  assert.deepEqual([page.shown.current, page.shown.highlighted], [[2], [2]], "plays");
  page.click(3);
  assert.deepEqual([page.shown.current, page.shown.highlighted], [[2], [3]], "another one asked for");
  await plays(page);
  assert.deepEqual([page.shown.current, page.shown.highlighted], [[3], [3]], "the other one plays");
});

test("the red fill of a row goes by the highlight, and `aria-current` fills nothing", BOUND, () => {
  const css = readFileSync(new URL("../public/components/playlist/playlist.css", import.meta.url), "utf8");
  assert.match(css, /&\[data-highlighted\] \{\s*background-color:/);
  assert.doesNotMatch(css, /aria-current/);
});

test("a neighbour chosen in the system's controls takes the highlight from the row the viewer chose before", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page);
  page.click(3);
  await plays(page);
  page.system.handlers.get("previoustrack")();
  await page.viewing.until(() => page.shown.system === "Film.E02.mkv", "the file before it plays");
  assert.deepEqual([page.shown.current, page.shown.highlighted], [[2], [2]]);
});

test("the address and the link to share name the file that plays, and the file a viewer moved on from begins anew", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  let link = "";
  document.addEventListener(PLAYER_EVENTS.SET_SHARE_LINK, ({ detail }) => { link = detail.url; });
  await page.viewing.open({ currentTime: 100 });
  await plays(page);
  assert.match(link, /[?&]fileIndex=2(&|$)/);
  await page.viewing.pass(5_000);
  const written = [];
  for (const how of ["pushState", "replaceState"]) {
    const write = history[how];
    history[how] = (state, title, url) => {
      const { searchParams } = new URL(url, location.href);
      written.push([how, searchParams.get("fileIndex"), Number(searchParams.get("currentTime") ?? 0)]);
      write(state, title, url);
    };
  }
  page.system.handlers.get("nexttrack")();
  await page.viewing.until(() => page.shown.system === "Film.E03.mkv", "the next file plays");
  assert.match(link, /[?&]fileIndex=3(&|$)/);
  const pushed = written.findIndex(([how]) => how === "pushState");
  assert.deepEqual(written.slice(pushed - 1, pushed + 1), [["replaceState", "2", 0], ["pushState", "3", 0]]);
});

test("a click on the file that plays or is being opened only closes the list", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page);
  const chosen = selections();
  let closed = 0;
  document.addEventListener(PLAYER_EVENTS.CLOSE_PLAYLIST, () => { closed += 1; });
  page.click(2);
  assert.deepEqual([chosen, closed], [[], 1]);
  page.click(3);
  page.click(3);
  assert.deepEqual([chosen, closed], [[3], 3]);
  page.click(2);
  assert.deepEqual([chosen, page.shown.highlighted], [[3, 2], [2]], "back to the file that played before");
});

test("a file that fails stays highlighted, the list stays, and the same row asks for it again", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page);
  page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  page.click(3);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  const { rows, highlighted } = page.shown;
  assert.deepEqual([rows, highlighted], [["Film.E02", "Film.E03"], [3]]);
  assert.equal(page.viewing.shown.findLast(({ kind }) => kind === "error screen").canGoBackToPlaylist, true);
  const chosen = selections();
  page.click(3);
  assert.deepEqual(chosen, [3]);
});

for (const next of [2, 3]) {
  test(`no row is current once the chosen file failed, and a click on row ${next} in the list plays it`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await page.viewing.open();
    await plays(page);
    const mend = page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
    page.click(3);
    await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
    assert.deepEqual([page.shown.current, page.shown.highlighted], [[], [3]], "nothing plays");
    mend();
    document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
    await settled();
    assert.deepEqual([page.viewing.state, page.shown.current, page.shown.highlighted], ["CHOOSING_FILE", [], [3]], "back in the list");
    const chosen = selections();
    page.process.hold(PLAN);
    page.click(next);
    assert.deepEqual(chosen, [next]);
    await page.viewing.pass(1_000);
    assert.deepEqual([page.shown.current, page.shown.highlighted], [[], [next]], "asked for, and nothing plays yet");
    page.process.release();
    await plays(page);
    assert.deepEqual([page.shown.current, page.shown.highlighted], [[next], [next]], "plays");
  });
}

test("a failure after which the viewer goes back to the list leaves the list and its highlight", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.click(2);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
  await settled();
  const { rows, highlighted, system } = page.shown;
  assert.deepEqual([page.viewing.state, rows, highlighted, system], ["CHOOSING_FILE", ["Film.E02", "Film.E03"], [2], null]);
});

test("the only film of a release with subtitles and sound beside it has no list to open or to go back to", BOUND, async (t) => {
  const process = new ProxyProcess();
  const beside = [["srt", "subtitle"], ["mka", "audio"]].map(([suffix, kind], at) => ({ fileIndex: 4 + at, name: `Film.E02.${suffix}`, kind, length: 1e6 }));
  const files = [process.film.files[0], ...beside];
  process.answerWith(CONTENTS, () => ({ status: 200, body: JSON.stringify({ name: "Film", infoHash: "a".repeat(40), files, items: [{ fileIndex: 2 }] }) }));
  process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  assert.equal(page.viewing.shown.findLast(({ kind }) => kind === "error screen").canGoBackToPlaylist, false);
  const { all, video, audio, subtitles } = pageFacts().get("files");
  assert.deepEqual([all, video, audio, subtitles].map((files) => files.map(({ index }) => index)), [[2, 4, 5], [2], [5], [4]]);
  document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.PANEL_CHANGED, { detail: { panel: "playlist" } }));
  assert.equal(page.list.hidden, true);
});

test("a release opened over another one is never named by a file of the old one's number before it plays", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page);
  page.process.film.files = [2, 3].map((fileIndex) => ({ fileIndex, name: `Other.E0${fileIndex}.mkv`, kind: "video", length: 1e9 }));
  const before = page.system.titles.length;
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the other list");
  assert.deepEqual(page.system.titles.slice(before).filter((title) => title?.includes(".mkv")), []);
  assert.deepEqual([page.shown.rows, page.shown.highlighted, page.shown.system], [["Other.E02", "Other.E03"], [], null]);
});

test("a release opened after the first file chosen of another one failed has no row highlighted", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  page.click(3);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the other list");
  assert.deepEqual([page.shown.highlighted, page.shown.current], [[], []]);
});

test("a release opened again after it was closed is not named by the file that played", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  await page.viewing.leave();
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  assert.equal(page.shown.tab, "Torrent TV | Show");
});

for (const [from, open] of [["a magnet link", (page) => page.viewing.open()], ["a torrent file", (page) => page.viewing.openFromAddress()]]) {
  test(`a film opened from ${from} has its file chosen when the page says that it is`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    const chosen = [];
    document.addEventListener(LOADING_EVENTS.FILE_CHOSEN, ({ detail }) => { chosen.push([detail.fileIndex, pageFacts().get("chosenFile")]); });
    await open(page);
    await plays(page);
    assert.ok(chosen.length > 0);
    assert.deepEqual(chosen.filter(([said, held]) => said !== 2 || held !== 2), []);
  });
}

// --- after a failure ---------------------------------------------------------------------------------------------------

/** The page after a file played from 100 s for 10 s, and the place it was at. */
async function played(t, { fileIndex = 2, process } = {}) {
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open({ fileIndex, currentTime: 100 });
  await plays(page);
  await page.viewing.pass(10_000);
  return { page, place: page.viewing.video.currentTime };
}
/** The files the page asked a proxy to prepare, in order. */
const openedOf = (process) => process.asked(PLAN).map(({ body }) => JSON.parse(body).fileIndex);
/** Fails the plan of the file asked for by `ask`, and lets the next one succeed. */
async function failsToOpen(page, ask) {
  const mend = page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  await ask();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  mend();
}
const OTHER = `magnet:?xt=urn:btih:${"b".repeat(40)}&dn=Other`;
/** The release, the file and the place the address names. */
function addressed() {
  const { searchParams } = new URL(location.href);
  return { magnet: searchParams.get("magnet"), file: searchParams.get("fileIndex"), place: Number(searchParams.get("currentTime")) };
}
const isNear = (seconds, place) => Math.abs(seconds - place) <= 2;
const marks = (page) => [page.shown.current, page.shown.highlighted];

test("a file that fails while it plays keeps its highlight and its place in the system's controls, and Retry goes on where it was", BOUND, async (t) => {
  const { page, place } = await played(t);
  const told = [];
  pageFacts().listen(["activeFile", "state"], () => { told.push([pageFacts().get("state"), pageFacts().get("activeFile")]); });
  await page.viewing.failPlayer();
  assert.deepEqual(told, [["ADVANCING", 2], ["ERROR", 2], ["ERROR", -1]], "no reader finds a playing state without its file");
  assert.deepEqual([page.viewing.state, ...marks(page)], ["ERROR", [], [2]]);
  assert.deepEqual([page.shown.system, page.shown.neighbours], ["Film.E02.mkv", [false, true]]);
  assert.ok(isNear(addressed().place, place), location.search);
  await page.viewing.retry();
  await plays(page);
  assert.ok(isNear(page.viewing.video.currentTime, place), `plays at ${page.viewing.video.currentTime} s, failed at ${place} s`);
  assert.deepEqual([...marks(page), openedOf(page.process)], [[2], [2], [2, 2]]);
});

test("a file that failed while it played is played again by a click on its row in the list", BOUND, async (t) => {
  const { page } = await played(t);
  await page.viewing.failPlayer();
  document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
  await settled();
  assert.deepEqual([page.viewing.state, ...marks(page)], ["CHOOSING_FILE", [], [2]]);
  const chosen = selections();
  page.click(2);
  assert.deepEqual(chosen, [2]);
  await plays(page);
  assert.deepEqual([...marks(page), openedOf(page.process)], [[2], [2], [2, 2]]);
});

for (const [failed, fail] of [["the playing", (page) => page.viewing.failPlayer()], ["the chosen", (page) => failsToOpen(page, () => page.click(3))]]) {
  test(`the next file asked for in the system's controls plays after ${failed} file failed`, BOUND, async (t) => {
    const { page } = await played(t);
    await fail(page);
    const before = openedOf(page.process);
    page.system.handlers.get("nexttrack")();
    await settled();
    assert.equal(page.viewing.state, "OPENING");
    await plays(page);
    assert.deepEqual([...marks(page), openedOf(page.process), page.shown.system], [[3], [3], [...before, 3], "Film.E03.mkv"]);
    assert.equal(page.viewing.isRetryOffered, false);
  });
}

test("a file asked for after a failure that fails too brings the error screen again", BOUND, async (t) => {
  const { page } = await played(t);
  await page.viewing.failPlayer();
  await failsToOpen(page, async () => {
    page.system.handlers.get("nexttrack")();
    await settled();
    assert.equal(page.viewing.state, "OPENING");
  });
  assert.deepEqual([page.viewing.errors.length, ...marks(page)], [2, [], [3]]);
  assert.equal(page.viewing.shown.findLast(({ kind }) => kind === "error screen" || kind === "overlay").kind, "error screen");
});

test("a film paused by the viewer when it failed is paused after Retry", BOUND, async (t) => {
  const { page, place } = await played(t);
  await page.viewing.pauseByViewer();
  await page.viewing.failPlayer();
  assert.equal(page.viewing.state, "ERROR");
  await page.viewing.retry();
  await page.viewing.pass(10_000);
  assert.deepEqual([page.viewing.state, page.viewing.video.paused, isNear(page.viewing.video.currentTime, place)], ["PAUSED", true, true]);
});

/** What the viewer does with the other release before Back, by the state it leads to. */
const LEFT_IN = {
  ERROR: async (page) => { await page.viewing.open({ magnetUri: OTHER, currentTime: 500 }); await plays(page); await page.viewing.pass(3_000); await page.viewing.failPlayer(); },
  ADVANCING: async (page) => { await page.viewing.open({ magnetUri: OTHER, currentTime: 500 }); await plays(page); await page.viewing.pass(3_000); },
  PAUSED: async (page) => { await LEFT_IN.ADVANCING(page); await page.viewing.pauseByViewer(); },
  CHOOSING_FILE: async (page) => {
    await page.viewing.open({ magnetUri: OTHER, fileIndex: null });
    await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the other list");
  },
  OPENING: async (page) => { page.process.hold(PLAN); await page.viewing.open({ magnetUri: OTHER, currentTime: 500 }); await page.viewing.pass(1_000); },
  IDLE: async (page) => { await page.viewing.leave(); }
};
const SINGLE = ["ERROR", "ADVANCING"];
/** Whether the address is the one of this film, and near this place of it. */
const isAddressOf = ({ magnet, file }, place) => addressed().magnet === magnet && addressed().file === file && isNear(addressed().place, place);

for (const [state, files] of [...Object.keys(LEFT_IN).map((state) => [state, 2]), ...SINGLE.map((state) => [state, 1])]) {
  test(`Back from ${state} to the release before, ${files === 1 ? "each of one film" : "each of several films"}: its file is there at its place`, BOUND, async (t) => {
    const process = new ProxyProcess();
    process.film.files = process.film.files.slice(0, files);
    const { page, place } = await played(t, { process });
    const film = addressed();
    await LEFT_IN[state](page);
    assert.equal(page.viewing.state, state);
    const entries = page.viewing.addresses.length;
    const end = state === "PAUSED" ? "PAUSED" : "ADVANCING";
    await page.viewing.back();
    process.release();
    await page.viewing.until(() => pageFacts().get("activeFile") === 2 && page.viewing.state === end && page.viewing.video.readyState >= 2, "the film before");
    assert.ok(isNear(page.viewing.video.currentTime, place), `is at ${page.viewing.video.currentTime} s, was left at ${place} s`);
    assert.deepEqual([page.viewing.video.paused, ...marks(page)], [end === "PAUSED", [2], [2]]);
    assert.ok(isAddressOf(film, place), location.search);
    await page.viewing.pass(6_000);
    assert.ok(isAddressOf(film, page.viewing.video.currentTime), "the address goes on with the film");
    assert.equal(page.viewing.video.currentTime > place + 4, end === "ADVANCING");
    assert.equal(page.viewing.addresses.length, entries - 1, "no entry is added");
  });
}

test("Back from a file that plays to the one before it in the same release plays that one where it was", BOUND, async (t) => {
  const { page, place } = await played(t, { fileIndex: 3 });
  const film = addressed();
  page.click(2);
  await page.viewing.until(() => pageFacts().get("activeFile") === 2, "the other file");
  await page.viewing.pass(3_000);
  await page.viewing.back();
  await page.viewing.until(() => pageFacts().get("activeFile") === 3, "the file before");
  await page.viewing.pass(6_000);
  assert.ok(page.viewing.video.currentTime > place + 4);
  assert.ok(isAddressOf(film, page.viewing.video.currentTime), location.search);
  assert.equal(page.viewing.addresses.length, 2, "no entry is added");
});

test("Back to a release whose address names no file opens its list", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  const { magnet, file } = addressed();
  assert.equal(file, null);
  const { files } = page.process.film;
  page.process.film.files = files.map((one) => ({ ...one, name: one.name.replace("Film", "Other") }));
  await LEFT_IN.ADVANCING(page);
  page.process.film.files = files;
  await page.viewing.back();
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files again");
  assert.deepEqual([page.shown.rows, ...marks(page), addressed().magnet, addressed().file], [["Film.E02", "Film.E03"], [], [], magnet, null]);
  assert.equal(page.viewing.addresses.length, 2, "no entry is added");
});

test("a release that fails to open after Back keeps its address, which goes on once it plays", BOUND, async (t) => {
  const { page, place } = await played(t);
  const film = addressed();
  await LEFT_IN.ADVANCING(page);
  await failsToOpen(page, () => page.viewing.back());
  assert.ok(isAddressOf(film, place), location.search);
  assert.deepEqual(marks(page), [[], [2]]);
  document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
  await settled();
  page.click(2);
  await plays(page);
  await page.viewing.pass(6_000);
  assert.ok(page.viewing.video.currentTime > 4);
  assert.ok(isAddressOf(film, page.viewing.video.currentTime), location.search);
  assert.equal(page.viewing.addresses.length, 2, "no entry is added");
});

test("Back from a film that failed to the list it was chosen from shows the list", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.click(2);
  await plays(page);
  await page.viewing.pass(3_000);
  await page.viewing.failPlayer();
  await page.viewing.back();
  assert.deepEqual([page.viewing.state, ...marks(page)], ["CHOOSING_FILE", [], [2]]);
});

test("a second click on the first file chosen does not ask for it again", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.process.hold(PLAN);
  const chosen = selections();
  page.click(2);
  await page.viewing.pass(1_000);
  page.click(2);
  assert.deepEqual([page.viewing.state, chosen], ["OPENING", [2]]);
});

test("another release opened after a failure takes the old file's name and neighbours from the system's controls", BOUND, async (t) => {
  const { page } = await played(t);
  await page.viewing.failPlayer();
  await page.viewing.open({ magnetUri: OTHER, fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the other list");
  assert.deepEqual([page.shown.system, page.shown.neighbours], [null, [false, false]]);
});

test("Retry of a release that failed before a file was chosen opens it", BOUND, async (t) => {
  const process = new ProxyProcess();
  const page = await ReadersPage.load(t, { process, pool: [process], isServerFull: true });
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.isRetryOffered, "the server is full");
  assert.equal(page.viewing.state, "ERROR");
  page.viewing.network.isServerFull = false;
  const before = page.viewing.states.length;
  await page.viewing.retry();
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files", 60_000);
  assert.deepEqual([page.viewing.states.slice(before), page.shown.rows], [["OPENING", "CHOOSING_FILE"], ["Film.E02", "Film.E03"]]);
});

// The failure is the proxy's answer to the question for the plan: the page knows of it only by that answer.
for (const { name, start, fail, file, asked, from } of [
  { name: "the file of a link that never played", start: (t) => ReadersPage.load(t).then((page) => ({ page, place: 100 })),
    fail: (page) => page.viewing.open({ fileIndex: 3, currentTime: 100 }), file: 3, asked: [3, 3], from: "at the link's place" },
  { name: "a film that played and whose sessions the proxy ended", start: played, fail: (page) => page.process.dropSessions(), file: 2,
    asked: [2, 2, 2], from: "where it was" },
  { name: "a film that is opened again by Retry", start: async (t) => {
    const before = await played(t);
    await before.page.viewing.failPlayer();
    return before;
  }, fail: (page) => page.viewing.retry(), file: 2, asked: [2, 2, 2], from: "where it was" },
  { name: "the file chosen after another one played", start: (t) => played(t).then(({ page }) => ({ page, place: 0 })),
    fail: (page) => page.click(3), file: 3, asked: [2, 3, 3], from: "from its start" }
]) {
  test(`Retry after a proxy refused ${name} opens that file ${from}`, BOUND, async (t) => {
    const { page, place } = await start(t);
    await failsToOpen(page, () => fail(page));
    assert.deepEqual([page.viewing.isRetryOffered, ...marks(page)], [true, [], [file]]);
    const before = page.viewing.states.length;
    const entries = page.viewing.addresses.length;
    await page.viewing.retry();
    await plays(page);
    assert.ok(isNear(page.viewing.video.currentTime, place), `plays at ${page.viewing.video.currentTime} s, expected ${place} s`);
    await page.viewing.pass(6_000);
    assert.ok(page.viewing.video.currentTime > place + 4, "the film plays on");
    assert.deepEqual([page.viewing.states.slice(before), openedOf(page.process), ...marks(page)], [["OPENING", "ADVANCING"], asked, [file], [file]]);
    assert.deepEqual([addressed().file, page.viewing.addresses.length], [String(file), entries]);
  });
}

test("the file of a link that fails before it plays is highlighted, and a click asks for it again", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await failsToOpen(page, () => page.viewing.open({ fileIndex: 3, currentTime: 100 }));
  assert.deepEqual(marks(page), [[], [3]]);
  document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
  await settled();
  const chosen = selections();
  page.click(3);
  assert.deepEqual(chosen, [3]);
  await plays(page);
  assert.deepEqual([...marks(page), openedOf(page.process)], [[3], [3], [3, 3]]);
});

// Going on to the next file ends the one before, also when the next one fails: `isAdvanceToNext` of `domain/url-state.js`.
for (const [from, to, where] of [[2, 3, "from its start"], [3, 2, "where it was"]]) {
  test(`Back plays file ${from} ${where}, after file ${to} chosen from it failed`, BOUND, async (t) => {
    const { page, place } = await played(t, { fileIndex: from });
    await failsToOpen(page, () => page.click(to));
    await page.viewing.back();
    await plays(page);
    assert.deepEqual([...marks(page), openedOf(page.process)], [[from], [from], [from, to, from]]);
    assert.ok(isNear(page.viewing.video.currentTime, to > from ? 0 : place), `plays at ${page.viewing.video.currentTime} s, was left at ${place} s`);
  });
}

test("the address keeps the file and the place when the page ends after a failure", BOUND, async (t) => {
  const { page, place } = await played(t);
  await page.viewing.failPlayer();
  await page.viewing.end();
  assert.deepEqual([addressed().file, isNear(addressed().place, place)], ["2", true], location.search);
  assert.equal(page.viewing.addresses.length, 2, "the empty page and the film");
});

test("what is learned of a file after it failed is put into its address and link, and the system's controls keep its name", BOUND, async (t) => {
  const { page, place } = await played(t, { process: seriesProcess() });
  let link = "";
  document.addEventListener(PLAYER_EVENTS.SET_SHARE_LINK, ({ detail }) => { link = detail.url; });
  const { system, neighbours } = page.shown;
  await page.viewing.failPlayer();
  await page.answer("/identify", SERIES);
  await page.answer("/episodes", episodesOf);
  assert.deepEqual([addressed().file, isNear(addressed().place, place)], ["2", true], location.search);
  assert.deepEqual([page.shown.system, page.shown.neighbours], [system, neighbours]);
  for (const address of [location.search, link]) assert.match(address, /tmdb/);
  assert.match(link, /[?&]fileIndex=2(&|$)/);
});

for (const { name, ask, file } of [
  { name: "Retry pressed twice", ask: ["retry", "retry"], file: 2 },
  { name: "Retry pressed after the next file was asked for", ask: ["next", "retry"], file: 3 },
  { name: "the next file asked for after Retry was pressed", ask: ["retry", "next"], file: 3 }
]) {
  test(`${name}: one opening, of file ${file}`, BOUND, async (t) => {
    const { page } = await played(t);
    await page.viewing.failPlayer();
    const before = page.viewing.states.length;
    for (const what of ask) {
      if (what === "next") page.system.handlers.get("nexttrack")();
      else document.dispatchEvent(new CustomEvent(APP_EVENTS.RETRY_PLAYBACK));
    }
    await plays(page);
    await page.viewing.pass(5_000);
    assert.deepEqual([openedOf(page.process), page.process.sessionStarts.length, ...marks(page)], [[2, file], 2, [file], [file]]);
    assert.deepEqual(page.viewing.states.slice(before), ["OPENING", "ADVANCING"]);
  });
}

test("a connection lost after a failure opens nothing by itself, and Retry goes on where the film was", BOUND, async (t) => {
  const { page, place } = await played(t);
  await page.viewing.failPlayer();
  const before = page.viewing.states.length;
  const next = new ProxyProcess();
  await page.viewing.lose(next);
  await page.viewing.pass(60_000);
  assert.deepEqual([openedOf(next), next.sessionStarts.length, page.viewing.states.length, page.viewing.errors.length], [[], 0, before, 1]);
  assert.equal(page.viewing.isRetryOffered, true);
  await page.viewing.retry();
  await plays(page);
  assert.ok(isNear(page.viewing.video.currentTime, place), `plays at ${page.viewing.video.currentTime} s, failed at ${place} s`);
  assert.deepEqual([openedOf(next), ...marks(page)], [[2], [2], [2]]);
});

test("a film whose connection is lost for good is no longer the one that plays, and its row stays highlighted", BOUND, async (t) => {
  const { page } = await played(t);
  await page.viewing.lose();
  await page.viewing.until(() => page.viewing.isRetryOffered, "the reconnects give up", 200_000);
  assert.deepEqual([page.viewing.state, ...marks(page)], ["ERROR", [], [2]]);
  page.viewing.network.process = new ProxyProcess();
  await page.viewing.retry();
  await plays(page);
  assert.deepEqual(marks(page), [[2], [2]]);
});

/** A release of 300 files whose sizes are found nowhere else; what is asked of `text` is which of its files it holds. */
function largeRelease() {
  const files = Array.from({ length: 300 }, (_none, at) => ({ fileIndex: at + 2, name: `Show.S01E${at + 1}.mkv`, kind: "video", length: 7_310_000_000 + at }));
  const process = new ProxyProcess();
  process.answerWith(CONTENTS, () => ({ status: 200, body: JSON.stringify({ name: "Show", infoHash: "a".repeat(40), shape: "series", files,
    items: files.map(({ fileIndex }, at) => ({ fileIndex, episode: { season: 1, episodes: [at + 1], part: null, special: false } })) }) }));
  return { process, filesIn: (value) => files.filter(({ length }) => JSON.stringify(value).includes(String(length))).length };
}
/** The names of the fields below a value, at any depth. */
const fieldsBelow = (value) => (value && typeof value === "object"
  ? [...(Array.isArray(value) ? [] : Object.keys(value)), ...Object.values(value).flatMap(fieldsBelow)] : []);

test("the file list is in the fact `files` and in no other one", BOUND, async (t) => {
  const { process, filesIn } = largeRelease();
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open();
  await plays(page);
  await page.answer("/identify", SERIES);
  await page.answer("/episodes", episodesOf);
  const facts = pageFacts();
  assert.equal(filesIn(facts.get("files")), 300);
  const information = facts.get("mediaInfo");
  assert.equal(information.work.title, "The Show");
  assert.deepEqual([filesIn(information), fieldsBelow(information).filter((name) => name === "files")], [0, []]);
});

test("the debug object names the torrent and holds none of its files", BOUND, async (t) => {
  const { process, filesIn } = largeRelease();
  const page = await ReadersPage.load(t, { process });
  await page.viewing.openFromAddress();
  await page.viewing.until(() => filesIn(pageFacts().get("files")) === 300, "the proxy's list");
  const { torrent } = globalThis.__TORRENT_TV_DEBUG__;
  assert.equal(torrent.fileName, "film.torrent");
  assert.deepEqual([filesIn(torrent), fieldsBelow(torrent).filter((name) => ["files", "video", "audio", "subtitles"].includes(name))], [0, []]);
});

// --- media information -------------------------------------------------------------------------------------------------

test("media information that arrives late and in parts names the rows, the groups, the tab and the system's controls", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  const [first] = page.list.querySelectorAll("details");
  assert.deepEqual(page.shown.groups, ["Season 1", "Season 2"]);
  assert.deepEqual([page.shown.tab, page.shown.system], ["Torrent TV | Show | Season 1 | Episode 1", "Show.S01E01.mkv"]);
  page.list.querySelectorAll("details")[1].open = true;

  await page.answer("/identify", SERIES);
  assert.equal(page.shown.tab, "Torrent TV | The Show | Season 1 | Episode 1");
  await page.answer("/episodes", episodesOf);
  assert.equal(page.shown.tab, "Torrent TV | The Show | Season 1 | Episode 1: Part 1.1");
  assert.ok(page.shown.rows[0].includes("Part 1.1"), page.shown.rows[0]);
  assert.ok(page.shown.system.includes("Part 1.1"), page.shown.system);
  const groups = page.list.querySelectorAll("details");
  assert.deepEqual([groups[0] === first, groups.map(({ open }) => open)], [true, [true, true]], "the groups are the ones the viewer opened");
});

test("the question about a release of one film names the film's file", BOUND, async (t) => {
  const process = new ProxyProcess();
  process.answerWith(CONTENTS, () => ({ status: 200, body: JSON.stringify({ name: "Release", infoHash: "a".repeat(40), shape: "single",
    files: [{ fileIndex: 2, name: "Moana.2016.mkv", kind: "video", length: 1e9 }], items: [{ fileIndex: 2 }] }) }));
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open();
  await plays(page);
  const asked = page.questions.filter(({ path, body }) => path.endsWith("/identify") && body.names.some((name) => name.startsWith("Moana.2016")));
  assert.ok(asked.length > 0, JSON.stringify(page.questions.map(({ path, body }) => [path, body.names])));
});

test("a season that only the media information names groups the rows when it arrives", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess({ isSeasonStated: false }) });
  await page.viewing.open();
  await plays(page);
  assert.deepEqual(page.shown.groups, []);
  await page.answer("/identify", { ...SERIES, work: { ...SERIES.work, seasons: [{ number: 1 }] } });
  assert.deepEqual([page.shown.groups, page.shown.highlighted], [["Season 1"], [2]]);
});

test("information that arrives while another file is being opened names the one that plays in the system's controls", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  page.process.hold(PLAN);
  page.click(3);
  await page.viewing.pass(1_000);
  await page.answer("/identify", SERIES);
  await page.answer("/episodes", episodesOf);
  assert.ok(page.shown.system.includes("Part 1.1"), page.shown.system);
  assert.equal(page.shown.tab, "Torrent TV | The Show | Season 1 | Episode 2: Part 1.2");
});

test("the group of the file that is chosen opens", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  const [, second] = page.list.querySelectorAll("details");
  assert.equal(second.open, false);
  page.click(4);
  assert.equal(second.open, true);
});

test("the work is put into the address and the link when it is known", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  let link = "";
  document.addEventListener(PLAYER_EVENTS.SET_SHARE_LINK, ({ detail }) => { link = detail.url; });
  await page.viewing.open();
  await plays(page);
  assert.doesNotMatch(location.search, /tmdb/);
  await page.answer("/identify", SERIES);
  assert.match(location.search, /tmdb/);
  assert.match(link, /tmdb/);
});

test("the system's controls keep the picture of a work while more is learned of it, and take another one's", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  const poster = (file) => ({ kind: "poster", role: "poster", file, width: 500, height: 750 });
  await page.viewing.open();
  await plays(page);
  await page.answer("/identify", { ...SERIES, work: { ...SERIES.work, images: [poster("posterone.jpg"), poster("postertwo.jpg")] } });
  const { artwork } = page.system;
  assert.ok(artwork.length > 0);
  const random = t.mock.method(Math, "random", () => (artwork[0].includes("posterone") ? 0.9 : 0));
  await page.answer("/episodes", episodesOf);
  assert.deepEqual(page.system.artwork, artwork);
  random.mock.restore();
  await page.viewing.leave();
  assert.deepEqual(page.system.artwork, []);
});

test("the names asked for as a release opens are those of the season in view", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  assert.deepEqual([...new Set(page.wanted.flat())].sort(), [2, 3]);
});

test("an answer about a release the viewer has closed changes nothing", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  await page.viewing.leave();
  await page.answer("/identify", SERIES);
  assert.deepEqual(shownBy(page), NOTHING_SHOWN);
});

test("the media information holds only text, numbers, booleans, null, lists and records, the cover as its address", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  let last = null;
  onFact("mediaInfo", (value) => { last = value; });
  await page.viewing.open();
  await plays(page);
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: { selection: last.selection, fileIndex: 2, ...detail } }));
  send(MEDIA_INFO_EVENTS.CONTAINER, { container: { title: "The Film" } });
  send(MEDIA_INFO_EVENTS.CONTAINER_COVER, { cover: new Blob(["cover"], { type: "image/png" }) });
  assert.match(last.containers[2].coverUrl, /^blob:/);
  const strange = [];
  const look = (value, at) => {
    if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) return;
    if (typeof value !== "object" || ![Object.prototype, Array.prototype].includes(Object.getPrototypeOf(value))) strange.push(at);
    else for (const [name, inner] of Object.entries(value)) look(inner, `${at}.${name}`);
  };
  look(last, "mediaInfo");
  assert.deepEqual(strange, []);
});

// --- readers that come late, and steps ----------------------------------------------------------------------------------

test("components that begin after a film plays show what the ones that were there show", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  await page.viewing.open();
  await plays(page);
  await page.answer("/identify", SERIES);
  await page.answer("/episodes", episodesOf);
  const { shown } = page;
  document.title = "";
  await page.reload();
  assert.deepEqual(page.shown, shown);
});

test("at no telling is a file active that the list does not hold, or a list of films without its information", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: seriesProcess() });
  const facts = pageFacts();
  const wrong = [];
  let tellings = 0;
  facts.listen(["files", "activeFile", "chosenFile", "mediaInfo", "state"], () => {
    tellings += 1;
    const [{ all, video }, activeFile, state] = ["files", "activeFile", "state"].map((name) => facts.get(name));
    if (activeFile >= 0 && !all.some(({ index }) => index === activeFile)) wrong.push(`${tellings}: ${activeFile} plays and is not in the list`);
    if (video.length > 0 && !facts.get("mediaInfo")) wrong.push(`${tellings}: films without their information`);
    if (state === "ADVANCING" && (activeFile < 0 || facts.get("chosenFile") !== activeFile)) wrong.push(`${tellings}: ADVANCING before its file`);
  });
  await page.viewing.open();
  await plays(page);
  page.click(3);
  await plays(page);
  await page.viewing.leave();
  assert.deepEqual([wrong, tellings > 5], [[], true]);
});

/** What happens to a file that plays, each to its end. */
const MOMENTS = {
  "the viewer closes it": (page) => page.viewing.leave(),
  "another file is chosen": async (page) => { page.click(3); await page.viewing.pass(1_000); await plays(page); },
  "it fails and is retried": async (page) => { await page.viewing.failPlayer(); await page.viewing.retry(); await plays(page); },
  "another release is opened over it": async (page) => { await LEFT_IN.ADVANCING(page); },
  "Back leads to the release before": async (page) => { await LEFT_IN.ADVANCING(page); await page.viewing.back(); await page.viewing.pass(5_000); },
  "Back leads to the empty page": async (page) => { await page.viewing.back(); },
  "its connection is lost for good": async (page) => {
    await page.viewing.lose();
    await page.viewing.until(() => page.viewing.isRetryOffered, "the reconnects give up", 200_000);
  }
};
for (const [moment, happens] of Object.entries(MOMENTS)) {
  test(`no reader is told that a film plays without its file when ${moment}`, BOUND, async (t) => {
    const { page } = await played(t);
    const told = [];
    pageFacts().listen(["activeFile", "state"], () => { told.push(`${pageFacts().get("state")} ${pageFacts().get("activeFile")}`); });
    await happens(page);
    assert.ok(told.length > 1);
    assert.deepEqual(told.filter((facts) => facts === "ADVANCING -1"), [], told.join(", "));
  });
}

// --- the player ---------------------------------------------------------------------------------------------------------

const WORK = (title, file) => ({ normalized: { title, images: [{ kind: "backdrop", role: "backdrop", file, url: file, width: 1920, height: 1080 }] } });
const TWO_WORKS = { releaseName: "Pack", pictures: { 0: WORK("First", "firstpicture.jpg"), 1: WORK("Second", "secondpicture.jpg") } };

test("the player names the file that is being opened, and keeps that name when the file is ready", BOUND, async (t) => {
  const { node, choose } = await playerPage(t);
  setFacts({ mediaInfo: TWO_WORKS, files: { video: [{ index: 0 }, { index: 1 }] } });
  assert.deepEqual([node("#player__panel-title").textContent, node("#player__playlist-toggle").hidden], ["Pack", false]);
  choose(0);
  assert.equal(node("#player__panel-title").textContent, "First");
  setFacts({ activeFile: 0 });
  assert.equal(node("#player__panel-title").textContent, "First");
  choose(1);
  assert.equal(node("#player__panel-title").textContent, "Second", "before it is ready");
});

test("the player that begins after its facts were set shows them", BOUND, async (t) => {
  const failed = t.mock.method(console, "error", () => {});
  const { node } = await playerPage(t, () => {
    setFacts({ mediaInfo: TWO_WORKS, files: { video: [{ index: 0 }, { index: 1 }] }, activeFile: 1, state: "OPENING" });
  });
  await settled();
  assert.deepEqual([node("#player__panel-title").textContent, node("#player__playlist-toggle").hidden, node("#player").hidden,
    node("#player__buffering").hidden], ["Second", false, false, false]);
  assert.equal(failed.mock.callCount(), 0);
});

test("the player keeps the picture of a file while more is learned of it, and takes another file's at once", BOUND, async (t) => {
  const { node, choose } = await playerPage(t);
  const picture = () => node("#player__poster").src;
  setFacts({ mediaInfo: TWO_WORKS, files: { video: [{ index: 0 }, { index: 1 }] } });
  choose(0);
  const first = picture();
  assert.match(first, /firstpicture\.jpg$/);
  setFacts({ mediaInfo: { ...TWO_WORKS, pictures: { ...TWO_WORKS.pictures, 0: WORK("First", "laterpicture.jpg") } } });
  assert.equal(picture(), first);
  choose(1);
  assert.match(picture(), /secondpicture\.jpg$/);
});

test("the list that is open in the player closes when its films are gone", BOUND, async (t) => {
  await playerPage(t);
  const panels = [];
  document.addEventListener(PLAYER_EVENTS.PANEL_CHANGED, ({ detail }) => { panels.push(detail.panel); });
  setFacts({ files: { video: [{ index: 0 }, { index: 1 }] }, state: "CHOOSING_FILE" });
  document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.OPEN_PLAYLIST));
  setFacts({ files: null });
  assert.deepEqual(panels, ["playlist", null]);
});

test("a play the viewer asks for in ADVANCING starts an element the browser has not let play", BOUND, async (t) => {
  const { video, request } = await playerPage(t, null, { withMachine: true });
  signalApp(APP_EVENT.SOURCE_OPENED, { viewerWantsPlayback: true });
  signalApp(APP_EVENT.STREAM_READY, { viewerWantsPlayback: true });
  video.paused = true;
  video.plays = 0;
  request("mediaplayrequest");
  assert.deepEqual([video.plays, video.paused], [1, false]);
  request("mediaplayrequest");
  assert.equal(video.plays, 1, "an element that plays is left alone");
  request("mediapauserequest");
  assert.equal(video.paused, true);
  request("mediaplayrequest");
  assert.deepEqual([video.plays, video.paused], [2, false], "started once from PAUSED");
});
