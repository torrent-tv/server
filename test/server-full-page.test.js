/**
 * @file What the viewer gets when the server has no place for another page (torrent-tv/meta#574, AC 5.1; `server-limits`,
 * "The viewer is told that the server is full"): the whole page over fakes of the browser, the server and two proxies. No socket
 * and no torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { APP_EVENTS } from "../public/shared/events.js";
import { problemAnswer } from "./fixtures/problems.js";
import { PROXY_ID, ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const BOUND = { timeout: 20_000 };

for (const [where, sameNetwork] of [["on the viewer's own network", true], ["on another network", false]]) {
  test(`with a full server and a proxy ${where} the viewer reads that the server is full, and Retry plays the film when it has a place`, { ...BOUND }, async (t) => {
    const permissions = [];
    Object.defineProperty(navigator, "permissions", { configurable: true, value: {
      query: async ({ name }) => {
        permissions.push(name);
        return { state: "prompt" };
      }
    } });
    t.after(() => { delete navigator.permissions; });
    const first = Object.assign(new ProxyProcess(), { sameNetwork });
    const page = await ViewingPage.load(t, first, { pool: [first, new ProxyProcess({ id: "second-proxy" })], isServerFull: true });
    const { offeredTo } = page.network;
    const before = offeredTo.length;
    await page.open();
    await page.until(() => page.errors.length > 0, "the error screen");
    assert.deepEqual(page.errors, ["The server is full, try again."]);
    assert.ok(page.isRetryOffered);
    assert.deepEqual([offeredTo.length - before, new Set(offeredTo)], [1, new Set([PROXY_ID])], "one attempt, and no other proxy is asked");
    assert.deepEqual(permissions, []);

    page.network.isServerFull = false;
    await page.retry();
    await page.until(() => page.state === "ADVANCING", "the film plays");
    assert.deepEqual(permissions, []);
  });
}

/** Where the viewer opens the film, in seconds, and the number of the segment that has this place. */
const PLACE = 100;
const SEGMENT = 25;

for (const [stage, opens, played] of [
  ["before a file was chosen", (page) => page.open({ currentTime: PLACE }), { fileIndex: 2, segment: SEGMENT }],
  ["for a file chosen after another one had failed so", async (page) => {
    page.video.refusesAddresses = true;
    await page.openFromAddress({ currentTime: PLACE, fileIndexes: [2, 3] });
    await page.until(() => page.errors.length === 1, "the error screen of the first file");
    document.dispatchEvent(new CustomEvent(APP_EVENTS.BACK_TO_PLAYLIST));
    await page.selectFile(3);
  }, { fileIndex: 3, segment: 0 }]
]) {
  test(`Retry plays the film when the server was full ${stage} and has a place again`, { ...BOUND }, async (t) => {
    const proxy = new ProxyProcess();
    const page = await ViewingPage.load(t, proxy, { pool: [proxy], isServerFull: true });
    await opens(page);
    await page.until(() => page.isRetryOffered, "the error screen");
    const read = page.errors.map(() => "The server is full, try again.");
    assert.deepEqual([page.errors, proxy.sessionStarts.length], [read, 0]);
    page.network.isServerFull = false;
    await page.retry();
    await page.until(() => page.state === "ADVANCING" && proxy.segments.length > 0, "the film plays after Retry");
    assert.deepEqual({ fileIndex: JSON.parse(proxy.sessionStarts[0].body).fileIndex, segment: proxy.segments[0] }, played);
    assert.deepEqual(page.errors, read);
  });
}

for (const [when, refused] of [
  ["a proxy had no memory for the torrent", /^POST \/api\/sources$/],
  ["a proxy had no memory to convert the film", /^POST \/api\/transcode-sessions$/]
]) {
  test(`when the server is full after ${when}, the viewer reads that the server is full`, BOUND, async (t) => {
    const first = new ProxyProcess();
    const page = await ViewingPage.load(t, first, { pool: [first, new ProxyProcess({ id: "second-proxy" })] });
    // The plan says what another proxy judges the film by, so that the page can ask which one may serve it.
    first.answerWith(/^POST \/api\/playback-plan$/, () => ({ status: 200, body: JSON.stringify({ mode: "hls", audioCodec: "aac",
      videoCodec: "h264", container: "matroska", durationSeconds: first.film.durationSeconds, videoWidth: 1280, videoHeight: 720,
      audioTracks: first.film.audioTracks, subtitleTracks: first.film.subtitleTracks, sidecarSubtitles: [],
      mediaInfoForOffer: { container: "matroska" } }) }));
    first.answerWith(refused, () => {
      page.network.isServerFull = true;
      return problemAnswer(409, "no-capacity", { reason: "start-needs-more-room", figures: null });
    });
    await page.open();
    await page.until(() => page.errors.length > 0, "the error screen");
    assert.deepEqual(page.errors, ["The server is full, try again."]);
    assert.ok(page.isRetryOffered);
  });
}
