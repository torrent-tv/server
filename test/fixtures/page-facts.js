/** @file The page's facts for a test: set as their owner sets them, read and heard as a component of the page does. */

const HOLDER = "../../public/shared/page-facts.js";
const holder = await import(HOLDER).catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes("page-facts.js")) return null;
  throw error;
});

/** The page's own `pageFacts`; null while the page has none. */
export const pageFacts = holder?.pageFacts ?? null;

/** The events that carry the facts while the page has no holder of them, in the order the page tells them. */
const CARRIERS = {
  mediaInfo: ["MEDIA_INFO:CHANGED", (value) => value],
  files: ["PLAYER:SET_MEDIA_FILES", (value) => value ?? { video: [] }],
  activeFile: ["PLAYER:SET_ACTIVE_MEDIA_FILE", (value) => ({ fileIndex: value ?? -1 })],
  state: ["APP:STATE_CHANGED", (value) => ({ state: value })]
};

/** The writers this test holds, by page and fact: a fact of a component under test is written by that component. */
const writers = new WeakMap();

function writerOf(page, name) {
  if (!writers.has(page)) writers.set(page, new Map());
  const own = writers.get(page);
  if (!own.has(name)) own.set(name, pageFacts(page).writer(name));
  return own.get(name);
}

const listOf = (files) => files && { all: files.all ?? files.video ?? [], video: files.video ?? [], audio: files.audio ?? [],
  subtitles: files.subtitles ?? [] };

/**
 * Sets facts of the page in one step, as their owners do.
 *
 * @param {{ files?: object | null, activeFile?: number | null, mediaInfo?: object | null, state?: string }} changes
 *   - `mediaInfo.files`, by file number, is the file list the information is about.
 */
export function setFacts(changes, page = document) {
  if (!pageFacts) {
    for (const [name, [type, detailOf]] of Object.entries(CARRIERS)) {
      if (name in changes) page.dispatchEvent(new CustomEvent(type, { detail: detailOf(changes[name]) }));
    }
    return;
  }
  const { mediaInfo, ...others } = changes;
  const { files: named, ...information } = mediaInfo ?? {};
  const next = { ...others };
  if (mediaInfo !== undefined) next.mediaInfo = mediaInfo && information;
  if (named) next.files = { all: Object.entries(named).map(([index, file]) => ({ index: Number(index), ...file })) };
  if ("files" in next) next.files = listOf(next.files);
  if ("activeFile" in next) next.chosenFile = next.activeFile;
  write(next, page);
}

function write(changes, page) {
  pageFacts(page).step(() => {
    for (const [name, value] of Object.entries(changes)) writerOf(page, name)({ [name]: value });
  });
}

/**
 * The page's facts for text cut out of a component: what it writes and what the test sets go through one writer. Null while
 * the page has no holder.
 */
export const factsOfCutText = pageFacts && ((page) => {
  const facts = pageFacts(page);
  return { get: (name) => facts.get(name), listen: (names, listener) => facts.listen(names, listener),
    step: (action) => facts.step(action), writer: () => (changes) => { write(changes, page); } };
});

/** Calls `listener` with the fact's value at each change of it. */
export function onFact(name, listener, page = document) {
  if (pageFacts) {
    pageFacts(page).listen([name], () => { listener(pageFacts(page).get(name)); });
    return;
  }
  const [type] = CARRIERS[name];
  page.addEventListener(type, ({ detail }) => {
    listener(name === "state" ? detail.state : name === "activeFile" ? detail.fileIndex : detail);
  });
}

/** Dispatches the page's events on `page`; the file list a `CONTENTS` names is set as its owner sets it. */
export const senderTo = (page) => (type, detail) => {
  if (pageFacts && type === "MEDIA_INFO:CONTENTS" && detail.files) setFacts({ files: { all: detail.files } }, page);
  page.dispatchEvent(new CustomEvent(type, { detail }));
};

/** The subtitle files of the torrent, for a `SubtitlePlayback` a test built. */
export function setSubtitleFiles(playback, subtitles) {
  if (pageFacts) setFacts({ files: { subtitles } });
  else playback.setTorrentSubtitleFiles(subtitles);
}
