/**
 * @file What the viewer sees of the stores of the open file (torrent-tv/meta#574, stage 4): the chapters on the timeline and in
 * the panel and the lines of the subtitle tracks, over lost connections, a restarted proxy and another file. The whole page runs, over fakes of the browser and of
 * the proxy; nothing reaches a torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { chapter, chaptersStore, line, trackStore } from "./fixtures/material-stores.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";
import { filmProxy, PATHS } from "./fixtures/viewing-paths.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";

const BOUND = { timeout: 30_000 };
const FILE = { sourceKey: "torrent:abc", fileIndex: 2 };
const OPENING = chapter("Opening", 0);
const MIDDLE = chapter("Middle", 1_200);
const ENDING = chapter("Ending", 6_000);
/** The words a restarted proxy has for the chapters, so that what is shown says whose it is. */
const RESTARTED = [chapter("New opening", 0), chapter("New ending", 6_000)];
const AVAILABLE = { state: "available", complete: true };
const tenMinutesBehind = () => Date.now() - 600_000;

/** The page with the film playing at 600 s and the proxy's stores of it, `{ chapters, tracks }`. */
async function playing(t, stores, options = {}) {
  const proxy = filmProxy(options);
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 600 });
  proxy.viewing.names(stores);
  await page.pass(250);
  return { page, proxy };
}

/** What the timeline has shown since `from`, without the repeats. */
const shownSince = (page, from) => [...new Set(page.timelines.slice(from).map((titles) => titles.join(", ")))];

// --- the chapters ------------------------------------------------------------------------------------------------------

test("the chapters appear on the timeline and in the panel once the proxy has read them, without a request (AC 4.1)", BOUND, async (t) => {
  const store = chaptersStore("pending");
  const { page, proxy } = await playing(t, { chapters: store });
  assert.deepEqual([page.timeline, page.panel], [[], ["Reading chapters…"]]);
  store.write({ state: AVAILABLE, chapters: { 0: OPENING, 1: MIDDLE, 2: ENDING } });
  await page.pass(250);
  assert.deepEqual(page.timeline, ["Opening", "Middle", "Ending"]);
  assert.deepEqual(page.panel, ["Opening", "Middle", "Ending"]);
  const { sourceKey, fileIndex } = page.chapterSnapshots.at(-1);
  assert.deepEqual({ sourceKey, fileIndex }, FILE);
  assert.deepEqual(proxy.asked(/\/chapters$/), []);
  assert.equal(page.linesOf(/^\[material\] chapters state=available sections=3$/).length, 1);
});

for (const [name, lose] of [["the control connection alone", ({ page }) => { page.network.loseControl(); }],
  ["every connection", ({ page, proxy }) => page.lose(proxy)]]) {
  test(`a chapter that changed and one that was added while ${name} was lost are on the timeline after it, which was never empty (AC 4.1)`,
    BOUND, async (t) => {
      const store = chaptersStore("available", [OPENING, ENDING]);
      const { page, proxy } = await playing(t, { chapters: store });
      assert.deepEqual(page.timeline, ["Opening", "Ending"]);
      const from = page.timelines.length;
      await lose({ page, proxy });
      store.write({ chapters: { 1: chapter("Ending, renamed", 6_000), 2: chapter("Credits", 7_000) } });
      await page.until(() => page.timeline.includes("Credits"), "the added chapter is on the timeline");
      assert.deepEqual(page.timeline, ["Opening", "Ending, renamed", "Credits"]);
      assert.deepEqual(shownSince(page, from), ["Opening, Ending, renamed, Credits"]);
      assert.deepEqual(page.panel, ["Opening", "Ending, renamed", "Credits"]);
      assert.deepEqual(proxy.asked(/\/chapters$/), []);
    });
}

