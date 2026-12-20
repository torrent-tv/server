import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The proxy's free disk space and what to do about it are the proxy's task
// (torrent-tv/meta#539): nothing in the page reads, stores or explains it.

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "vendor" ? [] : sourceFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

const files = sourceFiles(fileURLToPath(new URL("../public", import.meta.url)))
  .map(path => ({ path, text: readFileSync(path, "utf8") }));

/** The lines of the page that match, as `file:line`. */
function linesMatching(pattern) {
  return files.flatMap(({ path, text }) => text.split("\n")
    .flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}`] : [])));
}

test("nothing in the page names the proxy's disk figures or the reasons that stood for its room", () => {
  assert.deepEqual(linesMatching(/cushion-exceeds-storage|download-slower-than-playback|storageBytes|cushionBytes|sourceStorageBytes/), []);
});

test("no text of the page says the proxy lacks free disk or room to hold the film", () => {
  assert.deepEqual(linesMatching(/free disk|free space|hold enough|cannot hold/i), []);
});
