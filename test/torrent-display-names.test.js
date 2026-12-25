/**
 * @file What the videos of a torrent are called: the bracketed parts every name holds come off, and the work of finding
 * them stays in proportion to the names (torrent-tv/meta#584).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { mediaFilesFrom } from "../public/domain/torrent-parser.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

const videosOf = (paths) => ({
  files: paths.map((relativePath, index) => ({ index, relativePath })),
  items: paths.map((_path, fileIndex) => ({ fileIndex }))
});

const namesShown = (paths) => {
  const { files, items } = videosOf(paths);
  return mediaFilesFrom(files, items).video.map((file) => file.displayName);
};

/** Two videos of one name, so that every part of it is shared. */
const twoOf = (name) => {
  const { files, items } = videosOf([name, name]);
  return () => mediaFilesFrom(files, items);
};

test("names of opening brackets with no closing one are shown in time proportional to them", async () => {
  await assertTimeInProportion({ n: 500, prepare: (n) => twoOf("[".repeat(n)) });
});

test("names with a long run of separators are shown in time proportional to them", async () => {
  await assertTimeInProportion({ n: 500, prepare: (n) => twoOf(`${"-".repeat(n)}x`) });
});

test("names with many bracketed parts are shown in time proportional to them", async () => {
  await assertTimeInProportion({
    n: 500,
    prepare: (n) => twoOf(Array.from({ length: n }, (_value, index) => `[${index}]`).join(""))
  });
});

test("nested brackets that every name holds are cut as far as the first closing one", () => {
  assert.deepEqual(namesShown(["[G [x]] Show 01.mkv", "[G [x]] Show 02.mkv"]), ["] Show 01", "] Show 02"]);
});

test("a shared part behind a bracket that is still open is cut where it stands", () => {
  assert.deepEqual(namesShown(["x [1080p] 1.mkv", "[y[1080p] 2.mkv"]), ["x 1", "[y 2"]);
});

test("a part spelled only after another was cut stays in the name", () => {
  assert.deepEqual(namesShown(["[z] [a b] 1.mkv", "[a[z]b] 2 [a b] [z].mkv"]), ["1", "[a b] 2"]);
});

test("generated names whose brackets never nest are shown as before", () => {
  const random = seeded(584_001);
  const parts = ["[a]", "[b]", "[a b]", "[1080p]", "[]", "[ - ]", "[x_.]", "[Group]"];
  const between = ["Show", "1", "2", " ", "  ", "\t", "-", "–", "—", "_", ".", " - ", "]", ".mkv", "[", ""];
  for (let round = 0; round < 20_000; round += 1) {
    const release = random.list(3, () => random.pick(parts));
    const paths = Array.from({ length: 2 + random.int(4) }, () => {
      const pieces = [...random.list(6, () => random.pick(random.chance(0.5) ? parts : between.filter((p) => p !== "["))),
        ...release].sort(() => random.int(3) - 1);
      // An opening bracket with no closing one stands only at the end, so that no bracket opens inside another.
      const tail = random.chance(0.1) ? "[open" : "";
      return `${random.pick(between.filter((p) => p !== "["))}${pieces.join(random.pick(["", " "]))}${tail}` +
        random.pick([".mkv", ".mp4", ""]);
    });
    const { files, items } = videosOf(paths);
    assert.deepEqual(
      mediaFilesFrom(files, items).video.map((file) => file.displayName),
      before.withDisplayNames(files).map((file) => file.displayName),
      JSON.stringify(paths)
    );
  }
});

test("of two shared parts that end at one bracket, the one first in the first name is cut", () => {
  assert.deepEqual(namesShown(["[x] [a[x] 1.mkv", "[x] [a[x] 2.mkv"]), ["[a 1", "[a 2"]);
  assert.deepEqual(namesShown(["[a[x] [x] 1.mkv", "[a[x] [x] 2.mkv"]), ["1", "2"]);
});

test("of two shared parts ending at one bracket after another cut, the one first in the first name is cut", () => {
  assert.deepEqual(namesShown(["[z] [a[x] [x] 1.mkv", "[z] [a[x] [x] 2.mkv"]), ["1", "2"]);
});

test("a shared part that stands several times in a row is cut each time", () => {
  assert.deepEqual(namesShown(["[a][a][a] Show 01.mkv", "Show [a][a] 02 [a].mkv"]), ["Show 01", "Show 02"]);
});

/**
 * Run in its own process, so that the peak of its memory is that of one list. The first of two names holds `unit`
 * once, so that the list of parts is short; the second repeats it.
 */
const NAME_A_LIST = `
  import { existsSync, readFileSync } from "node:fs";
  const [moduleUrl, unit, count] = process.argv.slice(1);
  const { mediaFilesFrom } = await import(moduleUrl);
  const paths = [unit + " 1.mkv", unit.repeat(Number(count)) + " 2.mkv"];
  const files = paths.map((relativePath, index) => ({ index, relativePath }));
  mediaFilesFrom(files, files.map((_file, fileIndex) => ({ fileIndex })));
  // Linux carries maxRSS over exec, so there it starts at the resident memory of this test file's process, which
  // would hide a smaller peak of the child. VmHWM belongs to the child's own memory. Both are in KiB.
  const peak = existsSync("/proc/self/status")
    ? /^VmHWM:\\s*(\\d+) kB/mu.exec(readFileSync("/proc/self/status", "utf8"))[1]
    : process.resourceUsage().maxRSS;
  process.stdout.write(String(peak));
`;

function peakMib(unit) {
  const child = spawnSync(process.execPath, [
    "--input-type=module", "--eval", NAME_A_LIST,
    new URL("../public/domain/torrent-parser.js", import.meta.url).href, unit, "1000000"
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(child.status, 0, `${child.signal ?? child.status}: ${child.stderr?.slice(-2000)}`);
  return Number(child.stdout) / 1024;
}

// Measured 2026-12-25 on an Apple M5 Pro, 5 runs each, peak in MiB, on macOS with Node 24.23.0 and in Linux with Node
// 24.22.3, `[a]` repeated 1,000,000 times. Plain text of the same length: 47 and 53. With the last cut kept and the
// pieces joined: 94 and 103 to 104. With an entry of a map for each cut: 301 and 305 to 306. The bound is the
// geometric mean of the most the first form adds to the plain text, 51, and the least the second adds, 252.
test("a name that repeats a shared part takes memory in proportion to its text, not to its cuts", () => {
  const plain = peakMib("aaa");
  const peak = peakMib("[a]");
  assert.ok(peak - plain < 113,
    `the repeated part peaked at ${Math.round(peak)} MiB, a plain text of the same length at ${Math.round(plain)} MiB`);
});
