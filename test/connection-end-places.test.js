/**
 * @file Every place where the page can be when its connection ends (torrent-tv/meta#574, AC 6), one row for each: it comes to the film
 * playing on, or to the lost connection with Retry. The whole page runs, over fakes of the browser, the server and the proxies. No
 * socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const FROM = 100;
const SOUGHT = 900;
/** Longer than the page's three reconnects, whose questions for a proxy the server holds for 60 s each. */
const RECONNECTS_MS = 400_000;
const START = /\/api\/transcode-sessions$/;
const MASTER = /master\.m3u8$/;

/** The rows of one place: `[how the connection ends, whether another one comes]`. */
const CLOSING_THEN_BACK = ["is closing", true];
const CLOSING_FOR_GOOD = ["is closing", false];
const LOST_THEN_BACK = ["is lost", true];
const LOST_FOR_GOOD = ["is lost", false];
const ALL = [CLOSING_THEN_BACK, CLOSING_FOR_GOOD, LOST_THEN_BACK, LOST_FOR_GOOD];

const opens = async (page) => { await page.open({ currentTime: FROM }); };
const plays = async (page) => {
  await page.play({ currentTime: FROM });
  await page.pass(3_000);
};

/**
 * `[where the page is, what it asks for there, before, (page) => it goes there, the place of the film, the rows]`: the connection
 * ends at the first such request after `before`. A row that is left out has its test in another file, named beside it.
 */
const PLACES = [
  // Lost, then back: `transport-lost-by-code`, "the connection lost while the plan is asked for".
  ["a file opens and its plan is asked for", /\/playback-plan$/, async () => {}, opens, FROM, [CLOSING_THEN_BACK, CLOSING_FOR_GOOD, LOST_FOR_GOOD]],
  // Closing: `media-over-ending-connection`, "the playlist the page reads".
  ["a file opens and the page asks for its playlist", /index\.m3u8$/, async () => {}, opens, FROM, [LOST_THEN_BACK, LOST_FOR_GOOD]],
  // The others: `media-over-ending-connection`, "the playlist the player reads" and "while the proxy prepares the playlist".
  ["a file opens and its player asks for its playlist", MASTER, async () => {}, opens, FROM, [LOST_FOR_GOOD]],
  // A film that plays: `media-over-ending-connection`, "a segment asked for"; `loading-transport-lost-resume`, "a connection lost while a
  // film plays"; `viewer-intents-connection`, "no proxy comes back".
  ["the viewer has sought", /segment-/, plays, (page) => page.seek(SOUGHT), SOUGHT, ALL],
  ["the viewer changes the sound", /\/a\/1\/warm$/, plays, (page) => page.selectAudioTrack(1), FROM, ALL],
  ["the quality changes", /\/v\/480\/warm$/, plays, async (page) => { page.proxy.asksForHeight(480); }, FROM, ALL],
  // Closing, then back: `reconnect-rebuild-fails`.
  ["a player is built again for another session", MASTER, plays, async (page) => {
    const process = new ProxyProcess();
    process.sessionId = "0f7e6d5c4b3a2918";
    await page.lose(process);
  }, FROM, [CLOSING_FOR_GOOD, LOST_THEN_BACK, LOST_FOR_GOOD]],
  ["the player reads the film again after a lost part", MASTER, plays, async (page) => {
    page.proxy.answerWith(/^GET \/transcode\/.*segment/, () => (page.linesOf(/starting a new viewing/).length === 0
      ? problemAnswer(409, "assignment-lost", { reason: "gone" }) : { status: 200, body: "media" }));
  }, FROM, ALL],
  // Lost, then back: `viewer-intents-connection`, "the connection lost while an attempt starts the session again".
  ["the session is started again under the player", START, plays, (page) => page.lose(new ProxyProcess()), FROM,
    [CLOSING_THEN_BACK, CLOSING_FOR_GOOD, LOST_FOR_GOOD]]
];

/** The process of the next connection: it has the session of the one before. */
function sameOutput({ sessionId }) {
  const process = new ProxyProcess();
  process.sessionId = sessionId;
  process.sessions.add(sessionId);
  return process;
}

/** What ends the connection at the first request like this: `closing` refuses it and closes 1 s later, `lost` leaves it unanswered. */
function endsAt(t, page, pattern, how) {
  const met = { isMet: false };
  const { fetch } = ProxyTransport.prototype;
  t.mock.method(ProxyTransport.prototype, "fetch", function (path, options) {
    if (!met.isMet && pattern.test(path.split("?")[0])) {
      met.isMet = true;
      met.channel = page.network.open("media").at(-1);
      if (how === "is closing") met.channel.readyState = "closing";
      else page.proxy.neverAnswers(pattern);
    }
    return fetch.call(this, path, options);
  });
  return met;
}

const isPlaying = (page) => page.state === "ADVANCING" && !page.video.paused && page.video.readyState >= 2;

async function assertPlaysOn(page, place) {
  await page.until(() => isPlaying(page), "the film plays", 60_000);
  const from = page.video.currentTime;
  assert.ok(from >= place, `the film is at ${from} s`);
  await page.pass(70_000);
  assert.ok(page.video.currentTime > from + 60, `the film stands at ${page.video.currentTime} s`);
}

for (const [where, pattern, before, go, place, rows] of PLACES) {
  for (const [how, returns] of rows) {
    const what = returns ? "comes back: the film plays on, by itself or after Retry" : "does not come back: the lost connection with Retry";
    test(`${where}, the connection ${how} and ${what}`, { timeout: 30_000 }, async (t) => {
      const page = await ViewingPage.load(t, new ProxyProcess());
      page.heights = [720, 480];
      await before(page);
      const met = endsAt(t, page, pattern, how);
      await go(page);
      await page.until(() => met.isMet, "the page asks for it", 90_000);
      const next = sameOutput(page.proxy);
      page.network.process = returns ? next : null;
      if (met.channel.readyState === "closing") {
        await page.pass(1_000);
        met.channel.close();
      } else page.network.lose();
      await page.pass(1_000);
      await page.until(() => page.errors.length > 0 || (returns && isPlaying(page) && next.segments.length > 0),
        returns ? "the film loads or the page says that the connection is lost" : "the page says that the connection is lost", RECONNECTS_MS);
      if (page.errors.length > 0) {
        assert.deepEqual([page.errors, page.isRetryOffered], [[page.messages.connectionLost], true]);
        page.network.process = next;
        await page.retry();
      }
      await assertPlaysOn(page, place);
    });
  }
}
