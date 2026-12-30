import test from "node:test";
import assert from "node:assert/strict";
import { onProxyOutcome } from "../public/domain/proxy-outcome.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { problemResponse } from "./fixtures/problems.js";

/** The viewer's store with an answered seek. */
const answered = { present: { id: "seek-1" }, untilAnswered: async () => {} };
const settled = () => new Promise(resolve => setImmediate(resolve));

test("aborting a fragment cancels its transport and suppresses a late response", async () => {
  let reply;
  let signal;
  const Loader = createWebRtcHlsLoader({ fetch: (_path, options) => {
    signal = options.signal;
    return new Promise(resolve => { reply = resolve; });
  } }, "viewer", answered);
  const loader = new Loader();
  const calls = [];
  loader.load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, {
    onSuccess: () => calls.push("success"), onError: () => calls.push("error")
  });
  await settled();
  assert.equal(signal.aborted, false, "the request was sent and is under way");
  loader.abort();
  assert.equal(signal.aborted, true);
  reply({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  await settled();
  assert.deepEqual(calls, []);
});

test("aborting a load while its refusal is read tells neither the player nor the page", async t => {
  const calls = [];
  t.after(onProxyOutcome(({ outcome }) => { calls.push(outcome); }));
  const refusal = problemResponse(409, "assignment-lost");
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();
  const Loader = createWebRtcHlsLoader({ fetch: async () => ({ ok: false, status: 409, headers: refusal.headers,
    text: () => { reading.resolve(); return body.promise; } }) }, "viewer", answered);
  const loader = new Loader();
  loader.load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, { onError: () => calls.push("error") });
  await reading.promise;
  loader.abort();
  body.resolve(await refusal.text());
  await settled();
  assert.deepEqual(calls, []);
});

/** A loader under a store whose seek has no answer yet; `answer` gives it. The wait ends with its signal, as the store's does. */
function waitingLoader() {
  const { promise, resolve: answer } = Promise.withResolvers();
  const requests = [];
  const Loader = createWebRtcHlsLoader({ fetch: path => {
    requests.push(path);
    return new Promise(() => {});
  } }, "viewer", { present: { id: "seek-1" }, untilAnswered: signal => new Promise((resolve, reject) => {
    void promise.then(resolve);
    signal?.addEventListener("abort", () => { reject(signal.reason); });
  }) });
  const loader = new Loader();
  const loading = loader.load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, {});
  return { loader, loading, answer, requests };
}

test("a load dropped while its seek waits for the answer waits no longer", async () => {
  const { loader, loading, requests } = waitingLoader();
  let isOver = false;
  void loading.then(() => { isOver = true; });
  await settled();
  loader.abort();
  await settled();
  assert.equal(isOver, true);
  assert.deepEqual(requests, []);
});

test("a load dropped in the step of its seek's answer is not sent", async () => {
  const { loader, loading, answer, requests } = waitingLoader();
  answer();
  await Promise.resolve();
  loader.abort();
  await loading;
  assert.deepEqual(requests, []);
});

test("an outcome names the seek its request was sent under, not the one present at its arrival", async t => {
  const outcomes = [];
  t.after(onProxyOutcome(outcome => { outcomes.push(outcome.seekId); }));
  const viewing = { ...answered };
  const { promise, resolve } = Promise.withResolvers();
  const Loader = createWebRtcHlsLoader({ fetch: () => promise }, "viewer", viewing);
  new Loader().load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, { onError: () => {} });
  await settled();
  viewing.present = { id: "seek-2" };
  resolve(problemResponse(409, "assignment-lost", { reason: "gone" }));
  await settled();
  assert.deepEqual(outcomes, ["seek-1"]);
});

test("reusing a loader cannot revive a response from its previous viewing", async () => {
  const requests = [];
  const Loader = createWebRtcHlsLoader({ fetch: (_path, options) => new Promise(resolve => {
    requests.push({ resolve, signal: options.signal });
  }) });
  const loader = new Loader();
  const calls = [];
  for (const name of ["first", "second"]) loader.load({ url: "http://webrtc-proxy/" + name }, {}, {
    onSuccess: () => calls.push(name), onError: () => calls.push("error")
  });
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve({ ok: true, text: async () => "old" });
  await settled();
  assert.deepEqual(calls, []);
  loader.destroy();
  assert.equal(requests[1].signal.aborted, true);
});

test("a request whose connection was replaced is asked again, and the player never hears of it", async () => {
  const requests = [];
  const Loader = createWebRtcHlsLoader({ fetch: (path) => new Promise((resolve, reject) => {
    requests.push({ path, resolve, reject });
  }) }, "viewer", answered);
  const loader = new Loader();
  const calls = [];
  loader.load({ url: "http://webrtc-proxy/transcode/a/a/0/segment-00268.mp4", responseType: "arraybuffer" }, {}, {
    onSuccess: () => calls.push("success"), onError: (error) => calls.push(`error ${error.text}`)
  });
  await settled();
  assert.equal(requests.length, 1);
  const replaced = new Error("Data channel replaced by another connection.");
  replaced.name = "TransportReplacedError";
  requests[0].reject(replaced);
  await settled();
  assert.equal(requests.length, 2, "the same request went out again");
  assert.equal(requests[1].path, requests[0].path);
  assert.deepEqual(calls, []);
  requests[1].resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });
  await settled();
  assert.deepEqual(calls, ["success"]);
});

test("any other failure still reaches the player once", async () => {
  const requests = [];
  const Loader = createWebRtcHlsLoader({ fetch: () => new Promise((resolve, reject) => {
    requests.push({ resolve, reject });
  }) });
  const loader = new Loader();
  const calls = [];
  loader.load({ url: "http://webrtc-proxy/transcode/a/segment.mp4", responseType: "arraybuffer" }, {}, {
    onSuccess: () => calls.push("success"), onError: (error) => calls.push(`error ${error.text}`)
  });
  requests[0].reject(new Error("Data channel request timed out."));
  await settled();
  assert.equal(requests.length, 1);
  assert.deepEqual(calls, ["error Data channel request timed out."]);
});
test("proxy retry decisions and connection loss reach the HLS error controller", async () => {
  for (const [status, body, expected] of [[500, { reason: "damaged source", canRetry: false }, false],
    [503, {}, true], [503, { canRetry: true }, true], [503, { canRetry: false }, false]]) {
    const Loader = createWebRtcHlsLoader({ fetch: async () => problemResponse(status, null, body) });
    const details = await new Promise(resolve => new Loader().load({ url: "http://webrtc-proxy/segment.mp4" }, {}, {
      onError: (_error, _context, details) => resolve(details)
    }));
    assert.equal(details.canRetry, expected);
    assert.equal(details.status, status);
  }
  const lost = Object.assign(new Error("connection closed"), { code: "TRANSPORT_LOST", canRetry: true });
  const Loader = createWebRtcHlsLoader({ fetch: async () => { throw lost; } });
  const details = await new Promise(resolve => new Loader().load({ url: "http://webrtc-proxy/segment.mp4" }, {}, {
    onError: (_error, _context, details) => resolve(details)
  }));
  assert.equal(details.waitingTransport, true);
  assert.equal(details.canRetry, true);
});
