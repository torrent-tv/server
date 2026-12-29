/**
 * @file A text of hls.min.js run as its own worker, with the wrapping of hls.js's `inject-worker.ts`, in a context of its
 * own. No browser and no thread.
 */

import { createHash } from "node:crypto";
import vm from "node:vm";
import { watched } from "./counted-reads.js";

const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
/** Far more comparisons than a fragment of these tests needs: a loop past it is ended as one that would not end. */
const MOST_COMPARISONS = 1_000_000;

/** What the player hands its worker of its settings (`config.ts`), as far as the worker reads them. */
const SETTINGS = JSON.stringify({ debug: false, enableEmsgKLVMetadata: false, maxAudioFramesDrift: 1, maxBufferHole: 0.5,
  forceKeyFrameOnDiscontinuity: true, handleMpegTsVideoIntegrityErrors: "process", stretchShortVideoTrack: false });

/** A message as text, media by its length and SHA-256; the clock's readings are left out. */
function described(messages) {
  return JSON.stringify(messages, (key, value) => {
    if (key === "transmuxing" || key === "buffering") return undefined;
    if (value?.byteLength === undefined) return value;
    const bytes = new Uint8Array(value.buffer ?? value, value.byteOffset ?? 0, value.byteLength);
    return `${value.byteLength} bytes ${createHash("sha256").update(bytes).digest("hex")}`;
  });
}

/**
 * @typedef {object} Reading
 * @property {string} messages - All the worker posts.
 * @property {number} captionBytes - What the reader of caption units was given: each unit's reading starts with a search
 *   of the unit for its first byte 3 after three others, `indexOf(3, 3)`.
 * @property {number} copied - The bytes copied from one array into another (`set`).
 * @property {number} comparisons - The distances taken (`Math.abs`): one for each step that brings a time near the film's
 *   position, and a few for each sample.
 * @property {number} moved - The entries of lists behind a place where one was taken out (`splice`).
 * @property {number} reads - The bytes of the fragment read, when `countReads` asks for it.
 */

/**
 * @param {string} text - The whole file.
 * @returns {(init: Uint8Array | null, fragment: Uint8Array, options?: { position?: number, countReads?: boolean, continues?: boolean }) => Reading}
 *   Reads one fragment to its end after its init segment, null for MPEG-TS. `position` is where the fragment stands in the
 *   film, in seconds; one that `continues` is read with the tracks of the one before it. Throws when the reading would not end.
 */
export function hlsWorker(text) {
  const factory = text.slice(text.indexOf("function e(t)"), text.lastIndexOf("}(!1)") + 1);
  const listeners = [];
  const messages = [];
  let reads = 0;
  let input = null;
  const Bytes = new Proxy(Uint8Array, { construct(Target, args) {
    const bytes = new Target(...args);
    return args[0] === input ? watched(bytes, count => { reads += count; }) : bytes;
  } });
  const scope = { addEventListener: (_type, listener) => listeners.push(listener), postMessage: message => messages.push(message),
    performance, console: quiet, TextDecoder, URL, Blob, setTimeout, clearTimeout, ArrayBuffer, Uint8Array: Bytes, DataView };
  scope.self = scope;
  vm.createContext(scope);
  const math = vm.runInContext("Math", scope);
  const distance = math.abs;
  let comparisons = 0;
  math.abs = value => {
    comparisons += 1;
    if (comparisons > MOST_COMPARISONS) throw new Error("the reading does not end");
    return distance(value);
  };
  const list = vm.runInContext("Array.prototype", scope);
  const { splice } = list;
  let moved = 0;
  list.splice = function (...args) {
    moved += this.length - args[0];
    return splice.apply(this, args);
  };
  vm.runInContext(`var exports = {}; var module = { exports: exports }; function define(f) { f(); } define.amd = true; (${factory})(true);`,
    scope);
  const send = data => listeners.forEach(listener => listener({ data: { instanceNo: 1, id: "main", ...data } }));
  send({ cmd: "init", config: SETTINGS, typeSupported: { mpeg: false, mp3: false, ac3: false } });
  return (init, fragment, { position = 0, countReads = false, continues = false } = {}) => {
    messages.length = 0;
    reads = 0;
    comparisons = 0;
    moved = 0;
    let captionBytes = 0;
    let copied = 0;
    const { indexOf, set } = Uint8Array.prototype;
    Uint8Array.prototype.indexOf = function (...args) {
      if (args[0] === 3 && args[1] === 3) captionBytes += this.length;
      return indexOf.apply(this, args);
    };
    Uint8Array.prototype.set = function (...args) {
      copied += args[0].length;
      return set.apply(this, args);
    };
    try {
      send({ cmd: "configure", config: { audioCodec: "", videoCodec: "", initSegmentData: init === null ? undefined : new Uint8Array(init),
        duration: 100, defaultInitPts: null } });
      const chunkMeta = { level: 0, sn: 1, part: -1, id: 1, size: fragment.length, partial: false,
        transmuxing: { start: 0, executeStart: 0, executeEnd: 0, end: 0 }, buffering: { audio: {}, video: {}, audiovideo: {} } };
      const data = new Uint8Array(fragment).buffer;
      input = countReads ? data : null;
      send({ cmd: "demux", data, decryptdata: null, chunkMeta,
        state: { discontinuity: false, contiguous: continues, accurateTimeOffset: true, trackSwitch: false, timeOffset: position,
          initSegmentChange: !continues } });
      send({ cmd: "flush", chunkMeta });
    } finally {
      Object.assign(Uint8Array.prototype, { indexOf, set });
    }
    // hls.js may have caught the error that ended the loop.
    if (comparisons > MOST_COMPARISONS) throw new Error("the reading does not end");
    return { messages: described(messages), captionBytes, copied, comparisons, moved, reads };
  };
}
