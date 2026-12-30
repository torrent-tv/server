/**
 * @file A film whose connection is lost and whose player is then built again, when that player gets no playlist
 * (torrent-tv/meta#574, AC 6): the reconnect goes on to the film or to the screen of a lost connection, and never to a page that
 * waits for a player without a playlist. The whole page runs, over fakes of the browser, the server and the proxies. No socket,
 * no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const PAGE_BOUND = { timeout: 30_000 };
const PLAYLIST = /master\.m3u8/;
const FROM = 100;
/** Longer than the page's three reconnects, whose questions for a proxy the server holds for 60 s each. */
const RECONNECTS_MS = 400_000;

/** A process that makes another session for the film, so the player has to be built again. */
function anotherSession() {
  const process = new ProxyProcess();
  process.sessionId = "0f7e6d5c4b3a2918";
  return process;
}

async function playing(t) {
  const page = await ViewingPage.load(t, new ProxyProcess());
  await page.play({ currentTime: FROM });
  await page.pass(3_000);
  return page;
}

/** The media channel is closing from the first time the player asks for its playlist on. */
function closesAtPlaylist(t, page) {
  const { fetch } = ProxyTransport.prototype;
  const closing = { channel: null };
  t.mock.method(ProxyTransport.prototype, "fetch", function (path, options) {
    if (PLAYLIST.test(path) && !closing.channel) {
      closing.channel = page.network.open("media").at(-1);
      closing.channel.readyState = "closing";
    }
    return fetch.call(this, path, options);
  });
  return closing;
}

const isPlaying = (page) => page.state === "ADVANCING" && !page.video.paused && page.video.readyState >= 2;

/** The film goes on by itself, or after Retry on the screen of a lost connection. */
async function assertGoesOn(page) {
  await page.until(() => isPlaying(page) || page.errors.length > 0, "the film plays or the page says that the connection is lost", RECONNECTS_MS);
  if (page.errors.length > 0) {
    assert.deepEqual([page.errors, page.isRetryOffered], [[page.messages.connectionLost], true]);
    await page.retry();
    await page.until(() => isPlaying(page), "the film plays after Retry", 60_000);
  }
  const from = page.video.currentTime;
  assert.ok(from >= FROM, `the film is at ${from} s`);
  await page.pass(60_000);
  assert.ok(page.video.currentTime > from + 50, `the film stands at ${page.video.currentTime} s`);
}

for (const [when, ms] of [["closes 1 s later", 1_000], ["closes 1.9 s later", 1_900], ["closes 2.5 s later", 2_500], ["never closes", null]]) {
  test(`a player built again asks for its playlist over a closing channel, which ${when}: the film goes on`, PAGE_BOUND, async (t) => {
    const page = await playing(t);
    const closing = closesAtPlaylist(t, page);
    await page.lose(anotherSession());
    await page.until(() => closing.channel !== null, "the player built again asks for its playlist", 60_000);
    if (ms !== null) {
      await page.pass(ms);
      closing.channel.close();
    }
    await assertGoesOn(page);
  });
}

test("a player built again gets no playlist and says so with a fatal error: the film goes on", PAGE_BOUND, async (t) => {
  const page = await playing(t);
  const proxy = anotherSession();
  proxy.hold(/master\.m3u8$/);
  await page.lose(proxy);
  await page.until(() => proxy.held.length > 0, "the player built again asks for its playlist", 60_000);
  page.network.process = anotherSession();
  page.players.at(-1).fail("manifestLoadError", { canRetry: true });
  proxy.release();
  await assertGoesOn(page);
});
