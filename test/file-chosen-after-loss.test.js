/**
 * @file A file asked for after the connection to the proxy was lost and none could be reached (torrent-tv/meta#574, stage 7): once a
 * proxy is there again, the page connects anew and the file plays, with no error screen in between; when none comes, the error says
 * so and offers Retry. The whole page over fakes of the browser, the server and a proxy, and a clock the test moves. No socket, no
 * torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { VIEWER_FAILURE_MESSAGES } from "../public/domain/viewer-failure.js";
import { APP_EVENTS } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { problemAnswer } from "./fixtures/problems.js";
import { settled } from "./fixtures/turns.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const PLAN = /^POST \/api\/playback-plan$/;
const NO_SOURCE = "No video source is available right now. Try again later.";
const LOST = "Connection to the video source was lost. Press Retry to continue from where you were.";
const OTHER = `magnet:?xt=urn:btih:${"b".repeat(40)}&dn=Other`;
const openedOf = (process) => process.asked(PLAN).map(({ body }) => JSON.parse(body).fileIndex);
const plays = (page, fileIndex, withinMs) => page.viewing.until(() => pageFacts().get("activeFile") === fileIndex && page.viewing.state === "ADVANCING" &&
  page.viewing.video.readyState >= 2, `file ${fileIndex} plays`, withinMs);
const lists = (page) => page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
async function backToEpisodes() {
  document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
  await settled();
}

/** File 3, chosen from the list, plays. */
async function played(t, options) {
  const page = await ReadersPage.load(t, options);
  await page.viewing.open({ fileIndex: null });
  await lists(page);
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  return page;
}

/** The film played, its connection was lost and no proxy came until the connection-lost screen. */
async function lostForGood(t) {
  const page = await played(t);
  await page.viewing.lose();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the reconnects give up", 200_000);
  assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[LOST], true]);
  return { page, place: Number(new URL(location.href).searchParams.get("currentTime")) };
}

/** A proxy is there again, and what is asked for by `ask` leads to the picture of this file, over one new connection. */
async function assertPlaysOnce(page, ask, { file = 2, place = 0 } = {}) {
  const { network } = page.viewing;
  const next = new ProxyProcess();
  network.arrive(next);
  await page.viewing.pass(2_000);
  const before = page.viewing.states.length;
  const errors = page.viewing.errors.length;
  await ask();
  await plays(page, file);
  assert.ok(Math.abs(page.viewing.video.currentTime - place) <= 2, `plays at ${page.viewing.video.currentTime} s, expected ${place} s`);
  await page.viewing.pass(6_000);
  assert.ok(page.viewing.video.currentTime > place + 4, "the film plays on");
  assert.deepEqual([page.viewing.states.slice(before), page.viewing.errors.length - errors], [["OPENING", "ADVANCING"], 0]);
  assert.deepEqual([openedOf(next), page.shown.current, page.shown.highlighted], [[file], [file], [file]]);
  assert.deepEqual([network.open("media").length, network.open("control").length], [1, 1], "one connection");
}

// The page looks for a proxy for about 140 s, and the viewer leaves before it gives up.
for (const seconds of [1, 30, 70]) {
  test(`a file clicked ${seconds} s after the connection was lost, given up by Back to the list, plays by a click once a proxy is there`, BOUND, async (t) => {
    const page = await played(t);
    await page.viewing.lose();
    await page.viewing.pass(seconds * 1_000);
    page.click(2);
    await page.viewing.pass(1_000);
    assert.equal(page.viewing.state, "OPENING");
    // To the second entry, the list's. A click that waits for the end of the reconnect's connect has written none of its own yet.
    while (page.viewing.addresses.length > 2) await page.viewing.back();
    await lists(page);
    await assertPlaysOnce(page, () => page.click(2));
  });

  test(`another release opened from the picker, reached by Back ${seconds} s after the connection was lost, plays once a proxy is there`, BOUND, async (t) => {
    const page = await played(t);
    await page.viewing.lose();
    await page.viewing.pass(seconds * 1_000);
    assert.equal(page.viewing.errors.length, 0);
    await page.viewing.back(2);
    assert.deepEqual([page.viewing.state, location.search], ["IDLE", ""]);
    await assertPlaysOnce(page, () => page.viewing.open({ magnetUri: OTHER, fileIndex: 2 }));
  });
}

