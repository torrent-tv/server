/**
 * @file The ways back to loading after a loss (torrent-tv/meta#574, AC 3.6): a reconnect that finds its session, a session made
 * again under the kept player, and a second connection beside a silent one. The proxies here never answer for the segment at the
 * playhead, nor a request to prepare a soundtrack, as in the field on 2026-12-29. The whole page runs, over fakes of the browser
 * and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { bufferedAheadSeconds } from "../public/domain/buffer-metrics.js";
import { stopNetReporter } from "../public/domain/net-report.js";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const PROGRESS = /^GET \/api\/transcode-sessions\/[^/]+\/progress$/;
const SOURCE = /^POST \/api\/sources$/;
const START = /^POST \/api\/transcode-sessions$/;
const SEGMENT_SECONDS = 4;
const TARGET = 900;
const LISTENED = { trackIndex: 1, browserPlays: true };
/** The time an attempt at a connection has. */
const CONNECT_MS = 10_000;

/** The film plays with its second soundtrack, switched to in place, and holds nearly a minute. */
async function playing(t, { currentTime = 100 } = {}) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  t.after(stopNetReporter);
  await page.play({ currentTime });
  await page.selectAudioTrack(1);
  await page.until(() => page.linesOf(/switched in place/).length === 1, "the player switches");
  await page.until(() => bufferedAheadSeconds(page.video) > 50, "the buffer is full");
  // From here on a seek waits on the first connection.
  proxy.viewing.answers = false;
  return { page, proxy, known: { starts: page.starts.length, shown: page.shown.length } };
}

/** A process that never makes the segment at the playhead. A restarted one has no session. */
function nextProxy(page, { hasSession }) {
  const process = new ProxyProcess();
  if (hasSession) process.sessions.add(process.sessionId);
  process.neverAnswers(/\/warm$/);
  process.neverAnswers(new RegExp(`/segment-${Math.floor(page.video.currentTime / SEGMENT_SECONDS)}\\.`));
  return process;
}

const mediaChannels = (page) => page.network.peers.flatMap(({ channels }) => channels).filter(({ label }) => label !== "proxy-control");
/** The media channels to this process that are open. */
const connectionsTo = (page, process) => page.network.open("media").filter((channel) => channel.process === process);
const isMoved = (page) => page.linesOf(/moved to a second connection/).length === 1;

const lose = (page, next) => page.lose(next);
/** Only the control connection still delivers: the page raises a second connection beside the first. */
async function silence(page, next) {
  page.network.process = next;
  for (const channel of mediaChannels(page)) channel.isSilent = true;
  await page.until(() => page.linesOf(/raising a second connection/).length === 1, "the silence is seen");
}
/** Both attempts at the same proxy time out and the third connects anew. */
async function loseUntilRebuildStep(page, next) {
  await page.lose();
  await page.until(() => page.linesOf(/reconnect attempt 3\/3/).length === 1, "attempts 1 and 2 time out");
  await page.pass(1_000);
  page.network.waiting.length = 0;
  page.network.arrive(next);
}

const RECONNECT = { path: "reconnect", name: "a reconnect that finds its session", hasSession: true, begin: lose };
const RESTART = { path: "restart", name: "a session made again", hasSession: false, begin: lose };
const REBUILD_STEP = { path: "restart", name: "a session made again at the rebuild step", hasSession: false, begin: loseUntilRebuildStep };
const SECOND = { path: "second-connection", name: "a second connection", hasSession: true, begin: silence };
const PATHS = [RECONNECT, RESTART, REBUILD_STEP, SECOND];

// --- the log of the waits -----------------------------------------------------------------------------------------------

