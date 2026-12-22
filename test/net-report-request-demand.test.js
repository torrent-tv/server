import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { inFlightStreamsOf } from "../public/domain/request-demand.js";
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
  cut: { open: 0, closed: 0 }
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

test("the report carries the stream states, the forward limit and the transport's open and closed requests", (t) => {
  const { reports } = start(t, { getRequestStreams: () => STREAMS });
  const { requestDemand } = reports.at(-1);
  assert.equal(requestDemand.available, true);
  assert.equal(requestDemand.forwardLimitSeconds, 30);
  assert.deepEqual(requestDemand.streams, STREAMS.streams);
  assert.deepEqual(requestDemand.open, LEDGER.open);
  assert.deepEqual(requestDemand.closed, []);
  assert.deepEqual(requestDemand.cut, LEDGER.cut);
  assert.equal("truncated" in requestDemand, false);
});

test("requestDemand has the epoch and the snapshot moment of the append service in the same report", (t) => {
  const { reports } = start(t, { getRequestStreams: () => STREAMS });
  const report = reports.at(-1);
  assert.equal(typeof report.appendEpoch, "string");
  assert.equal(report.requestDemand.epoch, report.appendEpoch);
  assert.equal(report.requestDemand.snapshotAt, report.appendSnapshotAt);
});

test("the transport's demand snapshot is taken at the moment of the append snapshot", (t) => {
  const { reports, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  assert.deepEqual(snapshotMoments, [reports.at(-1).appendSnapshotAt - performance.timeOrigin]);
});

test("a page without getRequestStreams says no-player", (t) => {
  const { reports } = start(t);
  assert.deepEqual(reports.at(-1).requestDemand, { available: false, reason: "no-player" });
});

test("a player that returns no streams, as native HLS does, says no-player", (t) => {
  const { reports } = start(t, { getRequestStreams: () => null });
  assert.deepEqual(reports.at(-1).requestDemand, { available: false, reason: "no-player" });
});

test("an HTTP transport's unavailable demand is reported with its reason", (t) => {
  const { reports } = start(t, {
    getRequestStreams: () => STREAMS,
    transportExtra: { requestDemandSnapshot: () => ({ available: false, reason: "http-transport" }) }
  });
  assert.equal(reports.at(-1).requestDemand.available, false);
  assert.equal(reports.at(-1).requestDemand.reason, "http-transport");
});

test("each report takes a fresh snapshot, not the previous one", (t) => {
  const { reports, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  reportNow();
  assert.equal(reports.length, 2);
  assert.equal(snapshotMoments.length, 2);
});

test("a new reporter has a new epoch and clears the page's request ledger", async (t) => {
  const { requestDemand } = await import("../public/domain/request-demand.js");
  const first = start(t, { getRequestStreams: () => STREAMS });
  requestDemand.open({ method: "GET", path: "/api/nr-leftover", now: 0 });
  const second = start(t, { getRequestStreams: () => STREAMS });
  assert.notEqual(second.reports.at(-1).requestDemand.epoch, first.reports.at(-1).requestDemand.epoch);
  assert.deepEqual(requestDemand.snapshot(1), { open: [], closed: [], cut: { open: 0, closed: 0 } });
});

test("an HTTP transport's requestDemand is exactly the unavailable marker", (t) => {
  t.mock.method(performance, "now", () => 12_345);
  t.mock.method(globalThis, "fetch", async () => ({ status: 200 }));
  t.after(stopNetReporter);
  const bodies = [];
  const http = ProxyTransport.fromHttp("http://127.0.0.1:9/");
  const transport = { fetch: (path, options) => { bodies.push(JSON.parse(options.body)); return http.fetch(path, options); },
    requestDemandSnapshot: now => http.requestDemandSnapshot(now) };
  startNetReporter({ transport, sessionId: "http-session", getBufferedAheadSec: () => 0, getRequestStreams: () => STREAMS });
  assert.deepEqual(bodies.at(-1).requestDemand, { available: false, reason: "http-transport" });
});

test("stream ages and request ages are both measured at snapshotAt", async (t) => {
  let tick = 5_000;
  t.mock.method(performance, "now", () => { tick += 10; return tick; });
  t.after(stopNetReporter);
  const bodies = [];
  const inner = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: () => new Promise(() => {}) });
  const transport = { fetch: (path, options) => { bodies.push(JSON.parse(options.body)); return Promise.resolve(); },
    requestDemandSnapshot: now => inner.requestDemandSnapshot(now) };
  const { requestDemand } = await import("../public/domain/request-demand.js");
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "FRAG_LOADING", frag: { sn: 1, stats: { loading: { start: 0 } } } } } };
  startNetReporter({ transport, sessionId: "age-session", getBufferedAheadSec: () => 0,
    getRequestStreams: (now) => inFlightStreamsOf(hls, now) });
  inner.fetch("/transcode/ages/seg0.m4s").catch(() => {});
  const [entry] = requestDemand.snapshot(1_000_000).open;
  const openedAt = 1_000_000 - entry.releasedAgeMs;
  hls.inFlightFragments.main.frag.stats.loading.start = openedAt;
  reportNow();
  const { requestDemand: reported, appendSnapshotAt } = bodies.at(-1);
  const expected = appendSnapshotAt - performance.timeOrigin - openedAt;
  assert.equal(reported.open[0].releasedAgeMs, expected);
  assert.equal(reported.streams.video.releasedAgeMs, expected);
});

