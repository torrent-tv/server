import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { TorrentSession } from "../public/domain/torrent-session.js";

// The session id is the proxy's answer, so it is untrusted input (torrent-tv/meta#247, AC-49; AGENTS.md "Security"
// rules 1 and 5). Each page log line that writes it writes it escaped for a log line: an id holding a line break gives
// one line, never a second line that reads as the page's own. The production `TorrentSession` runs over a fake transport
// and a captured console; no proxy, network, browser or torrent is involved.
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

// The page's handler of the proxy's pushed "session gone" message, cut out of the page whole, over the session above.
const page = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function pageMethod(name) {
  const start = new RegExp(`^  ${name}\\(`, "m").exec(page);
  assert.ok(start, name);
  return page.slice(start.index, page.indexOf("\n  }\n", start.index) + 4);
}

test("a pushed session-gone message for an active session with an id holding a line break is logged on one line",
  BOUND, async t => {
    const { session, logged } = await forgedSession(t);
    const Handler = new Function("document", "CustomEvent", "SESSION_EVENTS", "console", `return class {
      #session;
      constructor(session) { this.#session = session; }
      ${pageMethod("#onSessionGone")}
      ${pageMethod("#logEvt")}
      gone(message) { this.#onSessionGone(message); }
    }`)({ dispatchEvent: () => true }, class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      { GONE: "session:gone" }, console);
    new Handler(session).gone({ sessionId: FORGED });
    const gone = logged.filter(line => line.includes("transcode-session gone"));
    assert.equal(gone.length, 1, "the gone session was logged");
    assert.doesNotMatch(gone[0], /[\r\n]/);
  });
