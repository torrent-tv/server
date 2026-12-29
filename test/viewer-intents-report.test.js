/**
 * @file What the page says of the viewer's place and of the link (torrent-tv/meta#574, stage 3). An element without a picture
 * reads 0 s or the place before; a report of that would put the viewer there after the next reconnect. The whole page runs,
 * over fakes of the browser and of the proxy; the reports are those that reached the proxy's replica.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

/** Three times the 1.5 s between two reports. */
const THREE_REPORTS_MS = 4_500;
const SEGMENT = /segment-\d+/;

/** The reports that reach a process while the clock moves on by three of them. */
async function threeReports(page, process) {
  const before = process.viewing.reports.length;
  await page.pass(THREE_REPORTS_MS);
  const reports = process.viewing.reports.slice(before);
  assert.ok(reports.length >= 3, `the store of the process got ${reports.length} reports in ${THREE_REPORTS_MS} ms`);
  return reports;
}

/** The last report a process has. */
function reportOf({ viewing }) {
  const { report } = viewing.facts;
  assert.ok(report, "the store this process has holds no report");
  return report;
}

/** What the first synchronization of a process held of the viewer's place. */
function firstReportOf({ viewing }) {
  assert.ok(viewing.first?.report, "the first synchronization of this process brought no report");
  return viewing.first.report;
}

const places = (reports) => [...new Set(reports.map(({ positionSeconds }) => positionSeconds))];

async function playing(t, options) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play(options);
  return { page, proxy };
}

test("an opening without a picture yet is reported at the place it opens at", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  proxy.hold(/^POST \/api\/transcode-sessions$/);
  await page.open({ currentTime: 900 });
  await page.until(() => proxy.held.length === 1, "the start of the session is asked for");
  assert.equal(page.video.readyState, 0);
  const reports = await threeReports(page, proxy);
  assert.deepEqual(places(reports), [900]);
  assert.ok(reports.every(({ seekId }) => seekId === proxy.viewing.seek.id), "a report names another seek");
});

for (const { name, answers } of [{ name: "before its answer", answers: false }, { name: "after its answer, until a picture is there", answers: true }]) {
  test(`a seek is reported at its own place ${name}, and then where the element is`, async (t) => {
    const { page, proxy } = await playing(t, { currentTime: 300 });
    proxy.viewing.answers = answers;
    proxy.hold(SEGMENT);
    await page.seek(900);
    const reports = await threeReports(page, proxy);
    assert.deepEqual(places(reports), [900]);
    assert.ok(reports.every(({ seekId }) => seekId === proxy.viewing.seek.id), "a report names another seek");
    if (!answers) proxy.viewing.answer();
    await page.pass(0);
    proxy.release();
    await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays at 900 s");
    await threeReports(page, proxy);
    const { positionSeconds } = reportOf(proxy);
    assert.ok(positionSeconds > 900 && positionSeconds <= page.video.currentTime, `${positionSeconds} s`);
  });
}

test("a picture that comes while an answered seek waits again on a new connection leaves the report at the seek's place", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  page.video.holdsPicture = true;
  await page.seek(330);
  await page.pass(1_000);
  assert.equal(proxy.viewing.reports.at(-1).positionSeconds, 330);
  const next = new ProxyProcess({ answers: false });
  await page.lose(next);
  await page.until(() => next.viewing.first !== null, "the next process has the store");
  page.video.holdsPicture = false;
  page.video.look();
  const reports = await threeReports(page, next);
  assert.equal(page.video.seeking, false);
  assert.deepEqual(places(reports), [330]);
});

test("the reports go on without a session once a failure has released it", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  assert.equal(reportOf(proxy).sessionId, proxy.sessionId);
  await page.failPlayer();
  const next = new ProxyProcess();
  next.hold(/^POST /);
  await page.lose(next);
  await page.retry();
  await page.until(() => next.viewing.first !== null, "the next process has the store", 60_000);
  assert.equal("sessionId" in firstReportOf(next), false);
});

