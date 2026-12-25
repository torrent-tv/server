import test from "node:test";
import assert from "node:assert/strict";
import * as releaseName from "../services/metadata/release-name.js";
import { normalizeTitle } from "../services/metadata/title.js";
import { assertLinearTime, seededRandom } from "./fixtures/linear-time.js";

const { parseReleaseName } = releaseName;

test("release metadata continues after the season boundary", () => {
  const result = parseReleaseName("Trudno.byt.bogom.S01.2026.WEB-DL.1080p.ExKinoRay");
  assert.deepEqual(result.titles, ["Trudno byt bogom"]);
  assert.deepEqual(result.years, { from: 2026, to: 2026 });
  assert.equal(result.release.normalized.year, 2026);
  assert.equal(result.release.normalized.season, 1);
  assert.equal(result.release.normalized.episode, null);
  assert.equal(result.release.normalized.resolution, "1080p");
  assert.equal(result.release.normalized.releaseGroup, "ExKinoRay");
  assert.ok(result.release.sources.anitomy);
  assert.ok(result.release.sources.guessit);
});

test("technical episode tails carry evidence rather than a title", () => {
  const result = parseReleaseName("2026.WEB-DL.1080p.ExKinoRay");
  assert.deepEqual(result.titles, []);
  assert.equal(result.years.from, 2026);
  assert.equal(result.release.sources.guessit.source, "Web");
});

test("numeric movie titles and explicit year spans stay intact", () => {
  assert.deepEqual(parseReleaseName("2012.2009.1080p.mkv").titles, ["2012"]);
  assert.deepEqual(parseReleaseName("Poirot.1989-2013.hdrip_[teko]").years, { from: 1989, to: 2013 });
  const span = parseReleaseName("Poirot.1989-2013.hdrip_[teko]").release;
  assert.equal(span.normalized.year, 1989);
  assert.ok(span.resolutions.year.steps.some(step => step.rule === "series-start-year"));
});

test("anime parsers preserve episode and codec evidence", () => {
  const result = parseReleaseName("[Judas] Drifters - 01 [1080p][H.265].mkv");
  assert.equal(result.release.sources.anitomy.title, "Drifters");
  assert.equal(result.release.sources.anitomy.episode.number, 1);
  assert.equal(result.release.normalized.videoCodec, "H.265");
});

/** `a`, a run of hyphens, `a`: without the first letter the old trims are fast. */
const hyphens = (n) => `a${"-".repeat(n)}a`;

test("bracket groups are removed in time in proportion to their nesting", () => {
  assertLinearTime((text) => releaseName.removeGroups(text), (n) => `${"(".repeat(n / 2)}${")".repeat(n / 2)}`, 2_000);
});

test("an episode count is looked for in time in proportion to a run of digits", () => {
  assertLinearTime((text) => releaseName.statesEpisodeCount(text), (n) => `${"1".repeat(n)}из`, 2_000);
});

test("punctuation is trimmed off a word in time in proportion to it", () => {
  assertLinearTime((text) => releaseName.trimWord(text), hyphens, 2_000);
});

test("punctuation is trimmed off the end of a title in time in proportion to it", () => {
  assertLinearTime((text) => releaseName.trimTitleEnd(text), hyphens, 2_000);
});

test("punctuation is trimmed off a title of one script in time in proportion to it", () => {
  assertLinearTime((text) => releaseName.trimRun(text), hyphens, 2_000);
});

test("parenthesized titles are read in time in proportion to the title and the groups", () => {
  assertLinearTime(
    ({ text, primary }) => {
      const found = releaseName.parenthesizedTitles(text, primary);
      return typeof found?.[Symbol.iterator] === "function" ? [...found] : found;
    },
    (n) => ({ text: "(Some Words) ".repeat(Math.floor(n / 26)), primary: ["Слово ".repeat(Math.floor(n / 12))] }),
    4_000
  );
});

test("a year after a title is looked for in time in proportion to a run of spaces", () => {
  assertLinearTime((text) => releaseName.withoutYearSuffix(text), (n) => `a${"\t".repeat(n)}a`, 2_000);
});

test("a disc's file name is recognised in time in proportion to a run of digits", () => {
  assertLinearTime((name) => releaseName.isDiscName(name), (n) => `VTS${"1".repeat(n)}x`, 2_000);
});

