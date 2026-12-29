/**
 * @file A reconnect of a film that plays on from its buffer (torrent-tv/meta#247, #574): a proxy that lost the session makes it
 * again under the kept player, and a rebuild starts where the viewer is, not where the connection was lost. The whole page runs,
 * over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const START = /^POST \/api\/transcode-sessions$/;
const SOUNDTRACK = /^GET \/transcode\/.*\/a\/\d+\/warm$/;
/** The id of another output: another proxy, version or encoder choice. */
const OTHER_SESSION = "0f7e6d5c4b3a2918";
/** An id that would write a line of its own into the log. */
const FORGED = "e79b\n[evt] forged";
/** The reporter writes the place at this period, so the last report is at most this old. */
const REPORT_INTERVAL_SECONDS = 1.5;
/** The address follows the playhead at this period, in whole seconds. */
const ADDRESS_INTERVAL_SECONDS = 1;
const SEGMENT_SECONDS = 4;
const LOST_AT = 9;

/** A proxy process without the session on screen. The same output has the same id, another one has another. */
function restartedProxy({ sessionId, prepare = () => {} } = {}) {
  const process = new ProxyProcess();
  if (sessionId) process.sessionId = sessionId;
  prepare(process);
  return process;
}
const otherOutput = (prepare) => restartedProxy({ sessionId: OTHER_SESSION, prepare });

/** A page whose reporter ends with its test: the interval is the module's, and the next test has another clock. */
async function loadPage(t, process) {
  const page = await ViewingPage.load(t, process);
  t.after(stopNetReporter);
  return page;
}

/** hls.js takes its media source off when it is destroyed, which empties the element: a player made anew holds nothing yet. */
function emptyWithPlayer(page) {
  const player = page.players.at(-1);
  const destroy = player.destroy.bind(player);
  player.destroy = () => {
    destroy();
    page.video.empty();
  };
}

/** The page with file 2 playing at 9 s, and what it did from then on. */
async function playing(t, { proxy = new ProxyProcess(), currentTime = LOST_AT } = {}) {
  const page = await loadPage(t, proxy);
  await page.play({ currentTime });
  await page.until(() => page.video.buffered.end(0) - page.video.currentTime > 50, "the buffer is full");
  emptyWithPlayer(page);
  const known = { shown: page.shown.length, starts: page.starts.length, players: page.players.length, lines: page.lines.length };
  const since = {
    overlays: () => page.shown.slice(known.shown).filter(({ kind }) => kind === "overlay").length,
    failures: () => page.shown.slice(known.shown).filter(({ kind }) => kind === "failure" || kind === "error screen"),
    starts: () => page.starts.slice(known.starts),
    rebuilds: () => page.players.length - known.players,
    lines: (pattern) => page.lines.slice(known.lines).filter((line) => pattern.test(line))
  };
  return { page, proxy, since };
}

/** The connection is lost and attempt 1 reaches `next` 5 s later, while the film plays on from its buffer. */
async function reachedAtFirstAttempt(page, next) {
  const lostAt = page.video.currentTime;
  await page.lose();
  await page.pass(5_000);
  page.network.arrive(next);
  await settled();
  return lostAt;
}

/** The connection is lost, both attempts at the same proxy time out, and the third reaches `next`. */
async function reachedAtThirdAttempt(page, next) {
  const lostAt = page.video.currentTime;
  await page.lose();
  await page.until(() => page.linesOf(/reconnect attempt 3\/3/).length === 1, "attempts 1 and 2 time out");
  await page.pass(1_000);
  page.network.waiting.length = 0;
  page.network.arrive(next);
  return lostAt;
}

const isRecreated = (page) => page.linesOf(/recreated under the kept player/).length === 1;
const plays = (page) => page.state === "ADVANCING" && page.video.readyState >= 2;
const releases = (process) => process.asked(/\/release$/)
  .map(({ path, body }) => ({ sessionId: path.split("/")[3], reason: JSON.parse(body).reason }));

