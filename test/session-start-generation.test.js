import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { NoCapacityError } from "../public/domain/proxy-outcome.js";
import { TorrentSession } from "../public/domain/torrent-session.js";

// The page states its generation where a proxy first learns of the viewer, and says when a proxy refuses the current
// one (torrent-tv/meta#247, item 10). A proxy keeps its copy of the viewer's generation from 0 and raises it only on a
// `/seek`, so a page whose generation rose before its first session (or before a rebuild on another connection) has to
// state it in `POST /api/transcode-sessions` (AC-32). A `409` progress answer that is not `no-capacity` for the
// current generation is logged once per generation (AC-35). The production `TorrentSession` runs over fake
// transports and a fake fetch; no proxy, network, browser or torrent is involved.
const previousGlobals = { document: globalThis.document, HTMLVideoElement: globalThis.HTMLVideoElement,
  HTMLMediaElement: globalThis.HTMLMediaElement };
globalThis.document = { querySelector: () => null, dispatchEvent: () => true };
globalThis.HTMLVideoElement = class {};
globalThis.HTMLMediaElement = class {};
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = 10_000;
const PLAYLIST = "#EXTM3U\n#EXTINF:4,\nsegment.m4s";

function answered(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => {
    if (body === undefined) throw new SyntaxError("no JSON body");
    return body;
  }, text: async () => (typeof body === "string" ? body : JSON.stringify(body ?? "")) };
}

/**
 * A transport of one proxy that records each session start's body. It answers the start with a session and its
 * playlist with a segment, or refuses the start with `no-capacity` when `refuse` is set. `lose()` closes its connection:
 * every later request rejects.
 */
function fakeTransport(label, { refuse = false } = {}) {
  const starts = [];
  let lost = false;
  return {
    starts,
    lose() { lost = true; },
    baseUrl: `http://${label}.invalid/`,
    connection: { label },
    isHttp: false,
    url: path => `http://${label}.invalid${path}`,
    requestDemandSnapshot: () => ({ open: [], closed: [], cut: { open: 0, closed: 0 } }),
    async fetch(path, init = {}) {
      if (lost) throw new Error(`the connection to ${label} is closed`);
      if (path === "/api/transcode-sessions") {
        starts.push(JSON.parse(init.body));
        if (refuse) return answered(409, { outcome: "no-capacity", reason: "start-needs-more-room", figures: null });
        return answered(200, { sessionId: `session-${label}`, playlistPath: `/hls/${label}/index.m3u8` });
      }
      if (path.endsWith(".m3u8")) return answered(200, PLAYLIST);
      return answered(200, {});
    }
  };
}

function quiet(t) {
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, () => {});
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);
}

// --- AC-32: the session start states the generation -------------------------------------------------------------

test("a session start after three seeks with no session states generation 3", { timeout: BOUND }, async t => {
  quiet(t);
  const session = new TorrentSession(() => {});
  for (const position of [100, 200, 300]) await session.reportSeek(position);
  const transport = fakeTransport("proxy", { refuse: true });

  await assert.rejects(session.tryCreateTranscodeSession(transport, "torrent:abc", 0), NoCapacityError);

  assert.equal(transport.starts.length, 1);
  assert.equal(transport.starts[0].generation, 3);
});

test("a session start with no seek before it states generation 0", { timeout: BOUND }, async t => {
  quiet(t);
  const session = new TorrentSession(() => {});
  const transport = fakeTransport("proxy", { refuse: true });

  await assert.rejects(session.tryCreateTranscodeSession(transport, "torrent:abc", 0), NoCapacityError);

  assert.equal(transport.starts[0].generation, 0);
});

test("a rebuild on a new connection after a transport loss states the generation current at the rebuild",
  { timeout: BOUND }, async t => {
    quiet(t);
    const session = new TorrentSession(() => {});
    for (const position of [100, 200, 300]) await session.reportSeek(position);
    const first = fakeTransport("first");
    await session.tryCreateTranscodeSession(first, "torrent:abc", 0);
    first.lose();
    // The viewer seeks while the connection is gone: the `/seek` cannot reach the session on screen.
    await assert.rejects(session.reportSeek(400), /closed/);
    const second = fakeTransport("second");

    await session.tryCreateTranscodeSession(second, "torrent:abc", 0);

    assert.equal(first.starts[0].generation, 3);
    assert.equal(session.viewGeneration, 4);
    assert.equal(second.starts.length, 1);
    assert.equal(second.starts[0].generation, 4, "the rebuild states the generation of the seek made after the loss");
  });