for (const { path, run } of PATHS) {
  test(`after ${path} to a restarted proxy whose clock is 10 minutes behind the timeline keeps the old chapters until the new ones are read (AC 4.1)`,
    { ...BOUND, timeout: 60_000 }, async (t) => {
      const { page } = await playing(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
      const from = page.timelines.length;
      const next = await run(page, { now: tenMinutesBehind, prepare: ({ viewing }) => { viewing.names(); } });
      assert.deepEqual(page.timeline, ["Opening", "Middle"], "it names no store yet");
      const store = chaptersStore("pending", [], { now: tenMinutesBehind });
      next.viewing.names({ chapters: store });
      await page.pass(500);
      store.write({ chapters: { 0: RESTARTED[0] } });
      await page.pass(500);
      assert.deepEqual(page.timeline, ["Opening", "Middle"], "it is still reading");
      store.write({ state: AVAILABLE, chapters: { 1: RESTARTED[1] } });
      await page.pass(500);
      assert.deepEqual(page.timeline, ["New opening", "New ending"]);
      assert.deepEqual(page.panel, ["New opening", "New ending"]);
      assert.deepEqual(shownSince(page, from), ["New opening, New ending"], "nothing was empty in between");
      assert.deepEqual(next.asked(/\/chapters$/), []);
    });
}

test("chapters stay on the timeline while the proxy names no store, and until the reading of the next one is good (AC 4.1)", BOUND, async (t) => {
  const { page, proxy } = await playing(t, { chapters: chaptersStore("available", [OPENING]) });
  const from = page.timelines.length;
  proxy.viewing.names();
  await page.pass(500);
  assert.deepEqual([page.timeline, page.panel], [["Opening"], ["Opening"]]);
  const store = chaptersStore("error");
  proxy.viewing.names({ chapters: store });
  await page.pass(500);
  assert.deepEqual([page.timeline, page.panel], [["Opening"], ["Opening"]]);
  store.write({ state: AVAILABLE, chapters: { 0: RESTARTED[0] } });
  await page.pass(500);
  assert.deepEqual([page.timeline, page.panel], [["New opening"], ["New opening"]]);
  assert.deepEqual(shownSince(page, from), ["New opening"]);
});

test("another file has none of the chapters of the one before, whatever of theirs comes late, and then its own (AC 4.1)", BOUND, async (t) => {
  const store = chaptersStore("available", [OPENING, ENDING]);
  const { page, proxy } = await playing(t, { chapters: store });
  // The proxy names the stores of the next file once it has them: none at the moment it learns of the file.
  proxy.viewing.names();
  await settled();
  await page.selectFile(3);
  await page.until(() => proxy.viewing.facts.file.fileIndex === 3 && page.state === "ADVANCING", "the other file plays");
  assert.deepEqual(page.timeline, []);
  const from = page.timelines.length;
  store.write({ chapters: { 1: MIDDLE } });
  await page.pass(500);
  assert.equal(page.timelines.length, from, "a late event of the first file's store");
  proxy.viewing.names({ chapters: chaptersStore("available", RESTARTED) });
  await page.pass(500);
  assert.deepEqual(page.timeline, ["New opening", "New ending"]);
  assert.equal(page.chapterSnapshots.at(-1).fileIndex, 3);
});

test("a film that is left leaves no chapters behind (AC 4.1)", BOUND, async (t) => {
  const { page } = await playing(t, { chapters: chaptersStore("available", [OPENING]) });
  assert.deepEqual(page.timeline, ["Opening"]);
  await page.leave();
  assert.deepEqual([page.timeline, page.panel, page.chapterSnapshots.at(-1)], [[], [], null]);
});

// --- another file, and the same one again --------------------------------------------------------------------------------

/** The torrent with a next file whose name says its picture, so that the page asks the server which proxies can serve it. */
const NEXT_FILE_HINTS = ({ film }) => { film.files[1].name = "Film.E03.1080p.mkv"; };
/** All that the viewer is shown of the chapters and the subtitle tracks of a file. */
const shownOfTheFile = (page) => ({ timeline: page.timeline, panel: page.panel, tracks: page.video.textTracks.length,
  menu: page.menu.map(({ text }) => text) });
const NOTHING_OF_A_FILE = { timeline: [], panel: [], tracks: 0, menu: [] };

test("while no proxy is reached, another file that is chosen has at once none of the chapters of the one before, and none of its tracks and lines (AC 4.1)",
  BOUND, async (t) => {
    const { page } = await playing(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]),
      tracks: { 0: trackStore(5, [line(601, "First file")]) } }, { subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }] });
    assert.equal(page.subtitles().length, 1);
    await page.lose();
    assert.deepEqual(page.timeline, ["Opening", "Middle"], "the loss alone empties nothing");
    await page.selectFile(3);
    assert.deepEqual(shownOfTheFile(page), NOTHING_OF_A_FILE);
    await page.pass(5_000);
    assert.deepEqual(shownOfTheFile(page), NOTHING_OF_A_FILE);
  });