test("the report carries why a stopped stream stopped, as the player states it", (t) => {
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "STOPPED", frag: null } } };
  const { reports } = start(t, { getRequestStreams: now => inFlightStreamsOf(hls, now, "seek-restatement") });
  assert.equal(reports.at(-1).requestDemand.streams.video.stoppedFor, "seek-restatement");
});

// A seek on the real SeekPosition and the real reporter, with a fake transport and a fake hls. `calls` is the order of
// what the page, the proxy's answer and the transport did; `bodies` are the net-report bodies sent after the reporter started.
function seekRig(t) {
  t.mock.method(performance, "now", () => 12_345);
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);
  const calls = [];
  const bodies = [];
  let generation = 1;
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "FRAG_LOADING", frag: { sn: 7 } },
    audio: { state: "FRAG_LOADING", frag: { sn: 7 } } } };
  const position = new SeekPosition();
  startNetReporter({
    transport: {
      fetch: async (_path, request) => { calls.push("net-report"); bodies.push(JSON.parse(request.body)); },
      requestDemandSnapshot: () => LEDGER
    },
    sessionId: "seek-session",
    getBufferedAheadSec: () => 0,
    getGeneration: () => generation,
    getRequestStreams: now => inFlightStreamsOf(hls, now, position.restating ? "seek-restatement" : null)
  });
  calls.length = 0;
  bodies.length = 0;
  const stoppedStreams = state => {
    hls.inFlightFragments.main = { state, frag: null };
    hls.inFlightFragments.audio = { state, frag: null };
  };
  const actions = {
    stopLoad: () => { calls.push("stopLoad"); stoppedStreams("STOPPED"); },
    reportSeek: async () => { generation += 1; calls.push("reportSeek answered"); },
    restated: () => reportNow(),
    startLoad: target => { calls.push(["startLoad", target]); stoppedStreams("FRAG_LOADING"); }
  };
  return { position, actions, calls, bodies, raiseGeneration: () => { generation += 1; return generation; } };
}

test("a seek calls stopLoad, gets the proxy's answer, sends one net report and only then restarts loading", async (t) => {
  const { position, actions, calls } = seekRig(t);
  await position.move(300, actions);
  assert.deepEqual(calls, ["stopLoad", "reportSeek answered", "net-report", ["startLoad", 300]]);
});

test("the report of a seek carries the raised generation and the seek's reason on every stopped stream", async (t) => {
  const { position, actions, bodies } = seekRig(t);
  await position.move(300, actions);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].generation, 2);
  assert.deepEqual(bodies[0].requestDemand.streams, {
    video: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" },
    audio: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" }
  });
});

