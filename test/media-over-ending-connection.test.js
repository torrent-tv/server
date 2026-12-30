/**
 * @file A playlist or a segment asked for over a connection that is no longer open and has not said that it ended
 * (torrent-tv/meta#574, AC 6): the player keeps its output and waits, and the wait ends with the connection. The whole page runs,
 * over fakes of the browser, the server and the proxies. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const PAGE_BOUND = { timeout: 30_000 };
/** Longer than the page's three reconnects, whose questions for a proxy the server holds for 60 s each. */
const RECONNECTS_MS = 400_000;
const LOST = /transport lost \(data channel closed\/failed\)/;

/** A process that still has the session of the one before it. */
function sameOutput() {
  const process = new ProxyProcess();
  process.sessions.add(process.sessionId);
  return process;
}

function assertLost(page) {
  assert.deepEqual(page.errors, [page.messages.connectionLost]);
  assert.equal(page.isRetryOffered, true);
}

/** From the next request like this on, the media channel is closing; the requests refused so are listed. */
function closesAt(t, page, pattern) {
  const refused = [];
  const { fetch } = ProxyTransport.prototype;
  t.mock.method(ProxyTransport.prototype, "fetch", function (path, options) {
    if (!pattern.test(path)) return fetch.call(this, path, options);
    const channel = page.network.open("media").at(-1);
    if (channel && refused.length === 0) {
      channel.readyState = "closing";
      refused.closing = channel;
    }
    if (refused.closing?.readyState === "closing") refused.push(path);
    return fetch.call(this, path, options);
  });
  return refused;
}

/** The two ends a browser gives a channel that is closing. */
const ENDS = [
  ["the channel closes", (page, channel) => { channel.close(); }],
  ["the peer fails", (page, channel) => {
    const peer = page.network.peers.find(({ channels }) => channels.includes(channel));
    peer.connectionState = "failed";
    peer.dispatchEvent(new Event("connectionstatechange"));
  }]
];

/** The film plays, and its next segment is asked for over a channel that is closing. */
async function segmentRefused(t) {
  const page = await ViewingPage.load(t, new ProxyProcess());
  await page.play({ currentTime: 100 });
  const refused = closesAt(t, page, /segment-/);
  await page.until(() => refused.length > 0, "a segment is asked for", 60_000);
  await page.pass(1_000);
  assert.deepEqual(page.linesOf(LOST), []);
  assert.deepEqual(page.errors, []);
  assert.equal(refused.length, 1, "the loading waits, and asks for nothing meanwhile");
  assert.equal(page.players.length, 1);
  return { page, channel: refused.closing };
}

for (const [what, end] of ENDS) {
  test(`a segment asked for over a closing channel: ${what}, the connection comes back, and the film plays on`, PAGE_BOUND, async (t) => {
    const { page, channel } = await segmentRefused(t);
    const next = sameOutput();
    page.network.process = next;
    end(page, channel);
    await page.until(() => next.segments.length > 0, "the loading goes on", 60_000);
    const from = page.video.currentTime;
    await page.pass(90_000);
    assert.ok(page.video.currentTime > from + 80, `the film stands at ${page.video.currentTime}`);
    assert.equal(page.players.length, 1, "the player is kept");
    assert.deepEqual(next.sessionStarts, []);
    assert.deepEqual(page.errors, []);
  });

  test(`a segment asked for over a closing channel: ${what}, no connection comes back, and the page says so with Retry`, PAGE_BOUND, async (t) => {
    const { page, channel } = await segmentRefused(t);
    page.network.process = null;
    end(page, channel);
    await page.until(() => page.errors.length > 0, "the reconnects give up", RECONNECTS_MS);
    assertLost(page);
  });
}

/** The first playlist is read by the page itself, and the next by the player. */
const PLAYLISTS = [["the playlist the page reads", /index\.m3u8/], ["the playlist the player reads", /master\.m3u8/]];

const isPlaying = (page) => page.state === "ADVANCING" && page.video.readyState >= 2;

/** The file plays by itself, or after Retry on the screen of a lost connection: no other screen, and no wait without an end. */
async function assertOpens(page) {
  await page.until(() => isPlaying(page) || page.errors.length > 0, "the opening goes on or says that the connection is lost", 60_000);
  if (page.errors.length > 0) {
    assert.deepEqual([page.errors, page.isRetryOffered], [[page.messages.connectionLost], true]);
    await page.retry();
    await page.until(() => isPlaying(page), "the film plays after Retry", 60_000);
  }
  assert.ok(page.video.currentTime >= 100, `the film is at ${page.video.currentTime} s`);
}

