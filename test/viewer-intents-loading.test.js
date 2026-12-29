/**
 * @file The loading waits for the answer to the present seek (torrent-tv/meta#574, stage 3): nothing of the film and no session
 * start is asked for before the proxy has adopted the seek, whoever starts the loading, and what a refusal does. The whole page
 * runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const CONNECTION_LOST = /Connection to the video source was lost/;
const segmentAt = (seconds) => Math.floor(seconds / 4);

/** The page with the film playing; from then on the proxy answers no seek by itself. */
async function playing(t, { currentTime = 100, ...options } = {}) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime, ...options });
  proxy.viewing.answers = false;
  return { page, proxy };
}

/** The proxy can give no part of the film any more, until what this returns is called. */
function losesPart(proxy) {
  let isGone = true;
  proxy.answerWith(/^GET \/transcode\/.*segment/, () => (isGone
    ? { status: 409, body: JSON.stringify({ outcome: "assignment-lost", reason: "gone" }) } : { status: 200, body: "media" }));
  return () => { isGone = false; };
}

/** Asserts that nothing is loaded and no output is started while `act` and 3 s after it pass. */
async function assertNothingLoads(page, proxy, act) {
  const before = { media: proxy.media.length, starts: proxy.sessionStarts.length };
  await act();
  await page.pass(3_000);
  assert.deepEqual(proxy.media.slice(before.media).map(({ path }) => path), [], "media asked for before the answer");
  assert.equal(proxy.sessionStarts.length, before.starts, "a session started before the answer");
}

test("an opening starts its session only after its first seek is adopted, and the start states no place", async (t) => {
  const proxy = new ProxyProcess({ answers: false });
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 754 });
  await page.pass(5_000);
  assert.equal(proxy.sessionStarts.length, 0, "a session started before the answer");
  assert.equal(proxy.media.length, 0);
  assert.deepEqual(proxy.viewing.seeks.map(({ positionSeconds }) => positionSeconds), [754]);
  assert.deepEqual(proxy.viewing.facts.file, { sourceKey: "torrent:abc", fileIndex: 2 });
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING", "the film plays after the answer");
  assert.equal(proxy.sessionStarts.length, 1);
  const start = JSON.parse(proxy.sessionStarts[0].body);
  for (const gone of ["startPositionSeconds", "generation", "viewerLinkMbps", "linkSampleMbps", "linkSampleAt", "linkSampleAgeMs"]) {
    assert.equal(gone in start, false, `the start has no ${gone}`);
  }
  assert.equal(proxy.segments[0], segmentAt(754));
  await page.pass(2_000);
  assert.equal(proxy.viewing.seeks.length, 1, "the move of the player to its start is no seek of the viewer");
});

test("a file the browser cannot play from its address goes to the proxy with a seek, and its session starts after the answer", async (t) => {
  const proxy = new ProxyProcess({ answers: false });
  const page = await ViewingPage.load(t, proxy);
  page.video.refusesAddresses = true;
  await page.openFromAddress({ currentTime: 300 });
  await page.until(() => proxy.viewing.seeks.length > 0, "the proxy is told of the viewer");
  assert.deepEqual(proxy.viewing.facts.file, { sourceKey: "torrent:abc", fileIndex: 2 });
  assert.equal(proxy.viewing.seek.positionSeconds, 300);
  await page.pass(3_000);
  assert.deepEqual(proxy.sessionStarts, []);
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING", "the film plays over the proxy", 60_000);
  assert.equal(proxy.sessionStarts.length, 1);
  assert.equal(proxy.segments[0], segmentAt(300));
});

test("a file played from its address closes the store of the file before it, which the proxy played", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  page.video.refusesAddresses = true;
  await page.openFromAddress({ fileIndexes: [2, 3] });
  await page.until(() => page.state === "ADVANCING", "the first file plays over the proxy", 60_000);
  proxy.viewing.answers = false;
  await page.seek(900);
  const { id } = proxy.viewing.seek;
  page.video.refusesAddresses = false;
  await page.selectFile(3);
  await page.pass(1_000);
  assert.equal(page.linesOf(new RegExp(`^\\[seek\\] wait id=${id} ended=superseded`)).length, 1);
  const { length } = proxy.viewing.reports;
  await page.pass(5_000);
  assert.equal(proxy.viewing.reports.length, length, "the proxy is told of a viewer it does not serve");
});

