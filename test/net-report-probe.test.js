/**
 * @file The link is measured again while a viewer waits. A paused loader can stop delivering at a segment join, and an old
 * transfer says nothing of the link then: one probe at a time runs, no more often than the window of the samples, and it ends
 * with the reporter.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { recordNetSample, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

/** Starts the reports of a viewer who waits for the picture; `probe` answers each question for bytes to measure. */
function waitingViewer(t, probe) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  t.mock.method(performance, "now", () => Date.now() - performance.timeOrigin);
  t.after(stopNetReporter);
  recordNetSample(1_000_000, 100);
  const probes = [];
  startNetReporter({
    viewing: { present: { id: "seek-1" }, set: () => true },
    transport: {
      fetch: async (path, options) => {
        if (!path.includes("link-probe")) return undefined;
        probes.push(options.signal);
        return probe();
      },
      requestDemandSnapshot: () => ({ available: false, reason: "http-transport" })
    },
    sessionId: "waiting",
    getPositionSeconds: () => 0,
    getBufferedAheadSec: () => 19.187,
    getPlaying: () => false,
    getWaiting: () => true
  });
  return probes;
}

const measured = () => ({ transferMs: 100, arrayBuffer: async () => new ArrayBuffer(65_536) });

test("a figure older than the window is measured again, once in a window", async (t) => {
  const probes = waitingViewer(t, measured);
  assert.equal(probes.length, 0, "a fresh figure is not measured again");
  t.mock.timers.tick(28_500);
  assert.equal(probes.length, 0, "nor is one of 28.5 s");
  t.mock.timers.tick(3_000);
  await new Promise(setImmediate);
  assert.equal(probes.length, 2);
  t.mock.timers.tick(1_500);
  await new Promise(setImmediate);
  assert.equal(probes.length, 2);
});

test("stopping a reporter cancels its probe", async (t) => {
  let finishProbe;
  const probes = waitingViewer(t, () => new Promise((resolve) => { finishProbe = resolve; }));
  t.mock.timers.tick(31_500);
  assert.equal(probes.length, 1);
  t.mock.timers.tick(31_500);
  assert.equal(probes.length, 1, "one probe at a time");
  stopNetReporter();
  assert.equal(probes[0].aborted, true);
  finishProbe(measured());
  await new Promise(setImmediate);
  assert.equal(probes.length, 1, "a probe that was stopped asks for nothing more");
});

/** The page with a film whose segments do not come, on a link it measured at its opening: 65536 bytes in 250 ms. */
async function waitingPage(t) {
  const proxy = new ProxyProcess();
  proxy.measuresLinkIn(250);
  proxy.hold(/segment-/);
  const page = await ViewingPage.load(t, proxy);
  await page.pass(1_000);
  await page.open();
  await page.until(() => proxy.media.length > 0, "the player asks for the film");
  return { page, proxy };
}

test("the proxy is told the figure measured again while the viewer waits, and nothing while the last one is fresh", async (t) => {
  const { page, proxy } = await waitingPage(t);
  const atOpening = proxy.linkSamples.length;
  assert.ok(atOpening > 0, "the proxy has no figure of the opening probe");
  // Half as fast from now on.
  proxy.measuresLinkIn(500);
  const { completedAt } = proxy.linkSamples.at(-1);
  const age = () => performance.timeOrigin + performance.now() - completedAt;
  await page.pass(28_000 - age());
  assert.equal(proxy.linkSamples.length, atOpening, "a fresh figure is not measured again");
  await page.pass(5_000);
  const again = proxy.linkSamples.slice(atOpening);
  assert.equal(again.length, proxy.linkProbes.length - atOpening, "each measured transfer is told once");
  assert.ok(again.length > 0, "the figure of the opening is measured again when it is 30 s old");
  assert.ok(again[0].startedAt - completedAt >= 30_000, `measured again after ${again[0].startedAt - completedAt} ms`);
  for (const { mbps } of again) assert.ok(Math.abs(mbps - 65_536 * 8 / 0.5 / 1e6) < 1e-9, `${mbps} Mbit/s is not the new figure`);
  assert.equal(again.at(-1).medianMbps, again.at(-1).mbps, "the old figure has left the median");
  await page.pass(3_000);
  assert.equal(proxy.linkSamples.length, atOpening + again.length, "once in 30 s");
});

test("a probe the page has stopped is cancelled at the proxy, and its late answer is told to nobody", async (t) => {
  const { page, proxy } = await waitingPage(t);
  const told = proxy.linkSamples;
  assert.ok(told.length > 0, "the proxy has no figure of the opening probe");
  const asked = proxy.linkProbes.length;
  proxy.hold(/link-probe/);
  await page.until(() => proxy.linkProbes.length > asked, "the link is measured again", 60_000);
  await page.leave();
  assert.ok(proxy.events.some(({ type }) => type === "http.cancel"), "the probe is not cancelled");
  proxy.release();
  await page.pass(3_000);
  assert.deepEqual(proxy.linkSamples, told);
});