test("a film whose reconnects are told at once that there is no proxy ends as a lost connection, and Retry goes on", BOUND, async (t) => {
  const process = new ProxyProcess();
  const pool = [process];
  const page = await played(t, { process, pool });
  pool.length = 0;
  await page.viewing.lose();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the reconnects give up", 200_000);
  assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[LOST], true]);
  const next = new ProxyProcess();
  pool.push(next);
  await page.viewing.retry();
  await plays(page, 3);
  assert.deepEqual([openedOf(next), page.viewing.errors.length], [[3], 1]);
});

test("a file chosen after the connection was lost for good and \"Back to episodes\" plays once a proxy is there", BOUND, async (t) => {
  const { page } = await lostForGood(t);
  await backToEpisodes();
  await lists(page);
  await assertPlaysOnce(page, () => page.click(2));
});

test("Back from the connection-lost screen to another file of the release plays it once a proxy is there", BOUND, async (t) => {
  const page = await played(t);
  page.click(2);
  await plays(page, 2);
  await page.viewing.pass(3_000);
  await page.viewing.lose();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the reconnects give up", 200_000);
  await assertPlaysOnce(page, () => page.viewing.back(), { file: 3, place: 5 });
});

// --- no proxy answers -------------------------------------------------------------------------------------------------

/** What is asked for while no proxy can be reached: how the page comes there, what asks, and which file it is and from where. */
const ASKED = {
  "a file chosen after a lost connection": async (t) => {
    const { page } = await lostForGood(t);
    await backToEpisodes();
    return { page, ask: () => page.click(2), file: 2, place: 0 };
  },
  "a link opened with no proxy": async (t) => {
    const page = await ReadersPage.load(t, { process: null });
    return { page, ask: () => page.viewing.open({ fileIndex: 2, currentTime: 100 }), file: 2, place: 100 };
  },
  "Retry after a lost connection": async (t) => {
    const { page, place } = await lostForGood(t);
    return { page, ask: () => page.viewing.retry(), file: 3, place };
  }
};

/** The opening ends with the one new error for a page without a connection, and Retry is offered. */
async function assertNoSource(page, errorsBefore, withinMs = 125_000) {
  await page.viewing.until(() => page.viewing.state === "ERROR", "the error", withinMs);
  assert.deepEqual([page.viewing.errors.slice(errorsBefore), page.viewing.isRetryOffered], [[NO_SOURCE], true]);
}

for (const [what, reach] of Object.entries(ASKED)) {
  test(`${what}: when no proxy answers within 120 s the error says so, and Retry opens the file once one is there`, BOUND, async (t) => {
    const { page, ask, file, place } = await reach(t);
    // The second time by Retry, still with no proxy.
    for (const press of [ask, () => page.viewing.retry()]) {
      const errors = page.viewing.errors.length;
      await press();
      await assertNoSource(page, errors);
    }
    await assertPlaysOnce(page, () => page.viewing.retry(), { file, place });
  });

  test(`${what}: a proxy that appears after 100 s is taken at once`, BOUND, async (t) => {
    const { page, ask, file } = await reach(t);
    const errors = page.viewing.errors.length;
    await ask();
    await page.viewing.pass(100_000);
    assert.deepEqual([page.viewing.state, page.viewing.errors.length], ["OPENING", errors]);
    const next = new ProxyProcess();
    page.viewing.network.arrive(next);
    await plays(page, file, 2_000);
    assert.deepEqual([openedOf(next), page.viewing.errors.length], [[file], errors]);
  });
}

test("a release opened by its magnet with no proxy: the error says so, and Retry shows its list once one is there", BOUND, async (t) => {
  const page = await ReadersPage.load(t, { process: null });
  await page.viewing.open({ fileIndex: null });
  await assertNoSource(page, 0);
  await page.viewing.retry();
  await assertNoSource(page, 1);
  page.viewing.network.arrive(new ProxyProcess());
  await page.viewing.retry();
  await lists(page);
  assert.deepEqual([page.shown.rows, page.viewing.errors.length], [["Film.E02", "Film.E03"], 2]);
});

