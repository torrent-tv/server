import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { stopNetReporter } from "../public/domain/net-report.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { createViewingStore } from "../public/domain/viewing-store.js";
import { eventFrom } from "./fixtures/contract-events.js";
import { ViewingProcess } from "./fixtures/viewing-proxy.js";

// The session on screen is started again, as it was started, on a proxy that no longer holds it (torrent-tv/meta#247,
// item 11 step 2, AC-41). The proxy names a session by its output, so the start it is sent must describe the same output:
// the same file, the same picture choice, the same start options and the soundtrack of the viewer's store. The production
// `TorrentSession` runs over fake transports that record each start's body; no proxy, network, browser or torrent is
// involved.
const previousGlobals = { document: globalThis.document, HTMLMediaElement: globalThis.HTMLMediaElement };
globalThis.document = { querySelector: () => null, dispatchEvent: () => true };
globalThis.HTMLMediaElement = class {};
after(() => {
  for (const [name, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = { timeout: 10_000 };
const PLAYLIST = "#EXTM3U\n#EXTINF:4,\nsegment.m4s";

function answered(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body ?? "")) };
}

/** The stores of the file, which no session is started by. */
const noMaterial = () => ({ named() {}, receive() {}, disconnected() {}, use() {}, closeFile() {} });

/** The viewer's store with file 4 open, over a process that adopts each seek. */
function openStore(t) {
  const viewing = createViewingStore({ createWriter, createReader, createMaterialReplicas: noMaterial, log: () => {}, now: Date.now, randomUUID,
    setTimer: () => 0, clearTimer: () => {} });
  const process = new ViewingProcess();
  t.after(() => { process.close(); });
  const pageEnd = {
    send: ({ type, subject, data }) => { setImmediate(() => { process.receive(proxyEnd, eventFrom("/viewers/viewer-1", type, data, { subject })); }); },
    close: () => {}, messagesWaiting: async () => false
  };
  const proxyEnd = { send: event => { setImmediate(() => { viewing.receive(pageEnd, event); }); }, close: () => {} };
  process.connected(proxyEnd);
  viewing.connected(pageEnd, { mediaReplaced: true });
  viewing.openFile({ sourceKey: "torrent:abc", fileIndex: 4, positionSeconds: 0, paused: false });
  return viewing;
}

/** A transport of one proxy that answers each session start with the same session and records the start's body. */
function fakeTransport(label, onStart = () => {}) {
  const starts = [];
  return {
    starts,
    baseUrl: `http://${label}.invalid/`,
    connection: { label },
    isHttp: false,
    url: path => `http://${label}.invalid${path}`,
    requestDemandSnapshot: () => ({ open: [], closed: [], cut: { open: 0, closed: 0 } }),
    async fetch(path, init = {}) {
      if (path === "/api/transcode-sessions") {
        starts.push(JSON.parse(init.body));
        onStart();
        return answered(200, { sessionId: "e79bbd3ac3a5bcba", playlistPath: "/transcode/e79bbd3ac3a5bcba/index.m3u8" });
      }
      if (path.includes(".m3u8")) return answered(200, PLAYLIST);
      return answered(200, {});
    }
  };
}

/**
 * File 4 started with its picture copied, its soundtrack 2 copied, for a 1280x720 picture in `mp4` segments; the
 * viewer then listens to soundtrack 3, re-encoded, by the store. The session is started again over a second transport; the
 * body of that start is returned.
 */
async function startedAgain(t) {
  const viewing = openStore(t);
  const session = quietSession(t, { viewing });
  await session.tryCreateTranscodeSession(fakeTransport("before"), "torrent:abc", 4, null, false, STARTED_WITH);
  viewing.set("soundtrack", { trackIndex: 3, browserPlays: false });
  const again = fakeTransport("again");
  await session.startAgain(again, "torrent:abc");
  assert.equal(again.starts.length, 1, "one session start reached the proxy");
  return Object.assign(again.starts[0], { viewing });
}
const STARTED_WITH = { transcodeAudio: false, audioTrackIndex: 2, visiblePicture: { width: 1280, height: 720 }, segmentFormat: "mp4" };

/** A session whose lines and reports go nowhere. */
function quietSession(t, options) {
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, () => {});
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);
  return new TorrentSession(() => {}, options);
}

test("a session started again names the file it was started for", BOUND, async t => {
  assert.equal((await startedAgain(t)).fileIndex, 4);
});

