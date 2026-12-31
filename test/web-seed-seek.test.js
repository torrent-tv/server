/**
 * @file A move within a film that the browser reads from an address of its own (torrent-tv/meta#574, stage 7): no proxy prepares
 * the new place, so the film plays on as soon as the element can, and only the element's own wait is shown. A film the proxy
 * serves still waits for the forecast. The whole page over fakes of the browser, the server and a proxy. No socket, no torrent
 * and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { pageFacts } from "../public/shared/page-facts.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const FILM_SECONDS = 7_200;
const START = /^POST \/api\/transcode-sessions$/;
const NO_HOLD = /no seek hold: the film plays from its web seed/;
const isFromSeed = ({ viewing: { video } }) => /^https?:\/\/seed\.invalid\//.test(video.src);
const plays = ({ viewing }, fileIndex) => viewing.until(() => pageFacts().get("activeFile") === fileIndex && viewing.state === "ADVANCING" &&
  viewing.video.readyState >= 2, `file ${fileIndex} plays`);

/** File 2 has played from its web seed for 20 s, and the page is connected to a proxy. */
async function playedFromSeed(t, options) {
  const page = await ReadersPage.load(t);
  await page.viewing.openFromAddress({ fileIndexes: [2, 3], ...options });
  await plays(page, 2);
  await page.viewing.pass(20_000);
  assert.equal(isFromSeed(page), true);
  return page;
}

/** The two ways a viewer moves the playhead. */
const WAYS = { "the player's control": "seek", "the browser's own control": "seekByBrowser" };

/** What there is of a connection when the viewer moves the playhead. */
const CONNECTIONS = {
  "a live connection": async () => {},
  "no connection": async ({ viewing }) => {
    await viewing.lose();
    await viewing.pass(30_000);
  },
  "a proxy that came after a loss": async ({ viewing }) => {
    await viewing.lose(new ProxyProcess());
    await viewing.pass(5_000);
  }
};

/** The film plays from `place`, where it was `playedSeconds` ago, and nothing else is on screen. */
function assertPlaysFrom({ viewing: { video, state, notice, errors } }, place, playedSeconds, message = "") {
  assert.deepEqual([state, video.paused, notice, errors], ["ADVANCING", false, null, []], message);
  const expected = place + playedSeconds;
  assert.ok(Math.abs(video.currentTime - expected) <= 0.5, `${message} at ${video.currentTime} s, expected ${expected} s`);
}

/** The element waits for data, and that is what the viewer is shown. */
function assertWaits({ viewing: { state, notice, errors } }, message = "") {
  assert.equal(state, "STALLED", message);
  assert.notEqual(notice, null, `${message} the waiting overlay is shown`);
  assert.deepEqual(errors, [], message);
}

/** The element has no more than the film's first `seconds` from here on. */
const holdsOnly = ({ viewing: { video } }, seconds) => { video.ranges = [[0, seconds]]; };

// --- the place is there ------------------------------------------------------------------------------------------------

for (const [who, how] of Object.entries(WAYS)) {
  for (const [connection, connect] of Object.entries(CONNECTIONS)) {
    test(`with ${connection}, a film from its web seed plays on at once from where ${who} moves it, forward and back`, BOUND, async (t) => {
      const page = await playedFromSeed(t);
      await connect(page);
      for (const place of [3_000, 600]) {
        await page.viewing[how](place);
        await page.viewing.pass(1_000);
        assertPlaysFrom(page, place, 1, "after 1 s");
        await page.viewing.pass(30_000);
        assertPlaysFrom(page, place, 31, "after 31 s");
      }
      assert.equal(isFromSeed(page), true);
    });

    test(`with ${connection}, a paused film from its web seed that ${who} moves stays paused there, and plays on when the viewer says so`, BOUND, async (t) => {
      const page = await playedFromSeed(t);
      await connect(page);
      await page.viewing.pauseByViewer();
      await page.viewing[how](3_000);
      await page.viewing.pass(10_000);
      const { video, state, notice, errors } = page.viewing;
      assert.deepEqual([state, video.paused, video.currentTime, notice, errors], ["PAUSED", true, 3_000, null, []]);
      await page.viewing.resumeByViewer();
      await page.viewing.pass(10_000);
      assertPlaysFrom(page, 3_000, 10);
    });
  }

  for (const gapMs of [0, 100, 1_000]) {
    test(`two moves by ${who}, ${gapMs} ms apart, end at the second place, where the film plays on`, BOUND, async (t) => {
      const page = await playedFromSeed(t);
      await page.viewing[how](3_000);
      if (gapMs > 0) await page.viewing.pass(gapMs);
      await page.viewing[how](5_000);
      await page.viewing.pass(10_000);
      assertPlaysFrom(page, 5_000, 10);
    });
  }
}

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
  test(`${which} plays on from its web seed at once from where it is moved`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await open(page);
    await plays(page, file);
    await page.viewing.pass(5_000);
    assert.equal(isFromSeed(page), true);
    await page.viewing.seek(3_000);
    await page.viewing.pass(10_000);
    assertPlaysFrom(page, 3_000, 10);
  });
}