/** The waits before the loading, in the order of their lines: `{ what, path, buffered }`, and `ended`, `ms` once they ended. */
function waitsOf(page) {
  const waits = [];
  for (const line of page.linesOf(/\bloading: waits? for=/)) {
    const begin = / loading: waits for=(\S+) path=(\S+) buffered=(\d+\.\d)s$/.exec(line);
    if (begin) {
      waits.push({ what: begin[1], path: begin[2], buffered: begin[3] });
      continue;
    }
    const [, what, path, ended, ms, buffered] = / loading: wait for=(\S+) path=(\S+) ended=(\S+) ms=(\d+) buffered=(\d+\.\d)s$/.exec(line)
      ?? assert.fail(`a line of another form: ${line}`);
    const open = waits.filter((wait) => wait.ended === undefined);
    assert.deepEqual(open.map((wait) => [wait.what, wait.path]), [[what, path]], `the end of no wait, or of one of several: ${line}`);
    Object.assign(open[0], { ended, ms: Number(ms), bufferedAtEnd: buffered });
  }
  return waits;
}
const told = (waits) => waits.map(({ what, path, ended }) => `${what} ${path} ${ended}`);

// --- loading goes on ----------------------------------------------------------------------------------------------------

for (const { name, hasSession, begin, path } of PATHS) {
  test(`${name} loads on although the segment at the playhead is never made, and asks for none to be prepared`, async (t) => {
    const { page, known } = await playing(t);
    const next = nextProxy(page, { hasSession });
    await begin(page, next);
    const heldUntil = page.video.buffered.end(0);
    await page.until(() => next.segments.length > 0, "the next media request leaves on the new connection", 40_000);
    await page.until(() => page.video.currentTime > heldUntil + 10, "the film plays on past what the player held at the loss", 120_000);
    assert.deepEqual(next.preparations, [], "a preparation is asked for");
    if (path !== "second-connection") assert.equal(page.starts.length, known.starts + 1, "the loading starts once");
    assert.equal(page.players.length, 1, "the player is kept");
    assert.deepEqual(page.shown.slice(known.shown), [], "the viewer is shown nothing");
  });

  test(`the proxy of ${name} has the soundtrack when it answers the seek, and gets no other`, async (t) => {
    const { page } = await playing(t, { currentTime: 600 });
    const next = nextProxy(page, { hasSession });
    await begin(page, next);
    await page.until(() => next.viewing.factsAtAnswers.length > 0, "the proxy answers the seek");
    assert.deepEqual(next.viewing.factsAtAnswers[0].soundtrack, LISTENED);
    await page.pass(5_000);
    assert.deepEqual(next.viewing.soundtracks, [LISTENED]);
    for (const { body } of next.sessionStarts) {
      const { audioTrackIndex, transcodeAudio } = JSON.parse(body);
      assert.deepEqual({ audioTrackIndex, transcodeAudio }, { audioTrackIndex: 1, transcodeAudio: false }, "the start says the same");
    }
  });
}

// --- a seek or an end during each wait ----------------------------------------------------------------------------------

/** What each wait of a path waits for, and how a test keeps it waiting. `isOpen` says that the page has got there. */
const ANSWER = { what: "seek-answer", hold: (next) => { next.viewing.answers = false; }, isOpen: (next) => next.viewing.seeks.length === 1 };
const PROGRESS_READ = { what: "progress", hold: (next) => { next.hold(PROGRESS); }, isOpen: (next) => next.progressReads.length === 1 };
const REGISTRATION = { what: "source", hold: (next) => { next.hold(SOURCE); }, isOpen: (next) => next.held.length === 1 };
const SESSION_START = { what: "session-start", hold: (next) => { next.hold(START); }, isOpen: (next) => next.sessionStarts.length === 1 };
const WAITS = [
  ...[ANSWER, PROGRESS_READ].map((wait) => ({ ...RECONNECT, ...wait })),
  // Until the progress says that there is no session, the page is on the way of a reconnect.
  { ...RESTART, ...PROGRESS_READ, path: RECONNECT.path },
  ...[REGISTRATION, SESSION_START].map((wait) => ({ ...RESTART, ...wait })),
  ...[ANSWER, PROGRESS_READ].map((wait) => ({ ...SECOND, ...wait }))
];

