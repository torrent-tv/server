/**
 * @file The soundtrack as a fact of the viewer's store (torrent-tv/meta#574, AC 3.6): the track the viewer listens to and whether
 * this browser plays it as it is, written with each session start and at a switch in place, and by nothing else. The whole page
 * runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const PLAN = /^POST \/api\/playback-plan$/;
const START = /^POST \/api\/transcode-sessions$/;
const PREPARATION = /^GET \/transcode\/.*\/a\/\d+\/warm$/;
/** The page copies the first to the browser, and has the second re-encoded. */
const [PLAYED, NOT_PLAYED] = ["aac", "dts"];

/** The page with a proxy whose film has a soundtrack of each of these codecs; undefined is one the proxy cannot name. */
async function pageWith(t, codecs, options) {
  const proxy = new ProxyProcess(options);
  proxy.film.audioTracks = codecs.map((codec, index) => ({ index, codec, language: "eng" }));
  const page = await ViewingPage.load(t, proxy);
  t.after(stopNetReporter);
  page.audioTracks = codecs.map((_codec, id) => ({ id, name: `Track ${id}` }));
  return { page, proxy };
}
async function playingWith(t, codecs) {
  const { page, proxy } = await pageWith(t, codecs);
  await page.play({ currentTime: 100 });
  return { page, proxy };
}
const switches = (page) => page.linesOf(/switched in place/).length;
const statedBy = ({ body }) => {
  const { audioTrackIndex = 0, transcodeAudio } = JSON.parse(body);
  return { trackIndex: audioTrackIndex, browserPlays: !transcodeAudio };
};

// --- a session start ----------------------------------------------------------------------------------------------------

for (const { codec, browserPlays } of [{ codec: PLAYED, browserPlays: true }, { codec: NOT_PLAYED, browserPlays: false }]) {
  test(`an opening writes its track, played as it is: ${browserPlays}, before it waits for the answer to the seek`, async (t) => {
    const { page, proxy } = await pageWith(t, [codec], { answers: false });
    proxy.hold(PLAN);
    await page.open({ currentTime: 100 });
    await page.until(() => proxy.held.length === 1, "the plan is asked for");
    assert.equal(proxy.viewing.facts.file?.fileIndex, 2, "the store is open");
    assert.deepEqual(proxy.viewing.soundtracks, [], "the tracks are not known before the plan");
    proxy.release();
    await page.pass(3_000);
    assert.deepEqual(proxy.sessionStarts, []);
    assert.deepEqual(proxy.viewing.soundtracks, [{ trackIndex: 0, browserPlays }]);
    proxy.viewing.answer();
    await page.until(() => proxy.sessionStarts.length === 1, "the session is asked for");
    assert.deepEqual(statedBy(proxy.sessionStarts[0]), { trackIndex: 0, browserPlays }, "the start says the same");
  });
}

test("a soundtrack that needs a session of its own is written before that session is asked for", async (t) => {
  const { page, proxy } = await pageWith(t, [PLAYED, NOT_PLAYED]);
  // The film has one soundtrack for the player, so another one is another session.
  page.audioTracks = [{ id: 0, name: "Track 0" }];
  await page.play({ currentTime: 100 });
  proxy.hold(START);
  await page.selectAudioTrack(1);
  await page.until(() => proxy.sessionStarts.length === 2, "the second session is asked for");
  assert.deepEqual(proxy.viewing.soundtracks.map(({ trackIndex }) => trackIndex), [0, 1]);
  assert.deepEqual(proxy.viewing.soundtracks.at(-1), statedBy(proxy.sessionStarts[1]));
});

test("of two soundtracks of one language the chosen one stays in a session opened again, and the next episode looks the choice up", async (t) => {
  const { page, proxy } = await pageWith(t, [PLAYED]);
  const inLanguages = (...languages) => languages.map((language, index) => ({ index, codec: PLAYED, language }));
  proxy.film.audioTracks = inLanguages("rus", "eng", "eng");
  // The film has one soundtrack for the player, so another one is another session.
  page.audioTracks = [{ id: 0, name: "Track 0" }];
  await page.play({ currentTime: 100 });
  await page.selectAudioTrack(2);
  await page.until(() => proxy.sessionStarts.length === 2, "the session is opened again");
  assert.equal(statedBy(proxy.sessionStarts[1]).trackIndex, 2, "the second of the two plays");
  await page.until(() => page.state === "ADVANCING", "the film plays");
  // The next episode has the chosen language at another place than the track it opens on.
  proxy.film.audioTracks = inLanguages("rus", "eng");
  await page.selectFile(3);
  await page.until(() => proxy.sessionStarts.length === 3, "the next episode is asked for");
  assert.equal(statedBy(proxy.sessionStarts[2]).trackIndex, 1);
});

