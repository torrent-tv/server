import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { requestDemand } from "../public/domain/request-demand.js";
import { waitTrace } from "../public/domain/wait-trace.js";

const WEBRTC_BASE = "http://webrtc-proxy/";
const settle = () => new Promise(resolve => setImmediate(resolve));

function clockAt(t, start = 0) {
  const clock = { now: start };
  t.mock.method(performance, "now", () => clock.now);
  return clock;
}

function pendingTransport() {
  const calls = [];
  const transport = new ProxyTransport({
    baseUrl: WEBRTC_BASE,
    fetchFn: (path, options) => new Promise((resolve, reject) => { calls.push({ path, options, resolve, reject }); })
  });
  return { transport, calls };
}

test("a request is open from the call, with its path without consumer, attempt and release age", async (t) => {
  const clock = clockAt(t, 1_000);
  const { transport, calls } = pendingTransport();
  transport.fetch("/api/ptd-open?fileIndex=2&consumer=viewer", { method: "POST" }).catch(() => {});
  clock.now = 2_200;
  const { open, closed } = transport.requestDemandSnapshot(clock.now);
  assert.deepEqual(closed, []);
  assert.equal(open.length, 1);
  assert.equal(open[0].id, "POST /api/ptd-open?fileIndex=2 #1");
  assert.equal(open[0].attempt, 1);
  assert.equal(open[0].releasedAgeMs, 1_200);
  calls[0].resolve({ status: 200 });
});

test("the demand handle given to the real fetch feeds the open entry's link and bytes", async (t) => {
  const clock = clockAt(t);
  const { transport, calls } = pendingTransport();
  transport.fetch("/transcode/ptd-media/seg0.m4s").catch(() => {});
  const { demand } = calls[0].options;
  assert.equal(typeof demand, "object");
  demand.link = "media";
  demand.bytes = 4_096;
  const [entry] = transport.requestDemandSnapshot(clock.now).open;
  assert.equal(entry.link, "media");
  assert.equal(entry.receivedBytes, 4_096);
  calls[0].resolve({ status: 200 });
});

test("the caller's options are not changed and waitProcess is still not passed on", async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const options = { method: "GET", waitProcess: "A1", headers: { a: "b" } };
  transport.fetch("/api/ptd-options", options).catch(() => {});
  assert.equal("demand" in options, false);
  assert.equal("waitProcess" in calls[0].options, false);
  assert.deepEqual(calls[0].options.headers, { a: "b" });
  calls[0].resolve({ status: 200 });
});

test("a resolved request closes as completed with the bytes received", async (t) => {
  const clock = clockAt(t);
  const { transport, calls } = pendingTransport();
  const request = transport.fetch("/api/ptd-completed");
  calls[0].options.demand.bytes = 900;
  clock.now = 40;
  const response = { status: 200 };
  calls[0].resolve(response);
  assert.equal(await request, response);
  const { open, closed } = transport.requestDemandSnapshot(100);
  assert.deepEqual(open.filter(entry => entry.path === "/api/ptd-completed"), []);
  const entry = closed.find(item => item.path === "/api/ptd-completed");
  assert.equal(entry.outcome, "completed");
  assert.equal(entry.receivedBytes, 900);
  assert.equal(entry.closedAgeMs, 60);
});

test("an HTTP error status is still a completed transfer", async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const request = transport.fetch("/api/ptd-503");
  calls[0].resolve({ status: 503, ok: false });
  await request;
  const entry = transport.requestDemandSnapshot(10).closed.find(item => item.path === "/api/ptd-503");
  assert.equal(entry.outcome, "completed");
});

