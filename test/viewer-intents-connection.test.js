/**
 * @file A seek and the connections it waits on (torrent-tv/meta#574, stage 3): each row of the design's table of states with the
 * whole page, over fakes of the browser and of the proxy. Every wait ends, by the answer, by 60 s without it or by the end of
 * the reconnects, and a player that plays from its buffer is left alone meanwhile.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { WAITING_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const CONNECTION_LOST = "Connection to the video source was lost. Press Retry to continue from where you were.";
const RECONNECTING = "Reconnecting...";
const WAITING_FOR_ANSWER = "Waiting for the video source to answer...";
const TARGET = 900;

/** The page with the film playing at 100 s; from then on the proxy answers no seek by itself. */
async function playing(t, { currentTime = 100, ...options } = {}) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime, ...options });
  proxy.viewing.answers = false;
  return { page, proxy };
}

const silentProcess = () => new ProxyProcess({ answers: false });
/** A process that holds the output of the one before it, as a proxy does that was only unreachable. */
const sameOutput = (process) => {
  process.sessions.add(process.sessionId);
  return process;
};
const losses = (page) => page.linesOf(/^\[dc\] connection lost: /).map((line) => line.replace("[dc] connection lost: ", ""));
const rebuilds = (page) => page.linesOf(/rebuilding it beside the open media association/);
const attempts = (page) => page.linesOf(/reconnect attempt \d\/3/).map((line) => /attempt (\d\/3)/.exec(line)[1]);

/** Every `[seek] waits` line has one line of its end, and the last wait ended as said. */
function assertWaitsEnd(page, ended) {
  const open = new Map();
  for (const line of page.linesOf(/^\[seek\] waits? /)) {
    const [, word, id] = /^\[seek\] (waits|wait) id=(\S+)/.exec(line);
    open.set(id, (open.get(id) ?? 0) + (word === "waits" ? 1 : -1));
  }
  assert.ok(open.size > 0, "no wait was logged");
  assert.deepEqual([...open].filter(([, count]) => count !== 0), [], "a wait without its end, or an end without its wait");
  assert.match(page.linesOf(/^\[seek\] wait id=/).at(-1), new RegExp(`ended=${ended}\\b`));
}

