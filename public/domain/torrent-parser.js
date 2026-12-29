import { bytesToHex, bytesToUtf8, decodeBencode } from "./bencode.js";

/**
 * WHAT A TORRENT'S FILES ARE IS NOT DECIDED HERE ANY MORE.
 *
 * This module carried a list of video extensions, the picker beside it carried
 * a second and shorter pair of its own, and the proxy carried a third — and the
 * three had already diverged: measured 2026-09-12, `.dat` was offered here as
 * video and not counted there, which also decides whether a sidecar whose name
 * matches nothing can belong to the only video present. The proxy answers it
 * now, over the route that lists a source's files, and everything below either
 * reads the bytes this browser holds (the trackers and the web seeds, which
 * nothing else can see) or decides how a name is SHOWN.
 */

function normalizeBytes(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  return new Uint8Array();
}

function normalizeString(value) {
  if (typeof value === "string") {
    return value;
  }
  return bytesToUtf8(value);
}

function toNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return fallback;
}

function toStringList(value) {
  if (typeof value === "string") {
    return [value];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => normalizeString(item))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseMultiFile(baseName, filesNode) {
  if (!Array.isArray(filesNode)) {
    return [];
  }

  return filesNode.map((entry, index) => {
    const entryRecord =
      entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {};
    const length = toNumber(entryRecord.length);
    const pathSegments = Array.isArray(entryRecord.path)
      ? entryRecord.path.map((segment) => normalizeString(segment))
      : [`file-${index}`];
    const relativePath = pathSegments.join("/");
    return {
      index,
      name: pathSegments[pathSegments.length - 1] ?? `file-${index}`,
      path: `${baseName}/${relativePath}`,
      relativePath,
      length
    };
  });
}

function parseSingleFile(name, length) {
  return [
    {
      index: 0,
      name,
      path: name,
      relativePath: name,
      length
    }
  ];
}

/**
 * Did the proxy STATE what is in this torrent, or merely answer?
 *
 * `items` is the statement: which files carry a picture. An EMPTY list is a
 * statement — the proxy looked and found no picture — while its ABSENCE is not:
 * the proxy never said. One step further on the two are the same thing, an
 * empty list of pictures, so the difference can only be kept here.
 *
 * Field 2026-09-12: a proxy one release behind answered the shape that predated
 * this question, carrying no `items` at all, and every torrent opened on it was
 * reported to the viewer as carrying no video — a fact about the torrent that
 * nothing had established.
 *
 * @param {{ items?: unknown }} [answer] - The proxy's answer, already parsed.
 * @returns {boolean} True when the answer carries a statement.
 */
export function statesWhatIsInTheTorrent(answer) {
  return Array.isArray(answer?.items);
}

/**
 * The proxy's answer about a torrent, as the three lists the player and the
 * subtitle pipeline consume.
 *
 * The proxy says which files carry a picture (`items`) and what kind each file
 * is (`files`). This takes the pictures from `items`, takes the soundtracks and
 * subtitle files from the `kind` of each entry in the order of `files`, and
 * decides how each picture's name is SHOWN, which is the one half of it that is
 * presentation.
 *
 * @param {Array<object>} files - The proxy's list, already normalized.
 * @param {Array<{ fileIndex: number }>} items
 * @returns {{ video: object[], audio: object[], subtitles: object[] }}
 */
export function mediaFilesFrom(files, items) {
  const entries = Array.isArray(files) ? files : [];
  const byIndex = new Map(entries.map((entry) => [entry.index, entry]));
  /** @type {Map<number, object>} */
  const pictures = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const entry = byIndex.get(item.fileIndex);
    if (entry) {
      pictures.set(item.fileIndex, entry);
    }
  }
  return {
    // Only the picture's list is shortened. A soundtrack and a subtitle file
    // are named by their language and their author, and those ARE what
    // distinguishes them.
    video: withDisplayNames([...pictures.values()]),
    // Every soundtrack and subtitle file the proxy names is offered: a viewer
    // can choose it, and hiding it would take away something the release ships.
    audio: entries.filter((entry) => entry.kind === "audio"),
    subtitles: entries.filter((entry) => entry.kind === "subtitle")
  };
}