for (const [name, pattern] of PLAYLISTS) {
  test(`${name} asked for over a closing channel: the connection comes back, and the file opens`, PAGE_BOUND, async (t) => {
    const page = await ViewingPage.load(t, new ProxyProcess());
    const refused = closesAt(t, page, pattern);
    await page.open({ currentTime: 100 });
    await page.until(() => refused.length > 0, "the playlist is asked for");
    await page.pass(1_000);
    page.network.process = sameOutput();
    refused.closing.close();
    await assertOpens(page);
  });

  test(`${name} asked for over a closing channel that never says it closed: the lost connection with Retry`, PAGE_BOUND, async (t) => {
    const page = await ViewingPage.load(t, new ProxyProcess());
    const refused = closesAt(t, page, pattern);
    await page.open({ currentTime: 100 });
    await page.until(() => refused.length > 0, "the playlist is asked for");
    await page.until(() => page.errors.length > 0, "the page says how the opening ended", 60_000);
    assertLost(page);
  });

  test(`${name} asked for over a closing channel: no connection comes back, and the page says so with Retry`, PAGE_BOUND, async (t) => {
    const page = await ViewingPage.load(t, new ProxyProcess());
    const refused = closesAt(t, page, pattern);
    await page.open({ currentTime: 100 });
    await page.until(() => refused.length > 0, "the playlist is asked for");
    page.network.process = null;
    refused.closing.close();
    await page.until(() => page.errors.length > 0, "the page says how the opening ended", RECONNECTS_MS);
    assertLost(page);
  });
}

/** The console's lines of a start that ended before its playlist, and of failures. */
const ENDED = /start-up: ended before the manifest/;
const FAILED = /\[torrent-tv\] playback failed/;

/** The first file is being opened, and its player has not got its playlist: `[what, (page, proxy) => the opening is there]`. */
const STARTS = [
  ["while the proxy prepares the playlist", async (page, proxy) => {
    proxy.hold(/master\.m3u8$/);
    await page.open({ currentTime: 100 });
    await page.until(() => proxy.held.length > 0, "the player asks for its playlist");
  }],
  ["while the playlist waits for the answer to a seek", async (page, proxy) => {
    proxy.hold(/index\.m3u8$/);
    await page.open({ currentTime: 100 });
    await page.until(() => proxy.held.length > 0, "the page asks for the first playlist");
    proxy.viewing.answers = false;
    await page.seek(300);
    proxy.release();
    await page.until(() => page.players.length > 0, "the player is made");
    await page.pass(1_000);
    assert.equal(proxy.asked(/master\.m3u8$/).length, 0, "the player's playlist waits");
  }]
];

for (const [when, open] of STARTS) {
  const opening = async (t) => {
    const proxy = new ProxyProcess();
    const page = await ViewingPage.load(t, proxy);
    await open(page, proxy);
    assert.equal(page.players.length, 1);
    assert.deepEqual(page.errors, []);
    return { page, proxy };
  };

  test(`another file chosen ${when} opens`, PAGE_BOUND, async (t) => {
    const { page, proxy } = await opening(t);
    proxy.release();
    proxy.viewing.answers = true;
    await page.selectFile(3);
    await page.until(() => isPlaying(page), "the other file plays", 60_000);
    assert.equal(proxy.viewing.facts.file.fileIndex, 3);
    assert.ok(page.players[0].isDestroyed);
    assert.equal(page.players.length, 2);
    assert.deepEqual(page.errors, []);
    assert.equal(page.linesOf(ENDED).length, 1);
    assert.deepEqual(page.linesOf(FAILED), []);
  });

  test(`a film left ${when} leaves no error, and the next one opens`, PAGE_BOUND, async (t) => {
    const { page, proxy } = await opening(t);
    await page.leave();
    await page.pass(1_000);
    proxy.release();
    proxy.viewing.answers = true;
    assert.ok(page.players[0].isDestroyed);
    await page.open({ fileIndex: 3 });
    await page.until(() => isPlaying(page), "the next film plays", 60_000);
    assert.deepEqual(page.errors, []);
    await page.leave();
    assert.equal(page.linesOf(ENDED).length, 1, "the start of the film that played did not end so");
    assert.deepEqual(page.linesOf(FAILED), []);
  });

  test(`the connection lost ${when}: the file opens over the next one`, PAGE_BOUND, async (t) => {
    const { page } = await opening(t);
    const next = sameOutput();
    await page.lose(next);
    await assertOpens(page);
    assert.ok(page.players[0].isDestroyed);
    assert.equal(next.sessionStarts.length, 1);
  });
}