/** The page in this wait of its path. */
async function waiting(t, { name, hasSession, begin, what, hold, isOpen }) {
  const { page, proxy, known } = await playing(t);
  const next = nextProxy(page, { hasSession });
  hold(next);
  await begin(page, next);
  await page.until(() => isOpen(next), `${name} waits for ${what}`);
  await page.pass(1_000);
  return { page, proxy, next, known };
}

/** The page has moved the viewer to 900 s, and the proxy of the new connection has that seek and has not answered it. */
async function seekUnanswered(page, next) {
  next.viewing.answers = false;
  await page.seek(TARGET);
  await page.until(() => next.viewing.seek.positionSeconds === TARGET, "the seek reaches the proxy");
}

// The progress of a proxy that has the session has tests of its own below.
for (const wait of WAITS.filter(({ what, hasSession }) => what !== "progress" || !hasSession)) {
  test(`a seek while ${wait.name} waits for ${wait.what} starts the loading once, at its place and after its answer`, async (t) => {
    const { page, proxy, next, known } = await waiting(t, wait);
    const sessionStarts = next.sessionStarts.length;
    await seekUnanswered(page, next);
    next.release();
    await page.pass(3_000);
    // The playlist that ends a session start already sent belongs to that session.
    assert.deepEqual(next.media.filter(({ path }) => !path.endsWith("/index.m3u8")), [], "media is asked for before the answer");
    assert.equal(next.sessionStarts.length, sessionStarts, "a session is asked for before the answer");
    assert.equal(page.starts.length, known.starts, "the loading starts before the answer");
    if (wait.path === "second-connection") assert.equal(connectionsTo(page, proxy).length, 1, "the first connection stays until the answer");
    next.viewing.answer();
    await page.until(() => next.segments.length > 0, "the loading goes on after the answer");
    await page.pass(5_000);
    assert.deepEqual(page.starts.slice(known.starts), [TARGET]);
    assert.equal(next.segments[0], TARGET / SEGMENT_SECONDS);
    assert.deepEqual(next.preparations, []);
    assert.deepEqual(page.linesOf(/soundtrack: waits/), []);
    assert.ok(page.video.currentTime >= TARGET && page.video.readyState >= 2, "the film goes on at the seek's place");
    assert.equal(page.players.length, 1, "the player is kept");
  });
}

/** What the answer to a progress request made before the seek names. */
const NAMED = [
  { names: "the seek before", answers: () => {} },
  { names: "the present seek", answers: (next) => {
    next.answerWith(PROGRESS, () => ({ status: 200, body: JSON.stringify({ state: "running", ...next.progress, seekId: next.viewing.seek.id }) }));
  } }
];
for (const { names, answers } of NAMED) {
  test(`a reconnect whose progress was asked for before a seek and names ${names} keeps its session, and loads once at the seek's place`, async (t) => {
    const { page, next, known } = await waiting(t, { ...RECONNECT, ...PROGRESS_READ });
    answers(next);
    await seekUnanswered(page, next);
    next.release();
    await page.pass(3_000);
    assert.deepEqual(next.media, [], "media is asked for before the answer");
    next.viewing.answer();
    await page.until(() => next.segments.length > 0, "the loading goes on after the answer");
    await page.pass(5_000);
    assert.deepEqual([next.asked(SOURCE).length, next.sessionStarts.length], [0, 0], "the session is taken for lost");
    assert.deepEqual(page.starts.slice(known.starts), [TARGET]);
    assert.equal(next.segments[0], TARGET / SEGMENT_SECONDS);
    assert.equal(page.players.length, 1, "the player is kept");
    assert.equal(told(waitsOf(page)).at(-1), "progress reconnect done");
  });

  test(`a second connection whose progress was asked for before a seek and names ${names} stays, and takes over once it answers the seek`, async (t) => {
    const { page, proxy, next, known } = await waiting(t, { ...SECOND, ...PROGRESS_READ });
    answers(next);
    const peers = page.network.peers.length;
    await seekUnanswered(page, next);
    next.release();
    await page.pass(3_000);
    assert.deepEqual([connectionsTo(page, proxy).length, connectionsTo(page, next).length], [1, 1], "both connections stay until the answer");
    assert.deepEqual([page.starts.length, next.media.length], [known.starts, 0], "nothing is loaded before the answer");
    next.viewing.answer();
    await page.until(() => isMoved(page) && next.segments.length > 0, "the page moves to it and loads");
    await page.pass(5_000);
    assert.equal(page.network.peers.length, peers, "another connection is raised");
    assert.deepEqual(page.starts.slice(known.starts), [TARGET]);
    assert.equal(next.segments[0], TARGET / SEGMENT_SECONDS);
    assert.deepEqual(told(waitsOf(page)).slice(-2), ["progress second-connection done", "seek-answer second-connection done"]);
  });
}

