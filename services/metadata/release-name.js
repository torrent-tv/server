/**
 * @file What a release NAME says about the work it carries: the title in one or
 * more spellings, the year, and whether it states itself to be a series.
 *
 * A release name is written for people, not parsers:
 *
 *  - `Poirot.1989-2013.hdrip_[teko]` — a title, a span of years, tags;
 *  - `Пуаро_Агаты_Кристи_Agatha_Christie`s_Poirot_Сезон_1_13_из_13_Серии` — two
 *    titles in two scripts with no separator between them, then a season range;
 *  - `Скитальцы (ТВ-1) Drifters Заблудшие [TV] [12 из 12] [2016, …] [1080p]` —
 *    three titles, the year inside a bracket of genres.
 *
 * So the reading is: take the bracketed groups out (keeping the years and the
 * "this is TV" statements they carry), cut the rest at the first thing that is
 * not a title — a year, a season marker, a release tag — and split what is left
 * into its titles, by an explicit ` / ` or by a change of script.
 *
 * Nothing here decides WHICH work it is. It only offers spellings to search
 * for; whether any of them identifies a work is decided against the provider's
 * answers, and a wrong spelling finds nothing rather than something wrong.
 */

import { normalizeTitle } from "./title.js";
import { guessit } from "guessit-js";
import { parse as parseAnime } from "anitomy";
import { normalizeReleaseSources } from "./release-properties.js";

/**
 * Words that end a title in a release name: resolutions, sources, codecs,
 * audio formats, language and dub tags, and the release groups that sign most
 * of the names in the survey collection. A title word that happens to be one of
 * these ends the title early; the spelling then finds nothing, which is the
 * safe way to be wrong.
 */
const RELEASE_TAGS = new Set([
  "4k", "uhd", "hdr", "hdr10", "dv", "sdr", "imax",
  "web", "webdl", "webrip", "webdlrip", "bdrip", "bluray", "brrip", "bdremux", "remux",
  "hdrip", "dvdrip", "hdtv", "hdtvrip", "dcprip", "uhdbdrip", "dvd9", "dvd5", "dvd", "bd", "tvrip", "satrip",
  "x264", "x265", "h264", "h265", "hevc", "avc", "xvid", "divx", "10bit", "8bit",
  "aac", "ac3", "dts", "ddp", "ddp5", "dd5", "truehd", "atmos", "flac", "mp3",
  "rus", "eng", "ukr", "jap", "dub", "mvo", "dvo", "avo", "sub", "subs", "multi", "ext", "tv", "stream",
  "lostfilm", "amzn", "nf", "hmax", "dsnp", "extended", "remastered", "repack", "proper",
  "unrated", "ntsc", "pal", "mkv", "mp4", "avi", "torrent", "videots", "vts"
]);

/** Words that state a season or an episode count and end a title. */
const SERIES_WORDS = /^(?:s\d{1,3}(?:e\d{1,4})?|season|сезон|сезоны|серии|серия|episodes?)$/iu;

/** A year of film or television. */
const YEAR = /^(?:19|20)\d{2}$/;

/** A span of years, `1989-2013`. */
const YEAR_SPAN = /^((?:19|20)\d{2})[-–]((?:19|20)\d{2})$/;

/**
 * What one release name states.
 *
 * @typedef {object} ReleaseName
 * @property {string[]} titles - Spellings of the title, in name order, each
 *   distinct after normalization.
 * @property {{ from: number, to: number } | null} years - The year, or the span
 *   a series ran for; `from` is what a provider's first date is compared with.
 * @property {boolean} seriesEvidence - The name says it is a series: a season
 *   or episode marker, a span of years, or a bracket stating TV.
 */

/** The closing bracket of each opening one. */
const CLOSERS = { "(": ")", "[": "]", "{": "}" };

/**
 * Take bracketed and parenthesised groups out of a name, keeping what they say
 * about years and about being TV.
 *
 * Groups go in passes. A pass takes, from the left, each group that holds no
 * bracket of its own kind, with whatever other brackets it holds, so
 * `[RUS(ext), JAP+Sub]` is removed whole. The characters, and the brackets of
 * each kind, are lists linked by index, so a pass costs only what it takes out
 * and the time does not grow with the depth of nesting.
 *
 * @param {string} text
 * @returns {{ rest: string, groups: string[] }}
 */