test("the log says for each move that a film from its web seed is not held", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  for (const [at, how] of ["seek", "seekByBrowser"].entries()) {
    await page.viewing[how](3_000 - 600 * at);
    await page.viewing.pass(5_000);
    assert.equal(page.viewing.linesOf(NO_HOLD).length, at + 1, how);
  }
});

// --- the element waits for the place -----------------------------------------------------------------------------------

for (const [who, how] of Object.entries(WAYS)) {
  test(`the waiting overlay is shown until the web seed has given the place where ${who} moved the film, 5 s later`, BOUND, async (t) => {
    const page = await playedFromSeed(t);
    holdsOnly(page, 100);
    await page.viewing[how](3_000);
    await page.viewing.pass(1_000);
    assertWaits(page, "after 1 s");
    await page.viewing.pass(4_000);
    assertWaits(page, "after 5 s");
    page.viewing.video.hold(2_990, FILM_SECONDS);
    await page.viewing.pass(1_000);
    assertPlaysFrom(page, 3_000, 1);
  });

  test(`a connection lost while the element waits for the place where ${who} moved the film changes nothing: it plays on from there`, BOUND, async (t) => {
    const page = await playedFromSeed(t);
    holdsOnly(page, 100);
    await page.viewing[how](3_000);
    await page.viewing.pass(100);
    await page.viewing.lose();
    await page.viewing.pass(20_000);
    assertWaits(page, "with no connection");
    page.viewing.video.hold(2_990, FILM_SECONDS);
    await page.viewing.pass(1_000);
    assertPlaysFrom(page, 3_000, 1);
    await page.viewing.pass(150_000);
    assertPlaysFrom(page, 3_000, 151);
  });

  test(`a second move by ${who}, while the element waits for the first place, plays on from the second`, BOUND, async (t) => {
    const page = await playedFromSeed(t);
    holdsOnly(page, 100);
    await page.viewing[how](3_000);
    await page.viewing.pass(5_000);
    await page.viewing[how](50);
    await page.viewing.pass(10_000);
    assertPlaysFrom(page, 50, 10);
  });

  test(`a paused film that ${who} moves to a place the web seed has not given shows the waiting overlay until it has, and stays paused`, BOUND, async (t) => {
    const page = await playedFromSeed(t);
    await page.viewing.pauseByViewer();
    holdsOnly(page, 100);
    await page.viewing[how](3_000);
    await page.viewing.pass(5_000);
    assert.notEqual(page.viewing.notice, null, "the waiting overlay is shown");
    page.viewing.video.hold(2_990, FILM_SECONDS);
    await page.viewing.pass(2_000);
    const { video, state, notice } = page.viewing;
    assert.deepEqual([state, video.paused, video.currentTime, notice], ["PAUSED", true, 3_000, null]);
  });
}

test("a film from its web seed that runs out of data shows the waiting overlay until the web seed has given more", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  holdsOnly(page, 25);
  await page.viewing.pass(10_000);
  assertWaits(page);
  const place = page.viewing.video.currentTime;
  page.viewing.video.hold(20, FILM_SECONDS);
  await page.viewing.pass(1_000);
  assertPlaysFrom(page, place, 1);
});

// --- a start at a place ------------------------------------------------------------------------------------------------

test("a film from its web seed starts at the place in the address, and again with Retry where it failed, with no wait but the opening", BOUND, async (t) => {
  const page = await playedFromSeed(t, { currentTime: 3_000 });
  assertPlaysFrom(page, 3_000, 20);
  assert.deepEqual(page.viewing.states, ["IDLE", "OPENING", "ADVANCING"]);
  const place = page.viewing.video.currentTime;
  await page.viewing.failMedia();
  assert.deepEqual([page.viewing.state, page.viewing.isRetryOffered], ["ERROR", true]);
  await page.viewing.retry();
  await plays(page, 2);
  await page.viewing.pass(10_000);
  const { video, states } = page.viewing;
  assert.deepEqual([states.slice(3), isFromSeed(page), video.paused], [["ERROR", "OPENING", "ADVANCING"], true, false]);
  assert.ok(Math.abs(video.currentTime - (place + 10)) <= 2, `at ${video.currentTime} s, failed at ${place} s`);
});

