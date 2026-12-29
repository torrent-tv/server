/**
 * @file The link measured when the page opens is not lost when the reports begin.
 *
 * The page measures its link the moment a transport is up, before a film is
 * chosen, so the link is known before the first segment. Field 2026-10-03: the
 * probe carried 2 MiB at 30-37 Mbit/s at 10:00:02, and until 10:00:26 the page
 * still said `link=?` — the reporter started with an empty sample window, and
 * the figure appeared only once segments had been delivered.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { measureLink, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

/** 65536 bytes, the size of the first question, in 250 ms: a step of the page's clock in these tests. */
const PROBE_MBPS = (65_536 * 8) / 0.25 / 1e6;

/** Measures the link as the opening of the page does, then starts the reports. */
async function openAndReport(t) {
  t.after(stopNetReporter);
  const written = [];
  const transport = {
    async fetch(path) {
      const bytes = Number(new URL(path, "http://proxy").searchParams.get("bytes"));
      // 65536 bytes in 100 ms: measurable at once, 5.24 Mbit/s.
      return { ok: true, transferMs: 100, arrayBuffer: async () => new ArrayBuffer(bytes) };
    },
    requestDemandSnapshot: () => ({ available: false, reason: "http-transport" })
  };
  await measureLink(transport);
  startNetReporter({
    viewing: { present: { id: "seek-1" }, set: (fact, value) => { written.push({ fact, value }); return true; } },
    transport,
    sessionId: "session",
    getPositionSeconds: () => 0,
    getBufferedAheadSec: () => 0,
    getPlaying: () => false,
    getWaiting: () => true
  });
  return written;
}

// The first test of the file: the page keeps its samples in a module, and the median must be that of this page's alone.
test("the proxy has the figure of the opening probe before a film is chosen, and it is still the newest one once the reports begin",
  async (t) => {
    const proxy = new ProxyProcess();
    proxy.measuresLinkIn(250);
    const page = await ViewingPage.load(t, proxy);
    await page.pass(2_000);
    assert.ok(proxy.linkProbes.length > 0, "the page measures its link when it opens");
    assert.deepEqual(proxy.asked(/^(GET|POST) \/api\/sources/), [], "no film is chosen yet");
    const measured = proxy.linkSamples;
    assert.equal(measured.length, proxy.linkProbes.length, "each measured transfer is told once");
    for (const { mbps, startedAt, completedAt } of measured) {
      assert.ok(Math.abs(mbps - PROBE_MBPS) < 1e-9, `${mbps} Mbit/s is not the probe's figure`);
      assert.equal(completedAt - startedAt, 250);
      assert.ok(completedAt <= performance.timeOrigin + performance.now(), "a transfer that has not ended yet");
    }
    assert.ok(Math.abs(measured.at(-1).medianMbps - PROBE_MBPS) < 1e-9, `the estimate is ${measured.at(-1).medianMbps}, not the probe's figure`);
    await page.play();
    await page.until(() => proxy.viewing.reports.length >= 3, "the reports go on");
    assert.deepEqual(proxy.linkSamples, measured);
  });

test("the first report is written at once, and no figure of the link is in it", async (t) => {
  const written = await openAndReport(t);
  const reports = written.filter(({ fact }) => fact === "report");
  assert.equal(reports.length, 1, "the reporter writes its first report at once");
  assert.deepEqual(Object.keys(reports[0].value).filter((name) => /link/i.test(name)), []);
});
