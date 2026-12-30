import assert from "node:assert/strict";
import test from "node:test";
import { waitForMediaReady } from "../public/domain/media-ready.js";

function media() {
  return Object.assign(new EventTarget(), { readyState: 0, videoWidth: 0, videoHeight: 0, error: null });
}

test("paused preparation waits for decoded data without starting playback", async () => {
  const video = media();
  let ready = false;
  const pending = waitForMediaReady(video).then(() => { ready = true; });
  Object.assign(video, { readyState: 1, videoWidth: 1920, videoHeight: 1080 });
  video.dispatchEvent(new Event("loadedmetadata"));
  await Promise.resolve();
  assert.equal(ready, false);
  video.readyState = 2;
  video.dispatchEvent(new Event("loadeddata"));
  await pending;
  assert.equal(ready, true);
});

test("cancellation releases a pending metadata wait", async () => {
  const controller = new AbortController();
  const pending = waitForMediaReady(media(), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("a proxy preparation failure releases the metadata wait with its original cause", async () => {
  const controller = new AbortController();
  const pending = waitForMediaReady(media(), { signal: controller.signal });
  const failure = new Error("source-input-exceeds-memory-capacity");
  controller.abort(failure);
  await assert.rejects(pending, error => error === failure);
});

test("an actual media error reports unsupported media", async () => {
  const video = media();
  const pending = waitForMediaReady(video, { unsupportedMessage: "Unsupported source" });
  video.error = { code: 4 };
  video.dispatchEvent(new Event("error"));
  await assert.rejects(pending, /Unsupported source/);
});

test("metadata is sufficient for a known compatible hidden output", async () => {
  const video = media();
  video.readyState = 1;
  await waitForMediaReady(video, { requirePicture: false });
});

test("a connection failure is recoverable rather than unsupported media", async () => {
  const video = media();
  video.error = { code: 2 };
  await assert.rejects(waitForMediaReady(video), { canRetry: true, message: "Media connection failed" });
});

test("already cancelled preparation does not accept cached media", async () => {
  const controller = new AbortController();
  controller.abort();
  const video = media();
  video.readyState = 2;
  await assert.rejects(waitForMediaReady(video, { signal: controller.signal }), { name: "AbortError" });
});

for (const disposition of ["success", "error", "abort"]) {
  test(`review closure: an asynchronous metadata observer cannot change ${disposition} or leak wait listeners`,
    { timeout: 4_000 }, async () => {
      const native = { readyState: 0, error: null, listeners: new Map(),
        addEventListener(name, run) { this.listeners.set(name, run); },
        removeEventListener(name, run) { if (this.listeners.get(name) === run) this.listeners.delete(name); },
        event(name) { this.listeners.get(name)?.(); }
      };
      const abortListeners = new Map();
      const cause = new Error("the real preparation was aborted");
      const signal = {
        aborted: false,
        reason: cause,
        addEventListener(name, run) { abortListeners.set(name, run); },
        removeEventListener(name, run) { if (abortListeners.get(name) === run) abortListeners.delete(name); }
      };
      const observerFault = new Error("fixture diagnostic sink failed");
      const seen = [];
      const result = waitForMediaReady(native, {
        signal, requirePicture: false, unsupportedMessage: "Unsupported source",
        onObservation(error) { seen.push(error); throw observerFault; }
      }).then(() => "ready", error => error);
      const satisfy = () => {
        if (disposition === "success") {
          native.readyState = 1;
          native.event("loadedmetadata");
        } else if (disposition === "error") {
          native.error = { code: 4 };
          native.event("error");
        } else {
          signal.aborted = true;
          abortListeners.get("abort")();
        }
      };

      assert.doesNotThrow(satisfy, "a diagnostic exception must not escape the native settlement callback");
      assert.equal(seen.length, 1, "the actual settlement exercised the throwing observer");
      const outcome = await Promise.race([result, new Promise(resolve => setImmediate(() => resolve("pending")))]);
      assert.notEqual(outcome, "pending", "the readiness promise must settle in the observed event turn");
      if (disposition === "success") assert.equal(outcome, "ready");
      else if (disposition === "error") assert.equal(outcome.message, "Unsupported source");
      else assert.equal(outcome, cause);
      assert.equal(native.listeners.size, 0);
      assert.equal(abortListeners.size, 0);
    });
}