test("the forecast of a progress answer that names the seek before releases no picture of the present one", async (t) => {
  const { page, next } = await waiting(t, { ...RECONNECT, ...PROGRESS_READ });
  const ready = next.progress;
  const [probe] = next.progressReads;
  let later = { playbackReadiness: { ...ready.playbackReadiness, ready: false, reason: "forecast-unavailable", delaySeconds: 30 } };
  next.answerWith(PROGRESS, (request) => ({ status: 200,
    body: JSON.stringify({ state: "running", ...(request === probe ? ready : later), seekId: request.seekId }) }));
  await seekUnanswered(page, next);
  next.release();
  await page.pass(1_000);
  next.viewing.answer();
  await page.until(() => page.video.readyState >= 2 && page.video.currentTime >= TARGET, "the picture of the place is there");
  await page.pass(3_000);
  assert.deepEqual([next.sessionStarts.length, page.state === "ADVANCING"], [0, false]);
  later = ready;
  await page.until(() => page.state === "ADVANCING", "the film plays once its own forecast allows it", 60_000);
});

test("a seek answered on the first connection alone does not move the page to the second one", async (t) => {
  const { page, proxy, next } = await waiting(t, { ...SECOND, ...PROGRESS_READ });
  await seekUnanswered(page, next);
  next.release();
  await page.pass(1_000);
  proxy.viewing.answer();
  await page.pass(3_000);
  assert.equal(isMoved(page), false);
  assert.deepEqual(next.media, []);
  next.viewing.answer();
  await page.until(() => isMoved(page) && next.segments.length > 0, "the page moves once the second one answers");
  assert.equal(next.segments[0], TARGET / SEGMENT_SECONDS);
});

/** The wait for the connection: no process answers until the test says so. */
const CONNECTION = { what: "connection", hold: () => {}, isOpen: () => true };
const unreachable = (path) => ({ ...path, begin: (page) => path.begin(page, null) });

for (const wait of [{ ...unreachable(RECONNECT), ...CONNECTION }, ...WAITS.filter(({ path }) => path !== "second-connection"),
  { ...unreachable(REBUILD_STEP), ...CONNECTION }, { ...REBUILD_STEP, ...ANSWER }]) {
  test(`leaving while ${wait.name} waits for ${wait.what} ends that wait at once as cancelled, and nothing is loaded`, async (t) => {
    const { page, next, known } = await waiting(t, wait);
    await page.leave();
    assert.deepEqual(told(waitsOf(page)).slice(-1), [`${wait.what} ${wait.path} cancelled`]);
    page.network.arrive(next);
    next.viewing.answers = true;
    next.release();
    await page.pass(CONNECT_MS + 5_000);
    assert.equal(page.starts.length, known.starts, "the loading starts");
    assert.deepEqual(next.media, []);
    assert.deepEqual(page.errors, []);
  });
}

/** The proxy sends a probe every 500 ms, so delivery is seen to resume within this time. */
const RESUMES_WITHIN_MS = 1_000;
/** The second connection has the first answer and the session, and the viewer has sought since. */
const SECOND_ANSWER = { ...SECOND, what: "seek-answer after the progress", hold: PROGRESS_READ.hold, isOpen: PROGRESS_READ.isOpen, seeksAgain: true };