/** The seek is answered by a process on the network, and the film goes on at its place, loaded once from there. */
async function assertGoesOn(page, { process = null, segments = 0 } = {}) {
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= TARGET && page.video.readyState >= 2,
    "the film goes on at the seek's place", 60_000);
  const { seek } = page.proxy.viewing;
  assert.equal(seek.positionSeconds, TARGET);
  assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${seek.id} ended=adopted`)).length, 1);
  const loaded = page.proxy.segments.slice(page.proxy === process ? segments : 0);
  assert.equal(loaded[0], TARGET / 4, "the first segment after the seek is the one at its place");
  assert.equal(loaded.filter((segment) => segment === TARGET / 4).length, 1, "the loading starts once");
  assertWaitsEnd(page, "adopted");
}
/** What a process was asked for until now, for `assertGoesOn`. */
const loadedBy = (process) => ({ process, segments: process.segments.length });

const rows = [
  { name: "the film playing", act: async (page, proxy) => {
    await page.seek(TARGET);
    await page.pass(2_000);
    proxy.viewing.answer();
  } },
  { name: "the session lost", act: async (page, proxy) => {
    await page.seek(TARGET);
    await page.pass(500);
    proxy.dropSessions();
    await page.pass(2_000);
    proxy.viewing.answer();
  } },
  { name: "the control connection lost", act: async (page, proxy) => {
    await page.seek(TARGET);
    await page.pass(500);
    page.network.loseControl();
    await page.pass(2_000);
    proxy.viewing.answer();
  } },
  { name: "the media connection lost", act: async (page, proxy) => {
    await page.seek(TARGET);
    await page.pass(500);
    page.network.open("media").at(-1).close();
    await page.pass(2_000);
    proxy.viewing.answer();
  } },
  { name: "both connections lost", act: async (page, proxy) => {
    await page.seek(TARGET);
    await page.lose(proxy);
    await page.pass(2_000);
    proxy.viewing.answer();
  } },
  { name: "the proxy restarted during it", act: async (page) => {
    await page.seek(TARGET);
    await page.lose();
    await page.pass(3_000);
    page.network.arrive(new ProxyProcess());
  } },
  { name: "no connection when it is made", act: async (page) => {
    await page.lose();
    await page.seek(TARGET);
    await page.pass(3_000);
    page.network.arrive(new ProxyProcess());
  } }
];

for (const { name, act } of rows) {
  test(`a seek with ${name} ends adopted, and the loading starts once at its place`, async (t) => {
    const { page, proxy } = await playing(t);
    const before = loadedBy(proxy);
    await act(page, proxy);
    await assertGoesOn(page, before);
  });
}

test("a seek with the file just opened ends adopted, and the film starts at its place", async (t) => {
  const proxy = silentProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 100 });
  await page.until(() => proxy.viewing.seeks.length > 0, "the opening's seek reaches the proxy");
  await page.seek(TARGET);
  await page.pass(1_000);
  assert.equal(proxy.sessionStarts.length, 0);
  proxy.viewing.answer();
  await assertGoesOn(page);
  assert.equal(proxy.sessionStarts.length, 1);
});

test("a seek while the session is being made waits for its own answer, and the film starts at its place", async (t) => {
  const proxy = silentProcess();
  proxy.hold(/^POST \/api\/transcode-sessions$/);
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 100 });
  await page.until(() => proxy.viewing.seeks.length > 0, "the opening's seek reaches the proxy");
  proxy.viewing.answer();
  await page.until(() => proxy.sessionStarts.length === 1, "the session is asked for");
  await page.seek(TARGET);
  proxy.release();
  await page.pass(2_000);
  assert.deepEqual(proxy.segments, [], "nothing is loaded before the answer to the later seek");
  proxy.viewing.answer();
  await assertGoesOn(page);
  assert.equal(proxy.sessionStarts.length, 1);
});

test("three seeks made while disconnected: the next process gets the last one alone", async (t) => {
  const { page } = await playing(t);
  await page.lose();
  await page.seek(300);
  await page.seek(600);
  await page.seek(TARGET);
  const next = new ProxyProcess();
  page.network.arrive(next);
  await page.until(() => next.viewing.first !== null, "the first synchronization", 40_000);
  assert.equal(next.viewing.first.seek?.positionSeconds, TARGET);
  await page.pass(3_000);
  assert.deepEqual(next.viewing.seeks.map(({ positionSeconds }) => positionSeconds), [TARGET]);
});

test("a seek to 0 s made while disconnected is a place like any other", async (t) => {
  const { page } = await playing(t);
  await page.lose();
  await page.seek(0);
  const next = sameOutput(new ProxyProcess());
  page.network.arrive(next);
  await page.until(() => next.segments.length > 0 && page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays from 0 s", 60_000);
  assert.equal(next.viewing.first.seek?.positionSeconds, 0);
  assert.equal(next.segments[0], 0);
});

test("a reconnect that keeps the player sends file and seek with the store, and by no request or seek of its own", async (t) => {
  const { page, proxy } = await playing(t);
  const { seek, viewing } = proxy.viewing;
  const next = sameOutput(new ProxyProcess());
  await page.lose(next);
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
  await page.pass(3_000);
  assert.deepEqual(next.viewing.seeks, [seek]);
  assert.equal(next.viewing.viewing, viewing, "the same store");
  assert.deepEqual(next.viewing.facts.file, { sourceKey: "torrent:abc", fileIndex: 2 });
  assert.deepEqual(next.asked(/^POST \/api\/(playback-plan|subtitles)$/), []);
  assert.equal(page.players.length, 1);
  assertWaitsEnd(page, "adopted");
});

/** What a reconnect waits for after the answer to the seek, on a proxy that has lost the session and on one that still has it. */
const reconnects = [
  { name: "that makes the session again", next: () => new ProxyProcess(), step: /^POST \/api\/transcode-sessions$/ },
  { name: "that finds the session", next: () => sameOutput(new ProxyProcess()), step: /^GET \/api\/transcode-sessions\/[^/]+\/progress$/ }
];
const moves = [
  { move: "forwards", target: TARGET },
  { move: "backwards", target: 20 },
  // Without media of the film hls.js takes `startLoad(-1)` for the place it kept, which a seek backwards leaves as it was.
  { move: "backwards, whose buffer the browser has dropped,", target: 20, isEvicted: true }
];
for (const { name, next, step } of reconnects) {
  for (const { move, target, isEvicted = false } of moves) {
    test(`a seek ${move} answered inside a reconnect ${name} loads once, after it and at the seek's place`, async (t) => {
      const { page } = await playing(t);
      await page.seek(target);
      const process = next();
      process.hold(step);
      const before = page.starts.length;
      await page.lose(process);
      if (isEvicted) page.video.evict();
      await page.until(() => process.asked(step).length > 0, "the reconnect has the answer and asks for the session");
      await page.pass(3_000);
      assert.ok(page.linesOf(/^\[seek\] wait id=.* ended=adopted/).length > 0, "no wait for the seek has ended with its answer");
      assert.deepEqual(process.media, [], "nothing is loaded before the session is there");
      process.release();
      await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film goes on", 60_000);
      assert.deepEqual(page.starts.slice(before), [target], "the loading is started once, for the seek");
      assert.equal(process.segments[0], target / 4, "the first segment is the one at the seek's place");
      assert.ok(page.video.currentTime >= target && page.video.currentTime < target + 60, `the film is at ${page.video.currentTime} s`);
      assert.equal(page.players.length, 1);
    });
  }
}

