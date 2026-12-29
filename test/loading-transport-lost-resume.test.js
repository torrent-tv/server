/**
 * @file Which way a reconnect goes on after a loss (torrent-tv/meta#247, #574): a file that was being opened is opened again from
 * its start position, although the proxy still holds its session, because the loss has ended the opening that would have finished
 * it; a film that was playing goes on from its buffer. The whole page runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const SEGMENT_SECONDS = 4;
const SOUNDTRACK = /^GET \/transcode\/.*\/a\/\d+\/warm$/;
/** The proxy prepares the film and has no forecast yet, so an opening waits. */
const NOT_READY = { playbackReadiness: { version: 1, ready: false, reason: "forecast-missing", delaySeconds: null } };

/** A process that has the session of the one before it, as a proxy does that was only unreachable. */
function sameOutput() {
  const process = new ProxyProcess();
  process.sessions.add(process.sessionId);
  return process;
}
const startOf = ({ sessionStarts }) => JSON.parse(sessionStarts.at(-1).body);

const OPENINGS = [{ name: "the first file", from: 754 }, { name: "another file than the one on screen", from: 0, onScreen: 2 }];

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

/** File 3 is being opened, its session is there, and the page waits for the proxy's forecast. */
async function openingParked(t, { from, onScreen }) {
  const proxy = new ProxyProcess();
  const page = await loadPage(t, proxy);
  if (onScreen) await page.play({ fileIndex: onScreen, currentTime: 120 });
  if (onScreen) emptyWithPlayer(page);
  proxy.progress = NOT_READY;
  if (onScreen) await page.selectFile(3);
  else await page.open({ fileIndex: 3, currentTime: from });
  await page.until(() => proxy.sessionStarts.length > 0 && startOf(proxy).fileIndex === 3, "the session of file 3 is asked for");
  await page.pass(2_000);
  assert.notEqual(page.state, "ADVANCING", "the opening waits");
  emptyWithPlayer(page);
  return page;
}

for (const { name, ...opening } of OPENINGS) {
  test(`a connection lost while ${name} opens opens that file again from its start, though the proxy has the session`, async (t) => {
    const page = await openingParked(t, opening);
    const known = { starts: page.starts.length, shown: page.shown.length };
    const next = sameOutput();
    await page.lose(next);
    await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the file plays");
    assert.equal(page.linesOf(new RegExp(`transport lost during loading — reconnecting \\(file 3, from ${opening.from}s\\)`)).length, 1);
    assert.deepEqual(page.linesOf(/seamless resume/), [], "the player was not left to go on from its buffer");
    assert.equal(next.sessionStarts.length, 1);
    assert.equal(startOf(next).fileIndex, 3);
    assert.equal(next.segments[0], Math.floor(opening.from / SEGMENT_SECONDS));
    assert.equal(page.starts.length, known.starts + 1, "the loading starts once");
    assert.equal(new URL(location.href).searchParams.get("fileIndex"), "3");
    assert.deepEqual(page.shown.slice(known.shown).filter(({ kind }) => kind === "failure" || kind === "error screen"), []);
  });

  test(`the store has the start of ${name} after a loss in its opening, and the session start has no place`, async (t) => {
    const page = await openingParked(t, opening);
    const next = sameOutput();
    await page.lose(next);
    await page.until(() => next.sessionStarts.length === 1, "the file is opened again");
    const { file, seek } = next.viewing.facts;
    assert.equal(file?.fileIndex, 3);
    assert.equal(seek.positionSeconds, opening.from);
    assert.equal("startPositionSeconds" in startOf(next), false);
  });
}

test("a connection lost while a film plays and its session is still there resumes the player from its buffer", async (t) => {
  const proxy = new ProxyProcess();
  const page = await loadPage(t, proxy);
  await page.play({ currentTime: 321.5 });
  await page.selectAudioTrack(1);
  await page.until(() => proxy.asked(SOUNDTRACK).length > 0, "the soundtrack is stated");
  await page.pass(3_000);
  const known = { starts: page.starts.length, players: page.players.length, shown: page.shown.length };
  const next = sameOutput();
  const lostAt = page.video.currentTime;
  await page.lose(next);
  await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
  await page.until(() => next.segments.length > 0, "the loading goes on");
  assert.equal(page.starts.length, known.starts + 1, "the loading starts once");
  assert.equal(page.players.length, known.players);
  assert.deepEqual(next.sessionStarts, []);
  const [restated, ...more] = next.asked(SOUNDTRACK);
  assert.deepEqual(more, [], "the soundtrack is stated once");
  assert.ok(Math.abs(Number(new URLSearchParams(restated.query).get("position")) - lostAt) < 0.01);
  const firstSegment = next.requests.findIndex(({ path }) => /segment-/.test(path));
  assert.ok(firstSegment > next.requests.indexOf(restated), "the soundtrack is stated before the first segment is asked for");
  assert.deepEqual(page.shown.slice(known.shown), []);
  assert.equal(page.state, "ADVANCING");
});