for (const wait of [...WAITS.filter(({ path }) => path === "second-connection"), SECOND_ANSWER]) {
  test(`delivery that resumes while a second connection waits for ${wait.what} ends that wait as cancelled and closes the connection`, async (t) => {
    const { page, proxy, next } = await waiting(t, wait);
    if (wait.seeksAgain) {
      await seekUnanswered(page, next);
      next.release();
      await page.pass(1_000);
    }
    assert.equal(connectionsTo(page, next).length, 1, "the second connection is up");
    for (const channel of connectionsTo(page, proxy)) channel.isSilent = false;
    // What the second connection waits for never comes.
    await page.pass(RESUMES_WITHIN_MS);
    assert.equal(connectionsTo(page, next).length, 0, "the second connection is closed");
    assert.equal(connectionsTo(page, proxy).length, 1, "the first one stays");
    assert.equal(isMoved(page), false);
    assert.deepEqual(next.media, []);
    assert.deepEqual(told(waitsOf(page)).slice(-1), [`${wait.what.split(" ")[0]} second-connection cancelled`]);
  });
}

test("delivery that resumes while a second connection is being made ends that wait at once as cancelled, and none is left", async (t) => {
  const { page, proxy, next } = await waiting(t, { ...unreachable(SECOND), ...CONNECTION });
  for (const channel of connectionsTo(page, proxy)) channel.isSilent = false;
  await page.pass(RESUMES_WITHIN_MS);
  assert.deepEqual(told(waitsOf(page)).slice(-1), ["connection second-connection cancelled"]);
  page.network.arrive(next);
  await page.pass(CONNECT_MS + 5_000);
  assert.equal(connectionsTo(page, next).length, 0);
  assert.equal(connectionsTo(page, proxy).length, 1);
  assert.deepEqual(next.requests.map(({ path }) => path), []);
});

// --- each wait is in the log --------------------------------------------------------------------------------------------

const EXPECTED = [
  { ...RECONNECT, waits: ["connection reconnect done", "seek-answer reconnect done", "progress reconnect done"] },
  { ...RESTART, waits: ["connection reconnect done", "seek-answer reconnect done", "progress reconnect no-session",
    "source restart done", "session-start restart done"] },
  { ...SECOND, waits: ["connection second-connection done", "seek-answer second-connection done", "progress second-connection done",
    "seek-answer second-connection done"] }
];
for (const { name, hasSession, begin, waits } of EXPECTED) {
  test(`${name} writes the beginning and the end of each of its waits, in their order`, async (t) => {
    const { page } = await playing(t);
    const next = nextProxy(page, { hasSession });
    await begin(page, next);
    await page.until(() => next.segments.length > 0, "the loading goes on");
    assert.deepEqual(told(waitsOf(page)), waits);
  });
}

test("a session made again at the rebuild step writes the two attempts that timed out and each wait after them", async (t) => {
  const { page } = await playing(t);
  const next = nextProxy(page, REBUILD_STEP);
  await REBUILD_STEP.begin(page, next);
  await page.until(() => next.segments.length > 0, "the loading goes on", 40_000);
  const waits = waitsOf(page);
  assert.deepEqual(told(waits), ["connection reconnect failed", "connection reconnect failed", "connection restart done", "seek-answer restart done",
    "source restart done", "session-start restart done"]);
  assert.deepEqual(waits.slice(0, 2).map(({ ms }) => ms), [CONNECT_MS, CONNECT_MS]);
});

test("a progress request that is never answered leaves its beginning, with the seconds held, and no end", async (t) => {
  const { page } = await playing(t);
  const next = nextProxy(page, RECONNECT);
  next.neverAnswers(PROGRESS);
  await page.pauseByViewer();
  page.isBufferFull = true;
  await page.pass(500);
  page.video.ranges = [[page.video.currentTime, page.video.currentTime + 30]];
  await page.lose(next);
  await page.until(() => next.progressReads.length === 1, "the reconnect asks for the progress");
  await page.pass(5_000);
  assert.equal(page.linesOf(/ loading: waits for=progress path=reconnect buffered=30\.0s$/).length, 1);
  const last = waitsOf(page).at(-1);
  assert.deepEqual([last.what, last.ended], ["progress", undefined]);
});

