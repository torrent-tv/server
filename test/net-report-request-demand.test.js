/**
 * @file The report of the viewer as the page writes it into the viewer's store: its fields, the demand of the player's requests,
 * its smaller form when the store leaves it out, and when a seek writes it.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { appendService } from "../public/domain/append-service.js";
import { fragmentService } from "../public/domain/fragment-service.js";
import { ReportedPlace, reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { inFlightStreamsOf, requestDemand as ledger } from "../public/domain/request-demand.js";
import { SeekPosition } from "../public/domain/seek-position.js";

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

/** The viewer's store as the reporter sees it; `takes` says which reports it does not leave out. */
class FakeViewing {
  present = { id: "seek-1" };
  written = [];
  takes = () => true;
  /** The facts of each change made by `together`. */
  changes = [];
  together(write) {
    const before = this.written.length;
    write();
    this.changes.push(this.written.slice(before).map(({ fact }) => fact));
  }
  set(fact, value) {
    this.written.push({ fact, value });
    return fact !== "report" || this.takes(value);
  }
  get reports() { return this.written.filter(({ fact }) => fact === "report").map(({ value }) => value); }
  /** The newest report, and the failure that says there is none. */
  get report() {
    const report = this.reports.at(-1);
    assert.ok(report, "a report is written into the viewer's store");
    return report;
  }
}

/** Starts the reports of a viewer at 60 s, at a moment that stands still. */
function start(t, { transportExtra, ...options } = {}) {
  t.mock.method(performance, "now", () => 12_345);
  t.after(stopNetReporter);
  const viewing = new FakeViewing();
  const posts = [];
  const snapshotMoments = [];
  startNetReporter({
    viewing,
    transport: {
      fetch: async (path) => { posts.push(path); },
      requestDemandSnapshot: (now) => { snapshotMoments.push(now); return LEDGER; },
      ...transportExtra
    },
    sessionId: "demand-session",
    getBufferedAheadSec: () => 0,
    getPositionSeconds: () => 60,
    ...options
  });
  return { viewing, posts, snapshotMoments };
}

test("a report names the present seek and says where the viewer is, what they hold and when it was read", (t) => {
  const bufferedRanges = { video: [{ start: 0, end: 3 }, { start: 10, end: 19.187 }], audio: [{ start: 0, end: 29.356 }] };
  const { viewing } = start(t, {
    getPlaying: () => false, getWaiting: () => true, getBufferedAheadSec: () => 9.187, getBufferLimitSeconds: () => 40,
    getBufferedRanges: () => bufferedRanges, getRequestStreams: () => STREAMS
  });
  const moment = performance.timeOrigin + 12_345;
  const { appendEpoch, appendService: appended, fragmentService: fragments, requestDemand, ...rest } = viewing.report;
  assert.deepEqual(rest, {
    seekId: "seek-1", positionSeconds: 60, playing: false, waiting: true, sessionId: "demand-session", onScreen: true,
    inPictureInPicture: false, bufferedAheadSec: 9.187, bufferLimitSeconds: 40, bufferedRanges,
    captureClockEpoch: performance.timeOrigin, captureStartedAtBrowser: moment, captureCompletedAtBrowser: moment, appendSnapshotAt: moment
  });
  assert.equal(typeof appendEpoch, "string");
  assert.deepEqual([appended, fragments], [appendService.snapshot(12_345), fragmentService.snapshot(12_345)]);
  assert.equal(requestDemand.available, true);
});

test("a pause and its report are written as one change", (t) => {
  const { viewing } = start(t);
  viewing.written.length = 0;
  reportNow({ paused: true });
  assert.deepEqual(viewing.written[0], { fact: "paused", value: true });
  assert.deepEqual(viewing.changes, [["paused", "report", "picture"]]);
});

/** The place read while the element is at 40 s after a move to 900 s, with one thing about the element or the seek changed. */
function placeWith(t, { isLoading = true, isSeekAnswered = true, ...element } = {}) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "HTMLMediaElement");
  Object.defineProperty(globalThis, "HTMLMediaElement", { value: { HAVE_CURRENT_DATA: 2 }, configurable: true, writable: true });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "HTMLMediaElement", saved);
    else delete globalThis.HTMLMediaElement;
  });
  const place = new ReportedPlace();
  place.pin(900);
  if (isLoading) place.loadingStarted();
  return place.read({ currentTime: 40, readyState: 2, seeking: false, ...element }, isSeekAnswered);
}

for (const [name, state] of [["the seek has no answer", { isSeekAnswered: false }], ["the loading has not started", { isLoading: false }],
  ["the element seeks", { seeking: true }], ["the element has no picture", { readyState: 1 }]]) {
  test(`the place of a seek is reported while ${name}`, (t) => {
    assert.equal(placeWith(t, state), 900);
  });
}

test("the element's own place is reported once the seek is answered, its loading has started and a picture is there", (t) => {
  assert.equal(placeWith(t), 40);
});

test("a report names the seek that is present when it is written", (t) => {
  const { viewing } = start(t);
  viewing.present = { id: "seek-2" };
  reportNow();
  assert.deepEqual(viewing.reports.map(({ seekId }) => seekId), ["seek-1", "seek-2"]);
});

