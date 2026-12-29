/**
 * @file A new connection gets the source before anything that names it (torrent-tv/meta#247, AC-9, #574). A proxy keeps its
 * sources in the memory of its process, so one that was restarted, and another one of the pool, answers 404 to a plan or a
 * session for a key it was never given. The whole page runs, over fakes of the browser and of the proxy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const SEGMENT_SECONDS = 4;
const REGISTRATION = /^POST \/api\/sources$/;
const NAMES_THE_SOURCE = /^POST \/api\/(playback-plan|transcode-sessions)$/;

/** A process that was never given the source, and makes another output than the one on screen. */
function otherProcess() {
  const process = new ProxyProcess();
  process.sessionId = "0f7e6d5c4b3a2918";
  return process;
}

const plays = (page) => page.state === "ADVANCING" && page.video.readyState >= 2;
const failures = (page) => page.shown.filter(({ kind }) => kind === "failure" || kind === "error screen");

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

async function playing(t) {
  const page = await loadPage(t, new ProxyProcess());
  await page.play({ fileIndex: 2, currentTime: 321.5 });
  emptyWithPlayer(page);
  return page;
}

/** Each brings the page to `next` and gives the file and the least place it must go on with. */
const SCENES = [
  { name: "a loss while a file opens, the proxy restarted", run: async (t, next) => {
    const proxy = new ProxyProcess();
    proxy.hold(NAMES_THE_SOURCE);
    const page = await loadPage(t, proxy);
    await page.open({ fileIndex: 3, currentTime: 754 });
    await page.until(() => proxy.held.length === 1, "the opening waits for the proxy");
    await page.lose(next);
    return { page, fileIndex: 3, from: 754 };
  } },
  { name: "a loss while the film plays, the proxy restarted", run: async (t, next) => {
    const page = await playing(t);
    await page.lose(next);
    return { page, fileIndex: 2, from: 321.5 };
  } },
  { name: "a loss while the film plays, another proxy of the pool reached after two failed attempts", run: async (t, next) => {
    const page = await playing(t);
    await page.lose();
    await page.until(() => page.linesOf(/reconnect attempt 3\/3/).length === 1, "attempts 1 and 2 time out");
    page.network.arrive(next);
    return { page, fileIndex: 2, from: 321.5 };
  } },
  { name: "Retry on the connection-lost screen, the proxy restarted meanwhile", run: async (t, next) => {
    const page = await playing(t);
    await page.lose();
    await page.until(() => page.isRetryOffered, "the reconnects give up", 200_000);
    page.shown.length = 0;
    page.network.process = next;
    await page.retry();
    return { page, fileIndex: 2, from: 321.5 };
  } }
];

for (const { name, run } of SCENES) {
  test(`${name}: the source is registered first, and the film goes on where it was`, async (t) => {
    const next = otherProcess();
    const { page, fileIndex, from } = await run(t, next);
    await page.until(() => next.segments.length > 0 && plays(page), "the film plays", 60_000);
    const names = next.requests.map(({ method, path }) => `${method} ${path}`);
    const registered = names.findIndex((request) => REGISTRATION.test(request));
    const named = names.findIndex((request) => NAMES_THE_SOURCE.test(request));
    assert.ok(registered >= 0, `the source was not registered: ${names.join(", ")}`);
    assert.ok(named > registered, `the source was named before it was registered: ${names.join(", ")}`);
    assert.equal(JSON.parse(next.sessionStarts.at(-1).body).fileIndex, fileIndex);
    assert.ok(next.segments[0] >= Math.floor(from / SEGMENT_SECONDS), `the first segment was ${next.segments[0]}`);
    assert.ok(page.video.currentTime >= from);
    assert.deepEqual(failures(page), []);
  });
}