test("the end of a wait has its length and the seconds held then", async (t) => {
  const { page, next } = await waiting(t, { ...RECONNECT, ...PROGRESS_READ });
  const [{ at }] = next.progressReads;
  await page.pass(2_000);
  const [ms, held] = [Date.now() - at, bufferedAheadSeconds(page.video).toFixed(1)];
  next.release();
  await page.until(() => next.segments.length > 0, "the loading goes on");
  const wait = waitsOf(page).find(({ what }) => what === "progress");
  assert.deepEqual([wait.ended, wait.ms, wait.bufferedAtEnd], ["done", ms, held]);
  assert.ok(ms >= 3_000 && Number(wait.buffered) > Number(held), "the film has played on from its buffer meanwhile");
});

const failsWith = (pattern, status) => (next) => { next.answerWith(pattern, () => problemAnswer(status, null, { detail: "not now" })); };
const FAILURES = [
  { ...RECONNECT, what: "progress", how: "its connection is lost", hold: PROGRESS_READ.hold, end: async (page, next) => {
    await page.until(() => PROGRESS_READ.isOpen(next), "the progress is asked for");
    await page.lose(null);
  } },
  { ...RECONNECT, what: "seek-answer", how: "its connection is lost", hold: ANSWER.hold, end: async (page, next) => {
    await page.until(() => ANSWER.isOpen(next), "the seek reaches the proxy");
    await page.lose(null);
  } },
  { ...RECONNECT, what: "seek-answer", how: "the seek is refused", hold: ANSWER.hold, end: async (page, next) => {
    await page.until(() => ANSWER.isOpen(next), "the seek reaches the proxy");
    next.viewing.answer({ adopted: false });
  } },
  { ...RESTART, what: "source", how: "the proxy refuses it", hold: failsWith(SOURCE, 500), end: () => {} },
  { ...RESTART, what: "session-start", how: "the proxy refuses it", hold: failsWith(START, 503), end: () => {} }
];
for (const { name, path, hasSession, begin, what, how, hold, end } of FAILURES) {
  test(`a wait of ${name} for ${what} ends as failed when ${how}`, async (t) => {
    const { page } = await playing(t);
    const next = nextProxy(page, { hasSession });
    hold(next);
    await begin(page, next);
    await end(page, next);
    await page.pass(1_000);
    const wait = waitsOf(page).find((one) => one.what === what);
    assert.deepEqual([wait?.path, wait?.ended], [path, "failed"]);
  });
}

/** What the page does while it connects to another proxy after a restarted one refused for want of capacity. */
const AFTER_REFUSAL = [
  { then: "ends done when another proxy is connected", ended: "done", connects: (page, next) => { page.pool = [next, new ProxyProcess({ id: "proxy-b" })]; } },
  { then: "ends failed when no proxy can be connected", ended: "failed", connects: (page, next) => { page.pool = [next]; } },
  { then: "has no end while it does not come, and ends cancelled when the viewer leaves", ended: "cancelled",
    connects: (page) => { page.network.process = null; } }
];
for (const { what, pattern } of [{ what: "source", pattern: SOURCE }, { what: "session-start", pattern: START }]) {
  for (const { then, ended, connects } of AFTER_REFUSAL) {
    test(`the connection wait after a restarted proxy refuses the ${what} for want of capacity ${then}`, async (t) => {
      const { page } = await playing(t);
      const next = nextProxy(page, RESTART);
      next.answerWith(pattern, () => {
        connects(page, next);
        return problemAnswer(409, "no-capacity", { reason: "start-needs-more-room", figures: null });
      });
      await RESTART.begin(page, next);
      await page.until(() => next.asked(pattern).length === 1, "the refusal");
      await page.pass(5_000);
      const fromRefusal = () => {
        const waits = waitsOf(page);
        return told(waits.slice(waits.findIndex((wait) => wait.what === what))).slice(0, 2);
      };
      if (ended === "cancelled") {
        assert.deepEqual(fromRefusal(), [`${what} restart failed`, "connection restart undefined"]);
        await page.leave();
        // The time the server takes to answer that it has no proxy.
        await page.pass(65_000);
      }
      assert.deepEqual(fromRefusal(), [`${what} restart failed`, `connection restart ${ended}`]);
    });
  }
}

