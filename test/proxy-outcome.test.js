/**
 * @file What the page makes of the proxy's answers about THIS viewer's output
 * — roadmap item 97, step 11.
 *
 * `output-unavailable`: nothing the proxy holds or could make is admitted by
 * the viewer's link, and the viewer is told why in terms of their connection.
 * `assignment-lost`: a part they were given can no longer be given again, and
 * the page starts a new viewing. Both reach the page through one channel, told
 * by the loader before the player hears of the failure.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  describeUnavailable,
  NoCapacityError,
  noteProxyOutcome,
  onProxyOutcome,
  OutputUnavailableError,
  outcomeBelongsTo,
  outcomeOf,
  viewingOfPath
} from "../public/domain/proxy-outcome.js";
import { problemOf } from "./fixtures/problems.js";

test("an outcome names the output its request addressed and the seek it was sent under", () => {
  const outcome = outcomeOf(
    problemOf(409, "assignment-lost", { reason: "gone" }),
    "/transcode/abc%2Fd/v/720/segment-00005.mp4?consumer=c1",
    "seek-3"
  );
  assert.equal(outcome.outputId, "abc/d");
  assert.equal(outcome.seekId, "seek-3");
});

test("a path names its output and nothing of the viewing", () => {
  assert.deepEqual(viewingOfPath("/transcode/abc%2Fd/v/720/segment-00005.mp4?consumer=c1"), { outputId: "abc/d" });
  assert.deepEqual(viewingOfPath("/api/transcode-sessions/x/progress"), { outputId: "" });
});

test("an outcome of an earlier seek in the same output is not the present one's", () => {
  const outcome = outcomeOf(problemOf(409, "assignment-lost"), "/transcode/s1/v/720/segment-00005.mp4", "seek-2");
  const verdict = outcomeBelongsTo(outcome, { sessionId: "s1", seekId: "seek-3" });
  assert.equal(verdict.belongs, false);
  assert.match(verdict.reason, /seek-2/);
});

test("an outcome about the file played before this one is not this viewing's", () => {
  const outcome = outcomeOf(problemOf(409, "assignment-lost"), "/transcode/old/v/720/segment-00005.mp4", "seek-3");
  assert.equal(outcomeBelongsTo(outcome, { sessionId: "new", seekId: "seek-3" }).belongs, false);
  assert.equal(outcomeBelongsTo(outcome, { sessionId: null, seekId: "seek-3" }).belongs, false, "nothing is playing");
});

test("an outcome of the present seek is acted on", () => {
  const outcome = outcomeOf(problemOf(409, "output-unavailable"), "/transcode/s1/v/480/init.mp4", "seek-4");
  assert.deepEqual(outcomeBelongsTo(outcome, { sessionId: "s1", seekId: "seek-4" }), { belongs: true, reason: "" });
});

test("only the two outcomes the proxy states are read as outcomes", () => {
  assert.deepEqual(
    outcomeOf(problemOf(409, "assignment-lost", { reason: "gone" }), "/transcode/x/v/720/segment-00005.mp4", "seek-1"),
    {
      outcome: "assignment-lost",
      reason: "gone",
      figures: null,
      path: "/transcode/x/v/720/segment-00005.mp4",
      outputId: "x",
      seekId: "seek-1"
    }
  );
  assert.equal(outcomeOf(problemOf(409, "output-unavailable", { figures: { verdict: "does not fit" } }), "/p").figures.verdict, "does not fit");
  const { reason, figures } = outcomeOf(problemOf(409, "output-unavailable"), "/p");
  assert.deepEqual([reason, figures], ["", null], "a problem that gives neither");
  assert.equal(outcomeOf(problemOf(409, null, { detail: "assignment-lost" }), "/p"), null, "a plain refusal is not an outcome");
  assert.equal(outcomeOf(null, "/p"), null);
});

test("an outcome reaches every listener, and a listener that stopped hears nothing", () => {
  const heard = [];
  const stop = onProxyOutcome((outcome) => heard.push(outcome.outcome));
  noteProxyOutcome({ outcome: "assignment-lost", reason: "", figures: null, path: "/p" });
  stop();
  noteProxyOutcome({ outcome: "output-unavailable", reason: "", figures: null, path: "/p" });
  assert.deepEqual(heard, ["assignment-lost"]);
});

test("link estimates never become a viewer-facing refusal", () => {
  const text = describeUnavailable({ figures: { verdict: "does not fit", linkMbps: 3, totalMbps: 928.8 } }, 1080);
  assert.match(text, /could not be prepared right now/);
  assert.doesNotMatch(text, /928\.8|Mbit\/s|faster connection|needs about|carries about/);
});

test("the error the loading flow shows already speaks to the viewer, and offers Retry", () => {
  const error = new OutputUnavailableError({ reason: "proxy wording", figures: { verdict: "does not fit", linkMbps: 3, totalMbps: 3.768 } });
  assert.doesNotMatch(error.message, /proxy wording/, "the proxy's own words stay in the log");
  assert.equal(error.reason, "proxy wording");
  assert.equal(error.canRetry, true, "a link changes, so the answer can");
});

test("no-capacity is a retryable machine refusal with its figures kept for the log", () => {
  const figures = { speedX: 0.82, outputKey: "source:0:720" };
  const error = new NoCapacityError({ reason: "no measured room", figures });

  assert.equal(error.name, "NoCapacityError");
  assert.equal(error.outcome, "no-capacity");
  assert.equal(error.reason, "no measured room");
  assert.equal(error.figures, figures);
  assert.equal(error.canRetry, true);
  assert.match(error.message, /enough capacity/);
  assert.doesNotMatch(error.message, /another proxy/);
  // The refusal is about this machine; it does not know who else is on it.
  assert.doesNotMatch(error.message, /viewer/);
});