const PROGRESS = /^GET \/api\/transcode-sessions\/[^/]+\/progress$/;
const PLAYLIST = /^GET \/transcode\/.*\/index\.m3u8$/;
/** A process that makes the session at once and says that its media playlist is not there yet. */
const withoutPlaylist = (process) => {
  process.answerWith(PLAYLIST, () => ({ status: 202, body: "" }));
  return process;
};
for (const { player, prepare, players } of [
  { player: "under the kept player", prepare: () => {}, players: 1 },
  { player: "for a new player", prepare: (page) => { page.video.empty(); }, players: 2 }
]) {
  test(`the connection lost while the playlist of a session made ${player} is read fails that attempt, and the next one plays`, async (t) => {
    const { page } = await playing(t);
    const first = withoutPlaylist(new ProxyProcess());
    await page.lose(first);
    // The attempt has found the player with its picture and starts the session again under it.
    await page.until(() => first.sessionStarts.length > 0, "the session is started again");
    prepare(page);
    await page.until(() => first.asked(PLAYLIST).length >= 2, "the playlist is asked for again");
    const next = new ProxyProcess();
    await page.lose(next);
    await page.until(() => next.segments.length > 0, "the next attempt loads the film", 60_000);
    await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays");
    assert.deepEqual(attempts(page), ["1/3", "2/3"]);
    assert.deepEqual(page.errors, []);
    assert.equal(page.players.length, players);
    assert.ok(page.video.currentTime >= 100, `the film is at ${page.video.currentTime} s`);
  });
}

test("a seek made while the playlist is read leaves that read going on, and the film starts at the seek's place after its answer", async (t) => {
  const proxy = withoutPlaylist(new ProxyProcess());
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 100 });
  await page.until(() => proxy.asked(PLAYLIST).length > 0, "the playlist is asked for");
  proxy.viewing.answers = false;
  await page.seek(TARGET);
  const asked = proxy.asked(PLAYLIST).length;
  await page.until(() => proxy.asked(PLAYLIST).length >= asked + 2, "the playlist is asked for before the seek is answered");
  proxy.answerWith(PLAYLIST, () => ({ status: 200, body: "#EXTM3U\n#EXTINF:4,\nsegment-0.m4s\n" }));
  await page.pass(5_000);
  assert.deepEqual(proxy.segments, [], "nothing of the film is loaded before the answer");
  assert.equal(proxy.viewing.seek.positionSeconds, TARGET);
  proxy.viewing.answer();
  await assertGoesOn(page);
  assert.equal(proxy.sessionStarts.length, 1);
  assert.deepEqual(page.errors, []);
});

test("no proxy comes back: the wait ends connection-lost and the connection-lost screen offers Retry", async (t) => {
  const { page } = await playing(t);
  await page.seek(TARGET);
  await page.lose();
  await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
  assert.equal(page.errors.at(-1), CONNECTION_LOST);
  assert.deepEqual(attempts(page), ["1/3", "2/3", "3/3"]);
  assertWaitsEnd(page, "connection-lost");
});

test("a seek on the connection-lost screen changes nothing on it, and Retry waits for that seek", async (t) => {
  const { page } = await playing(t);
  await page.lose();
  await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
  const { length } = page.shown;
  await page.seek(TARGET);
  await page.pass(3_000);
  assert.equal(page.shown.length, length, "the screen stays");
  assert.match(page.linesOf(/^\[seek\] wait id=/).at(-1) ?? "no line", /ended=connection-lost ms=0$/, "the seek's wait ends at once");
  const next = new ProxyProcess();
  page.network.process = next;
  await page.retry();
  await page.until(() => page.state === "ADVANCING", "the film plays after Retry", 60_000);
  assert.deepEqual(next.viewing.seeks.map(({ positionSeconds }) => positionSeconds), [TARGET]);
  assert.equal(next.segments[0], TARGET / 4);
  assertWaitsEnd(page, "adopted");
});

test("Retry on the connection-lost screen goes on with the same store and seek", async (t) => {
  const { page, proxy } = await playing(t);
  const { seek, viewing } = proxy.viewing;
  await page.lose();
  await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
  const next = new ProxyProcess();
  page.network.process = next;
  await page.retry();
  await page.until(() => page.state === "ADVANCING", "the film plays after Retry", 60_000);
  await page.pass(2_000);
  assert.deepEqual(next.viewing.seeks, [seek], "the move of the player to its start is no seek of the viewer");
  assert.equal(next.viewing.viewing, viewing);
});

test("the connection of an attempt lost while it waits for the answer fails that attempt alone", async (t) => {
  const { page } = await playing(t);
  const first = sameOutput(silentProcess());
  await page.lose(first);
  await page.until(() => first.viewing.seeks.length === 1, "attempt 1 waits for the answer");
  await page.pass(1_000);
  await page.lose(sameOutput(new ProxyProcess()));
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "attempt 2 resumes");
  assert.deepEqual(attempts(page), ["1/3", "2/3"]);
  assert.deepEqual(page.linesOf(/reconnect abandoned/), []);
  assert.deepEqual(page.shown.filter(({ kind }) => kind !== "notice"), []);
  assert.equal(page.players.length, 1);
  assert.equal(page.state, "ADVANCING");
});

