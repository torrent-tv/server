/**
 * @file The functions of the places of torrent-tv/meta#584 as they were before the change, copied from server
 * `0ec27745`, for the comparisons on generated input. Not edited.
 */

import { navigableSections } from "../../public/domain/chapter-navigation.js";
import { MAX_ENTRIES, demandPathOf } from "../../public/domain/request-demand.js";
import { SAMPLE_WINDOW_MS } from "../../public/domain/fragment-service.js";
import { mediaTrackLanguageInfo } from "../../public/domain/track-language.js";
import { trackMenuHeading } from "../../public/domain/track-menu.js";

// --- torrent-parser.js ---

function withDisplayNames(files) {
  const pathOf = (file) => String(file.relativePath ?? file.path ?? file.name ?? "");
  if (files.length < 2) {
    return files.map((file) => ({ ...file, displayName: pathOf(file) }));
  }
  const bracketsIn = (text) => (text.match(/\[[^\]]*\]/g) ?? []).map((token) => token.trim());
  // Present in every name, so it describes the release rather than the file.
  const shared = bracketsIn(pathOf(files[0])).filter((token) =>
    files.every((file) => pathOf(file).includes(token))
  );
  return files.map((file) => {
    const full = pathOf(file);
    let shown = full;
    for (const token of shared) {
      shown = shown.split(token).join(" ");
    }
    shown = shown
      // The extension names the container, which is the same for every file of
      // a release and never tells a viewer which episode they are choosing.
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      // Separators the removals left facing nothing.
      .replace(/\s{2,}/g, " ")
      .replace(/\s*[-–—_.]+\s*$/, "")
      .replace(/^\s*[-–—_.]+\s*/, "")
      .trim();
    // Everything was furniture, so nothing is left to identify the file by.
    // The full name says more than an empty line does.
    return { ...file, displayName: shown.length > 0 ? shown : full };
  });
}

// --- track-language.js ---

function removeLanguageToken(title, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return title
    .replace(new RegExp(`(^|[\\s([|·—_-])${escaped}(?=$|[\\s)\\]|·—_-])`, "iu"), " ")
    .replace(/^[\s()[\]]+|[\s()[\]]+$/gu, "")
    .replace(/^[\s|·—_-]+|[\s|·—_-]+$/gu, "")
    .replace(/\(\s*\)|\[\s*\]/gu, "")
    .trim();
}

// --- wait-trace.js ---

function processForRequest(path) {
  if (path === "/api/proxy-clients/choose") return "A2.1";
  if (path === "/api/sources") return "A4";
  if (/\/api\/sources\/[^/]+\/files(?:\?|$)/.test(path)) return "A6";
  if (/\/api\/sources\/[^/]+\/stats(?:\?|$)/.test(path)) return "A5";
  if (path === "/api/playback-plan") return "A12";
  if (/\/api\/transcode-sessions(?:\?|$)/.test(path)) return "B1";
  if (/\/api\/transcode-sessions\/[^/]+\/net-report(?:\?|$)/.test(path)) return "B2";
  if (/\/api\/transcode-sessions\/[^/]+\/seek(?:\?|$)/.test(path)) return "B4";
  if (/\/transcode\/.*\.m3u8(?:\?|$)/.test(path)) return "B3";
  if (/\/transcode\/.*(?:init|\.mp4)(?:\?|$)/.test(path)) return "B6";
  if (/\/transcode\/.*(?:\.m4s|\.ts)(?:\?|$)/.test(path)) return "B7";
  if (/\/api\/session-progress(?:\?|$)/.test(path)) return "P14";
  if (/\/api\/sources\/[^/]+\/(?:fingerprint|container-metadata|audio|cover)(?:\?|$)/.test(path)) return "A13";
  if (/\/api\/sources\/[^/]+\/subtitles(?:\?|$)/.test(path)) return "A14";
  return null;
}

// --- playlist-groups.js ---

const MIN_GROUP_SIZE = 2;

