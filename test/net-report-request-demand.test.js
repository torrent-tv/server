import assert from "node:assert/strict";
import test from "node:test";
import { reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";

const STREAMS = {
  forwardLimitSeconds: 30,
  streams: {
    video: { state: "PARSED", sn: 7, releasedAgeMs: 100 },
    audio: { state: "IDLE", sn: null, releasedAgeMs: null }
  }
};
const LEDGER = {
  open: [{ id: "GET /transcode/a/seg7.m4s #1", path: "/transcode/a/seg7.m4s", method: "GET", link: "media",
    attempt: 1, releasedAgeMs: 1_200, receivedBytes: 4_096 }],
  closed: [],
  truncated: false
};

function start(t, { transportExtra, ...options } = {}) {
  t.mock.method(performance, "now", () => 12_345);
  t.after(stopNetReporter);
  const reports = [];
  const snapshotMoments = [];
  startNetReporter({
    transport: {
      fetch: async (_path, request) => { reports.push(JSON.parse(request.body)); },
      requestDemandSnapshot: (now) => { snapshotMoments.push(now); return LEDGER; },
      ...transportExtra
    },
    sessionId: "demand-session",
    getBufferedAheadSec: () => 0,
    ...options
  });
  return { reports, snapshotMoments };
}

test("the report carries the stream states, the forward limit and the transport's open and closed requests", { todo: "S-AC-2" }, (t) => {
  const { reports } = start(t, { getRequestStreams: () => STREAMS });
  const { requestDemand } = reports.at(-1);
  assert.equal(requestDemand.available, true);
  assert.equal(requestDemand.forwardLimitSeconds, 30);
  assert.deepEqual(requestDemand.streams, STREAMS.streams);
  assert.deepEqual(requestDemand.open, LEDGER.open);
  assert.deepEqual(requestDemand.closed, []);
  assert.equal(requestDemand.truncated, false);
});

test("requestDemand has the epoch and the snapshot moment of the append service in the same report", { todo: "S-AC-2" }, (t) => {
  const { reports } = start(t, { getRequestStreams: () => STREAMS });
  const report = reports.at(-1);
  assert.equal(typeof report.appendEpoch, "string");
  assert.equal(report.requestDemand.epoch, report.appendEpoch);
  assert.equal(report.requestDemand.snapshotAt, report.appendSnapshotAt);
});

test("the transport's demand snapshot is taken at the moment of the append snapshot", { todo: "S-AC-2" }, (t) => {
  const { reports, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  assert.deepEqual(snapshotMoments, [reports.at(-1).appendSnapshotAt - performance.timeOrigin]);
});

test("a page without getRequestStreams says no-player", { todo: "S-AC-2" }, (t) => {
  const { reports } = start(t);
  assert.deepEqual(reports.at(-1).requestDemand, { available: false, reason: "no-player" });
});

test("a player that returns no streams, as native HLS does, says no-player", { todo: "S-AC-2" }, (t) => {
  const { reports } = start(t, { getRequestStreams: () => null });
  assert.deepEqual(reports.at(-1).requestDemand, { available: false, reason: "no-player" });
});

test("an HTTP transport's unavailable demand is reported with its reason", { todo: "S-AC-2" }, (t) => {
  const { reports } = start(t, {
    getRequestStreams: () => STREAMS,
    transportExtra: { requestDemandSnapshot: () => ({ available: false, reason: "http-transport" }) }
  });
  assert.equal(reports.at(-1).requestDemand.available, false);
  assert.equal(reports.at(-1).requestDemand.reason, "http-transport");
});

test("each report takes a fresh snapshot, not the previous one", { todo: "S-AC-2" }, (t) => {
  const { reports, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  reportNow();
  assert.equal(reports.length, 2);
  assert.equal(snapshotMoments.length, 2);
});

test("a new reporter has a new epoch and clears the page's request ledger", { todo: "S-AC-2" }, async (t) => {
  const { requestDemand } = await import("../public/domain/request-demand.js");
  const first = start(t, { getRequestStreams: () => STREAMS });
  requestDemand.open({ method: "GET", path: "/api/nr-leftover", now: 0 });
  const second = start(t, { getRequestStreams: () => STREAMS });
  assert.notEqual(second.reports.at(-1).requestDemand.epoch, first.reports.at(-1).requestDemand.epoch);
  assert.deepEqual(requestDemand.snapshot(1), { open: [], closed: [], truncated: false });
});
