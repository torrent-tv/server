import assert from "node:assert/strict";
import test, { after } from "node:test";
import { reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { TorrentSession } from "../public/domain/torrent-session.js";

// What the page hands its transport when the viewer seeks (torrent-tv/meta#239, AC-53): the production
// `TorrentSession.reportSeek` and `SeekPosition.move` with the page's `announced` (`reportNow`), the real net reporter,
// and a fake transport that records every `fetch` in order. No proxy, no torrent, no browser.
const previousGlobals = { document: globalThis.document, HTMLVideoElement: globalThis.HTMLVideoElement,
  HTMLMediaElement: globalThis.HTMLMediaElement };
globalThis.document = { querySelector: () => null };
globalThis.HTMLVideoElement = class {};
globalThis.HTMLMediaElement = class {};
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

const LEDGER = { open: [], closed: [], cut: { open: 0, closed: 0 } };
const SOURCE_REPORT_PATH = "/api/sources/torrent%3Aabc/files/3/viewer";

/** A transport of one proxy: every request is recorded in `sent` with the label of the proxy that got it. */
function fakeTransport(sent, label) {
  return {
    baseUrl: `http://${label}.invalid/`,
    connection: { label },
    isHttp: false,
    url: path => `http://${label}.invalid${path}`,
    requestDemandSnapshot: () => LEDGER,
    async fetch(path, init = {}) {
      sent.push({ label, path, method: init.method ?? "GET", body: init.body === undefined ? null : JSON.parse(init.body) });
      if (path === "/api/sources") return { ok: true, json: async () => ({ playbackMapVersion: 1, sourceKey: "torrent:abc" }) };
      if (path === "/api/playback-plan") return { ok: true, json: async () => ({ mode: "hls" }) };
      return { ok: true, text: async () => "" };
    }
  };
}

/** The one-line name of a request in the order list: what it is and the generation it carries. */
function describe(request) {
  if (request.path.endsWith("/progress")) return `progress(${request.body.generation})`;
  if (request.path.endsWith("/seek")) return `/seek(${request.body.generation})`;
  if (request.path.endsWith("/net-report") || request.path === SOURCE_REPORT_PATH && request.body.seek !== true) {
    return `net-report(${request.body.generation})`;
  }
  if (request.path === SOURCE_REPORT_PATH) return `seek-report(${request.body.generation})`;
  return request.path;
}

function newSession() {
  const session = new TorrentSession(() => {});
  session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
    files: [{ index: 3, isVideo: true }] };
  return session;
}

function startReporter(t, session, transport, extra) {
  for (const level of ["debug", "log", "info"]) t.mock.method(console, level, () => {});
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);
  startNetReporter({ transport, sessionId: "on-screen", consumerId: session.consumerId, getBufferedAheadSec: () => 0,
    getGeneration: () => session.viewGeneration, ...extra });
}

/** A move made as the page makes it: `announced` sends the report at once, `restated` at the answer. */
function move(position, session, target, calls) {
  return position.move(target, {
    stopLoad: () => calls.push("stopLoad"),
    reportSeek: seekTarget => session.reportSeek(seekTarget),
    announced: () => reportNow(),
    restated: () => reportNow(),
    startLoad: () => calls.push("startLoad")
  });
}

test("a session branch seek hands the transport the `/seek` of the new generation and then a net report carrying it, before any answer",
  async t => {
    const sent = [];
    const transport = fakeTransport(sent, "proxy");
    const session = newSession();
    session.activeTranscodeSessions.set("on-screen", transport);
    session.currentTranscodeSession = { sessionId: "on-screen", transport };
    startReporter(t, session, transport);
    sent.length = 0;
    const calls = [];

    const moved = move(new SeekPosition(), session, 300, calls);

    assert.deepEqual(sent.map(describe), ["/seek(1)", "net-report(1)"], "both handed over in the step that raised the generation");
    assert.equal(sent[0].path, "/api/transcode-sessions/on-screen/seek");
    assert.equal(sent[0].body.positionSeconds, 300);
    await moved;
    assert.deepEqual(sent.map(describe), ["/seek(1)", "net-report(1)", "net-report(1)"], "the report at the answer stays");
    assert.deepEqual(calls, ["stopLoad", "startLoad"]);
  });