for (const [name, expected, make] of [
  ["an AbortError", "cancelled", () => Object.assign(new Error("aborted"), { name: "AbortError" })],
  ["a TransportReplacedError", "replaced", () => Object.assign(new Error("replaced"), { name: "TransportReplacedError" })],
  ["any other error", "failed", () => new Error("channel closed")]
]) {
  test(`${name} closes the request as ${expected} and reaches the caller unchanged`, async (t) => {
    clockAt(t);
    const { transport, calls } = pendingTransport();
    const path = `/api/ptd-${expected}`;
    const request = transport.fetch(path);
    const error = make();
    calls[0].options.demand.bytes = 12;
    calls[0].reject(error);
    await assert.rejects(request, actual => actual === error);
    const entry = transport.requestDemandSnapshot(10).closed.find(item => item.path === path);
    assert.equal(entry.outcome, expected);
    assert.equal(entry.receivedBytes, 12);
  });
}

test("a cancelled request is closed before a repeat of it opens, as attempt 2", async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const path = "/transcode/ptd-repeat/seg3.m4s";
  const first = transport.fetch(path);
  calls[0].reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
  await assert.rejects(first);
  transport.fetch(path).catch(() => {});
  const { open, closed } = transport.requestDemandSnapshot(10);
  assert.deepEqual(open.filter(entry => entry.path === path).map(entry => [entry.id, entry.attempt]),
    [[`GET ${path} #2`, 2]]);
  assert.deepEqual(closed.filter(entry => entry.path === path).map(entry => [entry.id, entry.outcome]),
    [[`GET ${path} #1`, "cancelled"]]);
  calls[1].resolve({ status: 200 });
});

/** A transport whose requests end as those of `WebRtcProxy` do: an abort rejects them, which their callers hear of later. */
function abortableTransport() {
  const transport = new ProxyTransport({ baseUrl: WEBRTC_BASE, fetchFn: (_path, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
  }) });
  const entriesOf = (path, now) => {
    const { open, closed } = transport.requestDemandSnapshot(now);
    const own = (list) => list.filter(entry => entry.path === path);
    return { open: own(open).map(({ attempt }) => attempt),
      closed: own(closed).map(({ attempt, outcome, closedAgeMs }) => [attempt, outcome, closedAgeMs]) };
  };
  return { transport, entriesOf };
}

test("a request is closed as cancelled in the step that aborts it, and its rejection adds nothing", async (t) => {
  const clock = clockAt(t);
  const { transport, entriesOf } = abortableTransport();
  const path = "/transcode/ptd-step/seg1.m4s";
  const abort = new AbortController();
  const request = transport.fetch(path, { signal: abort.signal });
  const refused = assert.rejects(request, { name: "AbortError" });
  clock.now = 100;
  abort.abort();
  assert.deepEqual(entriesOf(path, 100), { open: [], closed: [[1, "cancelled", 0]] });
  clock.now = 400;
  await refused;
  assert.deepEqual(entriesOf(path, 500), { open: [], closed: [[1, "cancelled", 400]] });
});

test("a request made again in the step that aborted it is the only one open", async (t) => {
  clockAt(t);
  const { transport, entriesOf } = abortableTransport();
  const path = "/transcode/ptd-again/seg1.m4s";
  const aborts = [new AbortController(), new AbortController()];
  const settledAll = [];
  const ask = ({ signal }) => { settledAll.push(transport.fetch(path, { signal }).catch(() => {})); };
  ask(aborts[0]);
  aborts[0].abort();
  ask(aborts[1]);
  assert.deepEqual(entriesOf(path, 0), { open: [2], closed: [[1, "cancelled", 0]] });
  aborts[1].abort();
  await Promise.all(settledAll);
});

test("an abort after the answer leaves the request completed", async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const abort = new AbortController();
  const request = transport.fetch("/api/ptd-answered", { signal: abort.signal });
  calls[0].resolve({ status: 200 });
  await request;
  abort.abort();
  await settle();
  const closed = transport.requestDemandSnapshot(10).closed.filter(entry => entry.path === "/api/ptd-answered");
  assert.deepEqual(closed.map(({ outcome }) => outcome), ["completed"]);
});

