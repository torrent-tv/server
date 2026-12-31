/**
 * @file One holder of each fact of the page (torrent-tv/meta#574, criterion 7), found by `git grep` in the page's own code: the
 * file list, the file that plays, the file chosen, the media information and the state live in `public/shared/page-facts.js`, each
 * is written by one component, and nobody else keeps one. The same search finds every copy the page had at `ea306b23`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOUND = { timeout: 10_000 };
const HOLDER = "public/shared/page-facts.js";
const FACTS = ["activeFile", "chosenFile", "files", "mediaInfo", "state"];

/**
 * What a copy looks like: a field or a variable of a module under a name the copies have, the list kept in the opened source, and
 * a field or a variable that keeps what was read from the holder. A getter and a constant of a function are none of these. The
 * pattern has no `\\w` or `\\b`, which `git grep -E` does not know on every system.
 */
const COPIES = [
  "^ *(let |var )?(#(videoFiles|subtitleFiles|filesByIndex|videoCount|activeFileIndex|currentFileIndex|mediaInfo|media|appState|state)|media|index)( = |;)",
  "(^|[^A-Za-z0-9_])(current|parsed)[?]?[.]files($|[^A-Za-z0-9_])",
  "(^ *(let|var) |this[.])#?[A-Za-z0-9_]+ = [^;>]*[.]get[(]\"(files|activeFile|chosenFile|mediaInfo|state)\"[)]"
].join("|");
/** The events that did nothing but carry one of the facts. */
const CARRIERS = "SET_MEDIA_FILES|SET_ACTIVE_MEDIA_FILE|MEDIA_INFO_EVENTS\\.CHANGED|MEDIA_INFO:CHANGED|STATE_CHANGED";
/** Where the page keeps its facts; `public/domain` without it has other values under these names, the parsers' among them. */
const PAGE = ["public/components", "public/shared", "public/domain/torrent-session.js"];

/** The lines `git grep` finds, as `path:line:text`; none when it finds nothing. */
function grep(pattern, paths, { cwd = ROOT, options = [] } = {}) {
  try {
    return execFileSync("git", ["-C", cwd, "grep", ...options, "-nE", pattern, "--", ...paths], { encoding: "utf8" }).trim().split("\n");
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

/** The lines that held a copy at `ea306b23`, by their places there. */
const HELD = [
  ["components/loading/ProviderSubtitles.js:6", "  #state = null;"],
  ["components/loading/SubtitlePlayback.js:56", "  #subtitleFiles = [];"],
  ["components/loading/loading.js:245", "  #mediaInfo = null;"],
  ["components/loading/loading.js:366", "  #activeFileIndex = -1;"],
  ["components/loading/loading.js:3303", "        parsed.files = files;"],
  ["components/loading/loading.js:3952", "      current.files = files;"],
  ["components/media-info/media-info.js:95", "  #filesByIndex = new Map();"],
  ["components/media-info/page-title.js:3", "let media = null;"],
  ["components/media-info/page-title.js:4", "let index = -1;"],
  ["components/media-session/media-session.js:26", "  #videoFiles = [];"],
  ["components/media-session/media-session.js:27", "  #currentFileIndex = -1;"],
  ["components/media-session/media-session.js:29", "  #media = null;"],
  ["components/player/player.js:130", "  #state = \"\";"],
  ["components/player/player.js:537", "  #media = null;"],
  ["components/player/player.js:544", "  #activeFileIndex = -1;"],
  ["components/playlist/playlist.js:28", "  #videoFiles = [];"],
  ["components/playlist/playlist.js:29", "  #currentFileIndex = -1;"],
  ["components/playlist/playlist.js:31", "  #appState = \"\";"],
  ["components/playlist/playlist.js:33", "  #media = null;"],
  ["components/torrent-tv/torrent-tv.js:39", "  #state = INITIAL_STATE;"],
  ["components/torrent-tv/torrent-tv.js:47", "  #videoCount = 0;"],
  ["components/waiting/waiting.js:38", "  #state = null;"],
  ["domain/torrent-session.js:433", "    const file = fileAtIndex(this.current.files, fileIndex);"]
];

test("the search for copies finds each copy the page had, two kept from the holder, and no reader that asks it", () => {
  const folder = mkdtempSync(join(tmpdir(), "page-facts-"));
  try {
    const kept = ["    this.#shown = this.#facts.get(\"files\").video;", "let playing = pageFacts().get(\"activeFile\");"];
    const reads = ["  get #videoFiles() { return this.#facts.get(\"files\").video; }", "    const state = this.#facts.get(\"state\");",
      "    if (this.#facts.get(\"activeFile\") >= 0) return;",
      "    this.#session = new TorrentSession(log, { getFiles: () => this.#facts.get(\"files\").all });", "  #videoFilesShown() {", "    const { media } = this;"];
    writeFileSync(join(folder, "lines.js"), [...HELD.map(([, text]) => text), ...kept, ...reads].join("\n"));
    const found = grep(COPIES, ["lines.js"], { cwd: folder, options: ["--no-index"] }).map((line) => Number(line.split(":")[1]));
    assert.deepEqual(found, [...HELD, ...kept].map((_line, at) => at + 1));
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("no component of the page keeps a fact of its own copy", BOUND, () => {
  assert.deepEqual(grep(COPIES, [...PAGE, `:!${HOLDER}`]), []);
});

test("the events that only carried the facts are gone", BOUND, () => {
  assert.deepEqual(grep(CARRIERS, ["public", ":!public/vendor"]), []);
});

test("one module makes the store, of what the contract exports, and each fact has one writer", BOUND, () => {
  const pathsOf = (lines) => [...new Set(lines.map((line) => line.split(":")[0]))];
  assert.deepEqual(pathsOf(grep("createStore", ["public", ":!public/vendor"])), [HOLDER]);
  assert.deepEqual(grep("(import|from).*tinybase", ["public/components", "public/shared", "public/domain"]), []);
  const claims = grep("\\.writer\\(", ["public", `:!${HOLDER}`]);
  const claimed = claims.flatMap((line) => [...line.slice(line.indexOf(".writer(")).split(")")[0].matchAll(/"(\w+)"/g)].map(([, name]) => name));
  assert.deepEqual(claimed.sort(), FACTS);
});
