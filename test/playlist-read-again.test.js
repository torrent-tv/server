/**
 * @file The player reads its film again after a lost part, over a connection that stays, and gets no playlist
 * (torrent-tv/meta#574, AC 6): the film plays on, or the viewer is offered Retry. The whole page runs, over fakes of the browser, the
 * server and the proxy. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const FROM = 100;
const MASTER = /^GET \/transcode\/.*\/master\.m3u8$/;

const PLAYLIST = { status: 200, body: "#EXTM3U\n#EXT-X-VERSION:7\n#EXTINF:4,\nsegment-0.m4s\n" };

/** The answers to the first request for the playlist, as `[what, answer, whether it is asked for again]`; the next one gets the playlist. */
const REFUSALS = [
  ["503 with Retry-After", refusedFor("1"), true],
  ["503 that may be asked again", problemAnswer(503, null, { canRetry: true }), true],
  ["500 that may be asked again", problemAnswer(500, null, { canRetry: true }), true],
  ["500", problemAnswer(500, null), false],
  ["503 that may not be asked again", problemAnswer(503, null, { canRetry: false }), false]
];

/** The answer 503 with this `Retry-After`. */
function refusedFor(retryAfter) {
  const answer = problemAnswer(503, null);
  return { ...answer, headers: { ...answer.headers, "retry-after": retryAfter } };
}

const isPlaying = (page) => page.state === "ADVANCING" && !page.video.paused && page.video.readyState >= 2;

async function playing(t) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: FROM });
  await page.pass(3_000);
  return { page, proxy };
}

/**
 * A part of the film is lost, so the player asks for its playlist again. `answer` is given the number of that request, from 1 on.
 * Gives the requests since then.
 */
async function readsAgain({ page, proxy }, answer) {
  const said = page.linesOf(/starting a new viewing/).length;
  const before = proxy.asked(MASTER).length;
  const asked = () => proxy.asked(MASTER).slice(before);
  proxy.answerWith(/^GET \/transcode\/.*segment/, () => (page.linesOf(/starting a new viewing/).length === said
    ? problemAnswer(409, "assignment-lost", { reason: "gone" }) : { status: 200, body: "media" }));
  proxy.answerWith(MASTER, () => answer(asked().length));
  await page.until(() => asked().length > 0, "the playlist is asked for again", 90_000);
  return asked;
}

async function assertPlaysOn(page, place = FROM) {
  await page.until(() => isPlaying(page), "the film plays", 60_000);
  const from = page.video.currentTime;
  assert.ok(from >= place, `the film is at ${from} s`);
  await page.pass(70_000);
  assert.equal(page.notice, null, "no notice of a wait is left");
  assert.ok(page.video.currentTime > from + 60, `the film stands at ${page.video.currentTime} s`);
}

for (const [what, refusal, isRepeated] of REFUSALS) {
  test(`a film read again whose playlist is answered ${what}: the film plays on, by itself or after Retry`, { timeout: 30_000 }, async (t) => {
    const { page, proxy } = await playing(t);
    await readsAgain({ page, proxy }, (number) => (number === 1 ? refusal : PLAYLIST));
    await page.pass(1_000);
    await page.until(() => page.errors.length > 0 || isPlaying(page), "the film plays or the page offers Retry", 400_000);
    const again = page.linesOf(/\[hls\] manifestLoadError: asking for the manifest again/).length;
    assert.equal(again, isRepeated ? 1 : 0, "the console says each time the playlist is asked for again");
    if (page.errors.length > 0) {
      assert.equal(page.isRetryOffered, true);
      await page.retry();
    }
    await assertPlaysOn(page);
  });
}

for (const [what, first] of [["answered", PLAYLIST], ["refused for now and then answered", problemAnswer(503, null)]]) {
  test(`a part is lost 200 s after the place last chosen, and the playlist is ${what}: the film plays on where it stands`, { timeout: 30_000 }, async (t) => {
    const { page, proxy } = await playing(t);
    await page.until(() => page.video.currentTime > FROM + 200, "the film has played on", 210_000);
    proxy.hold(MASTER);
    await readsAgain({ page, proxy }, (number) => (number === 1 ? first : PLAYLIST));
    const stoodAt = proxy.viewing.seek.positionSeconds;
    assert.ok(stoodAt > FROM + 200, `the film stood at ${stoodAt} s`);
    const loaded = proxy.segments.length;
    proxy.release();
    await assertPlaysOn(page, stoodAt);
    assert.equal(proxy.segments[loaded], Math.floor(stoodAt / 4), "the loading goes on where the film stood");
    assert.ok(page.video.currentTime < stoodAt + 100, `the film is at ${page.video.currentTime} s`);
  });
}