test("a rebuild of the media source is reported at the place of the rebuild until a picture is there", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 0 });
  await page.seek(600);
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 620, "the film has played on from the seek", 60_000);
  proxy.hold(SEGMENT);
  const place = page.video.currentTime;
  await page.failMedia();
  assert.equal(page.video.currentTime, 0, "the new media source has nothing yet");
  assert.deepEqual(places(await threeReports(page, proxy)), [place]);
  proxy.release();
  await page.until(() => page.video.readyState >= 2 && page.state === "ADVANCING", "the film plays on");
  await threeReports(page, proxy);
  assert.ok(reportOf(proxy).positionSeconds > place);
});

test("an error screen leaves the last place, and a proxy that never held the viewer gets it first", async (t) => {
  const { page } = await playing(t, { currentTime: 300 });
  await page.pass(20_000);
  const place = page.video.currentTime;
  await page.failPlayer();
  assert.equal(page.isRetryOffered, true);
  assert.equal(page.video.currentTime, 0, "the error screen empties the element");
  await page.pass(THREE_REPORTS_MS);
  const next = new ProxyProcess();
  await page.lose(next);
  await page.retry();
  await page.until(() => next.viewing.first !== null, "the next process has the store", 60_000);
  const { positionSeconds, bufferedAheadSec } = firstReportOf(next);
  assert.equal(bufferedAheadSec, 0, "the report is one of the empty element");
  assert.equal(positionSeconds, place);
});

test("Retry after a loss goes on where the film stopped, not where the connection was lost", async (t) => {
  const { page } = await playing(t, { currentTime: 0 });
  await page.until(() => page.video.currentTime >= 9, "the film has played 9 s");
  const lostAt = page.video.currentTime;
  await page.lose();
  await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
  const next = new ProxyProcess();
  page.network.process = next;
  await page.retry();
  await page.until(() => next.segments.length > 0 && page.state === "ADVANCING", "the film plays after Retry", 60_000);
  const { positionSeconds } = firstReportOf(next);
  assert.ok(positionSeconds > lostAt + 20, `the place is ${positionSeconds} s, the connection was lost at ${lostAt} s`);
  assert.equal(next.segments[0], Math.floor(positionSeconds / 4), "the film is loaded from the reported place");
  assert.ok(next.viewing.reports.every((report) => report.positionSeconds >= positionSeconds), "a later report goes back");
});

test("a pause is reported together with the phase it brings", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  await page.pauseByViewer();
  await page.pass(2_000);
  const paused = { ...reportOf(proxy), paused: proxy.viewing.facts.paused };
  assert.deepEqual([paused.playing, paused.waiting, paused.paused], [false, false, true]);
  await page.resumeByViewer();
  await page.pass(2_000);
  const resumed = { ...reportOf(proxy), paused: proxy.viewing.facts.paused };
  assert.deepEqual([resumed.playing, resumed.paused], [true, false]);
  const contradicting = proxy.viewing.reports.filter((report) => report.playing && report.paused);
  assert.deepEqual(contradicting, [], "a change says both that the film plays and that the viewer has paused it");
});

test("the size of the picture is a fact of its own", async (t) => {
  const { proxy } = await playing(t, { currentTime: 300 });
  assert.deepEqual(proxy.viewing.facts.picture, { mode: "auto", height: 720, visible: { width: 1280, height: 720 } });
  assert.deepEqual(Object.keys(reportOf(proxy)).filter((name) => /playingHeight|visiblePicture|qualityMode/.test(name)), []);
});

test("a seek and its report arrive before any other request, and another report before the first segment", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  proxy.viewing.answers = false;
  const before = proxy.journal.length;
  await page.seek(900);
  assert.deepEqual(proxy.journal.slice(before, before + 2), ["seek", "report"], "the seek, then its report");
  await page.pass(500);
  const atAnswer = proxy.journal.length;
  proxy.viewing.answer();
  await page.until(() => proxy.segments.includes(225), "the segment at 900 s is asked for");
  const after = proxy.journal.slice(atAnswer);
  assert.ok(after.includes("report"), "no report at the answer");
  assert.ok(after.indexOf("report") < after.findIndex((name) => SEGMENT.test(name)), "the segment is asked for before the report");
});