/** `removeGroups` as it was before the change. */
function previousRemoveGroups(text) {
  const groups = [];
  let rest = text;
  let previous = "";
  while (rest !== previous) {
    previous = rest;
    rest = rest.replace(/\(([^()]*)\)|\[([^[\]]*)\]|\{([^{}]*)\}/g, (_, round, square, curly) => {
      groups.push(round ?? square ?? curly ?? "");
      return " ";
    });
  }
  return { rest, groups };
}

test("bracket groups of mixed and nested kinds come out as before, in the same order", () => {
  const same = (text) => assert.deepEqual(releaseName.removeGroups(text), previousRemoveGroups(text), JSON.stringify(text));
  assert.deepEqual(releaseName.removeGroups("A [RUS(ext), JAP+Sub] B"), { rest: "A   B", groups: ["RUS(ext), JAP+Sub"] });
  assert.deepEqual(releaseName.removeGroups("((a))(b)"), { rest: "  ", groups: ["a", "b", " "] });
  assert.deepEqual(releaseName.removeGroups("(a]b)"), { rest: " ", groups: ["a]b"] });
  for (const text of ["", "(", ")(", "([)]", "{[(])}", "((a))", "(a[b)c]", "[a(b]c)d", "((((", "))))", "(a)(b)[c]{d}"]) {
    same(text);
  }
  const { below, pick, text } = seededRandom(583);
  for (let count = 0; count < 20_000; count += 1) {
    same(text(["(", ")", "[", "]", "{", "}", "a", "b", " "], 24));
  }
  const pairs = [["(", ")"], ["[", "]"], ["{", "}"]];
  const nested = (depth) => {
    if (depth === 0 || below(4) === 0) return pick(["a", " ", "", "]", "("]);
    const [open, close] = pick(pairs);
    return `${open}${nested(depth - 1)}${close}${below(3) === 0 ? nested(depth - 1) : ""}`;
  };
  for (let count = 0; count < 5_000; count += 1) {
    same(nested(12));
  }
});

/** The other expressions as they were before the change, under the name each has now. */
const previous = {
  statesEpisodeCount: (text) => /\d+\s*из\s*\d+/u.test(text),
  trimWord: (word) => word.replace(/^[-–—,:;]+|[-–—,:;]+$/g, ""),
  trimTitleEnd: (title) => title.replace(/[\s\-–—,:;]+$/g, ""),
  trimRun: (run) => run.replace(/^[\s\-–—,:;]+|[\s\-–—,:;]+$/g, ""),
  withoutYearSuffix: (value) => value.replace(/\s+(?:19|20)\d{2}(?:[-–](?:19|20)\d{2})?$/u, ""),
  isDiscName: (name) => /^(?:VIDEO[_ .-]?TS|VTS[_ .-]?\d+[_ .-]?\d+|STREAM|0{4,})(?:\.(?:vob|ts|mkv|avi|mp4))?$/iu.test(name)
};

const SPACES = [" ", "\t", "\n", "\u00a0", "\u2003", "\ufeff"];
const PUNCTUATION = ["-", "–", "—", ",", ":", ";"];
const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** Named cases, then generated ones; a case starts and ends with no space when `trimmed`. */
function sameAsBefore(name, { named, parts, most, trimmed = false }) {
  const { text } = seededRandom(583);
  const seen = new Set();
  const check = (input) => {
    const expected = previous[name](input);
    seen.add(expected === input || expected === false);
    assert.equal(releaseName[name](input), expected, JSON.stringify(input));
  };
  for (const input of named) check(input);
  for (let count = 0; count < 20_000; count += 1) {
    const input = text(parts, most);
    check(trimmed ? input.trim() : input);
  }
  assert.equal(seen.size, 2, "the generated input reaches both answers");
}

test("a bracket states an episode count as before", () => {
  sameAsBefore("statesEpisodeCount", {
    named: ["12 из 12", "12из12", "из 12", "12 из", "1 из1", "12 ИЗ 12"],
    parts: [...DIGITS, ...SPACES, "из", "и", "з", "a"], most: 8
  });
});

test("a word is trimmed of its punctuation as before", () => {
  sameAsBefore("trimWord", { named: ["", "-", "a---a", "-–—,:;a;:,—–-", " -a- "], parts: [...PUNCTUATION, "a", "б", " "], most: 10 });
});

test("the end of a title is trimmed as before", () => {
  sameAsBefore("trimTitleEnd", { named: ["", " - ", "a - - a", "Фильм —, ", "- Film"], parts: [...PUNCTUATION, ...SPACES, "a", "б"], most: 10 });
});

