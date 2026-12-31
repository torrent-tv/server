/** @file The page's facts for a test: set as their owner sets them, read and heard as a component of the page does. */

import { pageFacts } from "../../public/shared/page-facts.js";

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

/** The page's facts for text cut out of a component: what it writes and what the test sets go through one writer. */
export function factsOfCutText(page) {
  const facts = pageFacts(page);
  return { get: (name) => facts.get(name), listen: (names, listener) => facts.listen(names, listener),
    step: (action) => facts.step(action), writer: () => (changes) => { write(changes, page); } };
}

/** Calls `listener` with the fact's value at each change of it. */
export function onFact(name, listener, page = document) {
  pageFacts(page).listen([name], () => { listener(pageFacts(page).get(name)); });
}

/** Dispatches the page's events on `page`; the file list a `CONTENTS` names is set as its owner sets it. */
export const senderTo = (page) => (type, detail) => {
  const isContents = type === "MEDIA_INFO:CONTENTS";
  const { files, ...rest } = isContents ? detail : {};
  if (files) setFacts({ files: { all: files } }, page);
  page.dispatchEvent(new CustomEvent(type, { detail: isContents ? rest : detail }));
};
