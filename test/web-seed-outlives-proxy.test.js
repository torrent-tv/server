/**
 * @file A film that plays from its web seed when the connection to the proxy is lost (torrent-tv/meta#574, stage 7): the picture goes
 * on, the page connects again behind it, and a proxy that comes serves what needs one. A film the proxy serves is recovered as
 * before. The whole page over fakes of the browser, the server and a proxy. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { pageFacts } from "../public/shared/page-facts.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const START = /^POST \/api\/transcode-sessions$/;
const LOST = "Connection to the video source was lost. Press Retry to continue from where you were.";
const NO_SOURCE = "No video source is available right now. Try again later.";
const PLAYER_STOPPED = "The video player stopped and can't continue. Press Retry to start it again from where you were.";
const startedOf = (process) => process.asked(START).map(({ body }) => JSON.parse(body).fileIndex);
const isNear = (seconds, place) => Math.abs(seconds - place) <= 2;
const isFromSeed = (page) => page.viewing.video.src.startsWith("https://seed.invalid/");
const plays = (page, fileIndex, withinMs) => page.viewing.until(() => pageFacts().get("activeFile") === fileIndex && page.viewing.state === "ADVANCING" &&
  page.viewing.video.readyState >= 2, `file ${fileIndex} plays`, withinMs);
const PLAYS_ON = /the film plays on from its web seed; connecting in the background/;
const connections = ({ viewing: { network } }) => [network.open("media").length, network.open("control").length];

/** File 2 has played from its web seed for 20 s, and the page is connected to a proxy. */
async function playedFromSeed(t) {
  const page = await ReadersPage.load(t);
  await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
  await plays(page, 2);
  await page.viewing.pass(20_000);
  assert.deepEqual([isFromSeed(page), connections(page)], [true, [1, 1]]);
  return page;
}

/** What the viewer sees of the film from now on: a stop of the element, a state, an overlay or an error. */
function watched(page) {
  const { video, states, shown } = page.viewing;
  const seen = [];
  for (const name of ["pause", "waiting", "emptied", "seeking", "error"]) video.addEventListener(name, () => { seen.push(name); });
  const [state, screen] = [states.length, shown.length];
  return () => [seen, states.slice(state), shown.slice(screen)];
}
const NOTHING = [[], [], []];

// --- the film goes on -------------------------------------------------------------------------------------------------

test("a film from its web seed plays on when the connection is lost and no proxy comes", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { video } = page.viewing;
  const [place, src] = [video.currentTime, video.src];
  const seen = watched(page);
  await page.viewing.lose();
  assert.deepEqual(connections(page), [0, 0], "the dead connection is let go");
  await page.viewing.pass(400_000);
  assert.deepEqual(seen(), NOTHING);
  assert.ok(isNear(video.currentTime, place + 400), `at ${video.currentTime} s, expected ${place + 400} s`);
  assert.deepEqual([video.src, page.viewing.state, page.shown.current, page.shown.highlighted], [src, "ADVANCING", [2], [2]]);
});

/** The release has the files 0 and 1. */
async function openFirstFile(page) {
  const { film } = page.process;
  page.process.film = { ...film, files: film.files.map((file, index) => ({ ...file, fileIndex: index })) };
  await page.viewing.openFromAddress({ fileIndexes: [0, 1] });
}

for (const [which, [file, open]] of Object.entries({
  "the first file of a release": [0, openFirstFile],
  "a file from an http address": [2, ({ viewing }) => viewing.openFromAddress({ address: "http://seed.invalid/film.mp4" })]
})) {
  test(`${which} plays on from its web seed when the connection is lost`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await open(page);
    await plays(page, file);
    await page.viewing.pass(5_000);
    const place = page.viewing.video.currentTime;
    const seen = watched(page);
    await page.viewing.lose();
    await page.viewing.pass(150_000);
    assert.deepEqual(seen(), NOTHING);
    assert.ok(isNear(page.viewing.video.currentTime, place + 150), `at ${page.viewing.video.currentTime} s`);
  });
}

test("the log says once for each loss that the film plays on from its web seed", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.lose(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.equal(page.viewing.linesOf(PLAYS_ON).length, 1);
  await page.viewing.lose();
  assert.equal(page.viewing.linesOf(PLAYS_ON).length, 2);
});

test("a proxy that is there again is connected behind the film, once and with nothing pressed", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const seen = watched(page);
  const { network, video } = page.viewing;
  const place = video.currentTime;
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  network.arrive(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.deepEqual([connections(page), seen()], [[1, 1], NOTHING]);
  await page.viewing.lose(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.deepEqual([connections(page), seen()], [[1, 1], NOTHING], "after a second loss too");
  assert.ok(isNear(video.currentTime, place + 40), `at ${video.currentTime} s, expected ${place + 40} s`);
});

test("a film from its web seed that is paused when the connection is lost stays paused, and plays on when the viewer says so", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.pauseByViewer();
  assert.equal(page.viewing.state, "PAUSED");
  const { video } = page.viewing;
  const place = video.currentTime;
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(150_000);
  assert.deepEqual([seen(), video.paused, video.currentTime], [NOTHING, true, place]);
  await page.viewing.resumeByViewer();
  await page.viewing.pass(5_000);
  assert.deepEqual([page.viewing.state, video.paused, isFromSeed(page), page.viewing.errors], ["ADVANCING", false, true, []]);
  assert.ok(isNear(video.currentTime, place + 5), `at ${video.currentTime} s`);
});