/** The viewer's seeks while the playlist is under way, as `[where to, the place, how the playlist is then answered, the first answer]`. */
const SEEKS = [
  ["forwards", 900, "refused for now and then answered", problemAnswer(503, null)],
  ["backwards", 20, "refused for now and then answered", problemAnswer(503, null)],
  ["forwards", 900, "answered", PLAYLIST],
  ["backwards", 20, "answered", PLAYLIST]
];

for (const [way, target, what, first] of SEEKS) {
  test(`the viewer seeks ${way} while the playlist of a film read again is under way, which is ${what}: the film plays on from there`, { timeout: 30_000 }, async (t) => {
    const { page, proxy } = await playing(t);
    proxy.hold(MASTER);
    await readsAgain({ page, proxy }, (number) => (number === 1 ? first : PLAYLIST));
    await page.pass(1_000);
    await page.seek(target);
    await page.pass(1_000);
    const loaded = proxy.segments.length;
    proxy.release();
    await page.pass(3_000);
    assert.ok(page.video.currentTime >= target && page.video.currentTime < target + 10, `the film is at ${page.video.currentTime} s`);
    assert.equal(proxy.segments[loaded], target / 4, "the loading starts at the viewer's place");
    await assertPlaysOn(page, target);
  });
}

const APART = { timeout: 30_000 };
/** The times between these requests, in ms. */
const waitsBetween = (requests) => requests.slice(1).map(({ at }, index) => at - requests[index].at);
/** The waits after refusals without `Retry-After`: each 250 ms longer than the one before, up to 3 s. */
const growing = (count) => Array.from({ length: count }, (_, index) => Math.min(3_000, 750 + index * 250));

for (const [what, refusal, waits] of [
  ["Retry-After: 2", refusedFor("2"), [2_000, 2_000, 2_000]],
  ["Retry-After: 3600", refusedFor("3600"), [3_000, 3_000, 3_000]],
  ["canRetry and no Retry-After", problemAnswer(503, null, { canRetry: true }), growing(12)]
]) {
  test(`a film read again whose playlist is refused ${waits.length} times with ${what}: it is asked for after each wait, and the film plays on`, APART, async (t) => {
    const { page, proxy } = await playing(t);
    const shown = page.shown.length;
    const asked = await readsAgain({ page, proxy }, (number) => (number <= waits.length ? refusal : PLAYLIST));
    await page.until(() => asked().length > waits.length, "the playlist is asked for until it is there", 60_000);
    assert.deepEqual(waitsBetween(asked()), waits);
    assert.equal(page.shown.slice(shown).filter(({ kind, active, text }) => kind === "notice" && active && text === "").length, 1,
      "the notice of the wait is begun once");
    await assertPlaysOn(page);
    assert.equal(asked().length, waits.length + 1);
    assert.deepEqual(page.errors, []);
    assert.equal(page.players.length, 1, "the player is kept");
  });
}

test("a playlist that was answered starts the waits anew", APART, async (t) => {
  const { page, proxy } = await playing(t);
  for (let time = 1; time <= 2; time += 1) {
    const asked = await readsAgain({ page, proxy }, (number) => (number <= 3 ? problemAnswer(503, null) : PLAYLIST));
    await assertPlaysOn(page);
    assert.deepEqual(waitsBetween(asked()), growing(3), `the film read again for the ${time}. time`);
  }
});

/** The playlist has been refused once and is asked for again 3 s later. From `answers()` on the proxy gives it. */
async function waiting(t) {
  const { page, proxy } = await playing(t);
  let isThere = false;
  const asked = await readsAgain({ page, proxy }, () => (isThere ? PLAYLIST : refusedFor("3600")));
  await page.pass(1_000);
  assert.equal(asked().length, 1, "the page waits before it asks again");
  return { page, proxy, asked, answers: () => { isThere = true; } };
}