test("a report is written into the store and sent by no request of its own", (t) => {
  const { viewing, posts } = start(t);
  reportNow();
  assert.equal(viewing.reports.length, 2);
  assert.deepEqual(posts, []);
});

test("a report the store leaves out is written again in the same step without its three largest parts", (t) => {
  const { viewing } = start(t, { getPlaying: () => true, getBufferedAheadSec: () => 12, getRequestStreams: () => STREAMS });
  viewing.takes = (report) => !("appendService" in report);
  viewing.written.length = 0;
  reportNow();
  assert.equal(viewing.reports.length, 2, "the report and its smaller form");
  const [whole, smaller] = viewing.reports;
  for (const name of ["appendService", "fragmentService", "requestDemand"]) {
    assert.equal(name in whole, true, `${name} is in the whole report`);
    assert.equal(name in smaller, false, `${name} is not in the smaller one`);
  }
  for (const name of ["seekId", "positionSeconds", "playing", "waiting", "bufferedAheadSec", "sessionId"]) {
    assert.deepEqual(smaller[name], whole[name], name);
  }
});

test("each list of samples is cut to its newest 128", (t) => {
  const { viewing } = start(t);
  for (let sequence = 1; sequence <= 130; sequence += 1) {
    const sample = { track: "video", kind: "media", bytes: 1_000, elapsedMs: 5, completedAt: 12_000, fragmentId: `f${sequence}`,
      fragmentSequence: sequence };
    appendService.record(sample);
    fragmentService.record(sample);
  }
  reportNow();
  for (const name of ["appendService", "fragmentService"]) {
    const { samples, operations } = viewing.report[name].video.media;
    assert.deepEqual([samples.length, samples[0].fragmentSequence, samples.at(-1).fragmentSequence], [128, 3, 130], name);
    assert.equal(operations, 130, `the totals of ${name} count every one`);
  }
});

test("the report carries the stream states, the forward limit and the transport's open and closed requests", (t) => {
  const { viewing } = start(t, { getRequestStreams: () => STREAMS });
  const { requestDemand } = viewing.report;
  assert.equal(requestDemand.available, true);
  assert.equal(requestDemand.forwardLimitSeconds, 30);
  assert.deepEqual(requestDemand.streams, STREAMS.streams);
  assert.deepEqual(requestDemand.open, LEDGER.open);
  assert.deepEqual(requestDemand.closed, []);
  assert.deepEqual(requestDemand.cut, LEDGER.cut);
  assert.equal("truncated" in requestDemand, false);
});

test("the demand has the snapshot moment of the append service in the same report, and no epoch of its own", (t) => {
  const { viewing } = start(t, { getRequestStreams: () => STREAMS });
  assert.equal(viewing.report.requestDemand.snapshotAt, viewing.report.appendSnapshotAt);
  assert.equal("epoch" in viewing.report.requestDemand, false);
});

test("the transport's demand snapshot is taken at the moment of the append snapshot", (t) => {
  const { viewing, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  assert.deepEqual(snapshotMoments, [viewing.report.appendSnapshotAt - performance.timeOrigin]);
});

for (const { name, getRequestStreams } of [
  { name: "a page without getRequestStreams", getRequestStreams: undefined },
  { name: "a player that returns no streams, as native HLS does,", getRequestStreams: () => null }
]) {
  test(`${name} says no-player`, (t) => {
    const { viewing } = start(t, { getRequestStreams });
    assert.deepEqual(viewing.report.requestDemand, { available: false, reason: "no-player" });
  });
}

test("each report takes a fresh snapshot, not the previous one", (t) => {
  const { viewing, snapshotMoments } = start(t, { getRequestStreams: () => STREAMS });
  reportNow();
  assert.equal(viewing.reports.length, 2);
  assert.equal(snapshotMoments.length, 2);
});

test("a new reporter has a new epoch and clears the page's request ledger", (t) => {
  const first = start(t, { getRequestStreams: () => STREAMS });
  ledger.open({ method: "GET", path: "/api/nr-leftover", now: 0 });
  const second = start(t, { getRequestStreams: () => STREAMS });
  assert.notEqual(second.viewing.report.appendEpoch, first.viewing.report.appendEpoch);
  assert.deepEqual(ledger.snapshot(1), { open: [], closed: [], cut: { open: 0, closed: 0 } });
});

test("an HTTP transport's requestDemand is exactly the unavailable marker", (t) => {
  const http = ProxyTransport.fromHttp("http://127.0.0.1:9/");
  const { viewing } = start(t, { getRequestStreams: () => STREAMS,
    transportExtra: { requestDemandSnapshot: (now) => http.requestDemandSnapshot(now) } });
  assert.deepEqual(viewing.report.requestDemand, { available: false, reason: "http-transport" });
});

test("stream ages and request ages are both measured at snapshotAt", (t) => {
  let tick = 5_000;
  const inner = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: () => new Promise(() => {}) });
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "FRAG_LOADING", frag: { sn: 1, stats: { loading: { start: 0 } } } } } };
  const { viewing } = start(t, { getRequestStreams: (now) => inFlightStreamsOf(hls, now),
    transportExtra: { requestDemandSnapshot: (now) => inner.requestDemandSnapshot(now) } });
  t.mock.method(performance, "now", () => { tick += 10; return tick; });
  inner.fetch("/transcode/ages/seg0.m4s").catch(() => {});
  const [entry] = ledger.snapshot(1_000_000).open;
  const openedAt = 1_000_000 - entry.releasedAgeMs;
  hls.inFlightFragments.main.frag.stats.loading.start = openedAt;
  reportNow();
  const { requestDemand: reported, appendSnapshotAt } = viewing.report;
  const expected = appendSnapshotAt - performance.timeOrigin - openedAt;
  assert.equal(reported.open[0].releasedAgeMs, expected);
  assert.equal(reported.streams.video.releasedAgeMs, expected);
});

