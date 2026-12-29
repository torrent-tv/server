import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { FrameForecastEvidence } from "../public/domain/frame-forecast-evidence.js";

// The session the page builds writes its source registration line to the field log channel (`[evt]` on
// `console.debug`), with control characters of the proxy's source key escaped (torrent-tv/meta#247, AC-8, review of
// server#72). The statement that builds the session and the page's `#logEvt` are cut out of the page, whole.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const BUILD = /^ *this\.#session = new TorrentSession\([^\n]*\);$/m.exec(source)?.[0];
assert.ok(BUILD, "the page builds its TorrentSession in one statement");
const LOG_EVT = (() => {
  const match = /^  #logEvt\(/m.exec(source);
  return source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4);
})();
const EVIDENCE = (() => {
  const match = /^  #frameEvidenceForRead\(/m.exec(source);
  return source.slice(match.index, source.indexOf("\n  }", match.index) + 4);
})();
// The statement may hand the session other parts of the page; none of them has a say in this line.
const known = ["#session", "#logEvt", "#frameEvidenceForRead"];
const others = [...new Set(BUILD.match(/#\w+/g))].filter((name) => !known.includes(name)).map((name) => `${name} = {};`).join(" ");
const CLASS = `return class {
  #session;
  #frameForecastEvidence = null;
  #currentFrameScope() { return null; }
  #refreshFrameEndpoint() {}
  ${EVIDENCE}
  ${others}
  ${LOG_EVT}
  build() { ${BUILD} return this.#session; }
}`;
const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc", files: [{ index: 1, isVideo: true }] };

/** Builds the page's session over a fake console and registers `sourceKey` over a fake connection `s1`. */
async function registerOnPagesSession(sourceKey) {
  const lines = [];
  const fakeConsole = { debug: line => lines.push(line), log() {}, warn() {}, error() {} };
  const Page = new Function("TorrentSession", "FrameForecastEvidence", "console", CLASS)(TorrentSession, FrameForecastEvidence, fakeConsole);
  const session = new Page().build();
  session.current = TORRENT;
  const connection = {
    signalSessionId: "s1",
    isOpen: true,
    fetch: async () => ({ ok: true, json: async () => ({ sourceKey, playbackMapVersion: 1 }) })
  };
  await session.registerSourceOnProxy(ProxyTransport.fromWebRtc(connection));
  return lines;
}

test("the page's session writes the source registration line to console.debug with the [evt] prefix", async () => {
  const lines = await registerOnPagesSession("torrent:abc");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[evt\] \d\d:\d\d:\d\d\.\d{3} source torrent:abc registered on connection s1$/);
});

test("the characters of a source key that are no control characters are written as they are", async () => {
  const [line] = await registerOnPagesSession("caf\u00e9\u200d\u65e5");
  assert.match(line, / source caf\u00e9\u200d\u65e5 registered on connection s1$/);
});

test("a source key with a line break and other control characters is written escaped on one line", async () => {
  const lines = await registerOnPagesSession("a\nb\u0001c\u007fd");
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /[\u0000-\u001f\u007f]/);
  assert.match(lines[0].toLowerCase(), / source a\\u000ab\\u0001c\\u007fd registered on connection s1$/);
});
