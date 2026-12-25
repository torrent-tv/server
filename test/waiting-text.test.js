import assert from "node:assert/strict";
import test from "node:test";
import { formatWaitingText, sourceFileIndexesForOperations } from "../public/domain/waiting-text.js";

// The page's own text for a wait reason it has no wording for is the text of a
// wait that is not confirmed; `hasReasonText` says which reasons have wording
// (torrent-tv/meta#239, AC-48).
const waitingText = await import("../public/domain/waiting-text.js");

function hasReasonText(reason) {
  assert.equal(typeof waitingText.hasReasonText, "function", "public/domain/waiting-text.js exports hasReasonText");
  return waitingText.hasReasonText(reason);
}

const NOT_CONFIRMED = "Playback readiness has not been confirmed";
const lastLine = (measurements) => formatWaitingText(measurements).split("\n").at(-1);

// The reasons that keep an entry, with the text each has today.
const REASONS_WITH_TEXT = [
  ["forecast-not-received", "Playback measurements have not arrived"],
  ["incomplete-state", "Media duration or required tracks are not available"],
  ["separate-audio-not-observed", "The selected audio track has not reached the playhead"],
  ["timeline-unavailable", "Media segment times are not available"],
  ["link-rate-unavailable", "The client connection has not been measured"],
  ["segment-size-unavailable", "Output segment sizes are not available"],
  ["download-rate-unavailable", "The source download has not been measured"],
  ["minimum-safe-delay", NOT_CONFIRMED],
  ["source-input-ranges-unavailable", "The source byte ranges needed by upcoming segments are not available yet"],
  ["source-measurement-unavailable", "Source measurements are not available"],
  ["media-continuity-unavailable", "A gap in the required media timeline prevents playback"],
  ["service-not-advancing", "A required data service is not progressing"],
  ["subtitles-pending", "The selected subtitles are being read"]
];
const REASONS_WITHOUT_TEXT = ["init-size-unavailable", "run-open-unavailable", "encoder-input-path-unknown",
  "forecast-running", "not-a-known-reason"];
const REASONS_THE_PROXY_NO_LONGER_SENDS = ["encode-rate-unavailable", "download-schedule-unavailable"];
const ROOM_REASONS = ["cushion-exceeds-storage", "download-slower-than-playback"];

test("unavailable measurements are identified without an estimating placeholder", () => {
  const text = formatWaitingText({ readinessReason: "link-rate-unavailable" });
  assert.equal(text.split("\n").length, 3);
  assert.match(text, /The client connection has not been measured/);
  assert.doesNotMatch(text, /Estimating/);
});

test("a zero estimate remains visible only as a measured duration", () => {
  assert.equal(formatWaitingText({ etaSeconds: 0 }).split("\n").at(-1), "0 seconds until playback");
});

test("shows supply, configured output paths and total playback time", () => {
  const text = formatWaitingText({ stage: "Preparing playback", peers: 22, seeders: 12,
    downloadBytesPerSecond: 12 * 1024 * 1024, remainingBytes: 15 * 1024 * 1024,
    downloadedBytes: 15 * 1024 * 1024, neededBytes: 30 * 1024 * 1024,
    operations: [{ track: "audio", operation: "encode", inputCodec: "ac3", outputCodec: "aac", speed: 2 }],
    etaSeconds: 38 });
  const rows = text.split("\n");
  assert.equal(rows.length, 3);
  assert.equal(rows[0], "Preparing playback");
  assert.match(rows[1], /peers: 22.*tracker seeders: 12.*12.0 MB\/s.*15.0 MB of 30.0 MB needed.*Audio output path: encode ac3 to aac/);
  assert.doesNotMatch(rows[1], /2\.0x realtime/);
  assert.equal(rows[2], "38.00 seconds until playback");
});

test("an output mode is not described as active work", () => {
  const text = formatWaitingText({ operations: [
    { track: "video", operation: "copy", inputCodec: "h264", speed: 12 },
    { track: "audio", operation: "encode", inputCodec: "ac3", outputCodec: "aac", speed: 2 }
  ] });
  assert.match(text, /Video output path: copy h264/);
  assert.match(text, /Audio output path: encode ac3 to aac/);
  assert.doesNotMatch(text, /Copying|Encoding|12\.0x|2\.0x/);
});

test("source file indexes are unique and unknown scope remains unknown", () => {
  assert.deepEqual(sourceFileIndexesForOperations([
    { sourceFileIndexes: [2, 3] },
    { sourceFileIndexes: [3] }
  ]), [2, 3]);
  assert.equal(sourceFileIndexesForOperations([{ sourceFileIndexes: [2] }, {}]), null);
  assert.equal(sourceFileIndexesForOperations([{ sourceFileIndexes: [] }]), null);
});