test("a film from its web seed that is moved while it is still opening starts at the new place", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  page.viewing.video.withholdsFile = true;
  await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
  await page.viewing.pass(2_000);
  assert.deepEqual([page.viewing.state, isFromSeed(page)], ["OPENING", true]);
  await page.viewing.seek(3_000);
  await page.viewing.pass(2_000);
  page.viewing.video.giveFile();
  await page.viewing.pass(10_000);
  assert.deepEqual([page.viewing.state, page.viewing.video.paused, page.viewing.errors], ["ADVANCING", false, []]);
  assert.ok(Math.abs(page.viewing.video.currentTime - 3_010) <= 2, `at ${page.viewing.video.currentTime} s`);
});

test("a film from its web seed that failed after a move plays with Retry from the new place, with no wait but the opening", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.seek(3_000);
  await page.viewing.pass(10_000);
  const place = page.viewing.video.currentTime;
  await page.viewing.failMedia();
  const from = page.viewing.states.length;
  await page.viewing.retry();
  await plays(page, 2);
  await page.viewing.pass(10_000);
  const { video, states } = page.viewing;
  assert.deepEqual(states.slice(from), ["OPENING", "ADVANCING"]);
  assert.ok(Math.abs(video.currentTime - (place + 10)) <= 2, `at ${video.currentTime} s, failed at ${place} s`);
});

// --- a film the proxy serves -------------------------------------------------------------------------------------------

/** The films a proxy serves, each opened and playing. */
const SERVED = {
  "opened from a magnet link": async ({ viewing }) => { await viewing.play(); },
  "whose web seed the browser cannot play": async (page) => {
    page.viewing.video.refusesAddresses = true;
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
  },
  "chosen after one that played from its web seed": async (page) => {
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    await page.viewing.seek(3_000);
    await page.viewing.pass(1_000);
    page.viewing.video.refusesAddresses = true;
    page.click(3);
    await plays(page, 3);
  }
};

for (const [which, open] of Object.entries(SERVED)) {
  for (const [who, how] of Object.entries(WAYS)) {
    test(`a film ${which} that ${who} moves waits for the proxy's forecast, and plays on when it says so`, BOUND, async (t) => {
      const page = await ReadersPage.load(t);
      await open(page);
      await page.viewing.pass(5_000);
      assert.equal(isFromSeed(page), false);
      const { progress } = page.process;
      const ready = progress.playbackReadiness;
      progress.playbackReadiness = { ...ready, ready: false, reason: "forecast-unavailable", delaySeconds: 30 };
      const said = page.viewing.linesOf(NO_HOLD).length;
      await page.viewing[how](600);
      await page.viewing.pass(15_000);
      const { video } = page.viewing;
      assert.ok(video.readyState >= 3, "the element could play");
      assert.deepEqual([page.viewing.state, video.paused], ["SWITCHING", true]);
      assert.equal(page.viewing.linesOf(NO_HOLD).length, said);
      progress.playbackReadiness = ready;
      await page.viewing.until(() => page.viewing.state === "ADVANCING", "the film plays on");
      assert.ok(Math.abs(video.currentTime - 600) <= 2, `at ${video.currentTime} s`);
    });
  }
}

test("a film the proxy serves, moved while it is still opening, starts at the new place and is not said to play from a web seed", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  page.process.hold(START);
  await page.viewing.open();
  await page.viewing.until(() => page.process.asked(START).length > 0, "the proxy is asked for the film");
  await page.viewing.seek(600);
  await page.viewing.pass(1_000);
  assert.equal(page.viewing.state, "OPENING");
  page.process.release();
  await plays(page, 2);
  await page.viewing.pass(5_000);
  const { video } = page.viewing;
  assert.deepEqual([page.viewing.state, video.paused, page.viewing.linesOf(NO_HOLD)], ["ADVANCING", false, []]);
  assert.ok(Math.abs(video.currentTime - 605) <= 2, `at ${video.currentTime} s`);
});

test("a film that plays from its web seed after one the proxy served plays on at once from where it is moved", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await SERVED["whose web seed the browser cannot play"](page);
  page.viewing.video.refusesAddresses = false;
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  assert.equal(isFromSeed(page), true);
  await page.viewing.seek(3_000);
  await page.viewing.pass(10_000);
  assertPlaysFrom(page, 3_000, 10);
});
