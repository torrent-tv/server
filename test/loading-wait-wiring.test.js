/**
 * @file The joins between the page's waits and its reports: which of the page's parts are given to the player's start, and what
 * a seek writes with itself and at its answer (torrent-tv/meta#239).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appendService } from "../public/domain/append-service.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

// The page builds the transcode wait inside one large method that needs a
// browser, so these two joins are read from its source, as
// test/prebuffer-supply-line.test.js cuts the page's methods out of it.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the request report names the seek's restating window as the reason streams stopped", () => {
  assert.match(source, /getRequestStreams: \(now\) =>\s*this\.#hlsPlayer\.requestStreams\(now, this\.#seekPosition\.restating \? "seek-restatement" : null\)/);
});

test("the playlist wait shows each progress read through the shared handler for the file being opened, with a stop check bound to its attempt",
  () => {
    assert.match(source, /onTranscodeProgress: \(progress\) =>\s*this\.#showWaitProgress\(progress, fileIndex, \(\) => playerEpoch !== this\.#playbackEpoch\)/);
  });

const bounded = { timeout: 10_000 };

/** The page with a film playing, whose proxy then answers no seek by itself. */
async function playing(t) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 100 });
  proxy.viewing.answers = false;
  return { page, proxy, starts: page.starts.length };
}

/** Makes the next report fail: what it reads throws. */
function failNextReport(t) {
  t.mock.method(appendService, "snapshot", () => { throw new Error("net reporter is down"); }, { times: 1 });
}

const failed = (page) => page.linesOf(/net reporter is down/);
const WITH_THE_SEEK = "[torrent-tv][seek] report with the seek failed: net reporter is down";
const AT_THE_ANSWER = "[torrent-tv][seek] report at the seek answer failed: net reporter is down";

test("a failing report with the seek and a failing report at its answer are each logged once and neither stops loading", bounded,
  async (t) => {
    const { page, proxy, starts } = await playing(t);
    failNextReport(t);
    await page.seek(900);
    assert.deepEqual(failed(page), [WITH_THE_SEEK]);
    failNextReport(t);
    proxy.viewing.answer();
    await settled();
    assert.deepEqual(failed(page), [WITH_THE_SEEK, AT_THE_ANSWER]);
    assert.deepEqual(page.starts.slice(starts), [900]);
  });

test("a failing report with the seek alone is logged once, and the seek still restarts loading at its answer", bounded, async (t) => {
  const { page, proxy, starts } = await playing(t);
  failNextReport(t);
  await page.seek(900);
  proxy.viewing.answer();
  await settled();
  assert.deepEqual(failed(page), [WITH_THE_SEEK]);
  assert.deepEqual(page.starts.slice(starts), [900]);
});

test("the page states its demand with the seek and again at its answer, each time as stopped for that seek", bounded, async (t) => {
  const { page, proxy } = await playing(t);
  page.players.at(-1).inFlightFragments = { main: { state: "STOPPED", frag: null } };
  await page.seek(900);
  const { id } = proxy.viewing.seek;
  const ofSeek = () => proxy.viewing.reports.filter(({ seekId }) => seekId === id);
  assert.ok(ofSeek().length > 0, "stated with the seek, before the answer");
  // A report equal to the one before it changes no fact, so the answer comes at a later moment.
  await page.pass(1_000);
  const before = ofSeek().length;
  proxy.viewing.answer();
  await settled();
  assert.ok(ofSeek().length > before, "stated again at the answer");
  for (const { positionSeconds, requestDemand } of [ofSeek()[0], ofSeek()[before]]) {
    assert.equal(positionSeconds, 900);
    assert.equal(requestDemand.streams.video.stoppedFor, "seek-restatement");
  }
});
