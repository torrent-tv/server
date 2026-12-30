/**
 * @file The subtitle menu names tracks by key; labels are only what is shown.
 */

import { mediaTrackLanguageInfo } from "./track-language.js";
import { trackMenuState } from "./track-menu.js";

/**
 * A single menu: "Off" and the supplied language, source, team and track rows.
 *
 * @param {{ key: string, text?: string, checked?: boolean, disabled?: boolean, kind?: string }[]} items
 * @returns {import("./menu-update.js").MenuItemState[]}
 */
export function subtitleMenuState(items) {
  return trackMenuState(items, { offLabel: "Off" });
}

/**
 * @typedef {object} SubtitleMenuEntry
 * @property {string} key - Stable for the life of the track, or of the provider's offer.
 * @property {string} [language]
 * @property {string} [source]
 * @property {string} [team]
 * @property {string} [provider]
 * @property {string} [trackTitle]
 * @property {string} [release]
 * @property {string} [uploaderName]
 * @property {string} [uploadDate]
 * @property {number | null} [cueCount]
 * @property {number | null} [downloads]
 * @property {boolean} [aiTranslated]
 * @property {boolean} [forced]
 * @property {boolean} [hearingImpaired]
 * @property {boolean} [machineTranslated]
 * @property {boolean} [cut] - The track has more lines than the proxy keeps.
 * @property {boolean} showing
 */

/**
 * @typedef {object} SubtitleMenuItem
 * @property {string} key
 * @property {string} text
 * @property {boolean} checked
 * @property {"heading" | "radio"} kind
 * @property {"language" | "source" | "team"} [level]
 * @property {string} [accessibleText]
 * @property {number} [depth]
 */

/**
 * Show hierarchy only where it distinguishes choices. A lone track is the
 * language row; singleton source and team levels become selectable rows.
 *
 * @param {SubtitleMenuEntry[]} entries
 * @returns {SubtitleMenuItem[]}
 */
export function subtitleMenuItems(entries, statuses = []) {
  const languages = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const language = languageParts(entry);
    const normalizedEntry = language.title === textOf(entry.trackTitle) ? entry : { ...entry, trackTitle: language.title };
    const group = languages.get(language.code) ?? { ...language, tracks: [] };
    group.tracks.push(normalizedEntry);
    languages.set(language.code, group);
  }

  const detailsOf = detailsReader();
  const grouped = [...languages.values()]
    .sort((a, b) => a.unknown - b.unknown || a.name.localeCompare(b.name) || a.code.localeCompare(b.code))
    .flatMap((language) => {
      if (language.tracks.length === 1) {
        const entry = language.tracks[0];
        const details = withCut(entry, detailsOf(entry, language.tracks));
        const text = details.length ? `${language.name} (${details.join(" · ")})` : language.name;
        return [trackItem(entry, language.name, [], text, 0)];
      }
      const rows = [heading(`language:${language.code}`, language.name, "language", 0)];
      const sources = groupBy(language.tracks, entry => textOf(entry.source) || "Subtitles")
        .sort((a, b) => sourceRank(a.name) - sourceRank(b.name));
      for (const source of sources) {
        for (const row of sourceItems(source.items, language, sources, language.tracks, detailsOf)) rows.push(row);
      }
      return rows;
    });

  const actions = Array.isArray(statuses) ? statuses.map((item) => ({
    key: String(item.key),
    text: String(item.text ?? ""),
    kind: "radio",
    checked: false,
    disabled: item.disabled === true
  })) : [];
  return [...grouped, ...actions];
}

function sourceItems(tracks, language, sources, languageTracks, detailsOf) {
  const source = textOf(tracks[0]?.source) || "Subtitles";
  const localSource = source === "In container" || source === "In torrent";
  const showSource = sources.length > 1 && !localSource && tracks.length > 1;
  const sourceLabels = showSource ? [source] : [];
  const sourceDepth = showSource ? 2 : 1;
  const sourceRows = showSource
    ? [heading(`source:${encodeURIComponent(language.code)}:${encodeURIComponent(source)}`, source, "source", 1)]
    : [];
  const teams = groupBy(tracks, entry => teamOf(entry));
  const teamsDiffer = teams.length > 1;
  const rows = [...sourceRows];
  for (const group of teams) {
    const team = group.name;
    if (teamsDiffer && team && group.items.length > 1) {
      rows.push(heading(`team:${encodeURIComponent(language.code)}:${encodeURIComponent(source)}:${encodeURIComponent(team)}`, team, "team", sourceDepth));
      const members = trackItems(group.items, language, [...sourceLabels, team], sourceDepth + 1, detailsOf);
      for (const row of members) rows.push(row);
      continue;
    }
    const parentLabels = [...sourceLabels, ...(teamsDiffer && team && group.items.length > 1 ? [team] : [])];
    const collapsedSource = sources.length > 1 && !showSource && group.items.length === 1;
    const comparison = collapsedSource ? languageTracks : teamsDiffer ? tracks : group.items;
    const choices = trackItems(group.items, language, parentLabels, sourceDepth, detailsOf, comparison,
      teamsDiffer && Boolean(team), collapsedSource);
    for (const row of choices) rows.push(row);
  }
  return rows;
}