/*
 * A release's parts are looked for in every name. A part holds one "]", its last
 * character, so it can only end at a "]" of a name and begins after the "]"
 * before it. With the parts sorted by their characters read from the last one
 * back, each such span of a name is walked backwards once, narrowing the parts
 * that still match. No tree of the characters is built: it would take about two
 * hundred bytes for each character of a name.
 */

/** The bracketed parts of a name; a "[" with no "]" after it is read once, to the end. */
function bracketedPartsOf(name) {
  return (name.match(/\[[^\]]*\]?/g) ?? []).filter((part) => part.endsWith("]"));
}

/** The code `back` characters before the last one, or -1 when the text is shorter. */
function codeFromEnd(text, back) {
  return back < text.length ? text.charCodeAt(text.length - 1 - back) : -1;
}

function byEnding({ text: left }, { text: right }) {
  let back = 0;
  while (back < left.length && codeFromEnd(left, back) === codeFromEnd(right, back)) back += 1;
  return codeFromEnd(left, back) - codeFromEnd(right, back);
}

/** The first index in `[low, high)` whose part has `code` or more at `back`; `high` when none has. */
function firstFrom(parts, low, high, back, code) {
  while (low < high) {
    const middle = (low + high) >> 1;
    if (codeFromEnd(parts[middle].text, back) < code) low = middle + 1;
    else high = middle;
  }
  return low;
}

function eachPartIn(name, parts, found) {
  let floor = 0;
  for (let close = name.indexOf("]"); close !== -1; close = name.indexOf("]", floor)) {
    let low = 0;
    let high = parts.length;
    for (let back = 0; low < high && back <= close - floor; back += 1) {
      const code = name.charCodeAt(close - back);
      low = firstFrom(parts, low, high, back, code);
      high = firstFrom(parts, low, high, back, code + 1);
      // A part that ends here sorts before the longer ones with the same ending.
      if (low < high && parts[low].text.length === back + 1) found(parts[low], close - back, close);
    }
    floor = close + 1;
  }
}

/** Where several shared parts end at one "]", the one first in the first name is cut. */
function withoutSharedParts(name, parts, nameCount) {
  let shown = "";
  let kept = 0;
  // Only the last cut is held, until a part is found at a later "]": `eachPartIn` finds them in ascending order, and
  // one entry for each cut would cost far more memory than the name.
  let cutFrom = 0;
  let cutClose = -1;
  let cutOrder = 0;
  const cut = () => {
    if (cutClose === -1) return;
    shown += `${name.slice(kept, cutFrom)} `;
    kept = cutClose + 1;
  };
  eachPartIn(name, parts, (part, from, close) => {
    if (part.names !== nameCount) return;
    if (close !== cutClose) cut();
    else if (cutOrder < part.order) return;
    cutFrom = from;
    cutClose = close;
    cutOrder = part.order;
  });
  cut();
  return shown + name.slice(kept);
}

function withoutTrailingSeparators(name) {
  const text = name.trimEnd();
  let end = text.length;
  while (end > 0 && "-–—_.".includes(text[end - 1])) end -= 1;
  return end === text.length ? name : text.slice(0, end).trimEnd();
}

/**
 * What to show for each file, with the release's own furniture taken off.
 *
 * A release repeats itself in every name — `[HorribleSubs] Drifters - 01
 * [1080p].mkv` through `- 12 [1080p].mkv` — and the repetition is exactly the
 * part that says nothing about which episode this is. So the rule needs no list
 * of known release groups and no guess at which words are technical: a
 * BRACKETED part that is present in EVERY name of the list is the release's, not
 * this file's, and comes off. What is left is the title and the episode.
 *
 * Deliberately limited to bracketed parts. A releaser written without brackets
 * (`Drifters.01.WEBRip-GROUP`) is left alone, because the only way to find it
 * would be to strip the longest common text — and the title sits in that same
 * common text, so it would go too.
 *
 * A list of one is left alone: with nothing to compare against, every part of
 * the name is "common", and the whole name would come off.
 *
 * @template {{ relativePath?: string, path?: string, name?: string }} T
 * @param {T[]} files
 * @returns {T[]} The same entries, each with `displayName`.
 */
