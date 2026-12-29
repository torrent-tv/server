/**
 * @file Only the viewer's decision is a seek (torrent-tv/meta#574, stage 3): the page and hls.js move the element too, and it
 * fires the same `seeking` for them. The whole page runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const waits = (page) => page.linesOf(/^\[seek\] waits /);
const positions = (process) => process.viewing.seeks.map(({ positionSeconds }) => positionSeconds);

test("a start above zero whose first frame comes later is no seek of the viewer, and the page says so", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  page.firstFrameAfterSeconds = 0.1;
  await page.play({ currentTime: 300 });
  await page.pass(1_000);
  assert.ok(page.video.currentTime >= 300.1);
  assert.deepEqual(page.linesOf(/seek intent/), [], "the page takes its own start for a seek of the viewer");
  assert.equal(page.linesOf(/not reported as a seek/).length, 1);
  assert.deepEqual(positions(proxy), [300]);
  assert.equal(waits(page).length, 1);
});

test("the start after Retry is no seek of the viewer: the seek is the one from before", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 43 });
  const { seek } = proxy.viewing;
  await page.lose();
  await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
  const next = new ProxyProcess();
  page.network.process = next;
  await page.retry();
  await page.until(() => page.players.length === 2 && page.state === "ADVANCING", "the film plays after Retry", 60_000);
  await page.pass(1_000);
  assert.deepEqual(next.viewing.seeks, [seek]);
});

test("the resume of a file played from an address of its own is no seek of the viewer", async (t) => {
  const page = await ViewingPage.load(t, new ProxyProcess());
  await page.openFromAddress({ currentTime: 300 });
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 300, "the film plays at 300 s");
  await page.pass(1_000);
  assert.deepEqual(page.linesOf(/seek intent/), [], "the page takes its own resume for a seek of the viewer");
  assert.deepEqual(waits(page), []);
});

test("the return of the element to zero before another file is no seek of the viewer", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 300 });
  await page.selectFile(3);
  await page.until(() => proxy.viewing.facts.file?.fileIndex === 3 && page.state === "ADVANCING", "the other file plays");
  await page.pass(1_000);
  assert.deepEqual(positions(proxy), [300, 0], "one seek for each opening");
});

test("the return to zero from a file played from its address is no seek of the viewer", async (t) => {
  const page = await ViewingPage.load(t, new ProxyProcess());
  await page.openFromAddress({ currentTime: 300, fileIndexes: [2, 3] });
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 300, "the film plays at 300 s");
  await page.selectFile(3);
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime < 300, "the other file plays from its beginning");
  await page.pass(1_000);
  assert.deepEqual(page.linesOf(/seek intent/), []);
});

test("a file chosen over an element that is empty, with a place set on it, leaves the next move to the viewer", async (t) => {
  const proxy = new ProxyProcess();
  proxy.hold(/^POST \/api\/transcode-sessions$/);
  proxy.progress = { playbackReadiness: { ...proxy.progress.playbackReadiness, ready: false, reason: "forecast-unavailable", delaySeconds: 30 } };
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 300 });
  await page.until(() => proxy.held.length === 1, "the start of the session is asked for");
  await page.seekByBrowser(600);
  assert.deepEqual([page.video.readyState, page.video.currentTime], [0, 600]);
  await page.selectFile(3);
  await page.pass(0);
  proxy.release();
  await page.until(() => page.video.readyState >= 2, "the other file has its first frame");
  await page.pass(1_000);
  await page.seekByBrowser(900);
  await page.pass(1_000);
  assert.deepEqual(positions(proxy), [300, 0, 900]);
});

test("a move by the browser's own control before the picture plays is one seek", async (t) => {
  const proxy = new ProxyProcess();
  proxy.progress = { playbackReadiness: { ...proxy.progress.playbackReadiness, ready: false, reason: "forecast-unavailable", delaySeconds: 30 } };
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 300 });
  await page.until(() => page.video.readyState >= 2, "the start has its first frame");
  await page.pass(1_000);
  assert.notEqual(page.state, "ADVANCING", "the picture does not play yet");
  await page.seekByBrowser(900);
  await page.pass(1_000);
  assert.deepEqual(positions(proxy), [300, 900]);
});

test("a move by the browser's own control while the film plays is one seek", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 300 });
  await page.seekByBrowser(900);
  await page.pass(1_000);
  // The page reads the place once the moves have come to rest, so the film may have gone on by a moment.
  assert.deepEqual(positions(proxy).map(Math.floor), [300, 900]);
});

test("of two moves by the browser's own control before an answer, each is a seek", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 300 });
  proxy.viewing.answers = false;
  await page.seekByBrowser(900);
  await page.pass(1_000);
  await page.seekByBrowser(1_500);
  await page.pass(1_000);
  assert.deepEqual(positions(proxy).map(Math.floor), [300, 900, 1_500]);
});

test("the browser's Back to an earlier place in the same file is one seek", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 300 });
  const address = new URL(location.href);
  await page.seek(900);
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays at 900 s");
  location.href = address.href;
  window.dispatchEvent(new Event("popstate"));
  await page.pass(1_000);
  assert.equal(proxy.viewing.seeks.length, 3, "the opening, the seek and Back");
  assert.ok(Math.abs(proxy.viewing.seek.positionSeconds - 300) <= 1);
});