test("the plan of a file says neither the place nor whether the viewer wants to play", async (t) => {
  const { proxy } = await playing(t);
  const [plan] = proxy.asked(/^POST \/api\/playback-plan$/);
  const body = JSON.parse(plan.body);
  assert.equal("positionSeconds" in body, false);
  assert.equal("wantsToPlay" in body, false);
});

test("the questions about the files and the state of a torrent carry no figure of the link, which the page has measured",
  async (t) => {
    const proxy = new ProxyProcess();
    proxy.measuresLinkIn(250);
    const page = await ViewingPage.load(t, proxy);
    await page.pass(2_000);
    assert.ok(proxy.linkProbes.length > 0, "the link is measured before the film is chosen");
    await page.play({ currentTime: 754 });
    for (const question of ["files", "stats"]) {
      const asked = proxy.asked(new RegExp(`^GET /api/sources/[^/]+/${question}$`));
      assert.ok(asked.length > 0, `${question} is not asked for`);
      const fields = asked.flatMap(({ query }) => [...new URLSearchParams(query).keys()]);
      assert.deepEqual(fields.filter((name) => /link|mbps|sample/i.test(name)), [], question);
    }
  });

test("nothing of a viewing travels as a message of its own, and no request carries a number of the viewing",
  async (t) => {
    const { page, proxy } = await playing(t);
    proxy.viewing.answers = true;
    await page.seek(900);
    await page.pass(3_000);
    assert.deepEqual(proxy.oldForms, []);
    const numbered = proxy.requests.filter(({ query, body }) => /generation/.test(query) || /"generation"/.test(body));
    assert.deepEqual(numbered.map(({ path }) => path), []);
  });

test("a seek loads nothing before its answer, and from its place after it", async (t) => {
  const { page, proxy } = await playing(t);
  await assertNothingLoads(page, proxy, () => page.seek(900));
  const asked = proxy.segments.length;
  proxy.viewing.answer();
  await page.until(() => proxy.segments.length > asked, "the loading goes on after the answer");
  assert.equal(proxy.segments[asked], segmentAt(900));
});

test("a change of soundtrack during the wait loads nothing before the answer", async (t) => {
  const { page, proxy } = await playing(t);
  await assertNothingLoads(page, proxy, async () => {
    await page.seek(900);
    await page.selectAudioTrack(1);
  });
  const asked = proxy.segments.length;
  proxy.viewing.answer();
  await page.until(() => proxy.segments.length > asked, "the loading goes on after the answer");
  assert.ok(proxy.segments[asked] >= segmentAt(900));
});

test("the recovery of the player from an error loads nothing before the answer", async (t) => {
  const { page, proxy } = await playing(t);
  await assertNothingLoads(page, proxy, async () => {
    await page.seek(900);
    page.players.at(-1).fail("fragLoadError", { canRetry: true });
  });
  const asked = proxy.segments.length;
  proxy.viewing.answer();
  await page.until(() => proxy.segments.length > asked, "the loading goes on after the answer");
});

test("a reconnect that keeps the player loads nothing before the answer", async (t) => {
  const { page, proxy } = await playing(t);
  await page.pass(1_000);
  const next = new ProxyProcess({ answers: false });
  next.sessions.add(proxy.sessionId);
  await assertNothingLoads(page, next, () => page.lose(next));
  next.viewing.answer();
  await page.until(() => next.media.length > 0, "the loading goes on after the answer");
  assert.deepEqual(next.sessionStarts, [], "the session is still there");
});

test("a session made again under the kept player starts after the answer, and nothing is loaded before it", async (t) => {
  const { page } = await playing(t);
  const restarted = new ProxyProcess({ answers: false });
  await assertNothingLoads(page, restarted, () => page.lose(restarted));
  restarted.viewing.answer();
  await page.until(() => restarted.media.length > 0, "the loading goes on after the answer");
  assert.equal(restarted.sessionStarts.length, 1);
  assert.ok(restarted.sessionStarts[0].at <= restarted.media[0].at);
  assert.equal(page.players.length, 1, "the player was kept");
});