function withDisplayNames(files) {
  const pathOf = (file) => String(file.relativePath ?? file.path ?? file.name ?? "");
  if (files.length < 2) {
    return files.map((file) => ({ ...file, displayName: pathOf(file) }));
  }
  const names = files.map(pathOf);
  const parts = [...new Set(bracketedPartsOf(names[0]))]
    .map((text, order) => ({ text, order, names: 0 }))
    .sort(byEnding);
  // Present in every name, so it describes the release rather than the file.
  names.forEach((name, position) => {
    eachPartIn(name, parts, (part) => {
      if (part.names === position) part.names = position + 1;
    });
  });
  return files.map((file) => {
    const full = pathOf(file);
    const cut = withoutSharedParts(full, parts, names.length)
      // The extension names the container, which is the same for every file of
      // a release and never tells a viewer which episode they are choosing.
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      // Separators the removals left facing nothing.
      .replace(/\s{2,}/g, " ");
    const shown = withoutTrailingSeparators(cut)
      .replace(/^\s*[-–—_.]+\s*/, "")
      .trim();
    // Everything was furniture, so nothing is left to identify the file by.
    // The full name says more than an empty line does.
    return { ...file, displayName: shown.length > 0 ? shown : full };
  });
}

/**
 * The proxy's file list, in the entry shape the rest of this page speaks.
 *
 * The paths arrive already relative to the torrent root — the proxy strips its
 * own name, so there is one stripping rule in the product rather than two that
 * can disagree — and what each file IS was decided there too. Nothing here
 * looks at a name.
 *
 * @param {string} baseName - The torrent's name, for the absolute path only.
 * @param {Array<{ fileIndex?: number, name?: string, relativePath?: string, length?: number, kind?: string }>} rawFiles
 * @returns {Array<{ index: number, name: string, path: string, relativePath: string, length: number, isVideo: boolean }>}
 */
export function normalizeRemoteFileList(baseName, rawFiles) {
  if (!Array.isArray(rawFiles)) {
    return [];
  }
  const multi = rawFiles.length > 1;
  return rawFiles.map((entry, position) => {
    const index = Number.isInteger(entry?.fileIndex) ? entry.fileIndex : position;
    const name = typeof entry?.name === "string" && entry.name.length > 0 ? entry.name : `file-${index}`;
    const relativePath =
      typeof entry?.relativePath === "string" && entry.relativePath.length > 0 ? entry.relativePath : name;
    return {
      index,
      name,
      path: multi && baseName ? `${baseName}/${relativePath}` : relativePath,
      relativePath,
      length: Number.isFinite(entry?.length) ? entry.length : 0,
      kind: typeof entry?.kind === "string" ? entry.kind : "other",
      isVideo: entry?.kind === "video" && !entry?.excludedReason
    };
  });
}

async function sha1(bytes) {
  const hashBuffer = await crypto.subtle.digest("SHA-1", bytes);
  return new Uint8Array(hashBuffer);
}