// --- a switch in place --------------------------------------------------------------------------------------------------

test("a soundtrack chosen in place is written when the player has switched to it, and not while it is prepared", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED]);
  proxy.hold(PREPARATION);
  await page.selectAudioTrack(1);
  await page.until(() => proxy.held.length === 1, "the track is being prepared");
  await page.pass(3_000);
  assert.deepEqual(proxy.viewing.facts.soundtrack, { trackIndex: 0, browserPlays: true });
  proxy.release();
  await page.until(() => switches(page) === 1, "the player switches");
  assert.deepEqual(proxy.viewing.soundtracks, [{ trackIndex: 0, browserPlays: true }, { trackIndex: 1, browserPlays: false }]);
});

for (const { opened, browserPlays } of [{ opened: PLAYED, browserPlays: true }, { opened: NOT_PLAYED, browserPlays: false }]) {
  test(`a switch to a track of an unknown codec keeps whether the browser plays it: ${browserPlays}`, async (t) => {
    const { page, proxy } = await playingWith(t, [opened, undefined]);
    await page.selectAudioTrack(1);
    await page.until(() => switches(page) === 1, "the player switches");
    assert.deepEqual(proxy.viewing.facts.soundtrack, { trackIndex: 1, browserPlays });
  });
}

test("a player that settles on another track than the chosen one has that track written, with what was known before", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED, PLAYED]);
  page.settlesOnTrack = 2;
  await page.selectAudioTrack(1);
  await page.until(() => switches(page) === 1, "the player switches");
  assert.deepEqual(proxy.viewing.facts.soundtrack, { trackIndex: 2, browserPlays: true });
});

// --- what writes nothing ------------------------------------------------------------------------------------------------

test("a soundtrack the proxy refuses to prepare is never written", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED]);
  proxy.answerWith(PREPARATION, () => problemAnswer(500, null, { detail: "no such encoder" }));
  await page.selectAudioTrack(1);
  await page.until(() => page.linesOf(/audio preparation ended/).length === 1, "the choice fails");
  await page.pass(1_000);
  assert.deepEqual(proxy.viewing.soundtracks, [{ trackIndex: 0, browserPlays: true }]);
});

test("a choice the viewer takes back before the track is ready is never written", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED]);
  proxy.hold(PREPARATION);
  await page.selectAudioTrack(1);
  await page.until(() => proxy.held.length === 1, "the track is being prepared");
  await page.selectAudioTrack(0);
  proxy.release();
  await page.pass(3_000);
  assert.deepEqual(proxy.viewing.soundtracks, [{ trackIndex: 0, browserPlays: true }]);
});

test("a choice replaced by a later one before its track is ready is never written", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED, PLAYED]);
  proxy.hold(PREPARATION);
  await page.selectAudioTrack(1);
  await page.until(() => proxy.held.length === 1, "the first choice is being prepared");
  await page.selectAudioTrack(2);
  proxy.release();
  await page.until(() => switches(page) === 1, "the player switches");
  await page.pass(1_000);
  assert.deepEqual(proxy.viewing.soundtracks, [{ trackIndex: 0, browserPlays: true }, { trackIndex: 2, browserPlays: true }]);
});

test("a connection lost while a soundtrack is prepared brings the next proxy the one the viewer listens to", async (t) => {
  const { page, proxy } = await playingWith(t, [PLAYED, NOT_PLAYED]);
  proxy.hold(PREPARATION);
  await page.selectAudioTrack(1);
  await page.until(() => proxy.held.length === 1, "the track is being prepared");
  const next = new ProxyProcess();
  next.sessions.add(proxy.sessionId);
  await page.lose(next);
  await page.until(() => next.viewing.factsAtAnswers.length === 1, "the next proxy answers the seek");
  assert.deepEqual(next.viewing.factsAtAnswers[0].soundtrack, { trackIndex: 0, browserPlays: true });
});
