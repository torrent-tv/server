import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { SESSION_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

// The session id is the proxy's answer, so it is untrusted input (torrent-tv/meta#247, AC-49; AGENTS.md "Security"
// rules 1 and 5). Each page log line that writes it writes it escaped for a log line: an id holding a line break gives
// one line, never a second line that reads as the page's own. The production `TorrentSession` runs over a fake transport
// and a captured console, and the whole page over fakes of the browser and the proxy; no torrent is involved.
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
const FORGED = "e79b\n[evt] forged";
const PLAYLIST = "#EXTM3U\n#EXTINF:4,\nsegment.m4s";

function answered(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body ?? "")) };
}

/** A transport of one proxy that answers a session start with the forged id. */
const transport = {
  baseUrl: "http://proxy.invalid/",
  connection: { label: "proxy" },
  isHttp: false,
  url: path => `http://proxy.invalid${path}`,
  requestDemandSnapshot: () => ({ open: [], closed: [], cut: { open: 0, closed: 0 } }),
  async fetch(path) {
    if (path === "/api/transcode-sessions") {
      return answered(200, { sessionId: FORGED, playlistPath: "/transcode/forged/index.m3u8" });
    }
    if (path.includes(".m3u8")) return answered(200, PLAYLIST);
    return answered(200, {});
  }
};

/** A session whose start the proxy answered with the forged id, and every `console.debug` line it wrote. */
async function forgedSession(t) {
  for (const level of ["log", "info", "warn"]) t.mock.method(console, level, () => {});
  const logged = [];
  t.mock.method(console, "debug", (...parts) => { logged.push(parts.map(String).join(" ")); });
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.after(stopNetReporter);
  const session = new TorrentSession(() => {});
  await session.tryCreateTranscodeSession(transport, "torrent:abc", 2, null, false, { transcodeAudio: true });
  return { session, logged };
}

test("a session created with an id holding a line break is logged on one line", BOUND, async t => {
  const { logged } = await forgedSession(t);
  const created = logged.filter(line => line.includes("transcode-session create"));
  assert.equal(created.length, 1, "the creation was logged");
  assert.doesNotMatch(created[0], /[\r\n]/);
});

test("a session released with an id holding a line break is logged on one line", BOUND, async t => {
  const { session, logged } = await forgedSession(t);
  session.releaseActiveTranscodeSessions({ reason: "switch-file" });
  const released = logged.filter(line => line.includes("transcode-session release"));
  assert.equal(released.length, 1, "the release was logged");
  assert.doesNotMatch(released[0], /[\r\n]/);
});

/** A process whose session id holds a line break, in addresses that are free of it. */
function forgingProcess() {
  const process = new ProxyProcess();
  process.sessionId = FORGED;
  const root = `/transcode/${encodeURIComponent(FORGED)}`;
  process.answerWith(/^POST \/api\/transcode-sessions$/, ({ body }) => {
    process.sessions.add(encodeURIComponent(FORGED));
    return { status: 200, body: JSON.stringify({ sessionId: FORGED, playlistPath: `${root}/v/720/index.m3u8`, masterPath: `${root}/master.m3u8`,
      variantHeight: 720, offeredHeights: [720], lookaheadSeconds: 30, fileIndex: JSON.parse(body).fileIndex, tracks: { video: true, audio: true } }) };
  });
  return process;
}

test("a session that leaves the proxy's store with an id holding a line break is logged on one line", BOUND, async t => {
  const proxy = forgingProcess();
  const page = await ViewingPage.load(t, proxy);
  const gone = [];
  document.addEventListener(SESSION_EVENTS.GONE, ({ detail }) => { gone.push(detail); });
  await page.play();
  proxy.viewing.write({ sessions: [FORGED] });
  await page.pass(500);
  proxy.viewing.write({ sessions: [] });
  await page.pass(500);
  assert.deepEqual(gone, [{ sessionId: FORGED }]);
  const lines = page.linesOf(/transcode-session gone/);
  assert.equal(lines.length, 1, "the gone session was logged");
  assert.doesNotMatch(lines[0], /[\r\n]/);
});
