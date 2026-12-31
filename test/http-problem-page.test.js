/**
 * @file How the page reads an error answer (torrent-tv/meta#574, AC 6; `page-http-problems`): one function gives a problem for
 * any answer, and each reader decides by its name, its `canRetry` or its status, never by its text. Answers are `Response`
 * objects made here; nothing is requested.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { NoCapacityError, onProxyOutcome, OutputUnavailableError } from "../public/domain/proxy-outcome.js";
import { TorrentSession, waitForHlsPlaylist } from "../public/domain/torrent-session.js";
import { lastProxyRefusal } from "../public/domain/proxy-refusal.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { NO_PROBLEM, otherResponse, PROBLEM_TYPE, problemOf, problemResponse, typeOf } from "./fixtures/problems.js";

const BOUND = { timeout: 5_000 };
const FIGURES = { speedX: 0.82 };
/** The form before RFC 9457, which nothing reads any more. */
const oldForm = (status, body) => Response.json(body, { status });
const WARMING = "HLS playlist is still warming up";

// --- the one function -------------------------------------------------------------------------------------------------

/** Loaded here, so that a missing module fails its tests and not the file. */
const read = async (response) => (await import("../public/domain/http-problem.js")).readHttpProblem(response);

test("a problem is read with its name, its text and its extension members", BOUND, async () => {
  const members = { detail: "This proxy cannot take this video now.", reason: "memory", figures: FIGURES, canRetry: false };
  const { type, status, detail, reason, figures, canRetry } = await read(problemResponse(409, "no-capacity", members));
  assert.deepEqual({ type, status, detail, reason, figures, canRetry }, { type: typeOf("no-capacity"), status: 409, ...members });
});

test("a content type with a parameter is that of a problem, and the status is the one of the answer", BOUND, async () => {
  const body = JSON.stringify(problemOf(500, "assignment-lost"));
  const { type, status } = await read(otherResponse(409, `${PROBLEM_TYPE}; charset=utf-8`, body));
  assert.deepEqual([type, status], [typeOf("assignment-lost"), 409]);
});

test("an answer of the data channel is read like one of the network", BOUND, async () => {
  const { type } = await read({ ok: false, status: 409, headers: { get: (name) => (name.toLowerCase() === "content-type" ? PROBLEM_TYPE : null) },
    text: async () => JSON.stringify(problemOf(409, "output-unavailable")) });
  assert.equal(type, typeOf("output-unavailable"));
});

test("the name of a problem is that of its type, whatever its title says", BOUND, async () => {
  const { problemName } = await import("../public/domain/http-problem.js");
  const { title } = problemOf(409, "no-capacity");
  assert.equal(problemName(await read(problemResponse(409, null, { title }))), "");
  assert.equal(problemName(await read(problemResponse(409, "no-capacity", { title: "Conflict" }))), "no-capacity");
});

for (const status of [413, 502]) {
  for (const [what, contentType, body] of [...NO_PROBLEM, ["the form before", "application/json", '{"error":"x","outcome":"no-capacity","canRetry":true}']]) {
    test(`a ${status} with ${what} is a problem of that status without a name`, BOUND, async () => {
      const problem = await read(otherResponse(status, contentType, body));
      assert.deepEqual([problem.type, problem.status, problem.canRetry], ["about:blank", status, undefined]);
      assert.ok(problem.title);
    });
  }
}

test("a body that ends with an error is a problem of its status without a name", BOUND, async () => {
  const cut = new ReadableStream({ pull(controller) { controller.error(new Error("the connection ended")); } });
  const { type, status } = await read(new Response(cut, { status: 502, headers: { "content-type": PROBLEM_TYPE } }));
  assert.deepEqual([type, status], ["about:blank", 502]);
});

// --- the readers ------------------------------------------------------------------------------------------------------

const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc", files: [{ index: 1, isVideo: true }] };

/** A session on screen whose proxy answers `path` with what `answer` gives, and the registration of the torrent as it should. */
function sessionOver(answer) {
  const session = new TorrentSession(() => {}, { getFiles: () => TORRENT.files });
  session.current = TORRENT;
  const transport = { baseUrl: "http://proxy.invalid", connection: {}, url: (path) => `http://proxy.invalid${path}`,
    fetch: async (path) => (path === "/api/sources" ? Response.json({ sourceKey: "torrent:abc", playbackMapVersion: 1 }) : answer()) };
  session.currentTranscodeSession = { sessionId: "s1", transport };
  session.activeTranscodeSessions.set("s1", transport);
  return { session, transport };
}