test("the first report of a seek has the left place's loads of picture and sound as cancelled, once each", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  page.loadsSound = true;
  await page.play({ currentTime: 300 });
  proxy.viewing.answers = false;
  proxy.hold(SEGMENT);
  const mediaOf = (list) => list.filter(({ path }) => SEGMENT.test(path));
  await page.until(() => proxy.held.length === 2, "the player waits for a picture and a sound", 90_000);
  await page.pass(THREE_REPORTS_MS);
  const left = mediaOf(proxy.viewing.facts.report.requestDemand.open).map(({ id }) => id).sort();
  assert.ok(left.some((id) => id.includes("/a/")) && left.some((id) => id.includes("/v/")), `a load of each: ${left}`);
  await page.seek(900);
  const { id } = proxy.viewing.seek;
  const outcomesIn = ({ requestDemand: { closed } }) => mediaOf(closed).filter((entry) => left.includes(entry.id))
    .map((entry) => [entry.id, entry.outcome]).sort();
  const cancelled = left.map((load) => [load, "cancelled"]);
  const [first] = proxy.viewing.reports.filter(({ seekId }) => seekId === id);
  assert.deepEqual(mediaOf(first.requestDemand.open).map((entry) => entry.id), [], "loads of the left place are open under the new seek");
  assert.deepEqual(outcomesIn(first), cancelled);
  const later = await threeReports(page, proxy);
  assert.deepEqual(outcomesIn(later.at(-1)), cancelled, "the late callback adds nothing");
});

test("a refused seek is followed by no report and no segment", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  proxy.viewing.answers = false;
  await page.seek(900);
  const before = proxy.journal.length;
  proxy.viewing.answer({ adopted: false });
  await page.pass(0);
  assert.equal(page.isRetryOffered, true);
  const sent = proxy.journal.slice(before).filter((name) => name === "report" || SEGMENT.test(name));
  assert.deepEqual(sent, [], "a demand is stated for a seek that failed");
});

test("a measured transfer is sent once, as its own message, and no report has a figure of the link", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  const samples = () => proxy.events.filter(({ type }) => type === "link.sample");
  proxy.answerWith(/segment-225\./, () => ({ status: 200, body: "m".repeat(100_000), takesMs: 250 }));
  const before = samples().length;
  await page.seek(900);
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays at 900 s");
  const reports = await threeReports(page, proxy);
  assert.equal(samples().length, before + 1);
  const { data, channel } = samples().at(-1);
  assert.equal(channel.label, "proxy-control");
  assert.deepEqual(Object.keys(data).sort(), ["clockEpoch", "completedAt", "mbps", "medianMbps", "startedAt"]);
  assert.equal(data.completedAt - data.startedAt, 250);
  assert.ok(Math.abs(data.mbps - 100_000 * 8 / 0.25 / 1e6) < 0.01, `${data.mbps} Mbit/s`);
  assert.deepEqual(reports.flatMap((report) => Object.keys(report)).filter((name) => /link|mbps/i.test(name)), []);
});

test("a transfer measured without a control connection is not sent, then or later", async (t) => {
  const { page, proxy } = await playing(t, { currentTime: 300 });
  const samples = () => proxy.events.filter(({ type }) => type === "link.sample").length;
  proxy.answerWith(/^GET .*segment-/, () => ({ status: 200, body: "m".repeat(100_000), takesMs: 250 }));
  await page.until(() => samples() > 0, "a segment is measured");
  page.network.opensControl = false;
  page.network.loseControl();
  await page.pass(1_000);
  const before = samples();
  const loaded = proxy.segments.length;
  await page.until(() => proxy.segments.length > loaded + 1, "segments go on over the media connection", 60_000);
  page.network.opensControl = true;
  await page.until(() => page.network.open("control").length === 1, "the control connection is back");
  proxy.hold(SEGMENT);
  await page.pass(1_000);
  assert.ok(samples() - before <= 1, "samples from the time without a control connection arrive after it");
});