// --- AC-38: a seek while the start is out reaches the session once it exists ------------------------------------

const ALLOCATION_POSITION = 300;

/**
 * A transport of one proxy whose answer to the session start is held until `release()`; every request is recorded in
 * `sent` with its body. `started` resolves when the start has been sent.
 */
// A backstop for a reconciliation that never ends: more `/seek` requests than this fail the start. Chosen, above the one
// `/seek` any case here expects.
const SEEK_CAP = 5;

function heldStartTransport() {
  const sent = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  return {
    sent, started, release: () => release(),
    baseUrl: "http://proxy.invalid/",
    connection: { label: "proxy" },
    isHttp: false,
    url: path => `http://proxy.invalid${path}`,
    requestDemandSnapshot: () => ({ open: [], closed: [], cut: { open: 0, closed: 0 } }),
    async fetch(path, init = {}) {
      sent.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      if (path === "/api/transcode-sessions") {
        markStarted();
        await held;
        return answered(200, { sessionId: "session-proxy", playlistPath: "/hls/proxy/index.m3u8" });
      }
      if (path.endsWith("/seek") && seeksOf({ sent }).length > SEEK_CAP) throw new Error(`more than ${SEEK_CAP} /seek requests`);
      if (path.endsWith(".m3u8")) return answered(200, PLAYLIST);
      return answered(200, {});
    }
  };
}

/** A session at generation `before` that streams file 0 over `transport` from the allocation position. */
async function streamingSession(before, transport, startPosition = () => ALLOCATION_POSITION) {
  const session = new TorrentSession(() => {});
  session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
    files: [{ index: 0, isVideo: true }] };
  for (let seek = 0; seek < before; seek += 1) await session.reportSeek(ALLOCATION_POSITION);
  const streamed = session.streamFileToVideoWithAudioTranscode(0, {}, {
    transport, sourceKey: "torrent:abc", playHls: async () => {},
    getStartPositionSeconds: startPosition
  });
  return { session, streamed };
}

const seeksOf = transport => transport.sent.filter(request => request.path.endsWith("/seek"));

test("a seek to the allocation position while the start is out is stated to the new session once the start answers",
  { timeout: BOUND }, async t => {
    quiet(t);
    const transport = heldStartTransport();
    const { session, streamed } = await streamingSession(2, transport);
    await transport.started;

    await session.reportSeek(ALLOCATION_POSITION);
    transport.release();
    await streamed;

    const start = transport.sent.find(request => request.path === "/api/transcode-sessions");
    assert.equal(start.body.generation, 2, "the start stated the generation it was sent in");
    assert.equal(session.viewGeneration, 3);
    assert.equal(seeksOf(transport).length, 1, "one /seek follows the start's answer");
    assert.equal(seeksOf(transport)[0].path, "/api/transcode-sessions/session-proxy/seek");
    assert.equal(seeksOf(transport)[0].body.generation, 3);
    assert.equal(seeksOf(transport)[0].body.positionSeconds, ALLOCATION_POSITION);
  });

test("a move to a new position while the start is out is stated to the new session by one /seek, at the current generation",
  { timeout: BOUND }, async t => {
    quiet(t);
    const transport = heldStartTransport();
    let position = ALLOCATION_POSITION;
    const { session, streamed } = await streamingSession(2, transport, () => position);
    await transport.started;

    position = 400;
    transport.release();
    await streamed;

    assert.equal(seeksOf(transport).length, 1, "one /seek follows the start's answer");
    assert.equal(seeksOf(transport)[0].path, "/api/transcode-sessions/session-proxy/seek");
    assert.equal(seeksOf(transport)[0].body.generation, session.viewGeneration);
    assert.equal(seeksOf(transport)[0].body.positionSeconds, 400);
  });