test("a replaced request is closed as replaced and its asked-again request is open as attempt 2", async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const path = "/transcode/ptd-replaced/seg4.m4s";
  const first = transport.fetch(path);
  calls[0].reject(Object.assign(new Error("replaced"), { name: "TransportReplacedError" }));
  await assert.rejects(first);
  transport.fetch(path).catch(() => {});
  const snapshot = transport.requestDemandSnapshot(10);
  assert.equal(snapshot.closed.find(entry => entry.path === path).outcome, "replaced");
  assert.equal(snapshot.open.find(entry => entry.path === path).attempt, 2);
  calls[1].resolve({ status: 200 });
});

test("a WebRTC transport reports the ledger, not an unavailable marker", async (t) => {
  clockAt(t);
  const { transport } = pendingTransport();
  const snapshot = transport.requestDemandSnapshot(0);
  assert.notEqual(snapshot.available, false);
  assert.equal(Array.isArray(snapshot.open), true);
  assert.equal(Array.isArray(snapshot.closed), true);
  assert.deepEqual(snapshot.cut, { open: 0, closed: 0 });
  assert.equal("truncated" in snapshot, false);
});

test("an HTTP transport reports the demand as unavailable", () => {
  const transport = ProxyTransport.fromHttp("http://127.0.0.1:9/");
  assert.deepEqual(transport.requestDemandSnapshot(0), { available: false, reason: "http-transport" });
});

test("an HTTP transport's real fetch receives no demand option and the response is unchanged", async (t) => {
  clockAt(t);
  const response = { status: 200 };
  const received = [];
  t.mock.method(globalThis, "fetch", async (url, options) => { received.push({ url, options }); return response; });
  const transport = ProxyTransport.fromHttp("http://127.0.0.1:9/");
  const { requestDemand } = await import("../public/domain/request-demand.js");
  assert.equal(await transport.fetch("/api/ptd-http?x=1", { method: "GET" }), response);
  assert.equal(received.length, 1);
  assert.equal(received[0].url, "http://127.0.0.1:9/api/ptd-http?x=1");
  assert.equal("demand" in received[0].options, false);
  await settle();
  assert.ok(requestDemand.snapshot(10).closed.some(entry => entry.path === "/api/ptd-http?x=1" && entry.outcome === "completed"),
    "the request was still recorded");
});

test("a long session of more than 64 distinct paths, each closed record past the 30 s window, is never reported as cut", async (t) => {
  const clock = clockAt(t);
  requestDemand.reset();
  const transport = new ProxyTransport({ baseUrl: WEBRTC_BASE, fetchFn: async () => ({ status: 200 }) });
  const reported = [];
  for (let index = 0; index < 70; index += 1) {
    clock.now += 40_000;
    await transport.fetch(`/transcode/ptd-long/seg${index}.m4s`);
    clock.now += 31_000;
    reported.push(transport.requestDemandSnapshot(clock.now).cut);
  }
  assert.equal(reported.length, 70);
  assert.deepEqual(reported.filter(cut => cut === undefined || cut.open !== 0 || cut.closed !== 0), []);
});

test("with waitTrace enabled a client-logs request is in the ledger but writes no trace line", async (t) => {
  const clock = clockAt(t);
  const saved = { ...waitTrace };
  const lines = [];
  const records = [];
  t.after(() => Object.assign(waitTrace, saved));
  t.mock.method(console, "debug", (...values) => lines.push(values.join(" ")));
  Object.assign(waitTrace, { enabled: true, emit: record => records.push(record) });
  requestDemand.reset();
  const transport = new ProxyTransport({ baseUrl: WEBRTC_BASE, fetchFn: async () => ({ status: 204 }) });
  await transport.fetch("/api/client-logs", { method: "POST", body: "[]" });
  const { open, closed } = transport.requestDemandSnapshot(clock.now);
  assert.deepEqual(open, []);
  assert.deepEqual(closed.map(entry => [entry.id, entry.method, entry.outcome]), [["POST /api/client-logs #1", "POST", "completed"]]);
  assert.deepEqual(lines.filter(line => line.includes("client-logs")), []);
  assert.deepEqual(records.filter(record => JSON.stringify(record).includes("client-logs")), []);
});

