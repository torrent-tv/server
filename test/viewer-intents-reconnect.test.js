/**
 * @file What a proxy knows of the viewer after a connection was replaced (torrent-tv/meta#261, #574, stage 3): file, seek, place and
 * subtitle choice come with the viewer's store and by no request of their own, whichever way the page got to the new connection,
 * and nothing the page waits for is left behind. The whole page runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const SEGMENT_SECONDS = 4;
/** The reporter writes the place at this period, so the last report is at most this old. */
const REPORT_INTERVAL_SECONDS = 1.5;
const FILE = { sourceKey: "torrent:abc", fileIndex: 2 };
const RESTATEMENTS = /^POST \/api\/(playback-plan|subtitles)$/;
const PROGRESS = /^GET .*\/progress$/;
/** Two embedded tracks, of which the file opens with the first. */
const WITH_SUBTITLES = { subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }, { index: 1, textBased: true, language: "ger" }] };

/** A process of a proxy with the film. Its forecast names the subtitle choice it was made with, as a proxy's does. */
function filmProxy({ subtitleTracks = [], hasSession = false } = {}) {
  const process = new ProxyProcess();
  process.film.subtitleTracks = subtitleTracks;
  if (hasSession) process.sessions.add(process.sessionId);
  const { playbackReadiness } = process.progress;
  process.progress = { get playbackReadiness() {
    const { subtitles } = process.viewing.facts;
    return { ...playbackReadiness, subtitles: subtitles && !subtitles.off ? { ...subtitles, ready: true } : null };
  } };
  return process;
}

/** A page whose reporter ends with its test: the interval is the module's, and the next test has another clock. */
async function loadPage(t, process) {
  const page = await ViewingPage.load(t, process);
  t.after(stopNetReporter);
  return page;
}

/** The film plays at 600 s. `choose` picks the subtitle whose menu key ends so, or none for "". */
async function playing(t, options) {
  const proxy = filmProxy(options);
  const page = await loadPage(t, proxy);
  let keys = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, ({ detail }) => { keys = detail.items.map(({ key }) => key); });
  await page.play({ currentTime: 600 });
  const choose = async (suffix) => {
    const key = suffix && keys.find((known) => known.endsWith(suffix));
    assert.notEqual(key, undefined, `the menu offers ${suffix}, it has ${keys}`);
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SELECT_SUBTITLE_TRACK, { detail: { key } }));
    await settled();
  };
  return { page, proxy, choose };
}

const plays = (page) => page.state === "ADVANCING" && page.video.readyState >= 2;

/** The three ways the page keeps the player on a new connection. Each gives the process it got to. */
const PATHS = [
  { path: "a reconnect that keeps the player", run: async (page, options) => {
    const next = filmProxy({ ...options, hasSession: true });
    await page.lose(next);
    await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
    return next;
  } },
  { path: "the move to a second connection", run: async (page, options) => {
    const next = filmProxy({ ...options, hasSession: true });
    page.network.process = next;
    // A connection counts as stalled only while a request waits on it, so the player has to ask for its next segment soon.
    await page.until(() => page.video.buffered.end(0) - page.video.currentTime < page.players.at(-1).aheadSeconds + 1,
      "the player's next request is due", 90_000);
    // Only the control connection still delivers: the page raises a second connection beside the first.
    for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
      if (channel.label !== "proxy-control") channel.isSilent = true;
    }
    await page.until(() => page.linesOf(/moved to a second connection/).length === 1, "the page moves to it", 60_000);
    return next;
  } },
  { path: "a session made again under the kept player", run: async (page, options) => {
    const next = filmProxy(options);
    await page.lose(next);
    await page.until(() => page.linesOf(/recreated under the kept player/).length === 1, "the session is made again");
    return next;
  } }
];
const [{ run: reconnect }] = PATHS;