test("the report carries why a stopped stream stopped, as the player states it", (t) => {
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "STOPPED", frag: null } } };
  const { viewing } = start(t, { getRequestStreams: now => inFlightStreamsOf(hls, now, "seek-restatement") });
  assert.equal(viewing.report.requestDemand.streams.video.stoppedFor, "seek-restatement");
});

const STOPPED_FOR_THE_SEEK = {
  video: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" },
  audio: { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" }
};

/**
 * Seeks on the production SeekPosition and reporter, over a fake store and a fake hls.js. `calls` is the order of what the page
 * and the proxy's answer did; a report is in it under the id of the seek it names.
 */
function seekRig(t) {
  const hls = { maxBufferLength: 30, inFlightFragments: {} };
  const streams = (state) => { for (const name of ["main", "audio"]) hls.inFlightFragments[name] = { state, frag: null }; };
  streams("FRAG_LOADING");
  const position = new SeekPosition();
  const { viewing } = start(t, { getRequestStreams: now => inFlightStreamsOf(hls, now, position.restating ? "seek-restatement" : null) });
  viewing.written.length = 0;
  const calls = [];
  const seeks = [];
  viewing.takes = ({ seekId }) => { calls.push(`report ${seekId}`); return true; };
  const actions = {
    stopLoad: () => { calls.push("stopLoad"); streams("STOPPED"); },
    reportSeek: () => {
      const { promise: ended, resolve: end, reject: fail } = Promise.withResolvers();
      const id = `seek-${seeks.length + 2}`;
      seeks.push({ end, fail });
      viewing.present = { id };
      calls.push(id);
      return { id, ended };
    },
    announced: () => reportNow(),
    restated: () => reportNow(),
    startLoad: (target) => { calls.push(`startLoad ${target}`); streams("FRAG_LOADING"); }
  };
  return { viewing, calls, seeks, position, actions };
}

test("a seek stops the loading, is written, is reported in the same step, and is reported again at its answer before the loading starts",
  async (t) => {
    const { viewing, calls, seeks, position, actions } = seekRig(t);
    const moved = position.move(300, actions);
    assert.deepEqual(calls, ["stopLoad", "seek-2", "report seek-2"], "before `move` returns its promise");
    await Promise.resolve();
    calls.push("a request of the next microtask", "the answer");
    seeks[0].end("adopted");
    await moved;
    assert.deepEqual(calls.slice(3), ["a request of the next microtask", "the answer", "report seek-2", "startLoad 300"]);
    assert.deepEqual(viewing.reports.map(({ requestDemand }) => requestDemand.streams), [STOPPED_FOR_THE_SEEK, STOPPED_FOR_THE_SEEK]);
  });

test("a refused seek writes no second report and starts nothing", async (t) => {
  const { calls, seeks, position, actions } = seekRig(t);
  const failure = new Error("the proxy refused the seek");
  const { reportSeek } = actions;
  actions.reportSeek = (target) => {
    const seek = reportSeek(target);
    seek.ended.catch(() => {}); // `move` tells of the refusal, so a page that drops the wait fails below and not by an unhandled rejection
    return seek;
  };
  const moved = position.move(300, actions);
  seeks[0].fail(failure);
  await assert.rejects(moved, failure);
  assert.deepEqual(calls, ["stopLoad", "seek-2", "report seek-2"]);
  assert.equal(position.restating, false);
});

test("of two seeks each has its own report, and only the later is reported at its answer and starts the loading", async (t) => {
  const { calls, seeks, position, actions } = seekRig(t);
  const first = position.move(100, actions);
  const second = position.move(500, actions);
  seeks[0].end("superseded");
  await first;
  seeks[1].end("adopted");
  await second;
  assert.deepEqual(calls, ["stopLoad", "seek-2", "report seek-2", "stopLoad", "seek-3", "report seek-3", "report seek-3", "startLoad 500"]);
});

test("a seek that a reset replaced writes no report at its answer and starts nothing", async (t) => {
  const { calls, seeks, position, actions } = seekRig(t);
  const moved = position.move(300, actions);
  position.reset(0);
  seeks[0].end("adopted");
  await moved;
  assert.deepEqual(calls, ["stopLoad", "seek-2", "report seek-2"]);
});