test("a seek whose report to the proxy failed sends no net report and restarts nothing", async (t) => {
  const { position, actions, calls, bodies } = seekRig(t);
  const failure = new Error("proxy refused");
  await assert.rejects(position.move(300, { ...actions, reportSeek: async () => { throw failure; } }), failure);
  assert.deepEqual(bodies, []);
  assert.deepEqual(calls, ["stopLoad"]);
});

test("of two seeks whose answers arrive second first, one net report is sent, for the later seek", async (t) => {
  const { position, actions, calls, bodies } = seekRig(t);
  const replies = [];
  const held = { ...actions, reportSeek: () => new Promise(resolve => replies.push(resolve)) };
  const first = position.move(100, held);
  const second = position.move(500, held);
  replies[1]();
  await second;
  replies[0]();
  await first;
  assert.equal(bodies.length, 1);
  assert.deepEqual(calls.filter(call => call !== "stopLoad"), ["net-report", ["startLoad", 500]]);
});

test("a seek that a reset replaced sends no net report and restarts nothing", async (t) => {
  const { position, actions, calls, bodies } = seekRig(t);
  let acknowledge;
  const moved = position.move(300, { ...actions, reportSeek: () => new Promise(resolve => { acknowledge = resolve; }) });
  position.reset(0);
  acknowledge();
  await moved;
  assert.deepEqual(bodies, []);
  assert.deepEqual(calls, ["stopLoad"]);
});

// The seek's own messages (torrent-tv/meta#239, AC-53): the `/seek` raises the generation and is handed to the transport
// before its first `await`; `announced` then sends the report of the new viewing in the same step, so no request of that
// viewing is ahead of it.
function announcingSeek(t) {
  const rig = seekRig(t);
  let acknowledge;
  const held = {
    ...rig.actions,
    reportSeek: () => {
      rig.calls.push(`/seek(${rig.raiseGeneration()})`);
      return new Promise(resolve => { acknowledge = resolve; });
    },
    announced: () => reportNow()
  };
  return { ...rig, held, answer: () => acknowledge() };
}

test("after a seek the transport is handed the `/seek`, the net report of the same generation, then the first request of it, then the report at the answer before the load restart",
  async (t) => {
    const { position, held, calls, bodies, answer } = announcingSeek(t);
    const moved = position.move(300, held);
    await Promise.resolve();
    calls.push("progress(2)");
    answer();
    await moved;

    assert.deepEqual(calls, ["stopLoad", "/seek(2)", "net-report", "progress(2)", "net-report", ["startLoad", 300]]);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies.map(body => body.generation), [2, 2]);
  });

test("the report sent with the `/seek` names every stopped stream as stopped for the seek's restatement",
  async (t) => {
    const { position, held, bodies, answer } = announcingSeek(t);
    const moved = position.move(300, held);

    assert.equal(bodies.length, 1, "sent before the answer");
    assert.deepEqual(bodies[0].requestDemand.streams, {
      video: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" },
      audio: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" }
    });
    answer();
    await moved;
  });

test("of two seeks whose answers arrive second first, each has sent its report with its own generation, and only the later restarts loading",
  async (t) => {
    const { position, actions, calls, bodies, raiseGeneration } = seekRig(t);
    const replies = [];
    const held = {
      ...actions,
      reportSeek: () => { raiseGeneration(); return new Promise(resolve => replies.push(resolve)); },
      announced: () => reportNow()
    };
    const first = position.move(100, held);
    const second = position.move(500, held);
    replies[1]();
    await second;
    replies[0]();
    await first;

    assert.deepEqual(bodies.map(body => body.generation), [2, 3, 3], "the two announcements, then the later seek's report at its answer");
    assert.deepEqual(calls.filter(call => Array.isArray(call)), [["startLoad", 500]]);
  });

test("a seek whose report to the proxy failed has sent its announcement and restarts nothing",
  async (t) => {
    const { position, actions, calls, bodies } = seekRig(t);
    const failure = new Error("proxy refused");
    await assert.rejects(position.move(300, {
      ...actions,
      reportSeek: async () => { throw failure; },
      announced: () => reportNow()
    }), failure);

    assert.equal(bodies.length, 1);
    assert.deepEqual(calls, ["stopLoad", "net-report"]);
  });