test("a part the proxy can give no more makes a seek at the picture's place, and the film is loaded again after its answer", async (t) => {
  const { page, proxy } = await playing(t);
  const { id } = proxy.viewing.seek;
  const giveAgain = losesPart(proxy);
  await page.until(() => proxy.viewing.seek.id !== id, "the page writes a seek", 90_000);
  giveAgain();
  const { seek } = proxy.viewing;
  const [report] = proxy.viewing.reports.filter(({ seekId }) => seekId === seek.id);
  assert.equal(report?.positionSeconds, seek.positionSeconds, "a report with the seek, at its place");
  const asked = proxy.media.length;
  await page.pass(1_000);
  assert.equal(proxy.media.length, asked, "nothing is loaded before the answer");
  assert.deepEqual(page.linesOf(/ended without an answer; not reloading/), []);
  proxy.viewing.answer();
  await page.until(() => proxy.media.slice(asked).some(({ path }) => path.endsWith(".m3u8")), "the film is loaded again from its playlist on");
});

test("a seek of the viewer while the page waits to load the film again takes its place", async (t) => {
  const { page, proxy } = await playing(t);
  const { id } = proxy.viewing.seek;
  const giveAgain = losesPart(proxy);
  await page.until(() => proxy.viewing.seek.id !== id, "the page writes a seek", 90_000);
  giveAgain();
  await page.seek(900);
  const asked = proxy.media.length;
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 900 && page.video.readyState >= 2, "the film plays at the viewer's place");
  await page.pass(2_000);
  assert.deepEqual(proxy.media.slice(asked).filter(({ path }) => path.endsWith(".m3u8")), [], "the film is not loaded again");
  assert.equal(page.starts.at(-1), 900);
});

test("a load the player drops while it waits is never sent", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(900);
  const asked = proxy.segments.length;
  const player = page.players.at(-1);
  player.startLoad(5_000);
  await settled();
  player.stopLoad();
  proxy.viewing.answer();
  await page.pass(3_000);
  assert.ok(proxy.segments.length > asked, "the seek loads after its answer");
  assert.equal(proxy.segments.includes(segmentAt(5_000)), false);
});

test("a refused seek offers Retry, and only the answer to the seek of Retry loads again", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(900);
  const { id } = proxy.viewing.seek;
  const asked = proxy.media.length;
  proxy.viewing.answer({ adopted: false });
  await page.until(() => page.isRetryOffered, "Retry is offered");
  assert.doesNotMatch(page.errors.at(-1), CONNECTION_LOST);
  await page.retry();
  await page.pass(3_000);
  const again = proxy.viewing.seek;
  assert.notEqual(again.id, id);
  assert.equal(again.positionSeconds, 900);
  assert.equal(proxy.media.length, asked, "nothing is loaded before the second answer");
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING", "the film plays after the second answer");
  assert.equal(proxy.segments.at(-1) >= segmentAt(900), true);
});

test("a refusal at an opening ends it with Retry, which opens the same file at the same place with a new seek", async (t) => {
  const proxy = new ProxyProcess({ answers: false });
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 754 });
  await page.until(() => proxy.viewing.seeks.length > 0, "the first seek reaches the proxy");
  const [{ id }] = proxy.viewing.seeks;
  proxy.viewing.answer({ adopted: false });
  await page.until(() => page.isRetryOffered, "Retry is offered");
  assert.deepEqual(proxy.sessionStarts, []);
  await page.retry();
  await page.until(() => proxy.viewing.seek.id !== id, "Retry writes a new seek");
  assert.equal(proxy.viewing.seek.positionSeconds, 754);
  assert.equal(proxy.viewing.facts.file.fileIndex, 2);
  assert.deepEqual(proxy.sessionStarts, []);
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING", "the film plays");
  assert.equal(proxy.sessionStarts.length, 1);
});