/** The browser's answer to whether the page may reach the local network, for the time of the test. */
function permission(t, state) {
  Object.defineProperty(globalThis.navigator, "permissions", { configurable: true, value: { query: async () => ({ state }) } });
  t.after(() => { delete globalThis.navigator.permissions; });
}

for (const state of ["denied", "prompt"]) {
  for (const [what, fileIndex] of [["with a file", 2], ["without a file", null]]) {
    test(`a release opened ${what} with no proxy and the local network at "${state}": the error says that none is available, with Retry`, BOUND, async (t) => {
      permission(t, state);
      const page = await ReadersPage.load(t, { process: null });
      await page.viewing.open({ fileIndex });
      await assertNoSource(page, 0);
    });

    test(`a release opened ${what} with the local network at "${state}" goes on over a proxy that comes after 70 s, with no click`, BOUND, async (t) => {
      permission(t, state);
      const page = await ReadersPage.load(t, { process: null });
      await page.viewing.open({ fileIndex });
      await page.viewing.pass(70_000);
      assert.equal(page.viewing.state, "OPENING");
      page.viewing.network.arrive(new ProxyProcess());
      await page.viewing.until(() => page.viewing.state === (fileIndex === null ? "CHOOSING_FILE" : "ADVANCING"), "the opening goes on", 2_000);
      assert.deepEqual(page.viewing.errors, []);
    });
  }
}

for (const [where, sameNetwork] of [["another network", false], ["the viewer's own network", true]]) {
  test(`a connection to a proxy of ${where} that ends at its first ping on a first opening: the error says that none is available, and Retry opens the file`, BOUND, async (t) => {
    const pool = [];
    const page = await ReadersPage.load(t, { process: null, pool });
    const dying = Object.assign(new ProxyProcess(), { sameNetwork });
    let pings = 0;
    dying.receive = (_channel, raw) => {
      if (typeof raw !== "string" || !JSON.parse(raw).type.endsWith("link.ping")) return;
      pings += 1;
      page.viewing.network.lose();
    };
    pool.push(dying);
    await page.viewing.open({ fileIndex: 2, currentTime: 100 });
    await assertNoSource(page, 0);
    assert.ok(pings > 0, "it opened");
    pool.splice(0, 1, new ProxyProcess());
    await page.viewing.retry();
    await plays(page, 2);
    assert.ok(Math.abs(page.viewing.video.currentTime - 100) <= 2, `plays at ${page.viewing.video.currentTime} s`);
  });

  test(`a proxy of ${where} that the server names and that cannot be reached: the error says that none is available, and Retry opens the file`, BOUND, async (t) => {
    const pool = [];
    const page = await ReadersPage.load(t, { process: null, pool });
    const { network } = page.viewing;
    const process = Object.assign(new ProxyProcess(), { sameNetwork });
    pool.push(process);
    // The server names it, and its answer to the offer never comes.
    Object.defineProperty(network, "process", { get: () => null, set: () => {}, configurable: true });
    await page.viewing.open({ fileIndex: 2, currentTime: 100 });
    await assertNoSource(page, 0);
    assert.deepEqual([...new Set(network.offeredTo)], [process.id], "it was tried");
    Object.defineProperty(network, "process", { value: process, writable: true, configurable: true });
    await page.viewing.retry();
    await plays(page, 2);
    assert.ok(Math.abs(page.viewing.video.currentTime - 100) <= 2, `plays at ${page.viewing.video.currentTime} s`);
  });
}