/** What each request of the page makes of the answer: the value it gives, or the error it fails with. */
const READERS = {
  plan: (answer) => { const { session, transport } = sessionOver(answer); return session.prepareProxyPlaybackPlan(1, transport); },
  start: (answer) => { const { session, transport } = sessionOver(answer); return session.tryCreateTranscodeSession(transport, "torrent:abc", 1); },
  quality: (answer) => sessionOver(answer).session.prepareQualityVariant(480, 10),
  soundtrack: (answer) => sessionOver(answer).session.prepareAudioTrack(1, 10),
  // A wait that goes on ends with the page's cancellation.
  playlist: (answer) => {
    const cancellation = new AbortController();
    return waitForHlsPlaylist("/playlist", { signal: cancellation.signal, fetchFn: async () => {
      setTimeout(() => { cancellation.abort(); });
      return answer();
    } });
  }
};
const failureOf = (reader, answer) => READERS[reader](answer).then((value) => assert.fail(`${reader} gave ${JSON.stringify(value)}`), (error) => error);

/** Whether a failure of each reader may be tried again: `[reader, status, canRetry of the answer or undefined, expected]`. */
const RETRY = [
  ["plan", 500, undefined, true], ["plan", 500, true, true], ["plan", 500, false, false], ["plan", 404, undefined, true],
  ["start", 503, undefined, true], ["start", 503, true, true], ["start", 503, false, false],
  ["start", 500, undefined, false], ["start", 500, true, false], ["start", 409, undefined, false], ["start", 410, false, false],
  ["quality", 500, undefined, false], ["quality", 500, true, true], ["quality", 500, false, false],
  ["soundtrack", 500, undefined, false], ["soundtrack", 500, true, true], ["soundtrack", 500, false, false],
  ["playlist", 500, undefined, false], ["playlist", 500, true, false], ["playlist", 410, undefined, false], ["playlist", 404, false, false], ["playlist", 503, false, false]
];
for (const [reader, status, canRetry, expected] of RETRY) {
  test(`a ${reader} refused with ${status} and canRetry ${canRetry} fails with its detail and canRetry ${expected}`, BOUND, async () => {
    const members = { detail: "what the proxy says", ...(canRetry === undefined ? {} : { canRetry }) };
    const error = await failureOf(reader, () => problemResponse(status, null, members));
    assert.equal(error.canRetry, expected);
    assert.ok(error.message.endsWith("what the proxy says"), error.message);
  });
}

for (const [what, type, body] of NO_PROBLEM) {
  test(`${what} in the place of a problem leaves the decision to the status`, { ...BOUND }, async (t) => {
    t.mock.method(console, "warn", () => {});
    const decided = {};
    for (const [reader, status] of [["plan", 502], ["start", 502], ["start", 503], ["quality", 502], ["soundtrack", 502], ["playlist", 502]]) {
      const error = await failureOf(reader, () => otherResponse(status, type, body));
      assert.ok(error.message.includes(String(status)), `${reader}: ${error.message}`);
      assert.doesNotMatch(error.message, /undefined/, reader);
      decided[`${reader} ${status}`] = error.canRetry;
    }
    assert.deepEqual(decided, { "plan 502": true, "start 502": false, "start 503": true, "quality 502": false, "soundtrack 502": false, "playlist 502": false });
    assert.equal(await READERS.soundtrack(() => otherResponse(404, type, body)), "unsupported");
  });
}

test("a soundtrack answered 404 is one the session does not have, whatever the problem says", { ...BOUND }, async () => {
  for (const members of [{}, { canRetry: false }, { canRetry: true }]) {
    assert.equal(await READERS.soundtrack(() => problemResponse(404, null, members)), "unsupported");
  }
});

test("a quality the proxy has no output for is given back as unavailable, with its reason and figures", BOUND, async () => {
  const { ready, unavailable } = await READERS.quality(() => problemResponse(409, "output-unavailable", { reason: "link", figures: FIGURES }));
  assert.equal(ready, false);
  assert.ok(unavailable instanceof OutputUnavailableError);
  assert.deepEqual([unavailable.reason, unavailable.figures], ["link", FIGURES]);
});

test("a quality refused under another name, or under that one with another status, is a failure with its reason", BOUND, async () => {
  for (const [status, name] of [[409, null], [409, "no-capacity"], [500, "output-unavailable"]]) {
    const error = await failureOf("quality", () => problemResponse(status, name, { reason: "memory" }));
    assert.deepEqual([error instanceof OutputUnavailableError, error.code], [false, "memory"], `${status} ${name}`);
  }
  assert.equal((await failureOf("quality", () => problemResponse(500))).code, "quality-preparation-failed");
});