function playlistRows(files, naming = {}) {
  const list = Array.isArray(files) ? files : [];
  /** @type {Map<string, PlaylistFile[]>} */
  const byFolder = new Map();
  for (const file of list) {
    const folder = naming.groupKey?.(file) ?? folderOf(file);
    if (folder.length > 0) {
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), file]);
    }
  }
  const isGroup = (folder) => {
    const size = byFolder.get(folder)?.length ?? 0;
    return folder.startsWith("season:") || (size >= MIN_GROUP_SIZE && size < list.length);
  };

  /** @type {Array<PlaylistFileRow | PlaylistGroupRow>} */
  const rows = [];
  const placed = new Set();
  for (const file of list) {
    const folder = naming.groupKey?.(file) ?? folderOf(file);
    if (!isGroup(folder)) {
      rows.push({ kind: "file", file, label: naming.fileLabel?.(file, { grouped: false }) ?? labelOf(file) });
      continue;
    }
    if (placed.has(folder)) {
      continue;
    }
    placed.add(folder);
    const members = byFolder.get(folder);
    rows.push({
      kind: "group",
      folder,
      label: naming.groupLabel?.(folder, members) ?? folder,
      files: members.map((member) => ({
        file: member,
        label: naming.fileLabel?.(member, { grouped: true }) ?? labelInside(member, folder)
      }))
    });
  }
  return rows;
}

