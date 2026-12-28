import test from "node:test";
import assert from "node:assert/strict";
import { WaitingModel } from "../public/domain/waiting-model.js";
import { formatWaitingText } from "../public/domain/waiting-text.js";
import { forecastRunning, viewerNotWaiting } from "./fixtures/forecast-stub.js";

function readiness(overrides = {}) {
  return { version: 1, ready: false, delaySeconds: 7.5, bufferedSeconds: 2, reserveSeconds: 10, ...overrides };
}

test("does not present a numeric ETA from partial proxy readiness", () => {
  const model = new WaitingModel();
  assert.equal(model.update({ playbackReadiness: readiness({ delaySeconds: 0.035 }) }).etaSeconds, null);
  assert.match(formatWaitingText({ etaSeconds: null, readinessReason: "minimum-safe-delay" }),
    /Playback readiness has not been confirmed/);
});

test("keeps the browser buffer cushion while total time remains unknown", () => {
  const model = new WaitingModel();
  const answer = model.update({ playbackReadiness: readiness(), bufferedAhead: 4 });

  assert.equal(answer.etaSeconds, null);
  assert.equal(answer.cushionPercent, 40);
  assert.equal(answer.cushionRemainingSeconds, 6);
});

test("a full browser buffer does not create a total-wait estimate", () => {
  const model = new WaitingModel();
  const answer = model.update({ playbackReadiness: readiness(), bufferedAhead: 10 });

  assert.equal(answer.etaSeconds, null);
  assert.equal(answer.cushionPercent, 100);
  assert.equal(answer.cushionRemainingSeconds, 0);
});

// The proxy's two answers that carry no forecast leave the forecast the model holds as it is
// (torrent-tv/meta#239, AC-49).
const held = () => readiness({ delaySeconds: 107, reason: "minimum-safe-delay", reserveSeconds: 4,
  operations: [{ track: "video", operation: "copy", inputCodec: "h264" }] });

for (const [name, stub] of [["forecast-running", forecastRunning], ["viewer-not-waiting", viewerNotWaiting]]) {
  test(`the ${name} answer leaves the held forecast's reason and cushion`, () => {
    const model = new WaitingModel();
    const before = model.update({ playbackReadiness: held(), bufferedAhead: 1 });
    const answer = model.update({ playbackReadiness: stub() });

    assert.equal(before.reason, "minimum-safe-delay");
    assert.equal(answer.reason, "minimum-safe-delay");
    assert.equal(answer.cushionPercent, 25);
    assert.equal(answer.cushionRemainingSeconds, 3);
  });

  test(`the ${name} answer with nothing held reads as a forecast not received`, () => {
    const answer = new WaitingModel().update({ playbackReadiness: stub() });

    assert.equal(answer.reason, "forecast-not-received");
    assert.equal(answer.cushionPercent, null);
  });

  test(`a forecast after the ${name} answer replaces the held one`, () => {
    const model = new WaitingModel();
    model.update({ playbackReadiness: held(), bufferedAhead: 1 });
    model.update({ playbackReadiness: stub() });
    const answer = model.update({ playbackReadiness: readiness({ reason: "init-size-unavailable", reserveSeconds: 8 }) });

    assert.equal(answer.reason, "init-size-unavailable");
    assert.equal(answer.cushionPercent, 12.5);
    assert.equal(answer.cushionRemainingSeconds, 7);
  });

  test(`a null answer after the ${name} answer still clears the held forecast`, () => {
    const model = new WaitingModel();
    model.update({ playbackReadiness: held(), bufferedAhead: 1 });
    model.update({ playbackReadiness: stub() });
    const answer = model.update({ playbackReadiness: null });

    assert.equal(answer.reason, "forecast-not-received");
    assert.equal(answer.cushionPercent, null);
  });
}

test("a null answer replaces the held forecast", () => {
  const model = new WaitingModel();
  model.update({ playbackReadiness: held(), bufferedAhead: 1 });
  const answer = model.update({ playbackReadiness: null });

  assert.equal(answer.reason, "forecast-not-received");
  assert.equal(answer.cushionPercent, null);
});

test("a ready forecast replaces the held one", () => {
  const model = new WaitingModel();
  model.update({ playbackReadiness: held(), bufferedAhead: 1 });
  const answer = model.update({ playbackReadiness: readiness({ ready: true, reason: "trajectory-safe-now" }) });

  assert.equal(answer.reason, "trajectory-safe-now");
  assert.equal(answer.cushionPercent, 100);
});