const PROGRESS_ENDS = [
  { what: "404", answer: () => problemAnswer(404, null, { detail: "no such session" }), ended: "no-session" },
  { what: "500", answer: () => problemAnswer(500, null, { detail: "not now" }), ended: "failed" },
  { what: "a refusal for want of capacity", answer: () => problemAnswer(409, "no-capacity", { reason: "start-needs-more-room", figures: null }), ended: "failed" },
  { what: "409 without a name", answer: () => problemAnswer(409, null, { detail: "superseded" }), ended: "failed" },
  { what: "a body that cannot be read", answer: () => ({ status: 200, body: "{" }), ended: "failed" },
  { what: "a body that is not an object", answer: () => ({ status: 200, body: JSON.stringify("running") }), ended: "failed" }
];
for (const { name, path, hasSession, begin } of [RECONNECT, SECOND]) {
  for (const { what, answer, ended } of PROGRESS_ENDS) {
    test(`the progress of ${name} answered with ${what} ends its wait as ${ended}`, async (t) => {
      const { page } = await playing(t);
      const next = nextProxy(page, { hasSession });
      next.answerWith(PROGRESS, answer);
      await begin(page, next);
      await page.until(() => next.progressReads.length > 0, "the progress is asked for");
      await page.pass(500);
      assert.deepEqual(told(waitsOf(page).filter((wait) => wait.what === "progress")).slice(0, 1), [`progress ${path} ${ended}`]);
    });
  }
}

test("a second connection whose proxy has no session writes so and is closed, and the first one stays", async (t) => {
  const { page, proxy } = await playing(t);
  const next = nextProxy(page, { hasSession: false });
  await silence(page, next);
  await page.until(() => page.linesOf(/second connection attempt 1 failed/).length === 1, "the attempt fails");
  assert.deepEqual(told(waitsOf(page)).slice(0, 3),
    ["connection second-connection done", "seek-answer second-connection done", "progress second-connection no-session"]);
  assert.equal(connectionsTo(page, proxy).length, 1);
  assert.equal(isMoved(page), false);
});

test("delivery that resumes during the pause before the next second connection raises none", async (t) => {
  const { page, proxy } = await playing(t);
  const next = nextProxy(page, { hasSession: false });
  await silence(page, next);
  await page.until(() => page.linesOf(/second connection attempt 1 failed/).length === 1, "the attempt fails");
  for (const channel of connectionsTo(page, proxy)) channel.isSilent = false;
  await page.pass(CONNECT_MS);
  assert.deepEqual(told(waitsOf(page)),
    ["connection second-connection done", "seek-answer second-connection done", "progress second-connection no-session"]);
  assert.equal(page.linesOf(/second connection not needed any more/).length, 1);
  assert.equal(connectionsTo(page, next).length, 0);
});

test("the move to a second connection names the attempt that made it", async (t) => {
  const { page } = await playing(t);
  const next = nextProxy(page, { hasSession: false });
  await silence(page, next);
  await page.until(() => page.linesOf(/second connection attempt 1 failed/).length === 1, "the first attempt fails");
  next.sessions.add(next.sessionId);
  await page.until(() => isMoved(page), "the page moves");
  assert.equal(page.linesOf(/ moved to a second connection \d+ms after delivery stopped \(attempt 2\)$/).length, 1);
});