export async function parseTorrentBytes(torrentBytes, opening, now) {
  const startedAt = opening ? now() : undefined;
  const { value: rootNode, values } = decodeBencode(torrentBytes);
  if (!rootNode || typeof rootNode !== "object" || Array.isArray(rootNode)) {
    throw new Error("Invalid torrent root node.");
  }

  const infoNode =
    rootNode.info && typeof rootNode.info === "object" && !Array.isArray(rootNode.info)
      ? rootNode.info
      : null;
  if (!infoNode) {
    throw new Error("Torrent has no info dictionary.");
  }

  const infoStart = toNumber(rootNode.__infoStart, -1);
  const infoEnd = toNumber(rootNode.__infoEnd, -1);
  if (infoStart < 0 || infoEnd <= infoStart || infoEnd > torrentBytes.length) {
    throw new Error("Could not read raw info dictionary bytes.");
  }

  const infoBytes = torrentBytes.slice(infoStart, infoEnd);
  if (opening) {
    const endedAt = now();
    opening.work("ms", { provenance: "measured", activeMs: endedAt - startedAt,
      sampleStart: startedAt, sampleEnd: endedAt, reason: "workload-unknown" });
    opening.mark("suspend", { reason: "device-service-unobserved" });
  }
  const infoHashBytes = await sha1(infoBytes);
  const resumedAt = opening ? now() : undefined;
  opening?.mark("resume");
  const name = normalizeString(infoNode.name) || "Unnamed torrent";
  const pieceLength = toNumber(infoNode["piece length"]);
  const piecesBytes = normalizeBytes(infoNode.pieces);
  const pieceCount = Math.floor(piecesBytes.length / 20);

  const isMultiFile = Array.isArray(infoNode.files);
  const files = isMultiFile
    ? parseMultiFile(name, infoNode.files)
    : parseSingleFile(name, toNumber(infoNode.length));

  const totalSize = files.reduce((sum, file) => sum + file.length, 0);
  const announce = normalizeString(rootNode.announce);
  const announceList = Array.isArray(rootNode["announce-list"])
    ? rootNode["announce-list"]
        .flatMap((group) => (Array.isArray(group) ? group : []))
        .map((item) => normalizeString(item))
        .filter((item) => item.length > 0)
    : [];
  const webSeeds = toStringList(rootNode["url-list"]);
  const comment = normalizeString(rootNode.comment);
  // When the torrent was made, in seconds since 1970: a work that began after
  // it cannot be what it holds. Outside the `info` dictionary, so a magnet and
  // the swarm never carry it — only the `.torrent` file does.
  const created = toNumber(rootNode["creation date"]);

  const result = {
    name,
    infoHashHex: bytesToHex(infoHashBytes),
    pieceLength,
    pieceCount,
    totalSize,
    files,
    values,
    announce,
    announceList,
    webSeeds,
    comment,
    createdAt: Number.isInteger(created) && created > 0 ? created : null,
    isMultiFile
  };
  if (opening) {
    const endedAt = now();
    opening.work("ms", { provenance: "measured", activeMs: endedAt - resumedAt,
      sampleStart: resumedAt, sampleEnd: endedAt, reason: "workload-unknown" });
    opening.work("files", { provenance: "measured", total: files.length, done: files.length, remaining: 0 });
    opening.work("pieces", { provenance: "measured", total: pieceCount, done: pieceCount, remaining: 0 });
  }
  return result;
}

/**
 * Whether a magnet link names any tracker of its own.
 *
 * This is the difference between two failures that look identical from the
 * outside. A magnet carrying `tr=` parameters was announced to real trackers,
 * so finding nobody means the swarm is empty or unreachable. A magnet carrying
 * none was never announced anywhere: only the distributed hash table could look
 * for the swarm, and for a swarm that lives on a tracker it finds nobody at
 * all. Saying "no peers reachable" for the second names a consequence and hides
 * the one thing the viewer can act on — the link is short, not the file dead.
 *
 * Established 2026-08-20: this app's own share links carry every tracker of the
 * original `.torrent`, and with them the same film reached 52-67 seeders where
 * a bare magnet for it reached none.
 *
 * @param {string} magnetUri
 * @returns {boolean} False when the link names no tracker, or cannot be read.
 */
export function magnetNamesATracker(magnetUri) {
  if (typeof magnetUri !== "string" || magnetUri.length === 0) {
    return false;
  }
  // A magnet is not a hierarchical URL, so its parameters are read from the
  // text after the first "?" rather than through URL's pathname handling.
  const query = magnetUri.slice(magnetUri.indexOf("?") + 1);
  if (query.length === 0 || query === magnetUri) {
    return false;
  }
  try {
    return new URLSearchParams(query).getAll("tr").some((value) => value.trim().length > 0);
  } catch {
    return false;
  }
}