test("an answer whose reason is a string the page does not know is a forecast and replaces the held one", () => {
  const model = new WaitingModel();
  model.update({ playbackReadiness: held(), bufferedAhead: 1 });
  const answer = model.update({ playbackReadiness: readiness({ reason: "not-a-known-reason" }) });

  assert.equal(answer.reason, "not-a-known-reason");
});

const frameAction = { id: "frame-1", revision: 0, kind: "seek", startedAt: 100, targetSeconds: 20 };
function framePoint({ revision = 1, at = 100, pointMs = 2000, action = frameAction, state = "pending" } = {}) {
  return { action, forecastRevision: revision, at, state, observed: null,
    forecast: pointMs === null ? { state: "unknown", reason: "decode-presentation-service-unavailable", pointMs: null } :
      { state: "forecast", reason: null, pointMs, earliestAt: at + pointMs, latestAt: at + pointMs } };
}

test("a repeated revision does not renew the original deadline and expires without a zero point", t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const model = new WaitingModel();
  const endpoint = framePoint();
  assert.equal(model.update({ frameEndpoint: endpoint }).etaSeconds, 2);
  now = 600;
  assert.equal(model.update({ frameEndpoint: { ...endpoint } }).etaSeconds, 1.5);
  now = 1000;
  assert.equal(model.update({ frameEndpoint: framePoint({ at: 1000, pointMs: 2000 }) }).etaSeconds, 1.1);
  now = 2100;
  assert.equal(model.update().etaSeconds, null, "a still unobserved endpoint expires rather than showing zero");
});

test("a newer unavailable revision is not undone by an older reply with a later receipt mark", t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const model = new WaitingModel();
  assert.equal(model.update({ frameEndpoint: framePoint() }).etaSeconds, 2);
  now = 200;
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 2, at: now, pointMs: null }) }).etaSeconds, null);
  now = 300;
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 1, at: now }) }).etaSeconds, null);
  now = 400;
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 3, at: now, pointMs: 750 }) }).etaSeconds, 0.75);
});

test("a lower forecast revision cannot clear the current supported countdown", t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const model = new WaitingModel();
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 2 }) }).etaSeconds, 2);
  now = 200;
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 1, at: now, pointMs: null }) }).etaSeconds, 1.9);
});

test("a terminal action cannot be resumed by later evidence in that attempt", t => {
  t.mock.method(performance, "now", () => 100);
  for (const state of ["observed", "cancelled"]) {
    const model = new WaitingModel();
    assert.equal(model.update({ frameEndpoint: framePoint() }).etaSeconds, 2);
    assert.equal(model.update({ frameEndpoint: framePoint({ revision: 2, state, pointMs: null }) }).etaSeconds, null);
    assert.equal(model.update({ frameEndpoint: framePoint({ revision: 3 }) }).etaSeconds, null);
    const newAttempt = { ...frameAction, revision: 1 };
    assert.equal(model.update({ frameEndpoint: framePoint({ revision: 0, action: newAttempt }) }).etaSeconds, 2);
  }
});

test("a new action cannot be replaced by an old action with a newer receipt mark", t => {
  t.mock.method(performance, "now", () => 500);
  const model = new WaitingModel();
  const next = { ...frameAction, id: "frame-2", startedAt: 300 };
  assert.equal(model.update({ frameEndpoint: framePoint({ action: next, at: 400 }) }).etaSeconds, 1.9);
  assert.equal(model.update({ frameEndpoint: framePoint({ at: 500, revision: 100 }) }).etaSeconds, 1.9);
});

test("a point with a future browser mark or nonpending status is not shown", t => {
  t.mock.method(performance, "now", () => 100);
  for (const endpoint of [framePoint({ at: 101 }), framePoint({ state: "observed" }),
    { ...framePoint(), forecast: { state: "unknown", pointMs: 2000 } }]) {
    assert.equal(new WaitingModel().update({ frameEndpoint: endpoint }).etaSeconds, null);
  }
});

test("clearing a forecast explicitly keeps obsolete answers cancelled", t => {
  t.mock.method(performance, "now", () => 100);
  const model = new WaitingModel();
  assert.equal(model.update({ frameEndpoint: framePoint() }).etaSeconds, 2);
  assert.equal(model.update({ frameEndpoint: null }).etaSeconds, null);
  assert.equal(model.update({ frameEndpoint: framePoint({ revision: 2 }) }).etaSeconds, null);
});
