import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";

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

test("a request is open from the call, with its path without consumer, attempt and release age", { todo: "S-AC-1" }, async (t) => {
  const clock = clockAt(t, 1_000);
  const { transport, calls } = pendingTransport();
  transport.fetch("/api/ptd-open?generation=2&consumer=viewer", { method: "POST" }).catch(() => {});
  clock.now = 2_200;
  const { open, closed } = transport.requestDemandSnapshot(clock.now);
  assert.deepEqual(closed, []);
  assert.equal(open.length, 1);
  assert.equal(open[0].id, "POST /api/ptd-open?generation=2 #1");
  assert.equal(open[0].attempt, 1);
  assert.equal(open[0].releasedAgeMs, 1_200);
  calls[0].resolve({ status: 200 });
});

test("the demand handle given to the real fetch feeds the open entry's link and bytes", { todo: "S-AC-1" }, async (t) => {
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

test("the caller's options are not changed and waitProcess is still not passed on", { todo: "S-AC-1" }, async (t) => {
  clockAt(t);
  const { transport, calls } = pendingTransport();
  const options = { method: "GET", waitProcess: "A1", headers: { a: "b" } };
  transport.fetch("/api/ptd-options", options).catch(() => {});
  assert.equal("demand" in options, false);
  assert.equal("waitProcess" in calls[0].options, false);
  assert.deepEqual(calls[0].options.headers, { a: "b" });
  calls[0].resolve({ status: 200 });
});

test("a resolved request closes as completed with the bytes received", { todo: "S-AC-1" }, async (t) => {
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

test("an HTTP error status is still a completed transfer", { todo: "S-AC-1" }, async (t) => {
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
  test(`${name} closes the request as ${expected} and reaches the caller unchanged`, { todo: "S-AC-1" }, async (t) => {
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

test("a cancelled request is closed before a repeat of it opens, as attempt 2", { todo: "S-AC-1" }, async (t) => {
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

test("a replaced request is closed as replaced and its asked-again request is open as attempt 2", { todo: "S-AC-1" }, async (t) => {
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

test("a WebRTC transport reports the ledger, not an unavailable marker", { todo: "S-AC-1" }, async (t) => {
  clockAt(t);
  const { transport } = pendingTransport();
  const snapshot = transport.requestDemandSnapshot(0);
  assert.notEqual(snapshot.available, false);
  assert.equal(Array.isArray(snapshot.open), true);
  assert.equal(Array.isArray(snapshot.closed), true);
  assert.equal(snapshot.truncated, false);
});

test("an HTTP transport reports the demand as unavailable", { todo: "S-AC-1" }, () => {
  const transport = ProxyTransport.fromHttp("http://127.0.0.1:9/");
  assert.deepEqual(transport.requestDemandSnapshot(0), { available: false, reason: "http-transport" });
});

test("an HTTP transport's real fetch receives no demand option and the response is unchanged", { todo: "S-AC-3" }, async (t) => {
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