/** The player was rebuilt once from where the viewer was, and `next` gives it the film from there. */
async function assertRebuilt({ page, since }, next, from) {
  await page.until(() => since.rebuilds() === 1 && plays(page), "the rebuilt player plays", 60_000);
  assert.equal(since.overlays(), 1, "the overlay covers the rebuild");
  assert.deepEqual(since.failures(), []);
  const [start] = since.starts().slice(-1);
  assert.ok(start >= from && start <= page.video.currentTime, `the player starts at ${start} s, the viewer was at ${from} s`);
  assert.equal(next.segments[0], Math.floor(start / SEGMENT_SECONDS));
}

// --- the session is made again under the kept player --------------------------------------------------------------------

for (const { attempt, reach } of [
  { attempt: "the first attempt", reach: reachedAtFirstAttempt }, { attempt: "the rebuild step", reach: reachedAtThirdAttempt }
]) {
  test(`a session made again with the player's id at ${attempt} leaves the player, its picture and its loader alone`, async (t) => {
    const { page, since } = await playing(t);
    const next = restartedProxy();
    await reach(page, next);
    await page.until(() => isRecreated(page), "the session is made again");
    await page.pass(3_000);
    assert.equal(since.rebuilds(), 0, "the player is kept");
    assert.equal(page.players.at(-1).isDestroyed, undefined);
    assert.equal(since.overlays(), 0);
    assert.deepEqual(since.failures(), []);
    assert.deepEqual(releases(next), []);
    assert.equal(next.sessionStarts.length, 1);
    assert.equal(since.starts().length, 1, "the loading starts once");
    assert.ok(next.segments.length > 0, "the kept player's loader asks over the new connection");
    assert.equal(page.state, "ADVANCING");
  });
}