test("a refusal after a reconnect ends the reconnect with Retry, without another attempt or the connection-lost screen",
  async (t) => {
    const { page } = await playing(t);
    const other = new ProxyProcess({ answers: false });
    await page.lose(other);
    await page.until(() => other.viewing.seeks.length > 0, "the seek reaches the proxy of the reconnect");
    other.viewing.answer({ adopted: false });
    await page.until(() => page.isRetryOffered, "Retry is offered");
    await page.pass(20_000);
    assert.equal(page.linesOf(/reconnect attempt \d\/3/).length, 1);
    assert.equal(page.errors.some((text) => CONNECTION_LOST.test(text)), false);
  });

for (const adopted of [true, false]) {
  test(`the answer to the seek before the present one, adopted: ${adopted}, loads nothing and shows no failure`, async (t) => {
    const { page, proxy } = await playing(t);
    await page.seek(500);
    await page.until(() => proxy.viewing.facts.seek?.positionSeconds === 500, "the first seek reaches the proxy");
    const { id } = proxy.viewing.seek;
    await page.seek(900);
    await assertNothingLoads(page, proxy, async () => { proxy.viewing.answer({ id, adopted }); });
    assert.deepEqual(page.errors, []);
  });
}

test("media requests go on while only the control connection is away and cannot be built again", async (t) => {
  const { page, proxy } = await playing(t);
  page.network.opensControl = false;
  page.network.loseControl();
  const asked = proxy.media.length;
  await page.pass(100_000);
  assert.ok(proxy.media.length > asked + 20, "the film is loaded as it plays");
  assert.deepEqual(page.linesOf(/\[dc\] connection lost/), []);
  assert.equal(page.state, "ADVANCING");
});

test("a progress answer that names an earlier seek releases no picture", async (t) => {
  const { page, proxy } = await playing(t);
  const { id: earlier } = proxy.viewing.seek;
  let named = earlier;
  proxy.answerWith(/^GET .*\/progress$/, () => ({ status: 200, body: JSON.stringify({ state: "running", ...proxy.progress, seekId: named }) }));
  await page.seek(900);
  const before = page.linesOf(/seek hold released/).length;
  proxy.viewing.answer();
  await page.pass(6_000);
  assert.ok(proxy.progressReads.length > 0);
  assert.equal(page.linesOf(/seek hold released/).length, before, "an answer to the seek before releases nothing");
  named = proxy.viewing.seek.id;
  await page.until(() => page.linesOf(/seek hold released/).length > before, "the present seek's answer releases the picture");
});

test("two progress answers 409 without an outcome are dropped with one line for the seek", async (t) => {
  const { page, proxy } = await playing(t);
  proxy.answerWith(/^GET .*\/progress$/, () => ({ status: 409, body: JSON.stringify({ error: "superseded" }) }));
  await page.seek(900);
  proxy.viewing.answer();
  const asked = proxy.progressReads.length;
  await page.until(() => proxy.progressReads.length >= asked + 2, "the page asks again");
  assert.deepEqual(page.linesOf(/\[progress\] proxy refused a progress request/),
    ["[progress] proxy refused a progress request (409)"]);
  assert.deepEqual(page.errors, []);
});

test("a progress answer 409 that says why the proxy has no capacity is not written as a refused request", async (t) => {
  const { page, proxy } = await playing(t);
  proxy.answerWith(/^GET .*\/progress$/, () => ({ status: 409,
    body: JSON.stringify({ outcome: "no-capacity", reason: "start-needs-more-room", figures: null }) }));
  await page.seek(900);
  proxy.viewing.answer();
  await page.until(() => page.linesOf(/proxy has no place for this video/).length > 0, "the page takes the refusal");
  assert.deepEqual(page.linesOf(/\[progress\] proxy refused a progress request/), []);
});

const PROGRESS = /^GET .*\/progress$/;
const refusal = { status: 409, body: JSON.stringify({ outcome: "no-capacity", reason: "start-needs-more-room", figures: null }) };
/** Refuses the progress request with this number, and answers every other one for the seek the process has. */
function refusesOne(process, number) {
  process.answerWith(PROGRESS, (request) => (request === process.progressReads[number] ? refusal
    : { status: 200, body: JSON.stringify({ state: "running", ...process.progress, seekId: process.viewing.seek.id }) }));
}
/** The refusals the page has acted on: it looks for another proxy for the viewer. */
const refusalsTaken = (page) => page.linesOf(/proxy has no place for this video/);