for (const { path, run } of PATHS) {
  test(`after ${path} the proxy has the file and the seek with the store, and no request restated them`, async (t) => {
    const { page, proxy } = await playing(t);
    const { facts: { seek }, viewing } = proxy.viewing;
    const next = await run(page);
    await page.pass(3_000);
    assert.deepEqual(next.asked(RESTATEMENTS).map(({ path: asked }) => asked), []);
    assert.deepEqual(next.oldForms, []);
    assert.deepEqual(next.viewing.facts.file, FILE);
    assert.ok(seek, "the first process had the seek");
    assert.deepEqual(next.viewing.seeks, [seek], "a reconnect is no seek");
    assert.equal(next.viewing.viewing, viewing, "the same store");
    assert.equal(page.players.length, 1);
  });

  test(`after ${path} the proxy has the place of the kept player in a report that names the seek`, async (t) => {
    const { page } = await playing(t);
    await page.pass(6_000);
    const next = await run(page);
    const { report, seek } = next.viewing.facts;
    assert.ok(report, "the process has no report");
    assert.equal(report.seekId, seek.id);
    const behind = page.video.currentTime - report.positionSeconds;
    assert.ok(behind >= 0 && behind <= REPORT_INTERVAL_SECONDS, `the report is ${behind} s behind the viewer`);
  });

  for (const { what, suffix, choice } of [
    { what: "the track the file opened with", choice: { fileIndex: 2, trackIndex: 0 } },
    { what: "another track the viewer chose", suffix: ":embedded:1", choice: { fileIndex: 2, trackIndex: 1 } },
    { what: "that subtitles are off", suffix: "", choice: { off: true } }
  ]) {
    test(`after ${path} the proxy knows ${what}`, async (t) => {
      const { page, choose } = await playing(t, WITH_SUBTITLES);
      if (suffix !== undefined) await choose(suffix);
      const next = await run(page, WITH_SUBTITLES);
      await page.pass(3_000);
      assert.deepEqual(next.viewing.facts.subtitles, choice);
      assert.deepEqual(next.asked(RESTATEMENTS).map(({ path: asked }) => asked), []);
    });
  }
}

test("after a reconnect of a film without subtitles the proxy has the file and no subtitle choice", async (t) => {
  const { page } = await playing(t);
  const next = await reconnect(page);
  assert.deepEqual(next.viewing.facts.file, FILE);
  assert.equal(next.viewing.facts.subtitles, undefined);
});

test("of the subtitle choices made while no connection is there, the next process gets the last one alone", async (t) => {
  const { page, choose } = await playing(t, WITH_SUBTITLES);
  await page.lose();
  await choose(":embedded:1");
  await choose("");
  const next = filmProxy({ ...WITH_SUBTITLES, hasSession: true });
  page.network.arrive(next);
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
  assert.deepEqual(next.viewing.first?.subtitles, { off: true }, "the first synchronization has the last choice");
});

test("a seek after a reconnect shows its picture although the proxy leaves every plan and subtitle request unanswered", async (t) => {
  const { page, choose } = await playing(t, WITH_SUBTITLES);
  await choose(":embedded:1");
  await page.pass(1_000);
  const next = filmProxy({ ...WITH_SUBTITLES, hasSession: true });
  next.hold(RESTATEMENTS);
  await page.lose(next);
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
  await page.seek(1_200);
  await page.pass(10_000);
  assert.ok(plays(page) && page.video.currentTime > 1_200, `the picture is still held at ${page.video.currentTime} s, with the notice "${page.notice}"`);
  assert.equal(page.notice, null);
});

// --- a seek inside a reconnect ------------------------------------------------------------------------------------------

/** A reconnect at 600 s whose source registration is unanswered, in which the viewer seeks to 1200 s. */
async function seekDuringRegistration(t) {
  const { page } = await playing(t);
  const next = filmProxy();
  next.hold(/^POST \/api\/sources$/);
  await page.lose(next);
  await page.until(() => next.held.length === 1, "the source is being registered");
  await page.seek(1_200);
  await page.pass(1_000);
  return { page, next };
}

test("a seek while the source is being registered is in the store at once, and the film goes on there", async (t) => {
  const { page, next } = await seekDuringRegistration(t);
  assert.equal(next.viewing.facts.seek?.positionSeconds, 1_200);
  assert.deepEqual(next.media, [], "nothing is loaded before the session is there");
  next.release();
  await page.until(() => plays(page) && page.video.currentTime > 1_200, "the film goes on at the seek's place");
  assert.equal(next.sessionStarts.length, 1);
  assert.equal(next.segments[0], 1_200 / SEGMENT_SECONDS);
});

