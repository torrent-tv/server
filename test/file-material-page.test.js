/**
 * @file What the viewer sees of the stores of the open file (torrent-tv/meta#574, stage 4): the chapters on the timeline and in
 * the panel, over lost connections, a restarted proxy and another file. The whole page runs, over fakes of the browser and of
 * the proxy; nothing reaches a torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { chapter, chaptersStore } from "./fixtures/material-stores.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";
import { filmProxy, PATHS } from "./fixtures/viewing-paths.js";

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