test("a session made again states its soundtrack before the player asks for media", async (t) => {
  const { page } = await playing(t);
  await page.selectAudioTrack(1);
  await page.until(() => page.proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
  await page.pass(3_000);
  const next = restartedProxy();
  await reachedAtFirstAttempt(page, next);
  await page.until(() => isRecreated(page) && next.media.length > 0, "the session is made again");
  const paths = next.requests.map(({ path }) => path);
  const stated = paths.indexOf(`/transcode/${next.sessionId}/a/1/warm`);
  assert.ok(stated > paths.indexOf("/api/transcode-sessions"), `the soundtrack is stated after the start: ${paths.join(" ")}`);
  assert.ok(stated < paths.findIndex((path) => /segment-/.test(path)), "and before the first segment");
});

test("a session made again is asked for after the answer to the seek, without a place or a number of the viewing", async (t) => {
  const { page } = await playing(t);
  const next = restartedProxy({ prepare: (process) => { process.viewing.answers = false; } });
  await reachedAtFirstAttempt(page, next);
  await page.pass(3_000);
  assert.equal(next.sessionStarts.length, 0, "a session started before the answer");
  next.viewing.answer();
  await page.until(() => isRecreated(page), "the session is made again");
  assert.equal(next.sessionStarts.length, 1);
  const start = JSON.parse(next.sessionStarts[0].body);
  assert.deepEqual(["startPositionSeconds", "generation"].filter((name) => name in start), []);
});

/** What the process knows of the viewer's place when a session is asked for, against where the viewer is. */
function assertReportIsLive(page, process, lostAt) {
  const { report, seek } = process.viewing.facts;
  assert.ok(report, "the process has no report when the session is asked for");
  assert.equal(report.seekId, seek.id);
  const behind = page.video.currentTime - report.positionSeconds;
  assert.ok(behind >= 0 && behind <= REPORT_INTERVAL_SECONDS, `the report is ${behind} s behind the viewer`);
  assert.ok(report.positionSeconds > lostAt + 3, "the report is the place at the loss");
}

test("a session made again is asked for with the kept player's present place in the report", async (t) => {
  const { page } = await playing(t);
  const next = restartedProxy({ prepare: (process) => { process.hold(START); } });
  const lostAt = await reachedAtFirstAttempt(page, next);
  await page.until(() => next.sessionStarts.length === 1, "the session is asked for");
  assertReportIsLive(page, next, lostAt);
});

// --- the session cannot be made again under the player ------------------------------------------------------------------

test("a session made again with another id is released, and the player is rebuilt where the viewer is", async (t) => {
  const scene = await playing(t);
  const { page, since } = scene;
  const next = otherOutput();
  const lostAt = await reachedAtFirstAttempt(page, next);
  await assertRebuilt(scene, next, lostAt + 4);
  const [differs, ...more] = since.lines(/differs from the player's/);
  assert.deepEqual(more, []);
  assert.match(differs, new RegExp(`"${OTHER_SESSION}" differs from the player's "e79bbd3ac3a5bcba"; rebuilding from \\d+\\.\\ds`));
  const paths = next.requests.map(({ path }) => path);
  const released = paths.indexOf(`/api/transcode-sessions/${OTHER_SESSION}/release`);
  assert.ok(released > 0 && released < paths.lastIndexOf("/api/transcode-sessions"), `released before the rebuild: ${paths.join(" ")}`);
  assert.equal(next.sessionStarts.length, 2);
});

test("a proxy that refuses to make the session again gets a rebuild where the viewer is", async (t) => {
  const scene = await playing(t);
  const next = restartedProxy({ prepare: (process) => { refuseStart(process, 1); } });
  const lostAt = await reachedAtFirstAttempt(scene.page, next);
  await assertRebuilt(scene, next, lostAt + 4);
  assert.equal(next.sessionStarts.length, 2);
});

/** Refuses one session start, the first or a later one, and answers the others as a proxy with the film does. */
function refuseStart(process, number) {
  process.answerWith(START, (request) => (process.sessionStarts.length === number
    ? { status: 503, body: JSON.stringify({ error: "the encoder could not start" }) }
    : sessionAnswer(process, request)));
}
function refuseFirstSoundtrack(process) {
  process.answerWith(SOUNDTRACK, () => (process.asked(SOUNDTRACK).length === 1
    ? { status: 500, body: JSON.stringify({ error: "the soundtrack is not known" }) } : { status: 204, body: "" }));
}
/** The answer to a session start, its addresses free of what the id holds. */
function sessionAnswer(process, { body }) {
  const escapedId = encodeURIComponent(process.sessionId);
  process.sessions.add(escapedId);
  const root = `/transcode/${escapedId}`;
  return { status: 200, body: JSON.stringify({ sessionId: process.sessionId, playlistPath: `${root}/v/720/index.m3u8`,
    masterPath: `${root}/master.m3u8`, variantHeight: 720, offeredHeights: [720], lookaheadSeconds: 30,
    fileIndex: JSON.parse(body).fileIndex, tracks: { video: true, audio: true } }) };
}

test("a session made again whose soundtrack cannot be restated gets a rebuild where the viewer is", async (t) => {
  const scene = await playing(t);
  const { page } = scene;
  await page.selectAudioTrack(1);
  await page.until(() => page.proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
  await page.pass(3_000);
  const next = restartedProxy({ prepare: refuseFirstSoundtrack });
  const lostAt = await reachedAtFirstAttempt(page, next);
  await page.until(() => page.linesOf(/soundtrack could not be restated; rebuilding/).length === 1, "the failure is logged");
  await assertRebuilt(scene, next, lostAt + 4);
});

for (const { what, held } of [{ what: "the session start", held: START }, { what: "the soundtrack", held: SOUNDTRACK }]) {
  test(`leaving while ${what} is unanswered ends the reconnect, and the late answer starts nothing`, async (t) => {
    const { page, since } = await playing(t);
    await page.selectAudioTrack(1);
    await page.until(() => page.proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
    await page.pass(3_000);
    const next = restartedProxy({ prepare: (process) => { process.hold(held); } });
    await reachedAtFirstAttempt(page, next);
    await page.until(() => next.held.length === 1, `${what} waits for the proxy`);
    const asked = { starts: since.starts().length, soundtracks: next.asked(SOUNDTRACK).length };
    await page.leave();
    next.release();
    await page.pass(3_000);
    assert.equal(since.lines(/reconnect abandoned/).length, 1);
    assert.equal(since.rebuilds(), 0);
    assert.equal(since.starts().length, asked.starts, "the loading does not start");
    assert.equal(next.asked(SOUNDTRACK).length, asked.soundtracks, "no soundtrack is stated");
    assert.deepEqual(next.segments, []);
    assert.deepEqual(since.failures(), []);
  });
}

// --- the rebuild step after a failed attempt ----------------------------------------------------------------------------

test("the rebuild step connects anew after an attempt that failed over an open connection", async (t) => {
  const { page, since } = await playing(t);
  await page.selectAudioTrack(1);
  await page.until(() => page.proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
  await page.pass(3_000);
  const next = restartedProxy({ prepare: (process) => {
    process.sessions.add(process.sessionId);
    refuseFirstSoundtrack(process);
  } });
  await page.lose(next);
  await page.until(() => since.lines(/reconnect attempt 1 failed: the soundtrack could not be restated/).length === 1, "attempt 1 fails");
  const [first] = page.network.open("media");
  assert.ok(first, "its connection is open");
  page.network.process = null;
  await page.until(() => since.lines(/reconnect attempt 3\/3/).length === 1, "attempt 2 times out");
  page.network.arrive(next);
  await page.until(() => isRecreated(page), "the session is made again", 40_000);
  assert.notEqual(next.sessionStarts[0].channel, first, "the rebuild step used the connection of the failed attempt");
  assert.equal(first.readyState, "closed");
  assert.equal(since.rebuilds(), 0);
  assert.deepEqual(since.failures(), []);
});

test("a rebuild that failed after it cleared the player is followed by a rebuild over a new connection", async (t) => {
  const { page, since } = await playing(t);
  const next = otherOutput((process) => { refuseStart(process, 2); });
  await reachedAtFirstAttempt(page, next);
  await page.until(() => plays(page) && next.sessionStarts.length === 3, "the second rebuild plays", 60_000);
  const channels = next.sessionStarts.map(({ channel }) => channel);
  assert.equal(channels[0], channels[1]);
  assert.notEqual(channels[2], channels[1], "the second rebuild has a connection of its own");
  assert.equal(since.lines(/reconnect attempt 2\/3 \(reselect, rebuild\)/).length, 1, "no player is counted as kept any more");
  assert.equal(since.overlays(), 1, "one overlay covers both rebuilds");
  assert.deepEqual(since.failures(), []);
});

// --- a rebuild starts at the live playhead ------------------------------------------------------------------------------

test("a rebuild after two failed attempts starts the player where the kept one had got to, and logs both places", async (t) => {
  const scene = await playing(t);
  const { page, since } = scene;
  const next = otherOutput();
  const lostAt = await reachedAtThirdAttempt(page, next);
  await assertRebuilt(scene, next, lostAt + 20);
  const [, resumes, captured] = /rebuild resumes at (\d+\.\d)s \(captured (\d+\.\d)s at the loss, element live\)/
    .exec(since.lines(/rebuild resumes at/).join("\n")) ?? assert.fail(since.lines(/rebuild/).join("\n"));
  assert.equal(Number(captured), Number(lostAt.toFixed(1)));
  assert.ok(Number(resumes) > lostAt + 20);
  const [, start, field, url] = /starting from (\d+)s \(field=(\d+) url=(\d+)\)/.exec(since.lines(/starting from/).join("\n"))
    ?? assert.fail(since.lines(/starting from/).join("\n"));
  assert.deepEqual([Number(start), Number(field)], [Math.round(resumes), Math.round(resumes)]);
  assert.ok(Math.abs(Number(url) - Number(resumes)) <= ADDRESS_INTERVAL_SECONDS + 0.5, `the address has ${url} s, the start is at ${resumes} s`);
});

test("a rebuild after the element lost its media starts at the place of the last report", async (t) => {
  const scene = await playing(t);
  const { page, since } = scene;
  const lostAt = page.video.currentTime;
  await page.lose();
  await page.pass(15_000);
  const left = page.video.currentTime;
  page.video.empty();
  await page.until(() => since.lines(/reconnect attempt 3\/3/).length === 1, "attempts 1 and 2 time out");
  page.network.arrive(otherOutput());
  await page.until(() => since.rebuilds() === 1 && plays(page), "the rebuilt player plays", 60_000);
  const start = since.starts().at(-1);
  assert.ok(start >= left - REPORT_INTERVAL_SECONDS && start <= left, `the player starts at ${start} s, the viewer was at ${left} s`);
  assert.match(since.lines(/rebuild resumes at/).join("\n"),
    new RegExp(`rebuild resumes at ${start.toFixed(1)}s \\(captured ${lostAt.toFixed(1)}s at the loss, element holds nothing\\)`));
});

test("the session of a rebuild is asked for with the live place in the report, and carries no place itself", async (t) => {
  const { page, since } = await playing(t);
  const next = otherOutput((process) => { process.hold(START); });
  const lostAt = await reachedAtFirstAttempt(page, next);
  await page.until(() => next.sessionStarts.length === 1, "the session is asked for under the kept player");
  next.release();
  next.hold(START);
  await page.until(() => next.sessionStarts.length === 2, "the rebuild asks for its session");
  const { report, seek } = next.viewing.facts;
  assert.ok(report, "the process has no report when the session is asked for");
  assert.equal(report.seekId, seek.id);
  const [resumes] = since.lines(/rebuild resumes at/).map((line) => Number(/at (\d+\.\d)s/.exec(line)[1]));
  assert.ok(Math.abs(report.positionSeconds - resumes) < 0.1 && resumes > lostAt + 4, `report ${report.positionSeconds} s, rebuild ${resumes} s`);
  assert.equal("startPositionSeconds" in JSON.parse(next.sessionStarts[1].body), false);
});

// --- the address --------------------------------------------------------------------------------------------------------

/** What a reload of the page would open. */
const address = () => Object.fromEntries(new URL(location.href).searchParams);

test("the address follows the kept player during a reconnect, and stays while the player is rebuilt", async (t) => {
  const { page, since } = await playing(t);
  assert.equal(address().currentTime, `${LOST_AT}`);
  await page.lose();
  await page.pass(5_000);
  assert.ok(Math.abs(Number(address().currentTime) - page.video.currentTime) <= ADDRESS_INTERVAL_SECONDS + 0.5,
    `the address has ${address().currentTime} s, the viewer is at ${page.video.currentTime} s`);
  const next = otherOutput((process) => { process.hold(START); });
  page.network.arrive(next);
  await page.until(() => next.sessionStarts.length === 1, "the session is asked for");
  next.release();
  next.hold(START);
  await page.until(() => since.overlays() === 1 && next.sessionStarts.length === 2, "the rebuild began");
  const atRebuild = address();
  await page.pass(3_000);
  assert.deepEqual(address(), atRebuild);
});

test("while a file opens and while its opening reconnects, the address keeps the start position, not the empty element's zero", async (t) => {
  const proxy = new ProxyProcess();
  proxy.hold(/^POST \/api\/playback-plan$/);
  const page = await loadPage(t, proxy);
  await page.open({ fileIndex: 3, currentTime: 754 });
  await page.pass(3_000);
  assert.equal(proxy.held.length, 1, "the opening waits for the proxy");
  assert.equal(page.video.currentTime, 0);
  assert.deepEqual([address().fileIndex, address().currentTime], ["3", "754"], "while the file opens");
  await page.lose();
  await page.pass(3_000);
  assert.equal(page.linesOf(/transport lost during loading/).length, 1);
  assert.deepEqual([address().fileIndex, address().currentTime], ["3", "754"], "while its opening reconnects");
});

// --- a session id is the proxy's answer, untrusted ----------------------------------------------------------------------

/** A process whose session id holds a line break, in addresses that are escaped as a proxy's are. */
function forging(process) {
  process.sessionId = FORGED;
  process.answerWith(START, (request) => sessionAnswer(process, request));
}
for (const { name, before = () => {}, after = () => {}, line } of [
  { name: "made again with the player's id", before: forging, after: forging, line: /recreated under the kept player/ },
  { name: "that differs from the player's", after: forging, line: /differs from the player's/ },
  { name: "of the player, unlike the new one,", before: forging, line: /differs from the player's/ },
  { name: "whose soundtrack cannot be restated", before: forging, after: (process) => {
    forging(process);
    refuseFirstSoundtrack(process);
  }, line: /soundtrack could not be restated/ }
]) {
  test(`a session id ${name} that holds a line break is logged on one line`, async (t) => {
    const proxy = new ProxyProcess();
    before(proxy);
    const { page, since } = await playing(t, { proxy });
    await page.selectAudioTrack(1);
    await page.until(() => proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
    await page.pass(3_000);
    await page.lose(restartedProxy({ prepare: after }));
    await page.until(() => since.lines(line).length === 1, `a line like ${line}`);
    const [logged] = since.lines(line);
    assert.doesNotMatch(logged, /[\r\n]/);
    assert.ok(logged.includes(String.raw`e79b\n[evt] forged`), logged);
  });
}
