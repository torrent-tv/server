/**
 * @file Back and Forward within one release while a file of it is being opened (torrent-tv/meta#574, stage 7): the page goes to what
 * the address names, and the file that was being opened never plays. The whole page over fakes of the browser, the server and a
 * proxy. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const PLAN = /^POST \/api\/playback-plan$/;
const START = /^POST \/api\/transcode-sessions$/;
const CONTENTS = /^GET \/api\/sources\/[^/]+\/files$/;
const PLAYLIST = /^GET \/transcode\/.*\.m3u8$/;
/** How far the opening of the file is when the viewer goes back: its plan, its session or its playlist is awaited. */
const STAGES = { plan: PLAN, session: START, playlist: PLAYLIST };

const filesOf = (page, pattern) => page.process.asked(pattern).map(({ body }) => JSON.parse(body).fileIndex);
const isNear = (seconds, place) => Math.abs(seconds - place) <= 2;
function addressed() {
  const { searchParams } = new URL(location.href);
  return { file: searchParams.get("fileIndex"), place: Number(searchParams.get("currentTime") ?? 0) };
}
const plays = (page, fileIndex) => page.viewing.until(() => pageFacts().get("activeFile") === fileIndex && page.viewing.state === "ADVANCING" &&
  page.viewing.video.readyState >= 2, `file ${fileIndex} plays`);
const lists = (page) => page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");

/** The page once a file has played from 100 s for 5 s, opened by its link. */
async function played(t, fileIndex = 3) {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex, currentTime: 100 });
  await plays(page, fileIndex);
  await page.viewing.pass(5_000);
  return { page, place: page.viewing.video.currentTime };
}

/** Lets the viewer choose a file, holds its opening at a stage, and notes each file that is said to play from then on. */
async function opening(page, fileIndex, stage = "plan") {
  page.process.hold(STAGES[stage]);
  page.click(fileIndex);
  await page.viewing.until(() => page.process.held.length > 0, `the opening waits for its ${stage}`);
  assert.equal(page.viewing.state, "OPENING");
  assert.equal(addressed().file, String(fileIndex));
  const active = [];
  pageFacts().listen(["activeFile"], () => { active.push(pageFacts().get("activeFile")); });
  return active;
}

/** That this file plays from this place, was reached over no other one, and goes on in the address, with no entry added. */
async function assertPlays(page, { file, place, active, entries }) {
  await plays(page, file);
  assert.ok(isNear(page.viewing.video.currentTime, place), `plays at ${page.viewing.video.currentTime} s, expected ${place} s`);
  await page.viewing.pass(6_000);
  assert.ok(page.viewing.video.currentTime > place + 4, "the file plays on");
  assert.deepEqual([addressed().file, isNear(addressed().place, page.viewing.video.currentTime)], [String(file), true], location.search);
  assert.deepEqual([page.shown.current, page.shown.highlighted, page.viewing.addresses.length], [[file], [file], entries]);
  assert.deepEqual(active.filter((one) => one >= 0 && one !== file), [], "another file is said to play");
}

for (const stage of Object.keys(STAGES)) {
  test(`Back while the next file waits for its ${stage} plays the file before where it was`, BOUND, async (t) => {
    const { page, place } = await played(t);
    const active = await opening(page, 2, stage);
    active.length = 0;
    await page.viewing.back();
    page.process.release();
    await assertPlays(page, { file: 3, place, active, entries: 2 });
    assert.equal(filesOf(page, START).at(-1), 3, "the last session is of the file that plays");
  });

  test(`Back to the list while the first file waits for its ${stage} shows the list, and the file does not play`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await page.viewing.open({ fileIndex: null });
    await lists(page);
    const active = await opening(page, 2, stage);
    const { offeredTo, peers } = page.viewing.network;
    const offers = offeredTo.length;
    let shows = 0;
    document.addEventListener(PLAYER_EVENTS.OPEN_PLAYLIST, () => { shows += 1; });
    await page.viewing.back();
    page.process.release();
    await page.viewing.pass(1_000);
    const told = page.process.journal.length;
    await page.viewing.pass(9_000);
    assert.deepEqual([page.viewing.state, page.shown.current, active.filter((one) => one >= 0)], ["CHOOSING_FILE", [], []]);
    assert.deepEqual([shows, page.process.journal.slice(told).filter((name) => name === "report")], [1, []], "the list, and no report of the file");
    assert.deepEqual([page.viewing.video.paused, addressed().file, page.viewing.addresses.length], [true, null, 2]);
    const chosen = [];
    document.addEventListener(PLAYER_EVENTS.SELECT_MEDIA_FILE, ({ detail }) => { chosen.push(detail.fileIndex); });
    page.click(2);
    assert.deepEqual(chosen, [2], "the row asks for the file again");
    await plays(page, 2);
    assert.deepEqual([offeredTo.length, peers.filter(({ closed }) => closed > 0)], [offers, []], "over the connection it had");
  });
}