function folderOf(file) {
  const path = typeof file?.relativePath === "string" ? file.relativePath : "";
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

function labelOf(file) {
  if (typeof file?.displayName === "string" && file.displayName.length > 0) {
    return file.displayName;
  }
  if (typeof file?.relativePath === "string" && file.relativePath.length > 0) {
    return file.relativePath;
  }
  return String(file?.name ?? "Video");
}

function labelInside(file, folder) {
  const label = labelOf(file);
  const prefix = `${folder}/`;
  const inside = label.startsWith(prefix) ? label.slice(prefix.length).trim() : label;
  return inside.length > 0 ? inside : label;
}

// --- media-info.js ---

function episodeEvidenceOf(items) {
  const bySeason = new Map();
  for (const item of items) {
    const episode = item.episode;
    if (!episode || episode.special || episode.part != null || !Number.isInteger(episode.season)) {
      continue;
    }
    const title = String(episode.titleHint ?? "").trim();
    if (title.length === 0) {
      continue;
    }
    bySeason.set(episode.season, [...(bySeason.get(episode.season) ?? []), title.slice(0, 160)]);
  }
  let best = null;
  for (const [season, titles] of [...bySeason].sort((left, right) => left[0] - right[0])) {
    if (!best || titles.length > best.titles.length) {
      best = { season, titles };
    }
  }
  return best ? { season: best.season, titles: best.titles.slice(0, 50) } : null;
}

function seasonOf(episode, work) {
  if (!episode) {
    return null;
  }
  if (episode.special) {
    return 0;
  }
  if (Number.isInteger(episode.season)) {
    return episode.season;
  }
  const regular = (work?.seasons ?? []).filter((season) => season.number > 0);
  return regular.length === 1 ? regular[0].number : null;
}

function seasonFiles(items, work, season) {
  return items
    .filter((item) => seasonOf(item.episode, work) === season)
    .map((item) => ({
      key: String(item.fileIndex),
      episodes: item.episode.episodes,
      part: item.episode.part ?? null,
      special: item.episode.special === true,
      titleHint: String(item.episode.titleHint ?? "").slice(0, 160)
    }));
}

// --- chapter-navigation.js ---

function playbackSectionIntervals(sections, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const ordered = navigableSections(sections).filter((section) => section.startSeconds < duration);
  const byId = new Map(ordered.map((section) => [section.id, section]));

  return ordered.flatMap((section, index) => {
    const startSeconds = section.startSeconds;
    if (section.endSeconds !== null && section.endSeconds !== undefined &&
      (!Number.isFinite(section.endSeconds) || section.endSeconds <= startSeconds)) return [];
    const parent = byId.get(section.parentId);
    const nextSibling = ordered.slice(index + 1).find((candidate) => candidate.parentId === section.parentId);
    const explicitEnd = Number.isFinite(section.endSeconds) && section.endSeconds > startSeconds
      ? section.endSeconds
      : null;
    const displayEnd = Number.isFinite(section.displayEndSeconds) && section.displayEndSeconds > startSeconds
      ? section.displayEndSeconds
      : null;
    const siblingEnd = Number.isFinite(nextSibling?.startSeconds) ? nextSibling.startSeconds : null;
    const parentEnd = Number.isFinite(parent?.endSeconds) && parent.endSeconds > startSeconds
      ? parent.endSeconds
      : Number.isFinite(parent?.displayEndSeconds) && parent.displayEndSeconds > startSeconds
        ? parent.displayEndSeconds
        : null;
    const endSeconds = Math.min(
      duration,
      explicitEnd ?? displayEnd ?? siblingEnd ?? duration,
      siblingEnd ?? duration,
      parentEnd ?? duration
    );
    return endSeconds > startSeconds ? [{ ...section, startSeconds, endSeconds }] : [];
  });
}

function currentSectionId(sections, currentTime, duration) {
  if (!Number.isFinite(currentTime) || currentTime < 0) return null;
  const byId = new Map(navigableSections(sections).map((section) => [section.id, section]));
  const depthOf = (section) => {
    let depth = 0;
    let parentId = section.parentId;
    const visited = new Set([section.id]);
    while (byId.has(parentId) && !visited.has(parentId)) {
      visited.add(parentId);
      parentId = byId.get(parentId).parentId;
      depth++;
    }
    return depth;
  };

  let active = null;
  let activeDepth = -1;
  for (const section of playbackSectionIntervals(sections, duration)) {
    if (section.startSeconds > currentTime || currentTime >= section.endSeconds) continue;
    const depth = depthOf(section);
    if (depth > activeDepth || (depth === activeDepth && section.startSeconds > active?.startSeconds)) {
      active = section;
      activeDepth = depth;
    }
  }
  return active?.id ?? null;
}

// --- subtitle-menu.js ---

function subtitleMenuItems(entries, statuses = []) {
  const languages = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const language = languageParts(entry);
    const normalizedEntry = language.title === textOf(entry.trackTitle) ? entry : { ...entry, trackTitle: language.title };
    const group = languages.get(language.code) ?? { ...language, tracks: [] };
    group.tracks.push(normalizedEntry);
    languages.set(language.code, group);
  }

  const grouped = [...languages.values()]
    .sort((a, b) => a.unknown - b.unknown || a.name.localeCompare(b.name) || a.code.localeCompare(b.code))
    .flatMap((language) => {
      if (language.tracks.length === 1) {
        const entry = language.tracks[0];
        const details = trackDetails(entry, language.tracks, false);
        const text = details.length ? `${language.name} (${details.join(" · ")})` : language.name;
        return [trackItem(entry, language.name, [], text, 0)];
      }
      const rows = [heading(`language:${language.code}`, language.name, "language", 0)];
      const sources = groupBy(language.tracks, entry => textOf(entry.source) || "Subtitles")
        .sort((a, b) => sourceRank(a.name) - sourceRank(b.name));
      for (const source of sources) rows.push(...sourceItems(source.items, language, sources, language.tracks));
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

function sourceItems(tracks, language, sources, languageTracks) {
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
      rows.push(...trackItems(group.items, language, [...sourceLabels, team], sourceDepth + 1, group.items, false));
      continue;
    }
    const parentLabels = [...sourceLabels, ...(teamsDiffer && team && group.items.length > 1 ? [team] : [])];
    const collapsedSource = sources.length > 1 && !showSource && group.items.length === 1;
    const comparison = collapsedSource ? languageTracks : teamsDiffer ? tracks : group.items;
    rows.push(...trackItems(group.items, language, parentLabels, sourceDepth, comparison, teamsDiffer && Boolean(team), collapsedSource));
  }
  return rows;
}

function trackItems(tracks, language, parentLabels, depth, comparison = tracks, includeTeam = false, includeSource = false) {
  return tracks.map(entry => {
    const details = trackDetails(entry, comparison, includeTeam, includeSource);
    const text = details.join(" · ") || language.name;
    return trackItem(entry, language.name, parentLabels, text, depth);
  });
}

function trackDetails(entry, comparison, includeTeam, includeSource) {
  const entries = Array.isArray(comparison) ? comparison : [entry];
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
  const labels = [];
  const signatures = entries.map(() => []);
  const addFields = (fields, onlyWhileDuplicates) => {
    for (const [name, valueOf, requireComplete] of fields) {
      if (onlyWhileDuplicates && !hasDuplicateSignatures(signatures)) break;
      if (name === "team" && !includeTeam) continue;
      if (name === "source" && !includeSource) continue;
      const values = entries.map(item => valueOf(item));
      if (requireComplete && values.some(value => !value)) continue;
      if (new Set(values).size < 2) continue;
      if (onlyWhileDuplicates && !values.some((value, left) => values.some((other, right) => left < right && value !== other && signatures[left].every((item, index) => item === signatures[right][index])))) continue;
      values.forEach((value, index) => signatures[index].push(value));
      const value = valueOf(entry);
      if (value) labels.push(value);
    }
  };
  addFields(distinguishingFields, false);
  addFields(fallbackFields, true);
  return labels;
}

function hasDuplicateSignatures(signatures) {
  return signatures.some((signature, index) => signatures.slice(index + 1).some(other => signature.every((value, valueIndex) => value === other[valueIndex])));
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

// --- audio-menu.js ---

function audioMenuItems(tracks, activeIndex = 0) {
  const groups = new Map();
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const language = mediaTrackLanguageInfo(track);
    const group = groups.get(language.code) ?? { ...language, tracks: [] };
    group.tracks.push(track);
    groups.set(language.code, group);
  }

  return [...groups.values()]
    .sort((a, b) => a.unknown - b.unknown || a.name.localeCompare(b.name) || a.code.localeCompare(b.code))
    .flatMap((language) => {
      const multipleLanguages = groups.size > 1;
      if (language.tracks.length > 1) {
        const rows = [trackMenuHeading(`audio-language:${language.code}`, language.name, "language", 0)];
        const choices = language.tracks.map((track) => audioTrackItem(track, language, false, activeIndex));
        const labelCounts = new Map();
        for (const choice of choices) labelCounts.set(choice.text, (labelCounts.get(choice.text) ?? 0) + 1);
        return [
          ...rows,
          ...choices.map((choice) => {
            if (labelCounts.get(choice.text) < 2) return choice;
            const track = language.tracks.find((item) => String(item.index) === choice.key);
            const suffix = `Track ${Number(track?.index ?? 0) + 1}`;
            return {
              ...choice,
              text: `${choice.text} · ${suffix}`,
              accessibleText: `${choice.accessibleText}, ${suffix}`
            };
          })
        ];
      }
      return [audioTrackItem(language.tracks[0], language, multipleLanguages || groups.size === 1, activeIndex)];
    });
}

function audioTrackItem(track, language, includeLanguage, activeIndex) {
  const index = Number.isInteger(track?.index) ? track.index : 0;
  const parts = [];
  if (includeLanguage) parts.push(language.name);
  const team = textOf(track?.naming?.releaser);
  if (team && team !== language.name) parts.push(team);
  const title = language.title;
  if (title && title !== team && !looksLikeLanguageOnlyTitle(title) && !titleRepeatsFlag(title, track)) parts.push(title);
  const details = [];
  if (track?.isCommentary === true) details.push("Commentary");
  if (track?.isVisualImpaired === true) details.push("Audio description");
  if (track?.isOriginal === true && track?.isCommentary !== true) details.push("Original");
  const channels = channelLayoutName(track?.channels);
  if (channels) details.push(channels);
  if (details.length) parts.push(`(${details.join(" · ")})`);
  if (parts.length === 0) parts.push(`Track ${index + 1}`);
  return {
    key: String(index),
    text: parts.join(" · "),
    accessibleText: [language.name, team, title, ...details].filter(Boolean).join(", "),
    kind: "radio",
    depth: 0,
    checked: index === activeIndex,
    disabled: false
  };
}

function looksLikeLanguageOnlyTitle(title) {
  return /^(?:und|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/iu.test(title);
}

function titleRepeatsFlag(title, track) {
  const normalized = title.toLowerCase();
  return (track?.isCommentary === true && normalized === "commentary") ||
    (track?.isVisualImpaired === true && /^(?:audio description|visually impaired)$/u.test(normalized)) ||
    (track?.isOriginal === true && normalized === "original");
}

function channelLayoutName(channels) {
  if (channels === 1) return "Mono";
  if (channels === 2) return "Stereo";
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  if (Number.isSafeInteger(channels) && channels > 0) return `${channels} channels`;
  return "";
}

// --- request-demand.js ---

const OUTCOMES = new Set(["completed", "cancelled", "failed", "replaced"]);

class RequestDemand {
  #records = [];
  #attempts = new Map();
  // The cut said last, so a log line is written on the edge and not per report.
  #said = { open: false, closed: false };

  /** Start a new reporter epoch: nothing of the earlier one is reported. */
  reset() {
    this.#records = [];
    this.#attempts = new Map();
    this.#said = { open: false, closed: false };
  }

  /**
   * Record a request released at `now`.
   *
   * @param {{ method: string, path: string, now: number }} request
   * @returns {{ id: string, demand: { bytes: number, link: string|null } }}
   *   The handle `close` takes; `demand` is filled by `WebRtcProxy` while the request runs.
   */
  open({ method, path, now }) {
    this.#forget(now);
    const demandPath = demandPathOf(path);
    const key = `${method} ${demandPath}`;
    const attempt = (this.#attempts.get(key) ?? 0) + 1;
    this.#attempts.set(key, attempt);
    const handle = { id: `${key} #${attempt}`, demand: { bytes: 0, link: null } };
    this.#records.push({ handle, key, method, path: demandPath, attempt, openedAt: now, closedAt: null, outcome: null,
      bytes: 0, link: null });
    return handle;
  }

  /**
   * Record how a request ended. Closing twice, or a handle of an earlier epoch
   * or never opened, changes nothing.
   *
   * @param {{ id: string, demand: object }} handle - What `open` returned.
   * @param {"completed"|"cancelled"|"failed"|"replaced"} outcome
   * @param {number} now
   */
  close(handle, outcome, now) {
    if (!OUTCOMES.has(outcome)) return;
    const record = this.#records.find(item => item.handle === handle);
    if (!record || record.closedAt !== null) return;
    record.closedAt = now;
    record.outcome = outcome;
    record.bytes = handle.demand.bytes;
    record.link = handle.demand.link;
    this.#forget(now);
  }

  /**
   * The open requests and those closed in the last `SAMPLE_WINDOW_MS`, each in
   * the order they were opened. `open` keeps the first `MAX_ENTRIES` opened,
   * `closed` the `MAX_ENTRIES` closed most recently; `cut` counts what each
   * list dropped.
   *
   * @param {number} now
   * @returns {{ open: object[], closed: object[], cut: { open: number, closed: number } }}
   */
  snapshot(now) {
    this.#forget(now);
    const open = [];
    const closed = [];
    for (const record of this.#records) {
      const base = { id: record.handle.id, path: record.path, method: record.method, attempt: record.attempt,
        releasedAgeMs: now - record.openedAt };
      if (record.closedAt === null) {
        open.push({ ...base, link: record.handle.demand.link, receivedBytes: record.handle.demand.bytes });
      } else {
        closed.push({ ...base, link: record.link, receivedBytes: record.bytes, outcome: record.outcome,
          closedAgeMs: now - record.closedAt });
      }
    }
    const cut = {
      open: Math.max(0, open.length - MAX_ENTRIES),
      closed: Math.max(0, closed.length - MAX_ENTRIES)
    };
    // The kept ones are the most recently closed; they stay listed in opening order.
    const kept = new Set([...closed].sort((a, b) => a.closedAgeMs - b.closedAgeMs).slice(0, MAX_ENTRIES));
    this.#sayCut(cut);
    return { open: open.slice(0, MAX_ENTRIES), closed: closed.filter(entry => kept.has(entry)), cut };
  }

  // Log the cut on its edges: reports come every 1.5 s.
  #sayCut(cut) {
    const said = this.#said;
    if (cut.closed > 0 && !said.closed) {
      console.debug(`[torrent-tv][demand] closed list cut: dropped=${cut.closed} kept=${MAX_ENTRIES} window=${SAMPLE_WINDOW_MS}ms`);
    } else if (cut.closed === 0 && said.closed) {
      console.debug("[torrent-tv][demand] closed list no longer cut");
    }
    if (cut.open > 0 && !said.open) console.warn(`[torrent-tv][demand] open list cut: dropped=${cut.open}`);
    said.closed = cut.closed > 0;
    said.open = cut.open > 0;
  }

  // Closed records leave when they are older than the window; a key lives as long as a record of it does, so
  // `#attempts` is bounded by the records and no number is chosen for it.
  #forget(now) {
    this.#records = this.#records.filter(record => record.closedAt === null || now - record.closedAt <= SAMPLE_WINDOW_MS);
    const live = new Set(this.#records.map(record => record.key));
    for (const key of this.#attempts.keys()) {
      if (!live.has(key)) this.#attempts.delete(key);
    }
  }
}

// --- provider-subtitles.js ---

function filterSubtitleOffers(items) {
  const languages = new Map();
  for (const item of items) {
    const language = typeof item.language === "string" ? item.language : "und";
    const group = languages.get(language) ?? [];
    group.push(item);
    languages.set(language, group);
  }
  const visible = [];
  const excludedLanguages = [];
  for (const [language, group] of languages) {
    const suitable = group.filter(item => item.eligibility === "suitable");
    const unknown = group.filter(item => item.eligibility !== "suitable" && item.eligibility !== "incompatible");
    visible.push(...suitable, ...unknown);
    if (!suitable.length && !unknown.length) excludedLanguages.push(language);
  }
  return { items: visible, excludedLanguages };
}

export {
  RequestDemand, audioMenuItems, currentSectionId, episodeEvidenceOf, filterSubtitleOffers, playbackSectionIntervals,
  playlistRows, processForRequest, removeLanguageToken, seasonFiles, seasonOf, subtitleMenuItems, withDisplayNames
};
