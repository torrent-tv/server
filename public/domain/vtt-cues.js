/**
 * @file Reading the cues of a WebVTT document, a subtitle file's, to count them.
 *
 * Only what our own proxy emits is understood, which is the plain form of the
 * format: an optional identifier line, a timing line, then the text. Cue
 * settings after the timing are kept out — they position text on screen, we
 * never write them, and guessing at them would put captions in odd places.
 */

/** `HH:MM:SS.mmm` or `MM:SS.mmm`, as WebVTT allows both. */
const TIMING = /^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{1,3})/;

/**
 * Seconds from the parts of one WebVTT timestamp.
 *
 * @param {string | undefined} hours
 * @param {string} minutes
 * @param {string} seconds
 * @param {string} milliseconds
 * @returns {number}
 */
function toSeconds(hours, minutes, seconds, milliseconds) {
  return (Number(hours ?? 0) * 3600) +
    (Number(minutes) * 60) +
    Number(seconds) +
    (Number(milliseconds.padEnd(3, "0")) / 1000);
}

/**
 * @typedef {object} ParsedCue
 * @property {number} startSeconds
 * @property {number} endSeconds
 * @property {string} text
 * @property {string} [id] - The cue identifier (W3C WebVTT §4.1).
 */

/**
 * Every cue in a WebVTT document, in the order it was written.
 *
 * @param {string} vtt
 * @returns {ParsedCue[]}
 */
export function parseVttCues(vtt) {
  if (typeof vtt !== "string" || !vtt.startsWith("WEBVTT")) {
    return [];
  }
  /** @type {ParsedCue[]} */
  const cues = [];
  // Blocks are separated by a blank line; \r\n and \n both appear in the wild.
  for (const block of vtt.replace(/\r\n/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n").filter((line) => line.trim() !== "");
    if (lines.length === 0) {
      continue;
    }
    // The timing line is the first that looks like one: an identifier may sit
    // above it, and the header block has none at all.
    const timingAt = lines.findIndex((line) => TIMING.test(line));
    if (timingAt === -1) {
      continue;
    }
    const match = TIMING.exec(lines[timingAt]);
    const text = lines.slice(timingAt + 1).join("\n").trim();
    if (text === "") {
      continue;
    }
    const startSeconds = toSeconds(match[1], match[2], match[3], match[4]);
    const endSeconds = toSeconds(match[5], match[6], match[7], match[8]);
    // A cue that ends before it starts cannot be shown, and the browser throws
    // on it rather than ignoring it.
    if (!(endSeconds > startSeconds)) {
      continue;
    }
    const id = timingAt > 0 ? lines[timingAt - 1].trim() : "";
    cues.push(id ? { startSeconds, endSeconds, text, id } : { startSeconds, endSeconds, text });
  }
  return cues;
}