test("Back while the next file is being opened plays the file it follows from its start, as after it played", BOUND, async (t) => {
  const { page } = await played(t, 2);
  const active = await opening(page, 3);
  active.length = 0;
  await page.viewing.back();
  page.process.release();
  await assertPlays(page, { file: 2, place: 0, active, entries: 2 });
});

test("Back from the file of a link that is being opened leads to the picker, and the file does not play", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  page.process.hold(PLAN);
  await page.viewing.open({ fileIndex: 2, currentTime: 100 });
  await page.viewing.until(() => page.process.held.length > 0, "the opening waits for its plan");
  await page.viewing.back();
  page.process.release();
  await page.viewing.pass(10_000);
  assert.deepEqual([page.viewing.state, page.viewing.video.paused, location.search, page.viewing.addresses.length], ["IDLE", true, "", 1]);
});

test("Back while the files of the release are not known yet opens it by the new address, with its list", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await lists(page);
  page.process.hold(CONTENTS);
  await page.viewing.open({ fileIndex: 2 });
  await page.viewing.until(() => page.process.held.length > 0, "the opening waits for the files");
  assert.deepEqual([page.viewing.state, page.shown.rows, addressed().file, page.viewing.addresses.length], ["OPENING", [], "2", 3]);
  const active = [];
  pageFacts().listen(["activeFile"], () => { active.push(pageFacts().get("activeFile")); });
  await page.viewing.back();
  page.process.release();
  await lists(page);
  await page.viewing.pass(10_000);
  assert.deepEqual([page.viewing.state, page.shown.rows, page.shown.current, page.shown.highlighted],
    ["CHOOSING_FILE", ["Film.E02", "Film.E03"], [], []]);
  assert.deepEqual([active.filter((one) => one >= 0), filesOf(page, PLAN), page.viewing.video.paused], [[], [], true]);
  assert.deepEqual([addressed().file, page.viewing.addresses.length], [null, 2]);
});

/** A release of one film, opened from the picker by its magnet link. */
async function oneFilm(t) {
  const process = new ProxyProcess();
  process.film.files = process.film.files.slice(0, 1);
  const page = await ReadersPage.load(t, { process });
  return { page, open: () => page.viewing.open({ fileIndex: null }) };
}
const ONE_FILM = {
  ...Object.fromEntries(Object.entries(STAGES).map(([stage, pattern]) => [`waits for its ${stage}`, async ({ page, open }) => {
    page.process.hold(pattern);
    await open();
    await page.viewing.until(() => page.process.held.length > 0, `the opening waits for its ${stage}`);
    return 0;
  }])),
  plays: async ({ page, open }) => {
    await open();
    await plays(page, 2);
    await page.viewing.pass(40_000);
    return page.viewing.video.currentTime;
  },
  "has failed": async ({ page, open }) => {
    const place = await ONE_FILM.plays({ page, open });
    await page.viewing.failPlayer();
    assert.equal(page.viewing.state, "ERROR");
    return place;
  }
};

for (const [when, reach] of Object.entries(ONE_FILM)) {
  test(`one Back from a release of one film whose film ${when} leads to the picker, and Forward opens the film where it was`, BOUND, async (t) => {
    const { page, open } = await oneFilm(t);
    const place = await reach({ page, open });
    assert.deepEqual([page.viewing.addresses.length, addressed().file], [2, "2"], "the picker and the film");
    const before = page.viewing.states.length;
    await page.viewing.back();
    page.process.release();
    await page.viewing.pass(10_000);
    assert.deepEqual([page.viewing.states.slice(before), page.viewing.video.paused, location.search, page.viewing.addresses.length], [["IDLE"], true, "", 1]);
    assert.deepEqual([page.shown.rows, page.shown.current], [[], []]);
    await page.viewing.forward();
    await plays(page, 2);
    assert.ok(isNear(page.viewing.video.currentTime, place), `plays at ${page.viewing.video.currentTime} s, expected ${place} s`);
    await page.viewing.pass(6_000);
    assert.ok(page.viewing.video.currentTime > place + 4, "the film plays on");
    assert.deepEqual([page.viewing.addresses.length, isNear(addressed().place, page.viewing.video.currentTime)], [2, true], location.search);
  });
}

test("Back to the address without a file of a release of one film, where there is one, lets the film open and adds no entry", BOUND, async (t) => {
  const { page, open } = await oneFilm(t);
  page.process.hold(CONTENTS);
  await open();
  await page.viewing.until(() => page.process.held.length > 0, "the opening waits for the files");
  await page.viewing.open({ fileIndex: 2 });
  page.process.release();
  page.process.hold(PLAN);
  await page.viewing.until(() => page.process.held.length > 0, "the opening waits for its plan");
  assert.deepEqual([page.viewing.addresses.length, addressed().file], [3, "2"]);
  await page.viewing.back();
  assert.deepEqual([page.viewing.state, addressed().file], ["OPENING", null]);
  page.process.release();
  await plays(page, 2);
  await page.viewing.pass(6_000);
  assert.ok(page.viewing.video.currentTime > 4, "the film plays on");
  assert.deepEqual([filesOf(page, PLAN), addressed().file, page.viewing.addresses.length], [[2], "2", 2]);
});

