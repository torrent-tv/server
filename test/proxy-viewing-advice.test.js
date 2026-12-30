import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { SESSION_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

// The proxy tells the page its advice and the sessions it has in its store, and the page asks for neither
// (torrent-tv/meta#539, torrent-tv/meta#574). Two things are checked: the whole page, over fakes of the browser and of the
// proxy, acts on both for the sessions it holds, and a held session sends no request to `/progress` on a timer.

const flush = () => new Promise(resolve => setImmediate(resolve));
const WARM = /^GET \/transcode\/.*\/warm$/;
const adviceLines = page => page.linesOf(/proxy advice/);
const goneLines = page => page.linesOf(/transcode-session gone/);
const PLAYING = "the film plays";
const plays = page => page.state === "ADVANCING" && page.video.readyState >= 2;

/** The page with the film playing at 100 s, in its first quality of three, and each `SESSION_EVENTS.GONE` it dispatched. */
async function playing(t, { tellsSessions = true } = {}) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  page.heights = [720, 480, 360];
  const gone = [];
  document.addEventListener(SESSION_EVENTS.GONE, ({ detail }) => { gone.push(detail); });
  await page.play({ currentTime: 100 });
  proxy.tellsSessions = tellsSessions;
  return { page, proxy, gone };
}

test("the page prepares the quality the proxy asks for, at the place the film plays", async t => {
  const { page, proxy } = await playing(t);
  proxy.asksForHeight(480);
  await page.pass(1_000);
  const [{ output, position }, ...more] = proxy.preparations;
  assert.deepEqual([output, more], ["v/480", []]);
  assert.ok(Math.abs(position - page.video.currentTime) < 2, `prepared at ${position}, played at ${page.video.currentTime}`);
});

test("advice that says no more than the height and its urgency is followed", async t => {
  const { page, proxy } = await playing(t);
  proxy.viewing.write({ advice: { sessionId: proxy.sessionId, requestedHeight: 480, requestedUrgent: true } });
  await page.pass(1_000);
  assert.deepEqual(proxy.preparations.map(({ output }) => output), ["v/480"]);
});

test("the page drops the move it prepares when the proxy takes the question back", async t => {
  const { page, proxy } = await playing(t);
  proxy.hold(WARM);
  proxy.asksForHeight(480);
  await page.pass(1_000);
  assert.equal(proxy.preparations.length, 1, "the move is being prepared");
  proxy.asksForHeight(0);
  await page.pass(500);
  assert.equal(page.linesOf(/no longer asks for 480p; dropping the move/).length, 1);
  proxy.release();
  await page.pass(5_000);
  assert.deepEqual(proxy.segments.length > 0 && proxy.media.filter(({ path }) => /\/v\/480\/segment/.test(path)), []);
});

test("the page takes the proxy's judgement of the output from the advice", async t => {
  const { page, proxy } = await playing(t);
  proxy.viewing.write({ advice: { sessionId: proxy.sessionId, requestedHeight: 0, requestedUrgent: false, servingVerdict: { verdict: "does not fit" } } });
  await page.pass(500);
  assert.equal(page.linesOf(/the proxy judged this output "does not fit"/).length, 1);
});

test("advice that changed while the control connection was away is followed once it is back, without a request for it", async t => {
  const { page, proxy } = await playing(t);
  page.network.opensControl = false;
  page.network.loseControl();
  await page.pass(500);
  proxy.asksForHeight(480);
  await page.pass(500);
  assert.deepEqual(proxy.preparations, []);
  const asked = proxy.progressReads.length;
  page.network.opensControl = true;
  await page.until(() => proxy.preparations.length > 0, "the quality is prepared");
  assert.deepEqual(proxy.preparations.map(({ output }) => output), ["v/480"]);
  assert.equal(proxy.progressReads.length, asked);
});

test("advice for a session the page does not hold changes nothing", async t => {
  const { page, proxy } = await playing(t);
  proxy.asksForHeight(480, "another-session");
  await page.pass(1_000);
  assert.deepEqual(proxy.preparations, []);
  assert.deepEqual(adviceLines(page), []);
});

test("each change of the advice is logged once, also over a control connection that is made again", async t => {
  const { page, proxy } = await playing(t);
  proxy.asksForHeight(480);
  await page.pass(500);
  assert.equal(adviceLines(page).length, 1);
  page.network.loseControl();
  await page.pass(3_000);
  assert.ok(page.network.open("control").length > 0, "the control connection is back");
  assert.equal(adviceLines(page).length, 1);
  proxy.asksForHeight(0);
  await page.pass(500);
  assert.equal(adviceLines(page).length, 2);
});