/** The film stands for want of media, long after its first frame, and the proxy holds the answer to the poll of that wait. */
async function pollHeldInStall(t) {
  const { page, proxy } = await playing(t);
  await page.seesPictureMove();
  proxy.hold(/^GET \/transcode\/.*segment/);
  await page.until(() => page.state === "STALLED", "the buffer runs dry", 90_000);
  await page.pass(2_000);
  proxy.hold(PROGRESS);
  const asked = proxy.progressReads.length;
  await page.until(() => proxy.progressReads.length > asked, "the wait asks for progress");
  const late = proxy.progressReads.length - 1;
  const answersLate = async () => { proxy.held.splice(-1)[0](); await settled(); };
  return { page, proxy, late, answersLate };
}

test("a poll of a stall refused for want of room sends the page to look for another proxy", async (t) => {
  const { page, proxy, answersLate } = await pollHeldInStall(t);
  proxy.answerWith(PROGRESS, () => refusal);
  await answersLate();
  await page.pass(1_000);
  assert.equal(refusalsTaken(page).length, 1);
});

test("a poll of a stall refused after the viewer has sought elsewhere is dropped", async (t) => {
  const { page, proxy, late, answersLate } = await pollHeldInStall(t);
  refusesOne(proxy, late);
  const starts = proxy.sessionStarts.length;
  await page.seek(900);
  await answersLate();
  await page.pass(1_000);
  assert.deepEqual(refusalsTaken(page), [], "the refusal speaks of the place the viewer has left");
  assert.deepEqual(page.errors, []);
  proxy.viewing.answer();
  proxy.release();
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 900 && page.video.readyState >= 2, "the film goes on at the seek's place");
  assert.equal(proxy.sessionStarts.length, starts, "the output stays");
});

test("after a late refusal the answer to the next poll, made under the new seek, decides", async (t) => {
  const { page, proxy, answersLate } = await pollHeldInStall(t);
  proxy.answerWith(PROGRESS, () => refusal);
  await page.seek(900);
  await answersLate();
  await page.pass(1_000);
  assert.deepEqual(refusalsTaken(page), []);
  const asked = proxy.progressReads.length;
  proxy.viewing.answer();
  await page.until(() => proxy.progressReads.length > asked, "the page asks under the new seek");
  proxy.release();
  await page.until(() => refusalsTaken(page).length === 1, "the refusal of the present place is acted on");
});

for (const seeks of [false, true]) {
  test(`the question of a reconnect that is refused for want of room ${seeks ? "after another seek " : ""}counts as an answer`, async (t) => {
    const { page, proxy } = await playing(t);
    await page.seesPictureMove();
    const next = new ProxyProcess();
    next.sessions.add(proxy.sessionId);
    refusesOne(next, 0);
    next.hold(PROGRESS);
    await page.lose(next);
    await page.until(() => next.progressReads.length === 1, "the reconnect asks whether the session is there");
    if (seeks) await page.seek(900);
    next.release();
    await page.until(() => page.linesOf(/reconnect: seamless resume/).length === 1, "the reconnect goes on with the session");
    assert.deepEqual(next.sessionStarts, [], "the session is not taken for gone");
    assert.equal(page.players.length, 1);
  });
}

// --- what prepares a soundtrack or a quality ---------------------------------------------------------------------------

const THREE_TRACKS = [{ id: 0, name: "English" }, { id: 1, name: "Russian" }, { id: 2, name: "German" }];

/** The page with a film of three soundtracks and three qualities playing at 100 s, and the proxy silent about seeks. */
async function playingWithChoices(t) {
  const proxy = new ProxyProcess();
  proxy.film.audioTracks = THREE_TRACKS.map(({ id }) => ({ index: id, codec: "aac", language: "eng" }));
  const page = await ViewingPage.load(t, proxy);
  Object.assign(page, { audioTracks: THREE_TRACKS, heights: [720, 480, 360] });
  await page.play({ currentTime: 100 });
  proxy.viewing.answers = false;
  return { page, proxy };
}

