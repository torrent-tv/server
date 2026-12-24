import assert from "node:assert/strict";
import test from "node:test";
import { TorrentSession } from "../public/domain/torrent-session.js";

// The timing a progress answer carries for the readiness observation (torrent-tv/meta#261): the request's two moments on
// the page's clock, its time at the proxy, and the age bounds of the stated delay. The production `TorrentSession` asks a
// fake proxy on a fake clock; no network or torrent is involved.

/** The answer to a progress request sent at 1000 and received at 1100, with these proxy marks. */
async function progressWith(t, snapshotTransport) {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const session = new TorrentSession(() => {});
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/session/progress?consumer=viewer&generation=0",
    fetchFn: async () => {
      now = 1100;
      return { ok: true, status: 200, json: async () => ({ state: "running",
        playbackReadiness: { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 2 }, snapshotTransport }) };
    }
  };
  return session.fetchActiveTranscodeProgress();
}

// Received at 50 and answered at 80 on the proxy's clock. The delay counts from 55, before the snapshot mark at 70.
const MARKS = { generation: 0, clockEpoch: 7, snapshotClockEpoch: 7, requestReceivedAtProxyMs: 50, delayStatedAtProxyMs: 55,
  snapshotAtProxyMs: 70, responsePreparedAtProxyMs: 80 };

test("a progress answer states its two moments on the page's clock and its time at the proxy", async t => {
  const { readinessTiming } = await progressWith(t, MARKS);

  assert.equal(readinessTiming?.requestedAtMs, 1000);
  assert.equal(readinessTiming.receivedAtMs, 1100);
  assert.equal(readinessTiming.proxyMs, 30);
});

test("the age of the stated delay counts from the moment the proxy stated it, not from its snapshot", async t => {
  const progress = await progressWith(t, MARKS);

  assert.deepEqual(progress.readinessTiming?.statedAgeRangeMs, { minimumAgeMs: 25, maximumAgeMs: 95, measuredAtBrowser: 1100 });
  assert.deepEqual(progress.snapshotAgeRangeMs, { minimumAgeMs: 10, maximumAgeMs: 80, measuredAtBrowser: 1100 },
    "the snapshot keeps its own age");
});

test("a proxy that does not say when it stated the delay leaves its age unknown", async t => {
  const { readinessTiming } = await progressWith(t, { ...MARKS, delayStatedAtProxyMs: undefined });

  assert.equal(readinessTiming?.receivedAtMs, 1100, "the page's own moments are still stated");
  assert.equal(readinessTiming.statedAgeRangeMs ?? null, null);
});

test("the age of the stated delay does not depend on the clock of the snapshot", async t => {
  const { readinessTiming } = await progressWith(t, { ...MARKS, snapshotClockEpoch: 8 });

  assert.deepEqual(readinessTiming?.statedAgeRangeMs, { minimumAgeMs: 25, maximumAgeMs: 95, measuredAtBrowser: 1100 });
});

for (const mark of ["requestReceivedAtProxyMs", "responsePreparedAtProxyMs"]) {
  test(`without ${mark} the time at the proxy is unknown`, async t => {
    const { readinessTiming } = await progressWith(t, { ...MARKS, [mark]: undefined });

    assert.equal(readinessTiming?.proxyMs, null);
  });
}