test("advice given before the page has its session is taken once it has", async t => {
  const proxy = new ProxyProcess();
  proxy.hold(/^POST \/api\/transcode-sessions$/);
  const page = await ViewingPage.load(t, proxy);
  await page.open({ currentTime: 100 });
  await page.until(() => proxy.held.length === 1, "the session is asked for");
  proxy.asksForHeight(480);
  await page.pass(500);
  assert.deepEqual(adviceLines(page), [], "the page holds no session yet");
  proxy.release();
  await page.until(() => plays(page), PLAYING);
  assert.equal(adviceLines(page).length, 1);
  assert.match(adviceLines(page)[0], /"requestedHeight":480/);
});

test("advice given while an ended session is started again after a reconnect is followed once it is", async t => {
  const { page, proxy } = await playing(t);
  await page.lose();
  proxy.dropSessions();
  proxy.hold(/^POST \/api\/transcode-sessions$/);
  page.network.arrive(proxy);
  await page.until(() => proxy.held.length === 1, "the session is started again");
  proxy.asksForHeight(480);
  await page.pass(500);
  assert.deepEqual(proxy.preparations, [], "the page holds no session");
  proxy.release();
  await page.until(() => proxy.preparations.length > 0, "the quality is prepared");
  assert.equal(proxy.preparations[0].output, "v/480");
});

test("a held session that leaves the proxy's store is forgotten with one GONE and rebuilt where the film was", async t => {
  const { page, proxy, gone } = await playing(t);
  const [, ...before] = proxy.sessionStarts;
  assert.deepEqual(before, []);
  const at = page.video.currentTime;
  proxy.dropSessions();
  await page.until(() => proxy.sessionStarts.length === 2, "the session is started again");
  await page.until(() => plays(page), PLAYING);
  assert.deepEqual(gone, [{ sessionId: proxy.sessionId }]);
  assert.ok(page.video.currentTime >= at && page.video.currentTime < at + 5, `${page.video.currentTime} after ${at}`);
  assert.equal(goneLines(page).length, 1);
  assert.match(goneLines(page)[0], new RegExp(`transcode-session gone id="${proxy.sessionId.slice(0, 8)}"$`));
});

test("another session that leaves the proxy's store ends nothing on the page", async t => {
  const { page, proxy, gone } = await playing(t);
  proxy.viewing.write({ sessions: [proxy.sessionId, "another-session"] });
  await page.pass(500);
  proxy.viewing.write({ sessions: [proxy.sessionId] });
  await page.pass(2_000);
  assert.deepEqual(gone, []);
  assert.equal(proxy.sessionStarts.length, 1);
});

// AC 4.1
test("a held session that ends together with another one is told gone and rebuilt", async t => {
  const { page, proxy, gone } = await playing(t);
  proxy.viewing.write({ sessions: ["another-session", proxy.sessionId] });
  await page.pass(500);
  proxy.viewing.write({ sessions: [] });
  await page.until(() => proxy.sessionStarts.length === 2, "the session is started again");
  assert.deepEqual(gone, [{ sessionId: proxy.sessionId }]);
});

for (const [what, lose] of [
  ["the control connection", page => { page.network.loseControl(); }],
  ["the whole connection", page => page.lose()]
]) {
  test(`a session that ended while ${what} was away is told gone once and rebuilt when it is back`, async t => {
    const { page, proxy, gone } = await playing(t);
    page.network.opensControl = false;
    await lose(page);
    await page.pass(500);
    proxy.dropSessions();
    await page.pass(500);
    assert.deepEqual(gone, []);
    page.network.opensControl = true;
    page.network.arrive(proxy);
    await page.until(() => proxy.sessionStarts.length === 2, "the session is started again");
    await page.until(() => plays(page), PLAYING);
    await page.pass(3_000);
    assert.deepEqual(gone, [{ sessionId: proxy.sessionId }]);
    assert.equal(proxy.sessionStarts.length, 2);
  });
}