for (const { name, process, isReady } of [
  { name: "the answer to the seek", process: () => sameOutput(silentProcess()), isReady: (next) => next.viewing.seeks.length === 1 },
  { name: "the session it started", process: () => {
    const next = new ProxyProcess();
    next.hold(/^POST \/api\/transcode-sessions$/);
    return next;
  }, isReady: (next) => next.sessionStarts.length === 1 }
]) {
  test(`the control connection lost in an attempt that waits for ${name} fails the attempt, and the film plays on from its buffer`,
    async (t) => {
      const { page } = await playing(t);
      const first = process();
      await page.lose(first);
      await page.until(() => isReady(first), `attempt 1 waits for ${name}`);
      const { currentTime } = page.video;
      const known = { losses: losses(page).length, rebuilds: rebuilds(page).length };
      page.network.process = sameOutput(new ProxyProcess());
      page.network.loseControl();
      await page.pass(1_000);
      assert.deepEqual(losses(page).slice(known.losses), ["control association ended inside a reconnect"]);
      assert.equal(rebuilds(page).length, known.rebuilds);
      await page.until(() => page.linesOf(/seamless resume/).length === 1, "attempt 2 resumes");
      assert.deepEqual(attempts(page), ["1/3", "2/3"]);
      assert.equal(page.players.length, 1);
      assert.ok(page.video.currentTime > currentTime);
      assert.deepEqual(page.shown.filter(({ kind }) => kind !== "notice"), []);
    });
}

test("a proxy that answers everything but the seek: 60 s on each connection, three attempts, then the connection-lost screen",
  async (t) => {
    const { page, proxy } = await playing(t);
    await page.seek(TARGET);
    await page.pass(59_000);
    assert.deepEqual(losses(page), []);
    await page.pass(2_000);
    assert.deepEqual(losses(page), ["the seek was not answered"]);
    assert.deepEqual(attempts(page), ["1/3"], "the reconnects begin at once");
    assert.equal(rebuilds(page).length, 0, "no control connection is built again before them");
    await page.until(() => page.isRetryOffered, "the reconnects give up", 304_000);
    assert.equal(page.errors.at(-1), CONNECTION_LOST);
    assert.deepEqual(attempts(page), ["1/3", "2/3", "3/3"]);
    assert.equal(losses(page).filter((reason) => reason === "the seek was not answered").length, 4);
    assert.equal(page.linesOf(new RegExp(`^\\[seek\\] unanswered id=${proxy.viewing.seek.id} ms=\\d+$`)).length, 4);
    assertWaitsEnd(page, "connection-lost");
  });

test("a control connection from which nothing arrives any more is given up 60 s after the seek, and the next one answers",
  async (t) => {
    const { page } = await playing(t);
    const before = loadedBy(page.proxy);
    await page.seek(TARGET);
    page.network.open("control").at(-1).isSilent = true;
    page.network.process = sameOutput(new ProxyProcess());
    await page.pass(59_000);
    assert.deepEqual(losses(page), []);
    await page.pass(2_500);
    assert.equal(losses(page).length, 1, "the connection is lost 60 s after the seek");
    await assertGoesOn(page, before);
  });

test("an answer on a control connection built again ends the wait at once, and the connection stays", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(TARGET);
  page.network.loseControl();
  await page.until(() => page.network.open("control").length === 1, "the control connection is built again");
  await page.pass(1_000);
  assert.deepEqual(page.linesOf(/^\[seek\] wait id=.* ended=/).slice(1), [], "the seek still waits");
  proxy.viewing.answer();
  await page.pass(1_000);
  assertWaitsEnd(page, "adopted");
  assert.deepEqual(losses(page), []);
});

test("a control connection built again leaves an answered seek answered", async (t) => {
  const { page } = await playing(t);
  const before = page.linesOf(/^\[seek\] /);
  page.network.loseControl();
  await page.until(() => page.network.open("control").length === 1, "the control connection is built again");
  await page.pass(2_000);
  assert.deepEqual(page.linesOf(/^\[seek\] /), before);
});

test("a control connection rebuilt during the wait that falls silent ends the connection 60 s after the seek", async (t) => {
  const { page } = await playing(t);
  await page.seek(TARGET);
  await page.pass(10_000);
  page.network.loseControl();
  await page.until(() => page.network.open("control").length === 1, "the control connection is built again");
  await page.pass(750);
  page.network.open("control").at(-1).isSilent = true;
  await page.pass(47_000);
  assert.deepEqual(losses(page), []);
  await page.pass(3_000);
  assert.deepEqual(losses(page), ["the seek was not answered"]);
  assert.equal(rebuilds(page).length, 1);
});