function trackItems(tracks, language, parentLabels, depth, detailsOf, comparison = tracks, includeTeam = false,
  includeSource = false) {
  return tracks.map(entry => {
    const details = detailsOf(entry, comparison, includeTeam, includeSource);
    const text = details.length ? withCut(entry, details).join(" · ")
      : entry.cut === true ? `${language.name} (incomplete)` : language.name;
    return trackItem(entry, language.name, parentLabels, text, depth);
  });
}

/**
 * The labels of an entry with what is said about the track itself. It tells no two entries apart, so it is added after
 * those that do, also to a single entry.
 */
function withCut(entry, details) {
  return entry.cut === true ? [...details, "incomplete"] : details;
}

/**
 * The labels that tell an entry from the others of a compared list. A list is
 * worked out once for each pair `includeTeam`, `includeSource` it is asked
 * with, for as long as the reader lives.
 */
function detailsReader() {
  const read = new Map();
  return (entry, comparison, includeTeam = false, includeSource = false) => {
    const byFields = read.get(comparison) ?? new Map();
    read.set(comparison, byFields);
    const fields = `${includeTeam} ${includeSource}`;
    const labels = byFields.get(fields) ?? trackDetails(comparison, includeTeam, includeSource);
    byFields.set(fields, labels);
    return labels.get(entry);
  };
}

/** @returns {Map<object, string[]>} The labels of each entry of the list. */
function trackDetails(entries, includeTeam, includeSource) {
  const distinguishingFields = [
    ["cueCount", item => Number.isSafeInteger(item.cueCount) && item.cueCount >= 0 ? `${item.cueCount.toLocaleString()} cues` : "", true],
    ["kind", item => subtitleKinds(item).join(" · "), false],
    ["team", teamOf, false],
    ["edition", item => releaseEdition(item.release), false],
    ["ai", item => item.aiTranslated === true ? "AI-translated" : "", false],
    ["machine", item => item.machineTranslated === true ? "Machine-translated" : "", false]
  ];
  const fallbackFields = [
    ["uploader", item => textOf(item.uploaderName) ? `Uploaded by ${textOf(item.uploaderName)}` : "", false],
    ["downloads", item => Number.isSafeInteger(item.downloads) && item.downloads >= 0 ? `${item.downloads.toLocaleString()} downloads` : "", true],
    ["date", item => uploadDateLabel(item.uploadDate), false],
    ["source", item => textOf(item.source) && item.source !== "In container" && item.source !== "In torrent" ? textOf(item.source) : "", false]
  ];
  const labels = entries.map(() => []);
  const signatures = entries.map(() => []);
  const addFields = (fields, onlyWhileDuplicates) => {
    for (const [name, valueOf, requireComplete] of fields) {
      if (onlyWhileDuplicates && !hasDuplicateSignatures(signatures)) break;
      if (name === "team" && !includeTeam) continue;
      if (name === "source" && !includeSource) continue;
      const values = entries.map(item => valueOf(item));
      if (requireComplete && values.some(value => !value)) continue;
      if (new Set(values).size < 2) continue;
      if (onlyWhileDuplicates && !tellsApart(values, signatures)) continue;
      values.forEach((value, index) => {
        signatures[index].push(value);
        if (value) labels[index].push(value);
      });
    }
  };
  addFields(distinguishingFields, false);
  addFields(fallbackFields, true);
  return new Map(entries.map((entry, index) => [entry, labels[index]]));
}

// Every value of a signature is a string, so its JSON names it exactly.
function hasDuplicateSignatures(signatures) {
  return new Set(signatures.map(signature => JSON.stringify(signature))).size < signatures.length;
}

/** Whether the field has different values for two entries whose signatures are equal. */
function tellsApart(values, signatures) {
  const first = new Map();
  return values.some((value, index) => {
    const signature = JSON.stringify(signatures[index]);
    if (!first.has(signature)) first.set(signature, value);
    return first.get(signature) !== value;
  });
}