export function removeGroups(text) {
  const characters = text.split("");
  const next = characters.map((_, at) => at + 1);
  const before = characters.map(() => -1);
  const after = characters.map(() => -1);
  const last = {};
  for (const [at, character] of characters.entries()) {
    const kind = CLOSERS[character] ?? (")]}".includes(character) ? character : null);
    if (!kind) continue;
    before[at] = last[kind] ?? -1;
    if (before[at] >= 0) after[before[at]] = at;
    last[kind] = at;
  }
  const opensGroup = (at) => after[at] >= 0 && characters[after[at]] === CLOSERS[characters[at]];

  let pass = [...characters.keys()].filter(opensGroup);
  let following = [];
  // Taking a bracket out of its list can make the one before it open a group.
  const unlink = (at) => {
    const [left, right] = [before[at], after[at]];
    before[at] = -1;
    after[at] = -1;
    if (right >= 0) before[right] = left;
    if (left >= 0) {
      after[left] = right;
      if (opensGroup(left)) following.push(left);
    }
  };

  const groups = [];
  while (pass.length > 0) {
    let end = -1;
    for (const open of pass.sort((a, b) => a - b)) {
      if (open < end || !opensGroup(open)) continue;
      end = after[open];
      unlink(open);
      let content = "";
      for (let at = next[open]; at !== end; at = next[at]) {
        content += characters[at];
        unlink(at);
      }
      unlink(end);
      groups.push(content);
      characters[open] = " ";
      next[open] = next[end];
    }
    pass = following;
    following = [];
  }
  let rest = "";
  for (let at = 0; at < characters.length; at = next[at]) rest += characters[at];
  return { rest, groups };
}

/** Whether a group states a count of episodes, `12 из 12`. */
export function statesEpisodeCount(text) {
  return /\d\s*из\s*\d/u.test(text);
}

/**
 * Years a group states, and whether it states TV.
 *
 * @param {string[]} groups
 * @returns {{ years: { from: number, to: number } | null, tv: boolean }}
 */
function readGroups(groups) {
  let years = null;
  let tv = false;
  for (const group of groups) {
    const text = group.trim();
    if (/^(?:tv|тв)(?:[-\s]?\d+)?$/iu.test(text) || statesEpisodeCount(text)) {
      tv = true;
    }
    if (years) {
      continue;
    }
    const span = /(?<!\d)((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})(?!\d)/.exec(text);
    if (span) {
      years = { from: Number(span[1]), to: Number(span[2]) };
      tv = true;
      continue;
    }
    const year = /(?<!\d)((?:19|20)\d{2})(?!\d)/.exec(text);
    if (year) {
      years = { from: Number(year[1]), to: Number(year[1]) };
    }
  }
  return { years, tv };
}

/**
 * The script a word is written in, for splitting two titles that follow each
 * other with nothing between them.
 *
 * @param {string} word
 * @returns {"cyrillic" | "latin" | "other" | "neutral"}
 */
function scriptOf(word) {
  if (/\p{Script=Cyrillic}/u.test(word)) {
    return "cyrillic";
  }
  if (/\p{Script=Latin}/u.test(word)) {
    return "latin";
  }
  if (/\p{L}/u.test(word)) {
    return "other";
  }
  return "neutral";
}

/**
 * Split a title into runs of one script. A word with no letters — `17` in
 * `Микки 17 Mickey 17` — belongs to the run before it, or to the run after it
 * when it opens the title.
 *
 * @param {string[]} words
 * @returns {string[]}
 */
function splitByScript(words) {
  const runs = [];
  let current = [];
  let script = null;
  let leading = [];
  for (const word of words) {
    const kind = scriptOf(word);
    if (kind === "neutral") {
      if (script === null) {
        leading.push(word);
      } else {
        current.push(word);
      }
      continue;
    }
    if (script !== null && kind !== script) {
      runs.push(current.join(" "));
      current = [];
    }
    if (script === null || kind !== script) {
      current.push(...leading);
      leading = [];
    }
    script = kind;
    current.push(word);
  }
  if (current.length > 0) {
    runs.push(current.join(" "));
  } else if (leading.length > 0) {
    runs.push(leading.join(" "));
  }
  return runs;
}

// Where one of these expressions takes a run off an end, it looks behind the
// run's first character: a run that does not reach the end is then tried once,
// not from each of its places.