test("a session started again keeps the picture choice it was started with", BOUND, async t => {
  assert.equal((await startedAgain(t)).transcodeVideo, false);
});

test("a session started again keeps the options it was started with", BOUND, async t => {
  const { visiblePicture, segmentFormat } = await startedAgain(t);
  assert.deepEqual({ visiblePicture, segmentFormat }, { visiblePicture: { width: 1280, height: 720 }, segmentFormat: "mp4" });
});

test("a session started again has the soundtrack of the viewer's store, which stays as it is", { ...BOUND }, async t => {
  const { audioTrackIndex, transcodeAudio, viewing } = await startedAgain(t);
  assert.deepEqual({ audioTrackIndex, transcodeAudio }, { audioTrackIndex: 3, transcodeAudio: true });
  assert.deepEqual(viewing.soundtrack, { trackIndex: 3, browserPlays: false });
});

test("a session without a viewer's store is started again with the soundtrack it was started with", BOUND, async t => {
  const session = quietSession(t);
  await session.tryCreateTranscodeSession(fakeTransport("before"), "torrent:abc", 4, null, false, STARTED_WITH);
  const again = fakeTransport("again");
  await session.startAgain(again, "torrent:abc");
  const [{ audioTrackIndex, transcodeAudio }] = again.starts;
  assert.deepEqual({ audioTrackIndex, transcodeAudio }, { audioTrackIndex: 2, transcodeAudio: false });
});

/** The soundtrack of the store at the moment each of these starts reaches the proxy. */
async function writtenAtStarts(t, starts) {
  const viewing = openStore(t);
  const session = quietSession(t, { viewing });
  const written = [];
  const transport = fakeTransport("proxy", () => { written.push(viewing.soundtrack); });
  for (const options of starts) await session.tryCreateTranscodeSession(transport, "torrent:abc", 4, null, false, options);
  return written;
}

test("a later start that has the sound re-encoded is written as a track the browser does not play", { ...BOUND },
  async t => {
    assert.deepEqual(await writtenAtStarts(t, [{ transcodeAudio: false }, { transcodeAudio: true }]),
      [{ trackIndex: 0, browserPlays: true }, { trackIndex: 0, browserPlays: false }]);
  });

test("a start that names no soundtrack, or an impossible one, is written as the first one, as the proxy is asked", { ...BOUND },
  async t => {
    const viewing = openStore(t);
    const session = quietSession(t, { viewing });
    const written = [];
    const transport = fakeTransport("proxy", () => { written.push(viewing.soundtrack.trackIndex); });
    for (const options of [{ audioTrackIndex: 3 }, { audioTrackIndex: -1 }, { audioTrackIndex: 3 }, { audioTrackIndex: 1.5 }, { audioTrackIndex: 3 }, {}]) {
      await session.tryCreateTranscodeSession(transport, "torrent:abc", 4, null, false, options);
    }
    assert.deepEqual(written, [3, 0, 3, 0, 3, 0]);
    assert.deepEqual(transport.starts.map(start => start.audioTrackIndex), [3, undefined, 3, undefined, 3, undefined]);
    assert.deepEqual(transport.starts.map(start => "audioTrackIndex" in start), [true, false, true, false, true, false],
      "the first track is asked for by naming none");
  });

test("a progress read over a second connection ends at the signal given to it and at the session's own", { ...BOUND },
  async t => {
    const session = quietSession(t);
    session.activeProgressPoll = { progressUrl: "https://proxy.invalid/api/transcode-sessions/e79bbd3ac3a5bcba/progress?consumer=viewer" };
    const unanswered = { fetch: (_path, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => { reject(signal.reason); });
    }) };
    const given = new AbortController();
    const first = session.fetchActiveTranscodeProgressVia(unanswered, { signal: given.signal });
    given.abort();
    await assert.rejects(first, { name: "AbortError" });
    const second = session.fetchActiveTranscodeProgressVia(unanswered, { signal: new AbortController().signal });
    session.abortController.abort();
    await assert.rejects(second, { name: "AbortError" });
  });

test("a session started again states neither a place nor a number of the viewing", BOUND, async t => {
  const start = await startedAgain(t);
  assert.deepEqual(["startPositionSeconds", "generation"].filter(name => name in start), []);
});

test("a session started again with no session on screen is refused", BOUND, async () => {
  const session = new TorrentSession(() => {});
  await assert.rejects(session.startAgain(fakeTransport("after"), "torrent:abc"), /No transcode session on screen/);
});