for (const [name, ErrorType] of [["no-capacity", NoCapacityError], ["output-unavailable", OutputUnavailableError]]) {
  test(`a start refused as ${name} says so with the reason and the figures, and only with 409`, BOUND, async () => {
    const members = { reason: "memory", figures: FIGURES };
    const error = await failureOf("start", () => problemResponse(409, name, members));
    assert.ok(error instanceof ErrorType, String(error));
    assert.deepEqual([error.reason, error.figures, error.canRetry], ["memory", FIGURES, true]);
    assert.ok(!(await failureOf("start", () => problemResponse(500, name, members)) instanceof ErrorType));
  });
}

test("a start answered 500 is not asked again, whatever its text says", BOUND, async () => {
  let asked = 0;
  const error = await failureOf("start", () => {
    asked += 1;
    return asked === 1 ? problemResponse(500, null, { detail: WARMING, error: WARMING }) : problemResponse(500);
  });
  assert.deepEqual([asked, error.canRetry], [1, false]);
});

test("the form before is read by nobody: its status alone decides", BOUND, async () => {
  for (const outcome of ["no-capacity", "output-unavailable"]) {
    const error = await failureOf("start", () => oldForm(409, { error: "x", outcome }));
    assert.equal(error.outcome, undefined, outcome);
  }
  assert.equal((await failureOf("start", () => oldForm(503, { error: "x", terminal: true }))).canRetry, true);
});

// --- the loader of playlists and segments -----------------------------------------------------------------------------

/** What hls.js is told of a load that is answered so, and the outcomes the page was told of before. */
async function loaded(t, answer) {
  const outcomes = [];
  t.after(onProxyOutcome(({ outcome, reason, outputId, seekId }) => { outcomes.push({ outcome, reason, outputId, seekId }); }));
  const Loader = createWebRtcHlsLoader({ fetch: async () => answer }, "viewer", { present: { id: "seek-1" }, untilAnswered: async () => {} });
  const { promise, resolve } = Promise.withResolvers();
  new Loader().load({ url: "http://webrtc-proxy/transcode/a/v/720/segment-1.mp4", responseType: "arraybuffer" }, {},
    { onError: (error, _context, details) => { resolve({ ...error, details, outcomes: [...outcomes] }); } });
  return promise;
}

for (const name of ["assignment-lost", "output-unavailable"]) {
  test(`a segment refused as ${name} reaches the page with its reason before the player hears of it`, BOUND, async (t) => {
    const { outcomes } = await loaded(t, problemResponse(409, name, { reason: "gone" }));
    assert.deepEqual(outcomes, [{ outcome: name, reason: "gone", outputId: "a", seekId: "seek-1" }]);
  });
}

test("the reason of a refusal is told to hls.js and kept for the log; without one its status is told", BOUND, async (t) => {
  const refused = await loaded(t, problemResponse(500, null, { reason: "damaged source", detail: "a text" }));
  assert.deepEqual([refused.text, refused.details.reason, lastProxyRefusal()], ["damaged source", "damaged source", "damaged source"]);
  const unnamed = await loaded(t, problemResponse(500, null, { detail: "a text" }));
  assert.deepEqual([unnamed.text, unnamed.details.reason, lastProxyRefusal()], ["HTTP 500", "HTTP 500", "damaged source"]);
});

test("a segment refused under another name, or under none, is no outcome", { ...BOUND }, async (t) => {
  for (const answer of [problemResponse(409, "no-capacity"), problemResponse(409, null, { detail: "assignment-lost" }), problemResponse(500, "something-else")]) {
    assert.deepEqual((await loaded(t, answer)).outcomes, []);
  }
});

test("hls.js may ask again when canRetry says so, and without it only after 503", BOUND, async (t) => {
  const told = [];
  for (const [status, members] of [[500, { canRetry: true }], [500, {}], [404, {}], [503, {}], [503, { canRetry: false }], [503, { canRetry: "no" }]]) {
    const { code, details } = await loaded(t, problemResponse(status, null, members));
    assert.deepEqual([code, details.status], [status, status]);
    told.push(details.canRetry);
  }
  assert.deepEqual(told, [true, false, false, true, false, true]);
  for (const [status, expected] of [[502, false], [503, true]]) {
    for (const [what, type, body] of NO_PROBLEM) {
      assert.equal((await loaded(t, otherResponse(status, type, body))).details.canRetry, expected, `${status} with ${what}`);
    }
  }
  assert.equal((await loaded(t, oldForm(503, { canRetry: false }))).details.canRetry, true, "the form before is not read");
});