test("a seek to a new position while the start is out is stated to the new session by one /seek, at the current generation",
  { timeout: BOUND }, async t => {
    quiet(t);
    const transport = heldStartTransport();
    let position = ALLOCATION_POSITION;
    const { session, streamed } = await streamingSession(2, transport, () => position);
    await transport.started;

    position = 400;
    await session.reportSeek(400);
    transport.release();
    await streamed;

    assert.equal(session.viewGeneration, 3);
    assert.equal(seeksOf(transport).length, 1, "one /seek follows the start's answer");
    assert.equal(seeksOf(transport)[0].body.generation, 3);
    assert.equal(seeksOf(transport)[0].body.positionSeconds, 400);
  });

test("a start with no seek while it is out is followed by no /seek", { timeout: BOUND }, async t => {
  quiet(t);
  const transport = heldStartTransport();
  const { session, streamed } = await streamingSession(2, transport);
  await transport.started;

  transport.release();
  await streamed;

  assert.equal(session.viewGeneration, 2);
  assert.equal(seeksOf(transport).length, 0);
});

// --- AC-35: a refusal of the current generation is logged once per generation -----------------------------------

/** Every line the page wrote to the console. */
function consoleLines(t) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.map(String).join(" ")); });
  }
  return lines;
}

/** The production session at the given generation, its progress read answered by `answer(url)`. */
async function sessionAt(generation, answer) {
  const session = new TorrentSession(() => {});
  for (let seek = 0; seek < generation; seek += 1) await session.reportSeek(10 + seek);
  const asked = [];
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/session-on-screen/progress?consumer=viewer&generation=0",
    fetchFn: async url => { asked.push(url); return answer(url, session); }
  };
  return { session, asked };
}

const refusedLines = (lines, generation) =>
  lines.filter(line => line.includes(`[progress] proxy refused generation ${generation} of the current viewing (409)`));

test("two 409 answers with no outcome for the current generation are logged once, naming the generation",
  { timeout: BOUND }, async t => {
    const lines = consoleLines(t);
    const { session, asked } = await sessionAt(2, () => answered(409, {}));

    assert.equal(await session.fetchActiveTranscodeProgress(), null);
    assert.equal(await session.fetchActiveTranscodeProgress(), null);

    assert.equal(asked.length, 2);
    assert.match(asked[0], /generation=2/);
    assert.equal(refusedLines(lines, 2).length, 1);
  });

test("a 409 for the next generation after a seek is logged again, for that generation", { timeout: BOUND },
  async t => {
    const lines = consoleLines(t);
    const { session } = await sessionAt(6, () => answered(409, {}));
    await session.fetchActiveTranscodeProgress();
    await session.reportSeek(500);

    await session.fetchActiveTranscodeProgress();

    assert.equal(refusedLines(lines, 6).length, 1);
    assert.equal(refusedLines(lines, 7).length, 1);
  });

test("a 409 with no JSON body for the current generation is logged as a refusal", { timeout: BOUND },
  async t => {
    const lines = consoleLines(t);
    const { session } = await sessionAt(9, () => answered(409, undefined));

    assert.equal(await session.fetchActiveTranscodeProgress(), null);

    assert.equal(refusedLines(lines, 9).length, 1);
  });

test("a 409 for a generation a seek replaced while the request was out is dropped without the line", { timeout: BOUND },
  async t => {
    const lines = consoleLines(t);
    const { session } = await sessionAt(11, async (_url, current) => {
      await current.reportSeek(700);
      return answered(409, {});
    });

    assert.equal(await session.fetchActiveTranscodeProgress(), null);

    assert.equal(session.viewGeneration, 12);
    assert.equal(lines.some(line => line.includes("proxy refused generation")), false);
  });

test("a 409 that says no-capacity is raised and not logged as a refused generation", { timeout: BOUND }, async t => {
  const lines = consoleLines(t);
  const { session } = await sessionAt(13, () => answered(409, { outcome: "no-capacity", reason: "start-needs-more-room", figures: null }));

  await assert.rejects(session.fetchActiveTranscodeProgress(), NoCapacityError);

  assert.equal(lines.some(line => line.includes("proxy refused generation")), false);
});
