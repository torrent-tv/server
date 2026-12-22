import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_STATE, isWaiting } from "../public/domain/app-state.js";
import { WaitingModel } from "../public/domain/waiting-model.js";
import { formatWaitingText } from "../public/domain/waiting-text.js";

// The overlay reads an unsupported forecast version through the readiness gate
// (torrent-tv/meta#289); the handler is given it like its other imports.
const { readinessVerdict } = await import("../public/domain/readiness-gate.js").catch(() => ({}));

// The overlay says which reason it has no text of its own for (torrent-tv/meta#239, AC-48);
// the handler is given the page's answer to that and the text it shows instead.
const { hasReasonText, UNCONFIRMED_TEXT } = await import("../public/domain/waiting-text.js");

// What the viewer reads on the waiting screen comes from the proxy's
// `playbackReadiness`, through `WaitingModel`, into `formatWaitingText`. The
// production event handler runs here without a browser, for a cold start (the
// first frame has not been shown) and for a seek (it has).
const source = readFileSync(new URL("../public/components/waiting/waiting.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const handler = cutOut("  #onProxyMeasured = (event) => {");
const fileChosenHandler = cutOut("  #onFileChosen = (event) => {");
const stateChangedHandler = cutOut("  #onStateChanged = (event) => {");

function cutOut(head) {
  const from = source.indexOf(head);
  assert.ok(from >= 0, head);
  return source.slice(from, source.indexOf("\n  };", from) + 5);
}

class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }

function fakeConsole() {
  const lines = [];
  const record = (level) => (text) => lines.push({ level, text });
  return { lines, debug: record("debug"), log: record("log"), info: record("info"), warn: record("warn"),
    error: record("error") };
}

function overlay({ awaitingFirstPresentedFrame, waitSequence }) {
  const shown = [];
  const console = fakeConsole();
  const Overlay = new Function("CustomEvent", "WaitingModel", "readinessVerdict", "hasReasonText", "UNCONFIRMED_TEXT",
    "isWaiting", "APP_STATE", "console", "setTimeout", "clearTimeout", "shown", `
    return class {
      #awaitingFirstPresentedFrame = ${awaitingFirstPresentedFrame};
      #waitSequence = ${waitSequence};
      #waitStartedAt = null;
      #waitFileIndex = null;
      #wasWaiting = false;
      #timer = null;
      #pipelineStep = "";
      #lastRenderedText = null;
      #lastWaitEstimateTraceKey = null;
      #bufferedAhead = null;
      #measurements = {};
      #model = new WaitingModel();
      #unmappedReasonsSaid = new Set();
      #applyStep() {}
      #render() { shown.push({ ...this.#measurements }); }
      ${handler}
      ${fileChosenHandler}
      ${stateChangedHandler}
      receive(event) { this.#onProxyMeasured(event); }
      chooseFile(event) { this.#onFileChosen(event); }
      changeState(event) { this.#onStateChanged(event); }
    };
  `)(FakeCustomEvent, WaitingModel, readinessVerdict, hasReasonText, UNCONFIRMED_TEXT, isWaiting, APP_STATE, console,
    () => 1, () => {}, shown);
  const instance = new Overlay();
  return {
    shown,
    said: () => console.lines.filter(line => line.text.startsWith("[wait-text]")),
    receive: detail => instance.receive(new FakeCustomEvent("measured", { detail })),
    chooseFile: detail => instance.chooseFile(new FakeCustomEvent("file-chosen", { detail })),
    changeState: state => instance.changeState(new FakeCustomEvent("state-changed", { detail: { state } }))
  };
}

const readiness = { version: 1, ready: false, reason: "minimum-safe-delay", delaySeconds: 7.5,
  bufferedSeconds: 2, reserveSeconds: 10 };

for (const [name, state] of [
  ["a cold start", { awaitingFirstPresentedFrame: true, waitSequence: 0 }],
  ["a seek after the first frame", { awaitingFirstPresentedFrame: false, waitSequence: 1 }]
]) {
  test(`${name} shows the readiness the proxy reported, with no total time`, () => {
    const screen = overlay(state);
    screen.receive({ downloadStats: { downloadSpeed: 500_000 }, transcodeProgress: { state: "running" },
      playbackReadiness: readiness });

    const measurements = screen.shown.at(-1);
    assert.equal(measurements.readinessReason, "minimum-safe-delay");
    assert.equal(measurements.etaSeconds, undefined);
    assert.equal(measurements.cushionPercent, 20);
    assert.equal(measurements.cushionRemainingSeconds, 8);
    const text = formatWaitingText(measurements);
    assert.match(text, /Playback readiness has not been confirmed/);
    assert.doesNotMatch(text, /until playback/);
  });

  test(`${name} keeps the reason until the next answer replaces it`, () => {
    const screen = overlay(state);
    const running = { state: "running" };
    screen.receive({ transcodeProgress: running, playbackReadiness: readiness });
    screen.receive({ transcodeProgress: running,
      playbackReadiness: { ...readiness, ready: true, reason: "trajectory-safe-now", delaySeconds: 0 } });

    const measurements = screen.shown.at(-1);
    assert.equal(measurements.readinessReason, "trajectory-safe-now");
    assert.equal(measurements.cushionPercent, 100);
  });
}

// A reason the page has no text of its own for is said once per wait and reason (AC-48).
const said = reason =>
  `[wait-text] reason ${reason} has no text of its own; shown as "Playback readiness has not been confirmed"`;
const answer = reason => ({ playbackReadiness: { ...readiness, reason } });

test("a reason with no text of its own is said once for the same answer twice in one wait", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive(answer("not-a-known-reason"));
  screen.receive(answer("not-a-known-reason"));

  assert.deepEqual(screen.said(), [{ level: "debug", text: said("not-a-known-reason") }]);
});

