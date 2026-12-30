/**
 * @file What the viewer gets when the chosen proxy has no place for another connection (torrent-tv/meta#574, AC 5.1;
 * `signalling-stores`, "A full proxy is passed over"): the whole page over fakes of the browser, the server and two proxies.
 * No socket and no torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { APP_EVENTS } from "../public/shared/events.js";
import { PROXY_ID, ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const BOUND = { timeout: 20_000 };
const LIMIT_MS = 30_000;
/** Where the viewer opens the film, in seconds, and the number of the segment that has this place. */
const PLACE = 100;
const SEGMENT = 25;

/** The page over a pool whose first proxy is full, in a browser that would ask for the local network; `permissions` has each query. */
async function pageOver(t, sameNetwork, ...others) {
  const permissions = [];
  Object.defineProperty(navigator, "permissions", { configurable: true, value: {
    query: async ({ name }) => {
      permissions.push(name);
      return { state: "prompt" };
    }
  } });
  t.after(() => { delete navigator.permissions; });
  const full = Object.assign(new ProxyProcess(), { isFull: true, sameNetwork });
  const page = await ViewingPage.load(t, full, { pool: [full, ...others] });
  return { page, permissions };
}

for (const [where, sameNetwork] of [["on the viewer's own network", true], ["on another network", false]]) {
  test(`a film plays over another proxy when the chosen one ${where} is full, and no permission is asked for`, { ...BOUND }, async (t) => {
    const other = new ProxyProcess({ id: "second-proxy" });
    const { page, permissions } = await pageOver(t, sameNetwork, other);
    await page.open();
    await page.until(() => page.state === "ADVANCING" || page.errors.length > 0, "the film plays or an error is shown", LIMIT_MS);
    assert.deepEqual(page.errors, []);
    assert.equal(page.network.offeredTo.filter((id) => id === PROXY_ID).length, 1, "the full proxy is asked once");
    assert.deepEqual(permissions, []);
  });

  test(`when the full proxy ${where} is the only one the viewer reads that all are busy, with Retry`, { ...BOUND }, async (t) => {
    const { page, permissions } = await pageOver(t, sameNetwork);
    const before = page.network.offeredTo.length;
    await page.open();
    await page.until(() => page.errors.length > 0, "the error screen", LIMIT_MS);
    assert.deepEqual(page.errors, ["Every video source is busy right now. Try again."]);
    assert.ok(page.isRetryOffered);
    assert.equal(page.network.offeredTo.length - before, 1, "the full proxy is asked once");
    assert.deepEqual(permissions, []);
  });
}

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
  test(`Retry plays the film when the only proxy was full ${stage} and has a place again`, { ...BOUND }, async (t) => {
    const full = Object.assign(new ProxyProcess(), { isFull: true });
    const page = await ViewingPage.load(t, full, { pool: [full] });
    await opens(page);
    await page.until(() => page.isRetryOffered, "the error screen", LIMIT_MS);
    const read = page.errors.map(() => "Every video source is busy right now. Try again.");
    assert.deepEqual([page.errors, full.sessionStarts.length], [read, 0]);
    full.isFull = false;
    await page.retry();
    await page.until(() => page.state === "ADVANCING" && full.segments.length > 0, "the film plays after Retry", LIMIT_MS);
    assert.deepEqual({ fileIndex: JSON.parse(full.sessionStarts[0].body).fileIndex, segment: full.segments[0] }, played);
    assert.deepEqual(page.errors, read);
  });
}