test("a control connection that cannot be built again while a seek waits loses the connection after one attempt", async (t) => {
  const { page } = await playing(t);
  await page.seek(TARGET);
  await page.pass(500);
  page.network.controlAttempts.length = 0;
  page.network.opensControl = false;
  page.network.loseControl();
  await page.pass(250);
  assert.equal(page.network.controlAttempts.length >= 1, true);
  assert.deepEqual(losses(page), ["control association ended while a seek waits"]);
  assert.deepEqual(attempts(page), ["1/3"]);
  page.network.opensControl = true;
  await page.pass(5_000);
  assert.deepEqual(losses(page).filter((reason) => reason === "control association ended while a seek waits").length, 1);
});

test("with no seek waiting a control connection is built again at once and then every 2 s until one opens", async (t) => {
  const { page, proxy } = await playing(t);
  page.network.controlAttempts.length = 0;
  page.network.opensControl = false;
  const asked = proxy.media.length;
  const from = Date.now();
  page.network.loseControl();
  await page.pass(9_000);
  const askedAt = page.network.controlAttempts.map((at) => at - from);
  for (const due of [0, 2_000, 4_000, 6_000, 8_000]) {
    assert.ok(askedAt.some((at) => at >= due && at <= due + 500), `an attempt ${due} ms after the loss; there were ${askedAt}`);
  }
  page.network.opensControl = true;
  await page.pass(1_500);
  assert.equal(page.network.open("control").length, 1, "the next one opens");
  await page.pass(10_000);
  assert.equal(page.network.open("control").length, 1, "and stays");
  assert.deepEqual(losses(page), []);
  assert.ok(proxy.media.length > asked, "the film was loaded all the time");
});

test("requests made while an attempt at the control connection is under way start no second one", async (t) => {
  const { page, proxy } = await playing(t);
  page.network.controlAttempts.length = 0;
  page.network.process = null;
  page.network.loseControl();
  // The page asks for the progress of the output every 1.5 s, over the control connection.
  await page.pass(8_000);
  assert.equal(page.network.controlAttempts.length, 1, "the attempt whose offer has no answer yet is the only one");
  page.network.arrive(proxy);
  await page.pass(2_000);
  assert.equal(page.network.open("control").length, 1);
  assert.equal(page.network.controlAttempts.length, 1);
  assert.deepEqual(losses(page), []);
});

test("what the viewer did while the control connection was away reaches the proxy with the next one", async (t) => {
  const { page, proxy } = await playing(t);
  assert.equal(proxy.viewing.facts.paused, false, "the store has the pause as a fact");
  page.network.opensControl = false;
  page.network.loseControl();
  await page.pass(1_000);
  await page.pauseByViewer();
  await page.pass(1_000);
  page.network.opensControl = true;
  await page.pass(3_000);
  assert.equal(proxy.viewing.facts.paused, true);
});

test("a seek between two attempts at the control connection starts the next one at once, and its failure is a loss", async (t) => {
  const { page } = await playing(t);
  page.network.controlAttempts.length = 0;
  page.network.opensControl = false;
  page.network.loseControl();
  await page.pass(500);
  assert.equal(page.network.controlAttempts.length, 1);
  assert.deepEqual(losses(page), []);
  await page.seek(TARGET);
  await page.pass(250);
  assert.ok(page.network.controlAttempts.length >= 2, "the next attempt starts with the seek");
  assert.deepEqual(losses(page), ["control association ended while a seek waits"]);
});

/** Each control association of this process that opens from now on ends `ms` later. */
function endsControlAfter(process, ms) {
  const opened = process.channelOpened.bind(process);
  process.channelOpened = (channel) => {
    opened(channel);
    if (channel.label === "proxy-control") setTimeout(() => { channel.close(); }, ms);
  };
}

/** When the attempts at a control connection started, counted from the loss this makes. */
function losesControl(page) {
  const { network } = page;
  network.controlAttempts.length = 0;
  const from = Date.now();
  network.loseControl();
  return () => network.controlAttempts.map((at) => at - from);
}

for (const [life, ms] of [["closes at once", 50], ["works for 10 s", 10_000]]) {
  test(`a control connection rebuilt while a seek waits that ${life} loses the connection at its end`, async (t) => {
    const { page, proxy } = await playing(t);
    const before = loadedBy(proxy);
    await page.seek(TARGET);
    await page.pass(500);
    endsControlAfter(proxy, ms);
    const startedAt = losesControl(page);
    await page.pass(ms - 1);
    assert.deepEqual(startedAt(), [0]);
    assert.deepEqual(losses(page), []);
    page.network.process = sameOutput(new ProxyProcess());
    await page.pass(1);
    assert.deepEqual(losses(page), ["control association ended while a seek waits"]);
    assert.equal(rebuilds(page).length, 1, "no other one is built beside the media connection");
    await assertGoesOn(page, before);
    assert.deepEqual(attempts(page), ["1/3"]);
  });
}

test("a seek after the one whose control connection was rebuilt has a rebuild of its own", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(500);
  await page.pass(500);
  page.network.loseControl();
  await page.pass(5_000);
  await page.seek(TARGET);
  await page.pass(500);
  page.network.loseControl();
  await page.pass(1_000);
  assert.deepEqual(losses(page), []);
  assert.equal(page.network.open("control").length, 1);
  proxy.viewing.answer();
  await page.pass(1_000);
  assertWaitsEnd(page, "adopted");
});