test("a title of one script is trimmed as before", () => {
  sameAsBefore("trimRun", { named: ["", " - ", "a - - a", " —Фильм, ", "- Film -"], parts: [...PUNCTUATION, ...SPACES, "a", "б"], most: 10 });
});

test("a year after a title is removed as before", () => {
  sameAsBefore("withoutYearSuffix", {
    named: ["Film 2001", "Film  1989-2013", "Film\t1989–2013", "Film2001", "2001", "Film 2001 x", "Film 1899", "Film 20011"],
    parts: [...SPACES, "19", "20", "-", "–", "0", "1", "9", "a", " 19", " 20"], most: 8, trimmed: true
  });
});

test("a disc's file name is recognised as before", () => {
  sameAsBefore("isDiscName", {
    named: ["VIDEO_TS", "video ts", "VIDEOTS.vob", "VTS_01_1.VOB", "VTS011", "VTS11", "VTS1", "VTS-1-", "VTS_12", "STREAM.ts", "00000", "000", "00000.mkv", "VTS_01_1.srt"],
    parts: ["VIDEO", "vts", "VTS", "TS", "Stream", "STREAM", "0", "00", "1", "_", " ", ".", "-", ".vob", ".ts", ".mkv", ".avi", ".mp4", "x"],
    most: 6, trimmed: true
  });
});

/** The search for parenthesized titles as it was before the change. */
function previousParenthesizedTitles(text, primaryTitles) {
  const wordsOf = (value) => value.match(/[\p{L}][\p{L}'’ʼ-]*/gu) ?? [];
  const scriptOf = (word) => (/\p{Script=Cyrillic}/u.test(word) ? "cyrillic" : /\p{Script=Latin}/u.test(word) ? "latin"
    : /\p{L}/u.test(word) ? "other" : "neutral");
  const found = [];
  for (const match of text.matchAll(/\(([^()]*)\)/g)) {
    const group = match[1];
    if (wordsOf(group).length === 1 && match.index > 0 && !/[\s._-]$/u.test(text.slice(0, match.index))) continue;
    const candidate = group.trim();
    if (wordsOf(candidate).length < 1 || /\d/u.test(candidate) || /[/|]/u.test(candidate)) continue;
    const scripts = new Set(wordsOf(candidate).map(scriptOf).filter(script => script !== "neutral" && script !== "other"));
    if (scripts.size !== 1) continue;
    const primaryScripts = new Set(primaryTitles.flatMap(title => wordsOf(title).map(scriptOf)));
    if ([...scripts].some(script => primaryScripts.has(script))) continue;
    found.push(candidate);
  }
  return found;
}

test("parenthesized spellings in another script follow the main title as before", () => {
  const primary = "Название Фильма";
  const groups = ["(Some Words)", "(Rosebud)", "(Other Title)", " (Some Words) ", "(Другое Название)", "(Mixed Слова)",
    "(Part 2)", "(One / Two)", "(One | Two)", "()", "( )", "(Δύο Λόγια)", "(Ünïcode Náme)", "(it’s Here)"];
  const { below, pick } = seededRandom(583);
  let added = 0;
  for (let count = 0; count < 300; count += 1) {
    const name = `${primary} ${Array.from({ length: below(5) + 1 }, () => pick(groups)).join(pick([" ", ""]))}`;
    const seen = new Set([normalizeTitle(primary)]);
    const expected = [primary];
    for (const candidate of previousParenthesizedTitles(name, [primary])) {
      const key = normalizeTitle(candidate);
      if (key.length >= 2 && !seen.has(key)) {
        seen.add(key);
        expected.push(candidate);
      }
    }
    added += expected.length - 1;
    assert.deepEqual(parseReleaseName(name).titles.slice(0, expected.length), expected, name);
  }
  assert.ok(added > 0);
});

test("an episode count in a bracket states a series", () => {
  assert.equal(parseReleaseName("Drifters (12 из 12)").seriesEvidence, true);
});

test("a one-word group at the start of a name is a title", () => {
  assert.deepEqual(releaseName.parenthesizedTitles("(Дрифтеры) Drifters", ["Drifters"]), ["Дрифтеры"]);
});

test("the parser's other title in the script of the main one is not a title", () => {
  assert.deepEqual(parseReleaseName("Alpha Beta.2001.Gamma Delta").titles, ["Alpha Beta"]);
});

test("the parser's title does not keep a year after it", () => {
  assert.deepEqual(parseReleaseName("Alpha Beta 2001 2002").titles, ["Alpha Beta"]);
});