test("a chapter of the file before cannot be clicked into a seek of the chosen one, whose film starts from its beginning (AC 4.1)",
  BOUND, async (t) => {
    const { page } = await playing(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
    await page.lose();
    await page.selectFile(3);
    await page.clickChapter(MIDDLE.title);
    const next = filmProxy();
    page.network.arrive(next);
    await page.until(() => next.viewing.facts.file?.fileIndex === 3 && page.state === "ADVANCING", "the other file plays", 90_000);
    await page.pass(1_000);
    assert.deepEqual(next.viewing.seeks.map(({ positionSeconds }) => positionSeconds), [0]);
    assert.ok(page.video.currentTime < MIDDLE.startSeconds, `the film is at ${page.video.currentTime} s`);
  });

test("over a live connection, the chapters of the file before are gone as soon as another is chosen, whatever their store says while the next one is opened (AC 4.1)",
  BOUND, async (t) => {
    const chapters = chaptersStore("available", [OPENING, ENDING]);
    const english = trackStore(5, [line(601, "First file")]);
    const { page, proxy } = await playing(t, { chapters, tracks: { 0: english } },
      { subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }], prepare: NEXT_FILE_HINTS });
    page.pool = [proxy];
    const release = page.holdCanServe();
    await page.selectFile(3);
    assert.equal(page.canServeAsked.length, 1, "the page waits for the server before it opens the file");
    assert.deepEqual(shownOfTheFile(page), NOTHING_OF_A_FILE);
    chapters.write({ chapters: { 2: chapter("Late", 7_000) } });
    english.write({ cues: { 1: line(604, "Late") } });
    await page.pass(500);
    assert.deepEqual(shownOfTheFile(page), NOTHING_OF_A_FILE);
    // The proxy names the stores of the next file once it has them.
    proxy.viewing.names();
    await release();
    await page.until(() => proxy.viewing.facts.file.fileIndex === 3 && page.state === "ADVANCING", "the other file plays");
    assert.deepEqual([page.timeline, page.panel], [[], []]);
    proxy.viewing.names({ chapters: chaptersStore("available", RESTARTED) });
    await page.pass(500);
    assert.deepEqual([page.timeline, page.panel], [["New opening", "New ending"], ["New opening", "New ending"]]);
  });

test("the file that is on, chosen again while no proxy is reached, keeps its chapters until another store takes their place (AC 4.1)", BOUND, async (t) => {
  const { page } = await playing(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
  const from = page.timelines.length;
  await page.lose();
  await page.selectFile(2);
  assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]]);
  const next = filmProxy({ prepare: ({ viewing }) => { viewing.names(); } });
  page.network.arrive(next);
  await page.until(() => next.viewing.facts.file?.fileIndex === 2 && page.state === "ADVANCING", "the file plays again", 90_000);
  await page.pass(1_000);
  assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]], "the proxy names no store yet");
  next.viewing.names({ chapters: chaptersStore("available", RESTARTED) });
  await page.pass(500);
  assert.deepEqual([page.timeline, page.panel], [["New opening", "New ending"], ["New opening", "New ending"]]);
  assert.deepEqual(shownSince(page, from), ["New opening, New ending"], "nothing was empty in between");
});