test("a second reason with no text of its own is said as well", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive(answer("not-a-known-reason"));
  screen.receive(answer("init-size-unavailable"));
  screen.receive(answer("not-a-known-reason"));

  assert.deepEqual(screen.said().map(line => line.text), [said("not-a-known-reason"), said("init-size-unavailable")]);
});

test("a reason with its own text is not said", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive(answer("minimum-safe-delay"));
  screen.receive({ downloadStats: { downloadSpeed: 1 } });

  assert.deepEqual(screen.said(), []);
});

test("the reason of a ready answer is not said: the overlay does not show the unconfirmed text for it", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive({ playbackReadiness: { ...readiness, ready: true, reason: "trajectory-safe-now" } });
  screen.receive({ playbackReadiness: { ...readiness, ready: true, reason: "trajectory-safe-now" } });

  assert.deepEqual(screen.said(), []);
});

test("a reason with no text of its own is not said while the overlay shows the update text", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive({ transcodeProgress: { state: "running" },
    playbackReadiness: { ...readiness, version: 2, reason: "not-a-known-reason" } });

  assert.equal(screen.shown.at(-1).readinessUnavailable, true, "the overlay shows the update text");
  assert.deepEqual(screen.said(), []);
});

test("a new wait after a file is chosen says the first reason again", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: true, waitSequence: 1 });
  screen.receive(answer("not-a-known-reason"));
  screen.chooseFile({ fileIndex: 1, originalOpen: true });
  screen.receive(answer("not-a-known-reason"));

  assert.deepEqual(screen.said().map(line => line.text), [said("not-a-known-reason"), said("not-a-known-reason")]);
});

test("a new wait after the state turns to waiting says the first reason again", () => {
  const screen = overlay({ awaitingFirstPresentedFrame: false, waitSequence: 1 });
  screen.receive(answer("not-a-known-reason"));
  screen.changeState(APP_STATE.ADVANCING);
  screen.changeState(APP_STATE.STALLED);
  screen.receive(answer("not-a-known-reason"));

  assert.deepEqual(screen.said().map(line => line.text), [said("not-a-known-reason"), said("not-a-known-reason")]);
});