// --- what needs a proxy ------------------------------------------------------------------------------------------------

test("a file that needs a proxy, chosen while the page connects again, plays over that connection once the proxy is there", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { network, video } = page.viewing;
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  assert.equal(page.viewing.state, "ADVANCING");
  const offers = network.offeredTo.length;
  video.refusesAddresses = true;
  page.click(3);
  await page.viewing.pass(20_000);
  assert.deepEqual([page.viewing.state, page.viewing.errors], ["OPENING", []]);
  const next = new ProxyProcess();
  network.arrive(next);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  assert.deepEqual([startedOf(next), page.viewing.errors, page.shown.current], [[3], [], [3]]);
  assert.deepEqual([connections(page), network.offeredTo.length - offers], [[1, 1], 2], "one media and one control connection");
});

test("a file that needs a proxy, still opening after a film from its web seed when the connection is lost, plays over the next proxy", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  page.viewing.video.refusesAddresses = true;
  page.process.hold(START);
  page.click(3);
  await page.viewing.until(() => startedOf(page.process).length > 0, "the proxy is asked for file 3");
  assert.equal(page.viewing.state, "OPENING");
  const next = new ProxyProcess();
  await page.viewing.lose(next);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), page.viewing.errors, page.viewing.linesOf(PLAYS_ON)], [[3], [], []]);
});

test("a file that needs a proxy, chosen after the page has connected again, plays over that connection", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { network, video } = page.viewing;
  const next = new ProxyProcess();
  await page.viewing.lose(next);
  await page.viewing.pass(5_000);
  assert.deepEqual([page.viewing.states.at(-1), connections(page)], ["ADVANCING", [1, 1]]);
  const offers = network.offeredTo.length;
  video.refusesAddresses = true;
  page.click(3);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), network.offeredTo.length - offers, page.viewing.errors], [[3], 0, []]);
});

test("a file that needs a proxy plays when it is chosen after a proxy came 300 s after the loss", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(300_000);
  const next = new ProxyProcess();
  page.viewing.network.arrive(next);
  await page.viewing.pass(5_000);
  assert.deepEqual(seen(), NOTHING);
  page.viewing.video.refusesAddresses = true;
  page.click(3);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), page.viewing.errors, connections(page)], [[3], [], [1, 1]]);
});

test("a file that needs a proxy, chosen while none comes, ends in the text for no source with Retry", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  assert.equal(page.viewing.state, "ADVANCING");
  page.viewing.video.refusesAddresses = true;
  page.click(3);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the error", 245_000);
  assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[NO_SOURCE], true]);
});

test("a web seed that fails after the loss says that the player stopped, and Retry plays the film over a proxy from where it was", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { video, network } = page.viewing;
  await page.viewing.lose();
  await page.viewing.pass(10_000);
  const place = video.currentTime;
  await page.viewing.failMedia();
  assert.deepEqual([page.viewing.state, page.viewing.errors, page.viewing.isRetryOffered], ["ERROR", [PLAYER_STOPPED], true]);
  video.refusesAddresses = true;
  const next = new ProxyProcess();
  network.arrive(next);
  await page.viewing.retry();
  await plays(page, 2);
  assert.ok(isNear(video.currentTime, place), `plays at ${video.currentTime} s, failed at ${place} s`);
  assert.deepEqual([startedOf(next), page.viewing.errors.length, connections(page)], [[2], 1, [1, 1]]);
});

// --- a film the proxy serves is recovered as before --------------------------------------------------------------------

/** The film of the same torrent that the proxy plays, because the browser cannot play it from the address. */
const SERVED = {
  "whose web seed the browser cannot play": async (page) => {
    page.viewing.video.refusesAddresses = true;
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    return 2;
  },
  "chosen after one that played from its web seed": async (page) => {
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    page.viewing.video.refusesAddresses = true;
    page.click(3);
    await plays(page, 3);
    return 3;
  }
};

for (const [which, open] of Object.entries(SERVED)) {
  test(`a film ${which} is reconnected: it plays on over the next proxy, and without one the connection is lost, with Retry`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    const file = await open(page);
    await page.viewing.pass(10_000);
    assert.equal(isFromSeed(page), false);
    const next = new ProxyProcess();
    const place = page.viewing.video.currentTime;
    await page.viewing.lose(next);
    await page.viewing.pass(20_000);
    assert.deepEqual([page.viewing.state, page.viewing.errors, startedOf(next)], ["ADVANCING", [], [file]]);
    assert.deepEqual(page.viewing.linesOf(PLAYS_ON), []);
    assert.ok(page.viewing.video.currentTime > place + 5, "the film plays on");
    await page.viewing.lose();
    await page.viewing.until(() => page.viewing.state === "ERROR", "the reconnects give up", 200_000);
    assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[LOST], true]);
  });
}

test("a film that plays from its web seed after one the proxy served plays on when the connection is lost", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await SERVED["whose web seed the browser cannot play"](page);
  page.viewing.video.refusesAddresses = false;
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  assert.equal(isFromSeed(page), true);
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(150_000);
  assert.deepEqual(seen(), NOTHING);
});