for (const [life, ms] of [["closes at once", 50], ["closes after 1 s", 1_000]]) {
  test(`with no seek waiting a rebuilt control connection that ${life} is built again 2 s after its attempt`, async (t) => {
    const { page, proxy } = await playing(t);
    endsControlAfter(proxy, ms);
    const asked = proxy.media.length;
    const startedAt = losesControl(page);
    await page.pass(10_000);
    assert.deepEqual(startedAt(), [0, 2_000, 4_000, 6_000, 8_000, 10_000]);
    assert.deepEqual(losses(page), []);
    assert.ok(proxy.media.length > asked, "the film was loaded all the time");
    assert.equal(page.state, "ADVANCING");
  });
}

test("with no seek waiting a rebuilt control connection that worked for longer than 2 s is built again at once", async (t) => {
  const { page, proxy } = await playing(t);
  endsControlAfter(proxy, 3_000);
  const startedAt = losesControl(page);
  await page.pass(10_000);
  assert.deepEqual(startedAt(), [0, 3_000, 6_000, 9_000]);
  assert.deepEqual(losses(page), []);
});

test("a seek after a rebuilt control connection closed at once starts the next one, whose end is a loss", async (t) => {
  const { page, proxy } = await playing(t);
  endsControlAfter(proxy, 50);
  const startedAt = losesControl(page);
  await page.pass(500);
  assert.deepEqual(startedAt(), [0]);
  await page.seek(TARGET);
  await page.pass(49);
  assert.deepEqual(startedAt(), [0, 500]);
  assert.deepEqual(losses(page), []);
  await page.pass(1);
  assert.deepEqual(losses(page), ["control association ended while a seek waits"]);
});

test("a page that slept for 5 minutes keeps the connection and takes the answer it was sent", async (t) => {
  const { page, proxy } = await playing(t);
  const before = loadedBy(page.proxy);
  await page.seek(TARGET);
  await page.pass(250);
  page.network.isAsleep = true;
  proxy.viewing.answer();
  await page.pass(300_000);
  assert.deepEqual(losses(page), []);
  page.network.wake();
  await assertGoesOn(page, before);
  assert.deepEqual(losses(page), []);
});

test("a refused store of the proxy loses the whole connection once, and the reconnects run", async (t) => {
  const { page, proxy } = await playing(t);
  const before = loadedBy(page.proxy);
  await page.seek(TARGET);
  await page.pass(500);
  page.network.process = sameOutput(new ProxyProcess());
  proxy.viewing.spoils = true;
  proxy.viewing.answer();
  await page.pass(1_000);
  assert.deepEqual(losses(page), ["the proxy's store was refused"]);
  assert.equal(rebuilds(page).length, 0);
  await assertGoesOn(page, before);
});

test("the connection lost while an attempt asks for the progress keeps the player, and the next attempt goes on", async (t) => {
  const { page } = await playing(t);
  const first = new ProxyProcess();
  first.hold(PROGRESS);
  await page.lose(first);
  await page.until(() => first.held.length > 0, "attempt 1 asks for the progress");
  await page.lose(sameOutput(new ProxyProcess()));
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "attempt 2 resumes");
  assert.deepEqual(attempts(page), ["1/3", "2/3"]);
  assert.equal(page.players.length, 1);
  assert.deepEqual(page.shown.filter(({ kind }) => kind !== "notice"), []);
});

test("the connection lost while an attempt starts the session again keeps the player, and the next attempt goes on", async (t) => {
  const { page } = await playing(t);
  const first = new ProxyProcess();
  first.hold(/^POST \/api\/transcode-sessions$/);
  await page.lose(first);
  await page.until(() => first.held.length > 0, "attempt 1 starts the session again");
  await page.lose(sameOutput(new ProxyProcess()));
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "attempt 2 resumes");
  assert.deepEqual(attempts(page), ["1/3", "2/3"]);
  assert.equal(page.players.length, 1);
});

test("a seek refused while an attempt starts the session ends the reconnect with Retry, and nothing is rebuilt", async (t) => {
  const { page } = await playing(t);
  const next = new ProxyProcess();
  next.hold(/^POST \/api\/sources$/);
  await page.lose(next);
  await page.until(() => next.held.length > 0, "the attempt registers the source");
  next.viewing.answers = false;
  await page.seek(TARGET);
  await page.pass(500);
  next.release();
  await page.pass(500);
  next.viewing.answer({ adopted: false });
  await page.until(() => page.isRetryOffered, "Retry is offered");
  await page.pass(5_000);
  assert.deepEqual(next.sessionStarts, []);
  assert.deepEqual(attempts(page), ["1/3"]);
  assert.deepEqual(page.linesOf(/could not be started again under the kept player|rebuild resumes/), []);
});