test("a release of several films keeps the entry of its list between the picker and the file", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await lists(page);
  page.click(2);
  await plays(page, 2);
  const named = page.viewing.addresses.map((address) => {
    const { searchParams } = new URL(address);
    return [searchParams.has("magnet"), searchParams.get("fileIndex")];
  });
  assert.deepEqual(named, [[false, null], [true, null], [true, "2"]]);
  await page.viewing.back();
  await page.viewing.back();
  assert.deepEqual([page.viewing.state, page.viewing.addresses.length], ["IDLE", 1]);
});

test("Back over several entries at once from the picker to the picker opens nothing", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open();
  await plays(page, 2);
  await page.viewing.leave();
  assert.deepEqual([page.viewing.state, location.search, page.viewing.addresses.length], ["IDLE", "", 3]);
  const before = page.viewing.states.length;
  await page.viewing.back(2);
  await page.viewing.pass(5_000);
  assert.deepEqual([page.viewing.states.slice(before), page.viewing.errors, page.viewing.addresses.length], [[], [], 1]);
});

test("Back over several entries at once to another place of the file that plays moves there without opening it", BOUND, async (t) => {
  const { page, place } = await played(t);
  page.click(2);
  await plays(page, 2);
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(3_000);
  const opened = filesOf(page, PLAN);
  await page.viewing.back(2);
  await page.viewing.pass(1_000);
  assert.ok(isNear(page.viewing.video.currentTime, place + 1), `plays at ${page.viewing.video.currentTime} s, expected ${place} s`);
  assert.deepEqual([page.viewing.state, filesOf(page, PLAN), page.viewing.addresses.length], ["ADVANCING", opened, 2]);
});

test("Back to the first file of a release whose files are numbered from 0 plays it", BOUND, async (t) => {
  const process = new ProxyProcess();
  process.film.files = [1, 0].map((fileIndex) => ({ fileIndex, name: `Film.E0${2 - fileIndex}.mkv`, kind: "video", length: 1e9 }));
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open({ fileIndex: 0, currentTime: 100 });
  await plays(page, 0);
  await page.viewing.pass(5_000);
  const active = await opening(page, 1);
  active.length = 0;
  await page.viewing.back();
  page.process.release();
  await plays(page, 0);
  assert.deepEqual([page.viewing.state, page.shown.current, active.filter((one) => one > 0)], ["ADVANCING", [0], []]);
});

test("Retry after the file that Back opens is refused opens that file and not the one that failed before", BOUND, async (t) => {
  const { page, place } = await played(t);
  page.click(2);
  await plays(page, 2);
  await page.viewing.pass(3_000);
  await page.viewing.failPlayer();
  const mend = page.process.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  await page.viewing.back();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  mend();
  await page.viewing.retry();
  await assertPlays(page, { file: 3, place, active: [], entries: 2 });
});

test("Back twice at once while a file is being opened leads to the list two entries before, and no file plays", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await page.viewing.open({ fileIndex: null });
  await lists(page);
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  const active = await opening(page, 2);
  active.length = 0;
  void page.viewing.back();
  await page.viewing.back();
  page.process.release();
  await page.viewing.pass(10_000);
  assert.deepEqual([page.viewing.state, page.shown.current, active.filter((one) => one >= 0)], ["CHOOSING_FILE", [], []]);
  assert.deepEqual([page.viewing.video.paused, addressed().file, page.viewing.addresses.length], [true, null, 2]);
  await page.viewing.end();
  assert.deepEqual([addressed().file, page.viewing.addresses.length], [null, 2], "a page opened again shows the list");
});

test("Back twice at once to an earlier place of the file that is being opened again plays it there", BOUND, async (t) => {
  const { page, place } = await played(t);
  page.click(2);
  await plays(page, 2);
  await page.viewing.pass(3_000);
  const active = await opening(page, 3);
  active.length = 0;
  void page.viewing.back();
  await page.viewing.back();
  page.process.release();
  await assertPlays(page, { file: 3, place, active, entries: 2 });
});

for (const [when, waits] of [["at once", false], ["once the file before plays", true]]) {
  test(`Forward ${when} after Back opens the file again, and no entry is added`, BOUND, async (t) => {
    const { page } = await played(t);
    const active = await opening(page, 2);
    active.length = 0;
    if (waits) {
      await page.viewing.back();
      page.process.release();
      await plays(page, 3);
      await page.viewing.pass(3_000);
      active.length = 0;
      await page.viewing.forward();
    } else {
      void page.viewing.back();
      await page.viewing.forward();
      page.process.release();
    }
    await plays(page, 2);
    await assertPlays(page, { file: 2, place: 0, active: waits ? active.slice(active.indexOf(2)) : active, entries: 3 });
  });
}