test("the file resumed with Retry keeps its chapters, and has its lines when it plays again (AC 4.1)", BOUND, async (t) => {
  const { page, proxy } = await playing(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]),
    tracks: { 0: trackStore(5, [line(601, "One")]) } }, { subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }] });
  const from = page.timelines.length;
  await page.failPlayer();
  assert.equal(page.isRetryOffered, true);
  proxy.viewing.names();
  await page.retry();
  assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]]);
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the file plays again");
  await page.pass(1_000);
  assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]]);
  assert.deepEqual(page.subtitles(), [[601, 603, "One"]]);
  assert.deepEqual(shownSince(page, from), [], "the timeline was not drawn anew");
});

// --- a film whose torrent names an address to play it from --------------------------------------------------------------

/** The page with a file the browser cannot play from that address, so the proxy plays it, with the proxy's stores of it. */
async function playingPastTheAddress(t, stores, options = {}) {
  const proxy = filmProxy(options);
  const page = await ViewingPage.load(t, proxy);
  page.video.refusesAddresses = true;
  await page.openFromAddress({ fileIndexes: [2, 3] });
  await page.until(() => page.state === "ADVANCING", "the film plays over the proxy", 60_000);
  proxy.viewing.names(stores);
  await page.pass(250);
  return { page, proxy };
}

test("of a film with an address of its own, played by the proxy, the chapters go at once when another file is chosen while no proxy is reached (AC 4.1)",
  BOUND, async (t) => {
    const { page } = await playingPastTheAddress(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
    assert.deepEqual(page.timeline, ["Opening", "Middle"]);
    await page.lose();
    await page.selectFile(3);
    assert.deepEqual([page.timeline, page.panel], [[], []]);
  });

test("of a film with an address of its own, played by the proxy, the file that is loaded again keeps its chapters until another store takes their place (AC 4.1)",
  BOUND, async (t) => {
    const { page, proxy } = await playingPastTheAddress(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
    const from = page.timelines.length;
    await page.failPlayer();
    proxy.viewing.names();
    await page.retry();
    assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]]);
    await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the file plays again", 60_000);
    await page.pass(1_000);
    assert.deepEqual([page.timeline, page.panel], [["Opening", "Middle"], ["Opening", "Middle"]]);
    assert.deepEqual(shownSince(page, from), [], "the timeline was not drawn anew");
    proxy.viewing.names({ chapters: chaptersStore("available", RESTARTED) });
    await page.pass(500);
    assert.deepEqual(shownSince(page, from), ["New opening, New ending"]);
  });

test("the file that the proxy played, loaded again and now played from its address, has its chapters no longer (AC 4.1)", BOUND, async (t) => {
  const { page } = await playingPastTheAddress(t, { chapters: chaptersStore("available", [OPENING, MIDDLE]) });
  await page.failPlayer();
  page.video.refusesAddresses = false;
  await page.retry();
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the file plays from its address", 60_000);
  await page.pass(1_000);
  assert.deepEqual([page.timeline, page.panel, page.chapterSnapshots.at(-1)], [[], [], null]);
});