test("a seek while the source is being registered has a report at its place that names it", async (t) => {
  const { next } = await seekDuringRegistration(t);
  const { report, seek } = next.viewing.facts;
  assert.ok(report, "the process has no report");
  assert.deepEqual([report.seekId, report.positionSeconds], [seek.id, 1_200]);
});

test("a seek that waited when the connection was lost is answered on the next one, which gets no other", async (t) => {
  const { page, proxy } = await playing(t);
  proxy.viewing.answers = false;
  await page.seek(1_200);
  await page.pass(1_000);
  assert.equal(proxy.viewing.facts.seek?.positionSeconds, 1_200);
  const { seek } = proxy.viewing;
  const next = await reconnect(page);
  await page.until(() => plays(page) && page.video.currentTime > 1_200, "the film goes on at the seek's place");
  assert.deepEqual(next.viewing.seeks, [seek]);
});

test("a seek is reported at its place before its answer, and where the film plays after it", async (t) => {
  const { page, proxy } = await playing(t);
  proxy.viewing.answers = false;
  await page.seek(1_200);
  const { seek, report } = proxy.viewing.facts;
  assert.equal(seek?.positionSeconds, 1_200);
  assert.ok(report, "the process has no report");
  assert.deepEqual([report.seekId, report.positionSeconds], [seek.id, 1_200]);
  proxy.viewing.answer();
  await page.until(() => proxy.viewing.facts.report.positionSeconds > 1_200, "a report follows the film");
  assert.equal(proxy.viewing.facts.report.seekId, seek.id);
});

// --- progress answers that belong to no present seek --------------------------------------------------------------------

const REFUSED = /\[progress\] proxy refused a progress request \(409\)/;

test("progress answers 409 without a body are said once for each seek", async (t) => {
  const { page, proxy } = await playing(t);
  proxy.answerWith(PROGRESS, () => ({ status: 409, body: "" }));
  for (const [at, position] of [1_200, 1_800].entries()) {
    const asked = proxy.progressReads.length;
    await page.seek(position);
    await page.until(() => proxy.progressReads.length >= asked + 3, "the page asks again");
    assert.equal(page.linesOf(REFUSED).length, at + 1);
  }
});

test("a progress answer 409 that comes after another seek is dropped without a line", async (t) => {
  const { page, proxy } = await playing(t);
  let late = null;
  proxy.answerWith(PROGRESS, (request) => (request === late ? { status: 409, body: "" }
    : { status: 200, body: JSON.stringify({ state: "running", ...proxy.progress, seekId: proxy.viewing.facts.seek?.id ?? null }) }));
  proxy.hold(PROGRESS);
  const asked = proxy.progressReads.length;
  await page.seek(1_200);
  await page.until(() => proxy.progressReads.length > asked, "the page asks for progress");
  late = proxy.progressReads[asked];
  await page.seek(1_800);
  proxy.release();
  await page.until(() => plays(page) && page.video.currentTime > 1_800, "the film goes on at the later place");
  assert.deepEqual(page.linesOf(/\[progress\] proxy refused/), []);
  assert.deepEqual(page.errors, []);
});

// --- the plan of a file -------------------------------------------------------------------------------------------------

for (const { what, navigator, stated } of [
  { what: "the browser's name", navigator: { userAgent: "Browser/1" }, stated: "Browser/1" },
  { what: "an empty name for a browser that gives none", navigator: {}, stated: "" },
  { what: "an empty name outside a browser", navigator: undefined, stated: "" }
]) {
  test(`the plan of a file being opened has ${what}`, async (t) => {
    const own = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true });
    t.after(() => { Object.defineProperty(globalThis, "navigator", own); });
    const proxy = filmProxy();
    const page = await loadPage(t, proxy);
    await page.open({ currentTime: 0 });
    await page.until(() => proxy.asked(/^POST \/api\/playback-plan$/).length > 0, "the plan is asked for");
    assert.deepEqual(proxy.asked(/^POST \/api\/playback-plan$/).map(({ body }) => JSON.parse(body).userAgent), [stated]);
  });
}