/** A process that still has the session of the one before it. */
function sameOutput() {
  const process = new ProxyProcess();
  process.sessions.add(process.sessionId);
  return process;
}

test("the viewer leaves while a refused playlist waits: it is not asked for again, and the next film opens", APART, async (t) => {
  const { page, asked, answers } = await waiting(t);
  await page.leave();
  answers();
  await page.pass(10_000);
  assert.equal(asked().length, 1);
  assert.equal(page.notice, null, "the notice of the wait goes with the film");
  assert.ok(page.players[0].isDestroyed);
  assert.deepEqual(page.errors, []);
  await page.open({ fileIndex: 3 });
  await assertPlaysOn(page, 0);
  assert.equal(asked().length, 2, "the next film's own");
});

test("the viewer chooses another file while a refused playlist waits: only that file's playlist is asked for, and it plays", APART, async (t) => {
  const { page, proxy, asked, answers } = await waiting(t);
  answers();
  await page.selectFile(3);
  await assertPlaysOn(page, 0);
  assert.equal(proxy.viewing.facts.file.fileIndex, 3);
  assert.equal(asked().length, 2, "the other file's own");
  assert.equal(page.players.length, 2);
  assert.deepEqual(page.errors, []);
});

for (const returns of [true, false]) {
  test(`the connection ends while a refused playlist waits, and ${returns ? "another one comes: the film plays on, by itself or after Retry"
    : "none comes: the lost connection with Retry"}`, APART, async (t) => {
    const { page, asked, answers } = await waiting(t);
    answers();
    const next = sameOutput();
    const { mock: reads } = t.mock.method(page.players[0], "loadSource");
    await page.lose(returns ? next : null);
    await page.until(() => page.errors.length > 0 || (returns && isPlaying(page)), "the film plays or the page says that the connection is lost", 400_000);
    if (page.errors.length > 0) {
      assert.deepEqual([page.errors, page.isRetryOffered], [[page.messages.connectionLost], true]);
      page.network.process = next;
      await page.retry();
    }
    await assertPlaysOn(page);
    assert.equal(asked().length, 1);
    assert.equal(reads.callCount(), 0, "the player that waited asks for nothing more");
    assert.equal(next.asked(MASTER).length, 1, "asked for once, by the player built again");
    assert.equal(page.players.length, 2);
  });
}

test("the viewer seeks backwards while a refused playlist waits: the wait goes on, and the film plays on from there", APART, async (t) => {
  const { page, proxy, asked, answers } = await waiting(t);
  answers();
  const loaded = proxy.segments.length;
  await page.seek(20);
  await page.until(() => isPlaying(page), "the film plays", 60_000);
  assert.deepEqual(waitsBetween(asked()), [3_000]);
  assert.equal(proxy.segments[loaded], 5, "the loading starts at the viewer's place");
  assert.ok(page.video.currentTime >= 20 && page.video.currentTime < 30, `the film is at ${page.video.currentTime} s`);
  await assertPlaysOn(page, 20);
});

test("while a refused playlist waits the viewer is told that the page waits, and no longer once the film plays", APART, async (t) => {
  const { page, answers } = await waiting(t);
  assert.notEqual(page.notice, null, "a notice is there during the wait");
  answers();
  await page.pass(1_500);
  assert.notEqual(page.notice, null, "the notice stays to the end of the wait");
  await page.until(() => isPlaying(page), "the film plays", 60_000);
  await page.pass(1_000);
  assert.equal(page.notice, null);
  assert.deepEqual(page.errors, []);
});

test("another file is chosen while the playlist is under way, which is then refused: nothing is asked for again, and no notice is shown", APART, async (t) => {
  const { page, proxy } = await playing(t);
  proxy.hold(MASTER);
  const asked = await readsAgain({ page, proxy }, () => problemAnswer(503, null));
  proxy.neverAnswers(/^POST \/api\/playback-plan$/);
  await page.selectFile(3);
  await page.pass(1_000);
  const shown = page.shown.length;
  proxy.release();
  await page.pass(10_000);
  assert.equal(asked().length, 1);
  assert.deepEqual(page.shown.slice(shown).filter(({ kind, active }) => kind === "notice" && active), []);
});