test("a refused store of chapters says that there is no information, and the connection and the next seek go on (AC 4.1)", BOUND, async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const { page, proxy } = await playing(t, { chapters: store });
  const control = page.network.open("control").at(-1);
  store.spoils = true;
  store.write({ state: { state: "absent", complete: true } });
  await page.pass(500);
  assert.deepEqual([page.timeline, page.panel], [[], ["Chapter information is unavailable."]]);
  await page.seek(900);
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime > 900, "the film goes on at the seek's place");
  assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${proxy.viewing.seek.id} ended=adopted`)).length, 1);
  assert.equal(page.network.open("control").at(-1), control, "the control connection is the same");
});

// --- the lines of a track ----------------------------------------------------------------------------------------------

const ENGLISH = { index: 0, textBased: true, language: "eng", isDefault: true };
const GERMAN = { index: 1, textBased: true, language: "ger" };
const ONE_TRACK = { subtitleTracks: [ENGLISH] };
const shownOf = (lines) => lines.map(({ start, end, text }) => [start, end, text]);
const TRACK_REQUEST = /^GET \/api\/subtitles$/;
/** Fifteen seconds between two lines, from the beginning of the film. */
const run = (from, to, text = (at) => `Line ${at}`) => Array.from({ length: to - from }, (_, at) => line((from + at) * 15, text(from + at)));

test("the lines of every track are in it as the proxy finds them, without a request (AC 4.1)", BOUND, async (t) => {
  const [english, german] = [trackStore(0), trackStore(1, [line(601, "Eins")])];
  const { page, proxy } = await playing(t, { tracks: { 0: english, 1: german } }, { subtitleTracks: [ENGLISH, GERMAN] });
  assert.deepEqual([page.subtitles(0), page.subtitles(1)], [[], [[601, 603, "Eins"]]]);
  english.write({ track: { clusters: 1, cut: false }, cues: { 0: line(601, "One"), 1: line(604, "Two") } });
  await page.pass(250);
  assert.deepEqual(page.subtitles(0), [[601, 603, "One"], [604, 606, "Two"]]);
  await page.pass(15_000);
  assert.deepEqual(proxy.asked(TRACK_REQUEST), []);
});

for (const [name, lose] of [["the control connection alone", ({ page }) => { page.network.loseControl(); }],
  ["every connection", ({ page, proxy }) => page.lose(proxy)]]) {
  test(`lines that changed while ${name} was lost are in the track after it, each once (AC 4.1)`, BOUND, async (t) => {
    const store = trackStore(1, [line(601, "Stays"), line(604, "Longer"), line(607, "Goes")]);
    const { page, proxy } = await playing(t, { tracks: { 0: store } }, ONE_TRACK);
    assert.equal(page.subtitles().length, 3);
    await lose({ page, proxy });
    store.write({ cues: { 1: line(604, "Longer", 606.5), 2: null, 3: line(610, "Comes") } });
    await page.until(() => page.subtitles().some(([, , text]) => text === "Comes"), "the line that was added is shown");
    assert.deepEqual(page.subtitles(), [[601, 603, "Stays"], [604, 606.5, "Longer"], [610, 612, "Comes"]]);
    assert.deepEqual(proxy.asked(TRACK_REQUEST), []);
  });
}

for (const { path, run: move } of PATHS) {
  test(`after ${path} to a restarted proxy whose clock is 10 minutes behind no line is shown twice, and none of the old run once it has read as far (AC 4.1)`,
    { ...BOUND, timeout: 60_000 }, async (t) => {
      const old = run(0, 100, (at) => (at < 50 ? `Line ${at}` : `Old ${at}`));
      const { page } = await playing(t, { tracks: { 0: trackStore(40, old) } }, ONE_TRACK);
      assert.equal(page.subtitles().length, 100);
      const next = await move(page, { ...ONE_TRACK, now: tenMinutesBehind, prepare: ({ viewing }) => { viewing.names(); } });
      assert.deepEqual(page.subtitles(), shownOf(old), "it names no store yet");
      // Half of what it has read so far are lines the page has.
      const store = trackStore(10, run(40, 60), { now: tenMinutesBehind });
      next.viewing.names({ tracks: { 0: store } });
      await page.pass(500);
      const both = page.subtitles();
      assert.equal(new Set(both.map(String)).size, both.length, "no line is there twice");
      assert.deepEqual(both, [...shownOf(old), ...shownOf(run(50, 60))].sort(([a, , one], [b, , other]) => a - b || one.localeCompare(other)));
      store.write({ track: { clusters: 40, cut: false }, cues: Object.fromEntries(run(0, 100).map((one, key) => [100 + key, one])) });
      await page.pass(500);
      assert.deepEqual(page.subtitles(), shownOf(run(0, 100)), "none of the old run is left");
      assert.equal(page.linesOf(/^\[material\] replaced track=0 lines=100 clusters=40$/).length, 1);
      assert.deepEqual(next.asked(TRACK_REQUEST), []);
    });
}

test("the lines stay while the proxy names no store, and those of the next one come beside them (AC 4.1)", BOUND, async (t) => {
  const { page, proxy } = await playing(t, { tracks: { 0: trackStore(5, [line(601, "One")]) } }, ONE_TRACK);
  proxy.viewing.names();
  await page.pass(500);
  assert.deepEqual(page.subtitles(), [[601, 603, "One"]]);
  proxy.viewing.names({ tracks: { 0: trackStore(1, [line(604, "Two")]) } });
  await page.pass(500);
  assert.deepEqual(page.subtitles(), [[601, 603, "One"], [604, 606, "Two"]]);
});

test("another file has none of the lines of the one before (AC 4.1)", BOUND, async (t) => {
  const store = trackStore(5, [line(601, "First file")]);
  const { page, proxy } = await playing(t, { tracks: { 0: store } }, ONE_TRACK);
  assert.equal(page.subtitles().length, 1);
  proxy.viewing.names();
  await settled();
  await page.selectFile(3);
  await page.until(() => proxy.viewing.facts.file.fileIndex === 3 && page.state === "ADVANCING", "the other file plays");
  store.write({ cues: { 1: line(604, "Late") } });
  await page.pass(5_000);
  assert.deepEqual(page.subtitles(), []);
  proxy.viewing.names({ tracks: { 0: trackStore(1, [line(5, "Second file")]) } });
  await page.pass(500);
  assert.deepEqual(page.subtitles(), [[5, 7, "Second file"]]);
});

test("a store too long for one message is in the track whole (AC 4.1)", BOUND, async (t) => {
  const lines = Array.from({ length: 3_000 }, (_, at) => line(at * 2, `${at} `.padEnd(60, "x")));
  const { page } = await playing(t, { tracks: { 0: trackStore(300, lines) } }, ONE_TRACK);
  await page.pass(500);
  assert.equal(page.subtitles().length, 3_000);
  assert.deepEqual(page.subtitles(), shownOf(lines));
});

test("a track the proxy has cut short shows what it has and is marked in the menu, and the next seek is adopted (AC 4.1)", BOUND, async (t) => {
  // The most lines a store may hold; the next one is what cuts the track.
  const lines = Array.from({ length: 10_000 }, (_, at) => line(at / 2, `Line ${at}`));
  const store = trackStore(300, lines.slice(0, -1));
  const { page, proxy } = await playing(t, { tracks: { 0: store } }, ONE_TRACK);
  assert.deepEqual(page.menu.map(({ text }) => text), ["English"]);
  store.write({ track: { clusters: 300, cut: true }, cues: { 9_999: lines.at(-1) } });
  await page.pass(500);
  assert.deepEqual(page.menu.map(({ text }) => text), ["English (incomplete)"]);
  assert.equal(page.subtitles().length, 10_000);
  assert.deepEqual(page.subtitles(), shownOf(lines));
  await page.seek(900);
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime > 900, "the film goes on at the seek's place");
  assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${proxy.viewing.seek.id} ended=adopted`)).length, 1);
});

test("the language read from the lines names a track in the menu while subtitles are off, and turned on it has its lines (AC 4.1)", BOUND, async (t) => {
  const unnamed = { index: 0, textBased: true };
  const store = trackStore(1, [line(601, "Один")]);
  store.write({ track: { clusters: 1, cut: false, detectedLanguage: { code: "rus", name: "Russian" } } });
  const { page } = await playing(t, { tracks: { 0: store } }, { subtitleTracks: [unnamed] });
  const [track] = page.video.textTracks;
  assert.notEqual(track.mode, "showing", "nothing is chosen");
  assert.deepEqual(page.menu.map(({ text }) => text), ["Russian"]);
  document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SELECT_SUBTITLE_TRACK, { detail: { key: page.menu[0].key } }));
  await settled();
  assert.equal(track.mode, "showing");
  assert.deepEqual(page.subtitles(), [[601, 603, "Один"]]);
});