test("a film that fails over a connection is not said to have no source", BOUND, async (t) => {
  const { page } = await lostForGood(t);
  await page.viewing.retry();
  await assertNoSource(page, 1);
  const next = new ProxyProcess();
  next.answerWith(PLAN, () => problemAnswer(500, null, { detail: "the plan failed" }));
  page.viewing.network.arrive(next);
  await page.viewing.retry();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure of the film", 120_000);
  assert.equal(page.viewing.errors.length, 3);
  assert.ok([VIEWER_FAILURE_MESSAGES.retryable, VIEWER_FAILURE_MESSAGES.final].includes(page.viewing.errors.at(-1)), page.viewing.errors.at(-1));
});

test("a release without a film is said to have none, with no Retry", BOUND, async (t) => {
  const process = new ProxyProcess();
  process.film.files = [{ fileIndex: 0, name: "Readme.txt", kind: "other", length: 1e3 }];
  const page = await ReadersPage.load(t, { process });
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure of the release");
  assert.equal(page.viewing.errors.length, 1);
  assert.notEqual(page.viewing.errors[0], NO_SOURCE);
  assert.equal(page.viewing.isRetryOffered, false);
});

test("a file chosen again after no proxy answered the first choice plays once one is there", BOUND, async (t) => {
  const { page, ask } = await ASKED["a file chosen after a lost connection"](t);
  ask();
  await page.viewing.until(() => page.viewing.state === "ERROR", "the error", 125_000);
  await backToEpisodes();
  await lists(page);
  await assertPlaysOnce(page, () => page.click(2));
});

// --- what is alive is kept --------------------------------------------------------------------------------------------

async function leavesOpening(page) {
  page.process.hold(PLAN);
  page.click(2);
  await page.viewing.until(() => page.process.held.length > 0, "the opening waits for its plan");
}
for (const [what, toThere, ask] of [
  ["a file chosen while a film plays", async () => {}, (page) => page.click(2)],
  ["a file chosen from the list, after Back while one was being opened", async (page) => {
    await leavesOpening(page);
    await page.viewing.back();
    await page.viewing.back();
    page.process.release();
    await lists(page);
  }, (page) => page.click(2)],
  ["another release opened from the picker, after Back from a film that played", async (page) => {
    await page.viewing.back(2);
    assert.equal(page.viewing.state, "IDLE");
  }, (page) => page.viewing.open({ magnetUri: OTHER, fileIndex: 2 })],
  ["another release opened from the picker, after Back while a file was being opened", async (page) => {
    await leavesOpening(page);
    await page.viewing.back(3);
    page.process.release();
    assert.equal(page.viewing.state, "IDLE");
  }, (page) => page.viewing.open({ magnetUri: OTHER, fileIndex: 2 })]
]) {
  test(`${what} is opened over the connection that is alive`, BOUND, async (t) => {
    const page = await played(t);
    const { offeredTo, peers } = page.viewing.network;
    const offers = offeredTo.length;
    await toThere(page);
    await ask(page);
    await plays(page, 2);
    await page.viewing.pass(5_000);
    assert.deepEqual([offeredTo.length - offers, peers.filter(({ closed }) => closed > 0).length, page.viewing.errors.length], [0, 0, 0]);
  });
}

test("an error screen lets the open connection go, and Retry plays over one new connection", BOUND, async (t) => {
  const page = await played(t);
  const { network } = page.viewing;
  await page.viewing.failPlayer();
  assert.equal(page.viewing.state, "ERROR");
  assert.deepEqual([network.open("media").length, network.open("control").length], [0, 0]);
  await page.viewing.retry();
  await plays(page, 3);
  assert.deepEqual([network.open("media").length, network.open("control").length], [1, 1]);
});

for (const [name, lose] of [["the connection is alive", async () => {}], ["no proxy can be reached", (page) => page.viewing.lose()]]) {
  test(`a file that is served over HTTP by its web seed plays when it is chosen while ${name}`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    await page.viewing.pass(2_000);
    const planned = openedOf(page.process);
    await lose(page);
    await page.viewing.pass(1_000);
    page.click(3);
    await plays(page, 3, 120_000);
    assert.match(page.viewing.video.src, /^https:\/\/seed\.invalid\/.*Film\.E03/);
    assert.deepEqual([page.viewing.errors, openedOf(page.process), page.shown.current], [[], planned, [3]]);
  });
}