/** A word without the punctuation at its ends. */
export function trimWord(word) {
  return word.replace(/^[-–—,:;]+|(?<![-–—,:;])[-–—,:;]+$/g, "");
}

/** A title without the punctuation and spaces at its end. */
export function trimTitleEnd(title) {
  return title.replace(/(?<![\s\-–—,:;])[\s\-–—,:;]+$/g, "");
}

/** A run of one script without the punctuation and spaces at its ends. */
export function trimRun(run) {
  return run.replace(/^[\s\-–—,:;]+|(?<![\s\-–—,:;])[\s\-–—,:;]+$/g, "");
}

/** A title without a year, or a span of years, after it. */
export function withoutYearSuffix(value) {
  return value.replace(/(?<!\s)\s+(?:19|20)\d{2}(?:[-–](?:19|20)\d{2})?$/u, "");
}

/** Whether a name is that of a disc's file, which holds no title. */
export function isDiscName(name) {
  return /^(?:VIDEO[_ .-]?TS|VTS[_ .-]?(?:\d+[_ .-]\d+|\d{2,})|STREAM|0{4,})(?:\.(?:vob|ts|mkv|avi|mp4))?$/iu.test(name);
}

function wordsOf(text) {
  return text.match(/[\p{L}][\p{L}'’ʼ-]*/gu) ?? [];
}

/** The scripts the words of these titles are written in. */
function scriptsOf(titles) {
  return new Set(titles.flatMap(title => wordsOf(title).map(scriptOf)));
}

/** A parenthesized title in another script is a search spelling, not a cast credit. */
function parenthesizedTitle(group, primaryScripts) {
  const text = String(group ?? "").trim();
  const words = wordsOf(text);
  if (words.length < 1 || /\d/u.test(text) || /[/|]/u.test(text)) return null;
  const scripts = new Set(words.map(scriptOf).filter(script => script !== "neutral" && script !== "other"));
  if (scripts.size !== 1) return null;
  if ([...scripts].some(script => primaryScripts.has(script))) return null;
  return text;
}

/**
 * The titles a name states in parentheses, in name order.
 *
 * Parenthesized original-language spellings are common in tracker names. Keep
 * only a single-script, multiword group that differs from the main title's
 * script; cast and director credits often mix both scripts or repeat the
 * release's script and are not title evidence.
 *
 * @param {string} text
 * @param {string[]} primaryTitles
 * @returns {string[]}
 */
export function parenthesizedTitles(text, primaryTitles) {
  const primaryScripts = scriptsOf(primaryTitles);
  const found = [];
  for (const match of text.matchAll(/\(([^()]*)\)/g)) {
    const group = match[1];
    if (wordsOf(group).length === 1 && match.index > 0 && !/[\s._-]$/u.test(text.slice(0, match.index))) continue;
    const candidate = parenthesizedTitle(group, primaryScripts);
    if (candidate) found.push(candidate);
  }
  return found;
}

let anitomyErrorLogged = false;

/**
 * What `anitomy` states about a name. It throws on some names (0.0.35, `&a`);
 * such a name is read as one it finds nothing in.
 */
function readAnime(name) {
  try {
    return parseAnime(name);
  } catch (error) {
    if (!anitomyErrorLogged) {
      anitomyErrorLogged = true;
      console.warn(`[metadata] anitomy could not read a release name: ${error.message}`);
    }
    return parseAnime("");
  }
}

/**
 * Read one release name.
 *
 * @param {unknown} raw
 * @returns {ReleaseName}
 */
export function parseReleaseName(raw) {
  const release = guessit(String(raw ?? ""), { name_only: true });
  const anime = readAnime(String(raw ?? ""));
  const text = String(raw ?? "")
    .replace(/\.torrent$/i, "")
    .replace(/\.(?:mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|vob|webm)$/i, "");
  const { rest, groups } = removeGroups(text);
  const fromGroups = readGroups(groups);

  let years = fromGroups.years;
  let seriesEvidence = fromGroups.tv;

  // A double underscore separates two titles in some trackers' names
  // (`Moana__Moana_2016`); every other `.` and `_` is a space.
  const spaced = rest
    .replace(/__+/g, " / ")
    .replace(/[._]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const titleWords = [];
  const words = spaced.split(" ").filter((word) => word.length > 0);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const bare = trimWord(word);
    const lower = bare.toLowerCase();
    const span = YEAR_SPAN.exec(bare);
    if (span) {
      years ??= { from: Number(span[1]), to: Number(span[2]) };
      seriesEvidence = true;
      break;
    }
    // A year opening the name is a title (`2012`), unless nothing else is.
    if (YEAR.test(bare) && titleWords.length > 0) {
      years ??= { from: Number(bare), to: Number(bare) };
      break;
    }
    if (SERIES_WORDS.test(bare)) {
      seriesEvidence = true;
      break;
    }
    const tag = lower.replace(/[^a-z0-9]/g, "").replace(/\d{3,4}p$/u, "");
    if (/^\d{3,4}p$/i.test(bare) || RELEASE_TAGS.has(tag)) {
      break;
    }
    titleWords.push(word);
  }

  const joined = trimTitleEnd(titleWords.join(" "));
  const titles = [];
  const seen = new Set();
  const primaryTitles = [];
  for (const piece of joined.split(/\s*[/|]\s*/)) {
    for (const run of splitByScript(piece.split(" ").filter((word) => word.length > 0))) {
      const cleaned = trimRun(run);
      const key = normalizeTitle(cleaned);
      const numericDescriptor = /^\d+$/u.test(key) && (!YEAR.test(key) || years?.from === Number(key));
      if (key.length < 2 || numericDescriptor || seen.has(key)) {
        continue;
      }
      seen.add(key);
      titles.push(cleaned);
      primaryTitles.push(cleaned);
    }
  }

  const primaryScripts = scriptsOf(primaryTitles);
  for (const candidate of parenthesizedTitles(text, primaryTitles)) {
    const key = normalizeTitle(candidate);
    if (key.length >= 2 && !seen.has(key)) {
      seen.add(key);
      titles.push(candidate);
    }
  }

  // Title boundaries do not end the collection of technical release evidence.
  // Keep our explicit year spans and multilingual title splitting.
  const evidence = normalizeReleaseSources({ guessit: release, anitomy: anime }, String(raw ?? ""), undefined, { filename: { years } });
  const { normalized } = evidence;
  if (!years && Number.isInteger(normalized.year) && titles.some(title => title !== String(normalized.year))) {
    years = { from: normalized.year, to: normalized.year };
  }
  if (titles.length === 1 && titles[0] === String(normalized.year) && (normalized.source || normalized.resolution)) {
    years ??= { from: normalized.year, to: normalized.year };
    titles.length = 0;
  }
  seriesEvidence ||= Number.isInteger(normalized.season);
  // GuessIt's clean title can stop before technical tags that the local
  // release parser does not know. Numeric descriptor names and stream paths
  // are never title hypotheses.
  const parserTitles = [release.title, ...(Array.isArray(release.alternative_title) ? release.alternative_title : [release.alternative_title])];
  for (const [index, value] of parserTitles.entries()) {
    const parserValue = typeof value === "string" ? value.trim() : "";
    const parsedTitle = index > 0 ? parenthesizedTitle(parserValue, primaryScripts) : parserValue
      ? withoutYearSuffix(value.trim())
      : "";
    const key = normalizeTitle(parsedTitle);
    const parsedWords = key.split(" ").filter(Boolean);
    const technicalOnly = parsedWords.length > 0 && parsedWords.every(word => RELEASE_TAGS.has(word.replace(/\d{3,4}p$/u, "")) || /^\d{3,4}p$/u.test(word));
    const numericDescriptor = /^\d+$/u.test(key) && !YEAR.test(key);
    const metadataWithoutTitle = titles.length === 0 && (years || normalized.source || normalized.resolution || normalized.releaseGroup);
    if (key.length >= 2 && !metadataWithoutTitle && !technicalOnly && !numericDescriptor && key !== normalizeTitle(release.release_group) &&
        !/^(?:stream|vts \d+|video ts)$/iu.test(key) && !seen.has(key)) {
      seen.add(key);
      titles.push(parsedTitle);
    }
  }
  if (Number.isInteger(normalized.episode) && normalized.title &&
      Object.keys(evidence.sources).every(source => evidence.resolutions.title.provenance.some(origin => origin.source === source)) &&
      !seen.has(normalized.title)) {
    titles.push(evidence.candidates.title.find(candidate => candidate.value === normalized.title).rawValue);
  }
  if (isDiscName(String(raw ?? "").trim())) {
    titles.length = 0;
  }
  return { titles, years, seriesEvidence, release: evidence };
}