test("an attempt that chooses a proxy again asks it for nothing of the film before the answer", async (t) => {
  const { page } = await playing(t);
  await page.lose();
  await page.until(() => attempts(page).at(-1) === "3/3", "attempt 3", 40_000);
  const next = silentProcess();
  page.network.arrive(next);
  await page.until(() => next.viewing.seeks.length === 1, "the seek reaches the proxy");
  await page.pass(3_000);
  assert.deepEqual(next.asked(/sources|transcode|playback-plan/), []);
  assert.equal(page.players.length, 1);
  next.viewing.answer();
  await page.until(() => next.segments.length > 0, "the film is loaded after the answer");
});

test("a seek answered after a reconnect that kept the player shows no picture before the forecast allows it", async (t) => {
  const { page } = await playing(t);
  await page.seek(TARGET);
  const next = sameOutput(new ProxyProcess());
  next.progress = { playbackReadiness: { ...next.progress.playbackReadiness, ready: false, reason: "forecast-unavailable", delaySeconds: 30 } };
  await page.lose(next);
  await page.until(() => page.video.readyState >= 2 && page.video.currentTime >= TARGET, "the picture of the place is there");
  await page.pass(3_000);
  assert.notEqual(page.state, "ADVANCING");
  next.progress = new ProxyProcess().progress;
  await page.until(() => page.state === "ADVANCING", "the film plays once the forecast allows it", 60_000);
});

test("another file opened during a reconnect plays, and a seek in it loads", async (t) => {
  const { page } = await playing(t);
  await page.lose();
  await page.pass(1_000);
  const next = new ProxyProcess();
  page.network.process = next;
  await page.selectFile(3);
  await page.until(() => next.segments.length > 0 && page.state === "ADVANCING", "the other file plays", 60_000);
  assert.equal(next.viewing.facts.file.fileIndex, 3);
  await page.seek(TARGET);
  await page.until(() => next.segments.includes(TARGET / 4), "the loading goes on at the seek's place");
});

test("a seek during a reconnect ends the wait before it, and starts no other reconnect", async (t) => {
  const { page } = await playing(t);
  await page.seek(500);
  const before = loadedBy(page.proxy);
  await page.lose();
  await page.pass(1_000);
  await page.seek(TARGET);
  const superseded = page.linesOf(/^\[seek\] wait id=\S+ ended=superseded/);
  assert.equal(superseded.length, 1, "the wait of the seek before it ends superseded");
  assert.match(page.linesOf(/^\[seek\] waits/).at(-1), /position=900 for=connection$/);
  const next = sameOutput(new ProxyProcess());
  page.network.arrive(next);
  await assertGoesOn(page, before);
  assert.deepEqual(attempts(page), ["1/3"]);
  assert.deepEqual(next.viewing.seeks.map(({ positionSeconds }) => positionSeconds), [TARGET]);
});

test("a kept player shows nothing while its buffer plays, then what the page waits for", async (t) => {
  const { page } = await playing(t);
  page.isBufferFull = true;
  await page.until(() => page.video.buffered.end(0) - page.video.currentTime < 4, "the buffer runs low", 90_000);
  await page.lose();
  const { length } = page.shown;
  await page.pass(2_000);
  assert.deepEqual(page.shown.slice(length), [], "nothing is shown while the buffer plays");
  await page.until(() => page.notice === RECONNECTING, "the notice names the reconnect", 6_000);
  page.network.arrive(sameOutput(silentProcess()));
  await page.until(() => page.notice === WAITING_FOR_ANSWER, "the notice names the answer", 4_000);
  page.isBufferFull = false;
  page.proxy.viewing.answer();
  await page.until(() => page.notice === null && page.state === "ADVANCING", "the film plays on");
});

test("the notice of a seek says that the page waits for the answer, and no progress is asked for meanwhile", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(TARGET);
  const asked = proxy.progressReads.length;
  await page.until(() => page.notice === WAITING_FOR_ANSWER, "the notice names the answer", 5_000);
  await page.pass(5_000);
  assert.equal(page.notice, WAITING_FOR_ANSWER);
  assert.equal(proxy.progressReads.length, asked);
});

test("the overlay names what a seek waits for as its step", async (t) => {
  const { page } = await playing(t);
  const steps = [];
  document.addEventListener(WAITING_EVENTS.STEP, ({ detail }) => { steps.push(detail.value); });
  await page.seek(TARGET);
  await page.until(() => page.notice === WAITING_FOR_ANSWER, "the notice names the answer", 5_000);
  assert.equal(steps.at(-1), WAITING_FOR_ANSWER);
});

test("a seek made while a reconnect makes the player anew is answered and loaded at its place", async (t) => {
  const { page } = await playing(t);
  const next = new ProxyProcess();
  // Another output than the one on screen, which the player cannot go on with.
  next.sessionId = "0f7e6d5c4b3a2918";
  next.progress = { playbackReadiness: { ...next.progress.playbackReadiness, ready: false, reason: "forecast-unavailable", delaySeconds: 30 } };
  await page.lose(next);
  await page.until(() => page.players.length === 2 && next.segments.length > 0, "the new player loads", 60_000);
  assert.notEqual(page.state, "ADVANCING", "the reconnect is still under way");
  const asked = next.segments.length;
  await page.seek(TARGET);
  await page.pass(2_000);
  assert.equal(next.viewing.seek.positionSeconds, TARGET);
  assert.equal(next.segments.slice(asked)[0], TARGET / 4);
});

