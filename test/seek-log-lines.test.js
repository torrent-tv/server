/**
 * @file What the page's lines say of a seek (torrent-tv/meta#247, item 10, and #261). The `seek intent` line names its input: a
 * request of the player's controls with the element it came from, or the element's own `seeking`. A native seek says what its
 * frame waits for. The whole page runs over fakes; the lines of a seek's wait are those of the viewer's store
 * (test/viewing-store.test.js).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = { timeout: 10_000 };
const DEBOUNCE_MS = 300;

/** The page with a film playing from 100 s, its lines so far forgotten. */
async function playing(t) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 100 });
  page.lines.length = 0;
  return { page, proxy };
}

const intentLines = (page) => page.linesOf(/seek intent/);
const frameLines = (page) => page.linesOf(/native seek frame waits for/);
const element = (localName) => ({ localName, tagName: localName.toUpperCase(), nodeName: localName.toUpperCase(), id: "" });

/** The controls ask for 120 s; the event passes `path`, and outside the controls it seems to come from `target`. */
async function request(path, target = path[0]) {
  const event = new CustomEvent("mediaseekrequest", { detail: 120 });
  Object.defineProperty(event, "target", { value: target });
  event.composedPath = () => path;
  document.dispatchEvent(event);
  await settled();
}
const controller = () => document.getElementById("player__controller");

/** The element is moved by something other than the page's controls. */
async function nativeSeek(page, seconds) {
  page.video.currentTime = seconds;
  await settled();
}

/** Says which seconds of the film both tracks of the player hold. */
function holdsMedia(page, from, to) {
  const buffered = { length: 1, start: () => from, end: () => to };
  page.players.at(-1).bufferController = { sourceBuffers: [["video", { buffered }], ["audio", { buffered }]] };
}

// --- the input of a seek ------------------------------------------------------------------------------------------

test("a time bar request's seek intent line names player-seek-request and the element it came from", BOUND, async (t) => {
  const { page } = await playing(t);
  await request([element("media-time-range"), controller()]);
  assert.equal(intentLines(page).length, 1);
  assert.match(intentLines(page)[0], /player-seek-request media-time-range\b/i);
  assert.doesNotMatch(intentLines(page)[0], /native-seeking-event/);
});

test("a time bar request from inside the controls' shadow tree names the inner element, not the host the event is retargeted to",
  BOUND, async (t) => {
    const { page } = await playing(t);
    const host = element("media-control-bar");
    await request([element("media-time-range"), host, controller()], host);
    assert.equal(intentLines(page).length, 1);
    assert.match(intentLines(page)[0], /player-seek-request media-time-range\b/i);
    assert.doesNotMatch(intentLines(page)[0], /media-control-bar/);
  });

test("the element's own seeking gives a seek intent line that names native-seeking-event", BOUND, async (t) => {
  const { page } = await playing(t);
  await nativeSeek(page, 250);
  await page.pass(DEBOUNCE_MS);
  assert.equal(intentLines(page).length, 1);
  assert.match(intentLines(page)[0], /native-seeking-event/);
  assert.doesNotMatch(intentLines(page)[0], /player-seek-request/);
});

test("a request from outside the player's controller gives no seek intent line", BOUND, async (t) => {
  const { page } = await playing(t);
  await request([element("media-time-range")]);
  assert.equal(intentLines(page).length, 0);
});

test("a drag makes one seek, 300 ms after its last position", BOUND, async (t) => {
  const { page } = await playing(t);
  for (const position of [250, 251, 252]) {
    await nativeSeek(page, position);
    await page.pass(DEBOUNCE_MS - 1);
  }
  assert.equal(intentLines(page).length, 0);
  await page.pass(1);
  assert.equal(intentLines(page).length, 1);
  await page.pass(1_000);
  assert.equal(intentLines(page).length, 1);
});

test("a seek from the player's control takes the place of a native seek that is still to be reported", BOUND, async (t) => {
  const { page } = await playing(t);
  await nativeSeek(page, 250);
  await page.pass(100);
  await page.seek(42);
  await page.pass(1_000);
  assert.equal(intentLines(page).length, 1);
  assert.match(intentLines(page)[0], /42\.0s/);
});

// --- what the frame of a native seek waits for --------------------------------------------------------------------

test("a native seek to a buffered position says its frame waits for nothing, with the 300 ms left to the seek's report", BOUND,
  async (t) => {
    const { page } = await playing(t);
    holdsMedia(page, 249, 254);
    await nativeSeek(page, 250);
    assert.equal(frameLines(page).length, 1);
    assert.match(frameLines(page)[0], /waits for nothing: remaining 0ms, report in 300ms/);
  });

test("a native seek to a position that is not buffered says its frame waits for the seek's report", BOUND, async (t) => {
  const { page } = await playing(t);
  await nativeSeek(page, 250);
  assert.equal(frameLines(page).length, 1);
  assert.match(frameLines(page)[0], /\bseek-report\b/);
});

test("a drag says what its frame waits for once, and again only when that changes", BOUND, async (t) => {
  const { page } = await playing(t);
  holdsMedia(page, 249, 254);
  for (const position of [250, 251, 252, 300, 301]) {
    await nativeSeek(page, position);
    await page.pass(50);
  }
  assert.deepEqual(frameLines(page).map((line) => /\b(nothing|seek-report)\b/.exec(line)[1]), ["nothing", "seek-report"]);
});

test("a native seek while the picture is held says its frame waits for the hold, whose time the line does not know", BOUND,
  async (t) => {
    const { page, proxy } = await playing(t);
    proxy.progress = { playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 30 } };
    await page.seek(900);
    holdsMedia(page, 899, 960);
    await nativeSeek(page, 910);
    assert.equal(frameLines(page).length, 1);
    assert.match(frameLines(page)[0], /waits for seek-hold: remaining unknown/);
  });