function subtitleKinds(entry) {
  const kinds = [];
  const titleParts = textOf(entry.trackTitle).split("|").map(part => part.trim()).filter(Boolean);
  const titleKinds = new Set();
  for (const part of titleParts) {
    const kind = part.toLowerCase();
    if (kind === "forced") titleKinds.add("Signs and foreign dialogue");
    else if (kind === "full") titleKinds.add("Full dialogue");
    else if (kind === "sdh") titleKinds.add("Dialogue and sound descriptions");
    else if (/^(?:signs and foreign dialogue|foreign parts only)$/iu.test(part)) titleKinds.add("Signs and foreign dialogue");
    else if (/^(?:full dialogue)$/iu.test(part)) titleKinds.add("Full dialogue");
    else if (/^(?:dialogue and sound descriptions)$/iu.test(part)) titleKinds.add("Dialogue and sound descriptions");
  }
  if (entry.forced === true) titleKinds.add("Signs and foreign dialogue");
  if (entry.hearingImpaired === true) titleKinds.add("Dialogue and sound descriptions");
  kinds.push(...titleKinds);
  return kinds;
}

function teamOf(entry) {
  if (textOf(entry.team) && !isGenericTrackPart(textOf(entry.team))) return textOf(entry.team);
  const parts = textOf(entry.trackTitle).split("|").map(part => part.trim()).filter(Boolean);
  const team = parts.find(part => !isGenericTrackPart(part));
  return team ?? "";
}

function isGenericTrackPart(value) {
  return /^(?:forced|full|full dialogue|sdh|standard|default|no description|subtitle|subtitles|unknown|signs and foreign dialogue|foreign parts only|dialogue and sound descriptions)(?:\s*\(?\d+\)?)?$/iu.test(textOf(value));
}

function releaseEdition(release) {
  const name = textOf(release);
  if (/\b(?:uhd[._ -]*)?(?:blu[._ -]?ray|bdrip)\b/iu.test(name)) return /\buhd\b/iu.test(name) ? "UHD Blu-ray" : "Blu-ray";
  if (/\b(?:web[._ -]?(?:dl|rip))\b/iu.test(name)) return "Streaming";
  if (/\b(?:hdtv|pdtv)\b/iu.test(name)) return "TV";
  if (/\bdvd(?:rip)?\b/iu.test(name)) return "DVD";
  if (/\b(?:telesync|telecine|camrip|cam)\b/iu.test(name)) return "Cinema recording";
  return "";
}

function uploadDateLabel(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return "";
  return `Uploaded ${new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}`;
}

function trackItem(entry, language, parentLabels, text, depth) {
  const accessibleParts = [language, ...parentLabels].filter(Boolean);
  if (!accessibleParts.includes(text)) accessibleParts.push(text);
  return {
    key: String(entry.key),
    text,
    accessibleText: accessibleParts.join(", "),
    depth,
    kind: "radio",
    checked: entry.showing === true,
    disabled: entry.disabled === true
  };
}

function heading(key, text, level, depth) {
  return { key, text, kind: "heading", level, depth, checked: false };
}

function groupBy(items, nameOf) {
  const groups = new Map();
  for (const item of items) {
    const name = nameOf(item);
    const group = groups.get(name) ?? [];
    group.push(item);
    groups.set(name, group);
  }
  return [...groups].map(([name, groupedItems]) => ({ name, items: groupedItems }));
}

function textOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

function sourceRank(source) {
  return source === "In container" ? 0 : source === "In torrent" ? 1 : 2;
}

function languageParts(entry) {
  const info = mediaTrackLanguageInfo({ language: entry.language, title: entry.trackTitle }, { provider: entry.provider });
  return { ...info, unknown: info.unknown ? 1 : 0 };
}

/**
 * Which track the subtitles key should turn on, or "" to turn them off.
 *
 * @param {{ entries: SubtitleMenuEntry[], lastChosenKey?: string | null, preferredKey?: string | null }} params
 * @returns {string}
 */
export function subtitleToggleKey({ entries, lastChosenKey = null, preferredKey = null }) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0 || list.some((entry) => entry.showing === true)) {
    return "";
  }
  const keys = new Set(list.map((entry) => entry.key));
  if (lastChosenKey && keys.has(lastChosenKey)) {
    return lastChosenKey;
  }
  if (preferredKey && keys.has(preferredKey)) {
    return preferredKey;
  }
  return list[0].key;
}

/**
 * Whether a key press belongs to the page and not to something being typed.
 *
 * @param {EventTarget | null} target
 * @returns {boolean}
 */
export function isTypingTarget(target) {
  const element = /** @type {any} */ (target);
  if (!element || typeof element.tagName !== "string") {
    return false;
  }
  const tag = element.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || element.isContentEditable === true;
}
