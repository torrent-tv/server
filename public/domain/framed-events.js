/**
 * @file The frames of one data channel that carry an event too long for one message (torrent-tv/meta#574, stage 4): one
 * event at a time is joined, bounded in bytes, and its text is given on after the last frame.
 *
 * An unfinished event ends with its last frame, at the bound, or with its channel, when the object is let go of.
 */

import { MAX_FRAMED_EVENT_BYTES } from "@torrent-tv/contract/envelope.js";

/**
 * @param {{ onText: (text: string) => void, onDropped: (refusal: { reason: string, type: string, path: string }) => void }} options
 */
export function createFramedEvents({ onText, onDropped }) {
  /** The unfinished event as `{ id, chunks, bytes }`, or null. */
  let unfinished = null;
  /** The id of an event that was dropped and whose last frame has not come, or null. */
  let skippedId = null;

  const drop = (reason) => { onDropped({ reason, type: "", path: "" }); };

  function skip(id, isLast, reason) {
    if (!isLast) skippedId = id;
    drop(reason);
  }

  return {
    /**
     * @param {string} id - The event's.
     * @param {Uint8Array} bytes - The frame's part of its text.
     * @param {boolean} isLast
     */
    take(id, bytes, isLast) {
      if (id === skippedId) {
        if (isLast) skippedId = null;
        return;
      }
      if (unfinished && unfinished.id !== id) {
        skip(id, isLast, "frame");
        return;
      }
      // A frame without bytes brings nothing of the text. Only a last one has a use, to end its event.
      if (bytes.length === 0 && !isLast) {
        unfinished = null;
        skip(id, isLast, "frame");
        return;
      }
      const event = unfinished ?? { id, chunks: [], bytes: 0 };
      event.bytes += bytes.length;
      // Judged before the chunk is kept, so no more than the bound is ever held.
      if (event.bytes > MAX_FRAMED_EVENT_BYTES) {
        unfinished = null;
        skip(id, isLast, "size");
        return;
      }
      event.chunks.push(bytes);
      unfinished = isLast ? null : event;
      if (!isLast) return;
      const whole = new Uint8Array(event.bytes);
      let offset = 0;
      for (const chunk of event.chunks) {
        whole.set(chunk, offset);
        offset += chunk.length;
      }
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(whole);
      } catch {
        // silent-ok: the bytes are dropped with the line of a message that is no JSON.
        drop("json");
        return;
      }
      onText(text);
    }
  };
}