const preparing = [
  { what: "soundtrack", outputs: ["a/1", "a/2"], choose: async (page, proxy, output) => { await page.selectAudioTrack(Number(output.slice(2))); } },
  { what: "quality", outputs: ["v/480", "v/360"], choose: async (page, proxy, output) => {
    proxy.asksForHeight(Number(output.slice(2)));
    await settled();
  } }
];

for (const { what, outputs: [first, second], choose } of preparing) {
  test(`a ${what} chosen while a seek waits is prepared after the answer, at the seek's place`, async (t) => {
    const { page, proxy } = await playingWithChoices(t);
    await page.seek(900);
    await choose(page, proxy, first);
    await page.pass(3_000);
    assert.deepEqual(proxy.preparations, [], "nothing is prepared before the answer");
    proxy.viewing.answer();
    await page.pass(1_000);
    assert.deepEqual(proxy.preparations, [{ output: first, position: 900 }]);
  });

  test(`a ${what} chosen before another seek is prepared at the place of the last one`, async (t) => {
    const { page, proxy } = await playingWithChoices(t);
    await page.seek(900);
    await choose(page, proxy, first);
    await page.seek(1_500);
    await page.pass(1_000);
    proxy.viewing.answer();
    await page.pass(1_000);
    assert.deepEqual(proxy.preparations, [{ output: first, position: 1_500 }]);
  });

  test(`of two choices of a ${what} made while a seek waits only the last is prepared`, async (t) => {
    const { page, proxy } = await playingWithChoices(t);
    await page.seek(900);
    await choose(page, proxy, first);
    await page.pass(500);
    await choose(page, proxy, second);
    await page.pass(500);
    proxy.viewing.answer();
    await page.pass(1_000);
    assert.deepEqual(proxy.preparations, [{ output: second, position: 900 }]);
  });

  for (const [way, leave] of [["back to the choice of a source", (page) => page.leave()], ["to another file", (page) => page.selectFile(3)]]) {
    test(`a ${what} chosen while a seek waits is never prepared once the viewer has gone ${way}`, async (t) => {
      const { page, proxy } = await playingWithChoices(t);
      await page.seek(900);
      const { id } = proxy.viewing.seek;
      await choose(page, proxy, first);
      await page.pass(500);
      await leave(page);
      proxy.viewing.answer({ id });
      proxy.viewing.answers = true;
      await page.pass(5_000);
      assert.deepEqual(proxy.preparations, []);
    });
  }

  test(`a ${what} held by a seek names the seek's place when the element has lost its media meanwhile`, async (t) => {
    const { page, proxy } = await playingWithChoices(t);
    await page.seek(900);
    await choose(page, proxy, first);
    await page.pass(3_000);
    page.video.duration = Number.NaN;
    page.video.currentTime = 0;
    proxy.viewing.answer();
    await page.pass(1_000);
    assert.deepEqual(proxy.preparations, [{ output: first, position: 900 }]);
  });

  test(`a ${what} chosen while no seek waits is prepared where the film plays`, async (t) => {
    const { page, proxy } = await playingWithChoices(t);
    await page.pass(20_000);
    const { currentTime } = page.video;
    assert.ok(currentTime > 115, "the film has moved on from the place of its seek");
    await choose(page, proxy, first);
    await page.pass(1_000);
    const [{ output, position }, ...more] = proxy.preparations;
    assert.deepEqual([output, more], [first, []]);
    assert.ok(Math.abs(position - currentTime) < 1, `prepared at ${position}, played at ${currentTime}`);
  });
}

// --- a seek while the soundtrack is stated again -----------------------------------------------------------------------

/** The page playing with the second soundtrack chosen. */
async function playingWithSoundtrack(t) {
  const { page, proxy } = await playingWithChoices(t);
  await page.selectAudioTrack(1);
  await page.pass(1_000);
  assert.deepEqual(proxy.preparations.map(({ output }) => output), ["a/1"]);
  return { page, proxy };
}