test("reconnects that each bring a seek without an answer end in the connection-lost screen, however long each one held",
  async (t) => {
    const { page } = await playing(t);
    for (let cycle = 1; cycle <= 4 && !page.isRetryOffered; cycle += 1) {
      const next = sameOutput(new ProxyProcess());
      page.network.process = next;
      await page.seek(500 * cycle);
      page.proxy.viewing.answers = true;
      if (cycle === 1) page.network.lose();
      await page.until(() => page.linesOf(/seamless resume|giving up after 3 cycles/).length >= cycle, `cycle ${cycle}`, 100_000);
      next.viewing.answers = false;
    }
    assert.equal(page.linesOf(/giving up after 3 cycles/).length, 1);
    assert.equal(page.errors.at(-1), CONNECTION_LOST);
  });

test("a second connection is asked for progress only once it has the answer, and then takes over", async (t) => {
  const { page, proxy } = await playing(t);
  const other = sameOutput(silentProcess());
  page.network.process = other;
  for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
    if (channel.label !== "proxy-control") channel.isSilent = true;
  }
  await page.until(() => other.viewing.seeks.length === 1, "the second connection has the viewer's store", 20_000);
  await page.pass(3_000);
  assert.equal(other.progressReads.length, 0);
  assert.equal(page.network.open("media").length, 2, "the first connection stays");
  other.viewing.answer();
  await page.until(() => page.linesOf(/moved to a second connection/).length === 1, "the page moves to it");
  assert.ok(other.progressReads.length > 0);
  assert.deepEqual(other.viewing.seeks, [proxy.viewing.seek]);
  assert.deepEqual(other.oldForms, []);
  assert.deepEqual(losses(page), []);
  const { media } = other;
  await page.pass(30_000);
  assert.ok(other.media.length > media.length, "the film is loaded over it");
  assertWaitsEnd(page, "adopted");
});

test("a second connection whose control connection ends is closed and the next one raised, and the first stays", async (t) => {
  const { page } = await playing(t);
  const other = sameOutput(silentProcess());
  page.network.process = other;
  for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
    if (channel.label !== "proxy-control") channel.isSilent = true;
  }
  await page.until(() => other.viewing.seeks.length === 1, "the second connection has the viewer's store", 20_000);
  page.network.loseControl();
  await page.pass(500);
  assert.deepEqual(losses(page), ["control association ended inside a reconnect"]);
  assert.equal(page.network.open("media").length, 1, "the first connection stays");
  await page.until(() => page.network.open("media").length === 2, "the next one is raised", 5_000);
  other.viewing.answer();
  await page.until(() => page.linesOf(/moved to a second connection/).length === 1, "the page moves to it");
});

const closings = [
  { name: "the way back to the choice of a source", close: (page) => page.leave() },
  { name: "the end of the page", close: (page) => page.end() },
  { name: "another file", close: (page) => page.selectFile(3) }
];
for (const { name, close } of closings) {
  test(`${name} closes the store, and the wait under way ends superseded`, async (t) => {
    const { page, proxy } = await playing(t);
    await page.seek(TARGET);
    const { seek: { id }, viewing } = proxy.viewing;
    await close(page);
    await page.pass(1_000);
    assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${id} ended=superseded ms=\\d+$`)).length, 1);
    if (name === "another file") {
      await page.until(() => proxy.viewing.viewing !== viewing, "the other file has a store of its own");
      assert.equal(proxy.viewing.facts.file.fileIndex, 3);
    }
  });
}

test("another source closes the store of the one before it, and has a store and a seek of its own", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(TARGET);
  const { seek: { id }, viewing } = proxy.viewing;
  proxy.viewing.answers = true;
  await page.open({ fileIndex: 3, currentTime: 200 });
  await page.until(() => proxy.viewing.viewing !== viewing, "the other source has a store of its own");
  assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${id} ended=superseded ms=\\d+$`)).length, 1);
  assert.equal(proxy.viewing.seek.positionSeconds, 200);
});

test("an error screen leaves the store and its seek for Retry", async (t) => {
  const { page, proxy } = await playing(t);
  const { seek, viewing } = proxy.viewing;
  await page.failPlayer();
  await page.until(() => page.isRetryOffered, "the error screen");
  proxy.viewing.answers = true;
  await page.retry();
  await page.until(() => page.state === "ADVANCING", "the film plays after Retry", 60_000);
  assert.equal(proxy.viewing.viewing, viewing);
  await page.pass(2_000);
  assert.equal(proxy.viewing.seek.id, seek.id, "Retry writes no new seek");
});