test("a restarted proxy whose store has not the held session is asked for its progress, and nothing is told gone", async t => {
  const { page, gone } = await playing(t);
  const next = new ProxyProcess();
  next.tellSessions();
  await page.lose(next);
  await page.until(() => next.sessionStarts.length === 1, "the session is started again");
  await page.until(() => plays(page), PLAYING);
  assert.deepEqual(gone, []);
  assert.ok(next.journal.indexOf(`GET /api/transcode-sessions/${next.sessionId}/progress`) >= 0 &&
    next.progressReads[0].at <= next.sessionStarts[0].at, "the progress is asked for before the start");
});

test("a session the page released and started again under the same id is not taken for ended by a late value", async t => {
  const { page, proxy, gone } = await playing(t, { tellsSessions: false });
  await page.failPlayer();
  await page.until(() => page.isRetryOffered, "Retry is offered");
  await page.retry();
  await page.until(() => proxy.sessionStarts.length === 2 && plays(page), PLAYING);
  assert.ok(page.linesOf(/transcode-session release/).length > 0, "the page released the first one");
  proxy.viewing.write({ sessions: [] });
  await page.pass(500);
  proxy.viewing.write({ sessions: [proxy.sessionId] });
  await page.pass(2_000);
  assert.deepEqual(gone, []);
  assert.equal(proxy.sessionStarts.length, 2);
  proxy.viewing.write({ sessions: [] });
  await page.pass(500);
  assert.deepEqual(gone, [{ sessionId: proxy.sessionId }], "the end of the one it holds is told");
});

/** A transport that answers a session create and a playlist and records every request. */
function recordingTransport(requests) {
  const answer = body => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body))
  });
  return {
    isHttp: false,
    baseUrl: "https://proxy.invalid",
    url: path => `https://proxy.invalid${path}`,
    async fetch(path, options = {}) {
      requests.push({ method: options.method ?? "GET", path });
      if (path === "/api/transcode-sessions") return answer({ sessionId: "held-session", playlistPath: "/transcode/held/index.m3u8" });
      if (path.endsWith("/index.m3u8")) return answer("#EXTM3U\n#EXTINF:2,\nsegment0.m4s\n");
      return answer({});
    }
  };
}

test("a held session sends no request to /progress while the clock runs twenty minutes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const previousDocument = globalThis.document;
  globalThis.document = Object.assign(new EventTarget(), { querySelector: () => null, visibilityState: "visible" });
  const requests = [];
  // A viewer whose seek is answered: nothing the session asks for waits.
  const viewing = { present: { id: "seek-1", positionSeconds: 0, state: "answered" }, set: () => true, place: () => 0,
    whenAnswered: async () => {}, untilAnswered: async () => {}, sessionsReleased() {} };
  const session = new TorrentSession(() => {}, { viewing });
  let reports = 0;
  t.after(() => {
    session.releaseActiveTranscodeSessions({ reason: "test" });
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  });
  await session.tryCreateTranscodeSession(recordingTransport(requests), "source", 0, undefined, false, {
    getBufferLimitSeconds: () => 60, getPositionSeconds: () => { reports += 1; return 0; }
  });
  assert.ok(session.activeTranscodeSessions.has("held-session"), "the session is held");
  const progressRequests = () => requests.filter(request => /\/progress(\?|$)/.test(request.path));
  const progressBefore = progressRequests().length;
  const reportsBefore = reports;
  // Ten minutes of playback and ten of pause (AC-S5), in steps of the former period.
  for (let step = 0; step < 40; step += 1) {
    t.mock.timers.tick(30_000);
    await flush();
  }
  // The page's own report reads the position on a timer too: the clock did run.
  assert.ok(reports > reportsBefore, "the page's other timers fired during the run");
  assert.equal(progressRequests().length - progressBefore, 0, JSON.stringify(progressRequests()));
});

// The names of what the page had for the half-minute request, put together so
// that this file does not contain them.
const retired = [
  ["SESSION_KEEP", "ALIVE_MS"], ["keepAlive", "Timer"], ["#keepSessions", "Alive"], ["SESSION_EVENTS", ".PROGRESS"]
].map(parts => parts.join(""));

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "vendor" ? [] : sourceFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

test("the page has no progress event of the half-minute request to listen for", () => {
  assert.equal("PROGRESS" in SESSION_EVENTS, false);
});

test("nothing in the page names the half-minute request or the progress event it fed", () => {
  const named = [];
  for (const file of sourceFiles(fileURLToPath(new URL("../public", import.meta.url)))) {
    const text = readFileSync(file, "utf8");
    for (const name of retired) if (text.includes(name)) named.push(`${file}: ${name}`);
  }
  assert.deepEqual(named, []);
});