test("formats wait estimates with precision that keeps display rounding within five percent", () => {
  const lastLine = (etaSeconds) => formatWaitingText({ etaSeconds }).split("\n").at(-1);
  assert.equal(lastLine(0.19), "0.190 seconds until playback");
  assert.equal(lastLine(1.05), "1.05 seconds until playback");
  assert.equal(lastLine(6.02), "6.02 seconds until playback");
  assert.equal(lastLine(10.5), "10.50 seconds until playback");
});

test("a proxy without the readiness forecast is identified", () => {
  assert.match(
    formatWaitingText({ readinessUnavailable: true }),
    /This proxy needs an update before playback can start/
  );
});

test("unresolved source byte ranges are not described as unknown media positions", () => {
  assert.match(formatWaitingText({ readinessReason: "source-input-ranges-unavailable" }),
    /source byte ranges needed by upcoming segments are not available yet/);
  assert.doesNotMatch(formatWaitingText({ readinessReason: "source-input-ranges-unavailable" }),
    /media positions have not been determined/);
});

test("both reasons that stood for the proxy's room show a wait that is not confirmed and name no disk", () => {
  for (const readinessReason of ROOM_REASONS) {
    const text = formatWaitingText({ readinessReason });
    assert.equal(text.split("\n").at(-1), NOT_CONFIRMED, readinessReason);
    assert.doesNotMatch(text, /disk|storage|free space|hold/i, readinessReason);
  }
});

test("the page has no line of its own for a start the proxy cannot hold on its disk", () => {
  assert.doesNotMatch(formatWaitingText({ readinessReason: "cushion-exceeds-storage" }), /downloads slower than it plays/);
});

test("a reason the page has no text for is shown as a wait that is not confirmed", () => {
  for (const readinessReason of REASONS_WITHOUT_TEXT) {
    assert.equal(lastLine({ readinessReason }), NOT_CONFIRMED, readinessReason);
  }
});

test("a reason the proxy no longer sends is shown as a wait that is not confirmed", () => {
  for (const readinessReason of REASONS_THE_PROXY_NO_LONGER_SENDS) {
    assert.equal(lastLine({ readinessReason }), NOT_CONFIRMED, readinessReason);
  }
});

test("a reason that has its own text keeps it", () => {
  for (const [readinessReason, text] of REASONS_WITH_TEXT) {
    assert.equal(lastLine({ readinessReason }), text, readinessReason);
  }
});

test("no reason at all reads as a forecast that has not arrived", () => {
  assert.equal(lastLine({}), "Playback measurements have not arrived");
  assert.equal(formatWaitingText().split("\n").at(-1), "Playback measurements have not arrived");
});

test("a proxy without the forecast keeps its text over any reason", () => {
  for (const readinessReason of ["not-a-known-reason", "minimum-safe-delay"]) {
    assert.equal(lastLine({ readinessUnavailable: true, readinessReason }),
      "This proxy needs an update before playback can start", readinessReason);
  }
});

test("a finite estimate keeps its text over any reason", () => {
  for (const readinessReason of ["not-a-known-reason", "minimum-safe-delay"]) {
    assert.equal(lastLine({ etaSeconds: 12, readinessReason }), "12.00 seconds until playback", readinessReason);
  }
});

test("the text that the measurements are unavailable is never shown, for any input", () => {
  const inputs = [undefined, {}, ...REASONS_WITHOUT_TEXT, ...REASONS_THE_PROXY_NO_LONGER_SENDS, ...ROOM_REASONS,
    ...REASONS_WITH_TEXT.map(([reason]) => reason), "trajectory-safe-now"]
    .map((input) => typeof input === "string" ? { readinessReason: input } : input);
  inputs.push({ readinessUnavailable: true }, { etaSeconds: 3 }, { readinessReason: null });
  for (const input of inputs) {
    assert.doesNotMatch(formatWaitingText(input), /Required playback measurements are unavailable/, JSON.stringify(input));
  }
});

test("the page names the reasons it has text for", () => {
  for (const [reason] of REASONS_WITH_TEXT) assert.equal(hasReasonText(reason), true, reason);
  for (const reason of [...REASONS_WITHOUT_TEXT, ...REASONS_THE_PROXY_NO_LONGER_SENDS, ...ROOM_REASONS,
    "trajectory-safe-now"]) {
    assert.equal(hasReasonText(reason), false, reason);
  }
});

test("the text of a wait that is not confirmed is exported for the overlay's log line", () => {
  assert.equal(waitingText.UNCONFIRMED_TEXT, NOT_CONFIRMED);
});

test("the output paths of 200,000 operations are written without throwing (torrent-tv/meta#584)", () => {
  const operations = Array.from({ length: 200_000 }, () => ({ operation: "copy", track: "video" }));
  // The second line joins the paths with " • ".
  const paths = formatWaitingText({ operations }).split("\n")[1].split(" • ");
  assert.equal(paths.filter((path) => path === "Video output path: copy").length, 200_000);
});