test("a source playback seek posts to the report path with `seek: true` and then sends a net report carrying the same generation, before any answer",
  async t => {
    const sent = [];
    const transport = fakeTransport(sent, "proxy");
    const session = newSession();
    await session.prepareProxyPlaybackPlan(3, transport);
    startReporter(t, session, transport, { reportPath: SOURCE_REPORT_PATH });
    sent.length = 0;
    const calls = [];

    const moved = move(new SeekPosition(), session, 300, calls);

    assert.deepEqual(sent.map(describe), ["seek-report(1)", "net-report(1)"]);
    assert.equal(sent[0].path, SOURCE_REPORT_PATH);
    assert.equal(sent[0].method, "POST");
    assert.equal(sent[0].body.seek, true);
    assert.equal(sent[0].body.positionSeconds, 300);
    await moved;
    assert.deepEqual(sent.map(describe), ["seek-report(1)", "net-report(1)", "net-report(1)"]);
  });

test("a progress request of the new generation asked in the next microtask follows the report", async t => {
  const sent = [];
  const transport = fakeTransport(sent, "proxy");
  const session = newSession();
  session.activeTranscodeSessions.set("on-screen", transport);
  session.currentTranscodeSession = { sessionId: "on-screen", transport };
  session.activeProgressPoll = {
    progressUrl: "https://proxy.invalid/api/transcode-sessions/on-screen/progress?consumer=viewer&generation=0",
    fetchFn: url => {
      const parsed = new URL(url);
      sent.push({ label: "proxy", path: parsed.pathname, method: "GET", body: { generation: Number(parsed.searchParams.get("generation")) } });
      return new Promise(() => {});
    }
  };
  startReporter(t, session, transport);
  sent.length = 0;

  const moved = move(new SeekPosition(), session, 300, []);
  await Promise.resolve();
  void session.fetchActiveTranscodeProgress();
  await moved;

  assert.deepEqual(sent.map(describe), ["/seek(1)", "net-report(1)", "progress(1)", "net-report(1)"]);
});

// Assumption A2 of `demand-stated-with-seek`: a session of an earlier file may linger beside the one on screen, and the
// loop of `reportSeek` sends the `/seek` of each session after the answer of the one before. What the transport is then
// handed is written down here, with the report between the two `/seek` requests.
test("with an earlier session lingering, the report is handed over after the first session's `/seek` and before the on-screen session's",
  async t => {
    const sent = [];
    const lingering = fakeTransport(sent, "lingering");
    const onScreen = fakeTransport(sent, "on-screen");
    const session = newSession();
    session.activeTranscodeSessions.set("lingering", lingering);
    session.activeTranscodeSessions.set("on-screen", onScreen);
    session.currentTranscodeSession = { sessionId: "on-screen", transport: onScreen };
    startReporter(t, session, onScreen);
    sent.length = 0;

    const moved = move(new SeekPosition(), session, 300, []);
    await moved;

    assert.deepEqual(sent.map(request => `${request.label}:${describe(request)}`),
      ["lingering:/seek(1)", "on-screen:net-report(1)", "on-screen:/seek(1)", "on-screen:net-report(1)"]);
  });

test("a seek whose `/seek` is refused on screen has announced, and the move rejects with the refusal", async t => {
  const sent = [];
  const transport = fakeTransport(sent, "proxy");
  const refusing = { ...transport, async fetch(path, init) {
    await transport.fetch(path, init);
    return path.endsWith("/seek") ? { ok: false, status: 500, text: async () => "no" } : { ok: true, text: async () => "" };
  } };
  const session = newSession();
  session.activeTranscodeSessions.set("on-screen", refusing);
  session.currentTranscodeSession = { sessionId: "on-screen", transport: refusing };
  t.mock.method(console, "warn", () => {});
  startReporter(t, session, refusing);
  sent.length = 0;
  const calls = [];

  await assert.rejects(move(new SeekPosition(), session, 300, calls), /Seek request failed \(500\)/);

  assert.deepEqual(sent.map(describe), ["/seek(1)", "net-report(1)"]);
  assert.deepEqual(calls, ["stopLoad"]);
});