test("after a reset the page's new request of the same id stays open when the old request aborts", async (t) => {
  const clock = clockAt(t);
  const { transport, calls } = pendingTransport();
  const path = "/transcode/ptd-reset/seg9.m4s";
  const old = transport.fetch(path);
  requestDemand.reset();
  transport.fetch(path).catch(() => {});
  calls[0].reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
  await assert.rejects(old);
  const { open, closed } = transport.requestDemandSnapshot(clock.now);
  assert.deepEqual(open.map(entry => entry.id), [`GET ${path} #1`]);
  assert.deepEqual(closed, []);
  calls[1].resolve({ status: 200 });
});

test("more than 64 distinct paths with a live record each, none cut from open or closed, give a cut of zero", async (t) => {
  const clock = clockAt(t);
  requestDemand.reset();
  const { transport, calls } = pendingTransport();
  for (let index = 0; index < 40; index += 1) {
    const request = transport.fetch(`/transcode/ptd-live/done${index}.m4s`);
    calls[index].resolve({ status: 200 });
    await request;
  }
  for (let index = 0; index < 40; index += 1) transport.fetch(`/transcode/ptd-live/open${index}.m4s`).catch(() => {});
  const { open, closed, cut, truncated } = transport.requestDemandSnapshot(clock.now);
  assert.equal(open.length, 40);
  assert.equal(closed.length, 40);
  assert.deepEqual(cut, { open: 0, closed: 0 });
  assert.equal(truncated, undefined);
});

test("a path whose records all left the window restarts at attempt 1, one still in the window keeps counting", async (t) => {
  const clock = clockAt(t);
  requestDemand.reset();
  const transport = new ProxyTransport({ baseUrl: WEBRTC_BASE, fetchFn: async () => ({ status: 200 }) });
  const gone = "/transcode/ptd-gone/seg1.m4s";
  const kept = "/transcode/ptd-kept/seg1.m4s";
  await transport.fetch(gone);
  clock.now += 20_000;
  await transport.fetch(kept);
  clock.now += 15_000;
  transport.requestDemandSnapshot(clock.now);
  const again = [];
  transport.fetch(gone).catch(() => {});
  transport.fetch(kept).catch(() => {});
  for (const entry of transport.requestDemandSnapshot(clock.now).open) again.push(entry.id);
  assert.deepEqual(again.sort(), [`GET ${gone} #1`, `GET ${kept} #2`]);
});

test("a request made with a signal already aborted is closed as cancelled in the call", (t) => {
  clockAt(t);
  const { transport, entriesOf } = abortableTransport();
  const path = "/transcode/ptd-aborted/seg1.m4s";
  const abort = new AbortController();
  abort.abort();
  transport.fetch(path, { signal: abort.signal }).catch(() => {});
  assert.deepEqual(entriesOf(path, 0), { open: [], closed: [[1, "cancelled", 0]] });
});

test("a cancelled request writes one line of its closing, also when its rejection is heard later", async (t) => {
  clockAt(t);
  const saved = { ...waitTrace };
  const lines = [];
  t.after(() => Object.assign(waitTrace, saved));
  t.mock.method(console, "debug", (...values) => lines.push(values.join(" ")));
  Object.assign(waitTrace, { enabled: true, emit: () => {} });
  requestDemand.reset();
  const { transport } = abortableTransport();
  const abort = new AbortController();
  const request = transport.fetch("/transcode/ptd-line/seg1.m4s", { signal: abort.signal });
  abort.abort();
  await assert.rejects(request);
  assert.equal(lines.filter(line => line.includes("[demand] closed")).length, 1);
});