/** A process of the reconnect which answers no seek by itself and holds the progress requests. */
function holdingProgress({ hasSession = true } = {}) {
  const process = new ProxyProcess({ answers: false });
  if (hasSession) process.sessions.add(process.sessionId);
  process.hold(PROGRESS);
  return process;
}

/** The first seek of the new connection is answered; the viewer seeks while the progress request is open, then it is answered. */
async function seekWhileProgressIsOpen(page, process) {
  await page.until(() => process.viewing.seeks.length > 0, "the new connection has the viewer's store", 30_000);
  process.viewing.answer();
  await page.until(() => process.progressReads.length > 0, "the progress request is open");
  await page.seek(900);
  await page.until(() => process.viewing.seek.positionSeconds === 900, "the seek reaches the proxy");
  process.release();
  await page.pass(3_000);
}

/** Only the last statement, after the answer, and at the seek's place. */
async function assertStatedAfterAnswer(page, process) {
  process.viewing.answer();
  await page.until(() => process.preparations.length > 0, "the soundtrack is stated after the answer");
  await page.pass(1_000);
  assert.deepEqual(process.preparations, [{ output: "a/1", position: 900 }]);
}

const assertWaitSaidOnce = (page) => { assert.equal(page.linesOf(/soundtrack: waits/).length, 1, "the wait is said once"); };

test("a seek while the soundtrack is stated again after a reconnect holds the statement until it is adopted",
  async (t) => {
    const { page } = await playingWithSoundtrack(t);
    const next = holdingProgress();
    await page.lose(next);
    await seekWhileProgressIsOpen(page, next);
    assert.deepEqual(next.preparations, [], "nothing is prepared before the answer");
    await assertStatedAfterAnswer(page, next);
    assertWaitSaidOnce(page);
  });

test("a seek while the soundtrack is stated on a second connection holds the statement until that connection adopts it",
  async (t) => {
    const { page, proxy } = await playingWithSoundtrack(t);
    const other = holdingProgress();
    page.network.process = other;
    // Only the control connection still delivers: the page raises a second connection beside the first.
    for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
      if (channel.label !== "proxy-control") channel.isSilent = true;
    }
    await seekWhileProgressIsOpen(page, other);
    assert.deepEqual(other.preparations, [], "nothing is prepared before the answer");
    proxy.viewing.answer();
    await page.pass(1_000);
    assert.deepEqual(other.preparations, [], "an answer on the first connection is none on the second");
    await assertStatedAfterAnswer(page, other);
    assertWaitSaidOnce(page);
  });

test("a second connection that waits to state the soundtrack is closed when delivery resumes on the first", async (t) => {
  const { page, proxy } = await playingWithSoundtrack(t);
  const other = holdingProgress();
  page.network.process = other;
  const first = page.network.peers.flatMap(({ channels }) => channels).filter((channel) => channel.label !== "proxy-control");
  for (const channel of first) channel.isSilent = true;
  await seekWhileProgressIsOpen(page, other);
  assert.deepEqual(other.preparations, [], "nothing is prepared before the answer");
  const trial = () => page.network.open("media").filter((channel) => channel.process === other);
  assert.equal(trial().length, 1, "the second connection is up");
  proxy.viewing.answer();
  for (const channel of first) channel.isSilent = false;
  await page.pass(5_000);
  assert.deepEqual([trial().length, other.preparations], [0, []]);
});

test("a seek while the soundtrack is stated for a session made again holds the statement until it is adopted",
  async (t) => {
    const { page } = await playingWithSoundtrack(t);
    const restarted = holdingProgress({ hasSession: false });
    await page.lose(restarted);
    await seekWhileProgressIsOpen(page, restarted);
    assert.deepEqual(restarted.preparations, [], "nothing is prepared before the answer");
    await assertStatedAfterAnswer(page, restarted);
    assert.equal(page.players.length, 1, "the player was kept");
  });

