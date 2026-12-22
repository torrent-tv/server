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
