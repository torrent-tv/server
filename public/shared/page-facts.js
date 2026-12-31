/**
 * @file The facts that several parts of the page read, each held once: the file list, the file that plays, the file chosen, the
 * media information and the page's state. Each has one writer. Everyone else reads it here or listens, and keeps no copy.
 *
 * The values live in one plain TinyBase store, which decides what has changed. The readers are told from here and not by the
 * store: it drops a write made inside its listener without a word, and an error of one listener ends its telling.
 */

import { createStore } from "@torrent-tv/contract/replica.js";

/**
 * @typedef {object} PageFile
 * @property {number} index - Its number in the torrent.
 * @property {string} name
 * @property {string} path
 * @property {string} relativePath
 * @property {number} length - In bytes.
 * @property {string} [kind] - What the proxy says it is.
 * @property {boolean} isVideo
 */

/**
 * The facts, each with what is read while nobody holds it. Made anew for each read: the reader may change what it got.
 *
 * - `files`: `{ all, video, audio, subtitles }`, each a list of {@link PageFile}. `all` alone while only the torrent file is read.
 * - `activeFile`: the number of the file that plays. A failure ends it.
 * - `chosenFile`: the number of the file that is being opened, and of the one that plays once it does. It outlives a failure.
 * - `mediaInfo`: what is known of the release, `MediaInfoState` of `domain/media-info.js`.
 * - `state`: a state of `domain/app-state.js`.
 */
const NOTHING = new Map([
  ["files", () => ({ all: [], video: [], audio: [], subtitles: [] })],
  ["activeFile", () => -1],
  ["chosenFile", () => -1],
  ["mediaInfo", () => null],
  ["state", () => ""]
]);

function assertFacts(names) {
  const unknown = names.find((name) => !NOTHING.has(name));
  if (unknown !== undefined) throw new Error(`"${unknown}" is no fact of the page`);
}

function createPageFacts() {
  const store = createStore();
  const claimed = new Set();
  /** In the order in which they began. @type {Set<{ names: string[], listener: () => void }>} */
  const readers = new Set();
  /** The facts whose readers have still to be told. */
  const untold = new Set();
  let isTelling = false;
  store.addValueListener(null, (_store, name) => { untold.add(name); });

  function tell({ listener }) {
    try {
      listener();
    } catch (error) {
      console.error("[page-facts] a reader failed:", error);
    }
  }

  /** Tells the readers of what has changed, until nothing has: a reader may write, and then everyone is told of that after. */
  function tellReaders() {
    if (isTelling) return;
    isTelling = true;
    while (untold.size > 0) {
      const changed = new Set(untold);
      untold.clear();
      for (const reader of [...readers]) {
        // One that was told before it may have stopped it.
        if (readers.has(reader) && reader.names.some((name) => changed.has(name))) tell(reader);
      }
    }
    isTelling = false;
  }

  /**
   * What is written inside, by any writer, is told once, after it. A read inside has each change at once. An error of the action
   * reaches the caller; what was written before it stays, and is told.
   *
   * @template T
   * @param {() => T} action - Not asynchronous: what it writes after its first `await` is outside the step.
   * @returns {T}
   */
  function step(action) {
    store.startTransaction();
    try {
      return action();
    } finally {
      store.finishTransaction();
      // Inside another step the store has said nothing yet, so there is nothing to tell.
      tellReaders();
    }
  }

  return Object.freeze({
    /**
     * @param {string} name
     * @returns {any} The value, or what stands for none. Read from its text each time: a reader that needs it twice keeps it in a
     *   constant of its function.
     */
    get(name) {
      assertFacts([name]);
      return store.hasValue(name) ? store.getValue(name) : NOTHING.get(name)();
    },
    step,
    /**
     * Claims facts for the one that calls it. A fact another has claimed is refused, and then none of them is claimed.
     *
     * @param {...string} names
     * @returns {(changes: Record<string, unknown>) => void} Writes some of these facts at once; `null` ends one.
     */
    writer(...names) {
      assertFacts(names);
      const taken = names.find((name) => claimed.has(name));
      if (taken !== undefined) throw new Error(`the page's fact "${taken}" has a writer`);
      for (const name of names) claimed.add(name);
      return function writeFacts(changes) {
        const foreign = Object.keys(changes).find((name) => !names.includes(name));
        if (foreign !== undefined) throw new Error(`the page's fact "${foreign}" is not this writer's`);
        step(() => {
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) store.delValue(name);
            else store.setValue(name, value);
          }
        });
      };
    },
    /**
     * @param {string[]} names
     * @param {() => void} listener - Told at once when one of the facts is held, then once for each write or step that changed
     *   one of them. It reads with `get`.
     * @returns {() => void} Stops it.
     */
    listen(names, listener) {
      assertFacts(names);
      const reader = { names: [...names], listener };
      readers.add(reader);
      if (names.some((name) => store.hasValue(name))) tell(reader);
      return () => { readers.delete(reader); };
    }
  });
}

/** @type {WeakMap<object, ReturnType<typeof createPageFacts>>} */
const holders = new WeakMap();

/**
 * @param {EventTarget} [page]
 * @returns {ReturnType<typeof createPageFacts>} The one holder of this document's facts.
 */
export function pageFacts(page = document) {
  if (!holders.has(page)) holders.set(page, createPageFacts());
  return holders.get(page);
}