test("a seek while the start of a session made again is open holds the statement of the soundtrack until it is adopted",
  async (t) => {
    const { page } = await playingWithSoundtrack(t);
    const restarted = new ProxyProcess();
    restarted.hold(/^POST \/api\/transcode-sessions$/);
    await page.lose(restarted);
    await page.until(() => restarted.sessionStarts.length === 1, "the session is being made again");
    restarted.viewing.answers = false;
    await page.seek(900);
    await page.until(() => restarted.viewing.seek.positionSeconds === 900, "the seek reaches the proxy");
    restarted.release();
    await page.pass(3_000);
    assert.deepEqual(restarted.preparations, [], "nothing is prepared before the answer");
    await assertStatedAfterAnswer(page, restarted);
    assertWaitSaidOnce(page);
    assert.equal(page.players.length, 1, "the player was kept");
  });

// --- the soundtrack stated again without a seek meanwhile --------------------------------------------------------------

const PLAYLIST = /^GET \/transcode\/.*\.m3u8$/;

/** The player moves on by itself and no timer of the page runs, so the page has reported no later place than before. */
const playsOn = (page) => {
  page.video.hold(100, 300);
  page.video.pass(10_000);
};

/**
 * Each way the soundtrack is stated again, with no seek after it began. Each returns the process that is asked and the place the
 * statement is made for: the last seek is at 100 s and the player is elsewhere.
 */
const WITHOUT_A_SEEK = [
  { way: "after a reconnect", state: async (page) => {
    page.video.hold(100, 300);
    await page.pass(20_000);
    const resumesAt = page.video.currentTime;
    await page.lose(null);
    await page.pass(10_000);
    assert.ok(page.video.currentTime > resumesAt + 5, "the film plays on from the buffer while no connection is there");
    const process = new ProxyProcess();
    process.sessions.add(process.sessionId);
    page.network.arrive(process);
    return { process, place: resumesAt };
  } },
  { way: "on a second connection", state: async (page) => {
    await page.pass(20_000);
    const process = holdingProgress();
    page.network.process = process;
    for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
      if (channel.label !== "proxy-control") channel.isSilent = true;
    }
    await page.until(() => process.viewing.seeks.length > 0, "the second connection has the viewer's store", 60_000);
    process.viewing.answer();
    await page.until(() => process.progressReads.length > 0, "the progress request is open", 60_000);
    playsOn(page);
    const place = page.video.currentTime;
    process.release();
    return { process, place };
  } },
  { way: "for a session made again", state: async (page) => {
    await page.pass(20_000);
    const process = new ProxyProcess();
    process.hold(PLAYLIST);
    await page.lose(process);
    await page.until(() => process.asked(PLAYLIST).length > 0, "the start of the session made again is open", 60_000);
    // The player has moved on since the page's report of the start.
    playsOn(page);
    const place = page.video.currentTime;
    process.release();
    await settled(200);
    return { process, place };
  } }
];

/** The page after the soundtrack has been stated again in this way. */
async function statedWithoutASeek(t, state) {
  const { page } = await playingWithSoundtrack(t);
  const { process, place } = await state(page);
  await page.until(() => process.preparations.length > 0, "the soundtrack is stated again", 60_000);
  assert.ok(place > 110, `the place ${place} is not that of the seek at 100 s`);
  return { page, process, place };
}

for (const { way, state } of WITHOUT_A_SEEK) {
  test(`a soundtrack stated again ${way} with no seek meanwhile names the place it was made for`, async (t) => {
    const { process, place } = await statedWithoutASeek(t, state);
    const [{ output, position }] = process.preparations;
    assert.equal(output, "a/1");
    assert.ok(Math.abs(position - place) < 1, `stated at ${position}, made for ${place}`);
  });

  test(`a soundtrack stated again ${way} under an answered seek says nothing of waiting`, async (t) => {
    const { page } = await statedWithoutASeek(t, state);
    assert.deepEqual(page.linesOf(/soundtrack: waits/), []);
  });
}

test("a seek a wait has ended without an answer holds no picture", async (t) => {
  const { page, proxy } = await playing(t);
  await page.seek(500);
  await page.seek(900);
  proxy.viewing.answer();
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays on at the later place");
  assert.ok(page.video.currentTime >= 900);
  assert.equal(page.linesOf(/\[seek\] wait id=\S+ ended=superseded/).length > 0, true);
});
