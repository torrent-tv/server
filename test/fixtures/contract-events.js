/**
 * @file Messages of the contract as the other side sends them, written from the
 * table of types and not with the contract's own `write`, so that a test does
 * not check the package against itself (torrent-tv/meta#574).
 */

import { randomUUID } from "node:crypto";

const PREFIX = "courses.webauth.";

/** The `source` of the proxy with this id. */
export const proxySource = (id) => `/proxies/${encodeURIComponent(id)}`;

/**
 * One event. `about` adds or replaces attributes: `causationid`, or a wrong one.
 *
 * @param {string} source
 * @param {string} type - Without the prefix.
 * @param {unknown} data
 * @param {Record<string, unknown>} [about]
 */
export function eventFrom(source, type, data, about = {}) {
  return { specversion: "1.0", id: randomUUID(), source, type: PREFIX + type, data, ...about };
}

/** Whether a sent message is an event of this type. */
export const isEvent = (message, type) => message?.type === PREFIX + type;

/** The events of this type among sent messages. */
export const eventsOf = (messages, type) => messages.filter((message) => isEvent(message, type));

/**
 * A frame: `[flags][idLength][id][payload]`; bit 0 of `flags` is the last frame, bit 1 a frame of an event and not of a body.
 *
 * @param {number} flags
 * @param {string} id
 * @param {string | Uint8Array} payload
 * @returns {ArrayBuffer}
 */
export function bodyFrame(flags, id, payload = "") {
  const idBytes = new TextEncoder().encode(id);
  const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const frame = new Uint8Array(2 + idBytes.length + bytes.length);
  frame[0] = flags;
  frame[1] = idBytes.length;
  frame.set(idBytes, 2);
  frame.set(bytes, 2 + idBytes.length);
  return frame.buffer;
}

/**
 * The frames of an event too long for one message, as a proxy cuts it.
 *
 * @param {object | string} event - Or the text it is sent as.
 * @param {{ id?: string, frameBytes?: number }} [options]
 * @returns {ArrayBuffer[]}
 */
export function eventFrames(event, { id = event.id ?? randomUUID(), frameBytes = 65_536 } = {}) {
  const bytes = new TextEncoder().encode(typeof event === "string" ? event : JSON.stringify(event));
  const frames = [];
  for (let from = 0; from < bytes.length; from += frameBytes) {
    frames.push(bodyFrame(from + frameBytes >= bytes.length ? 3 : 2, id, bytes.subarray(from, from + frameBytes)));
  }
  return frames;
}

/** The parts of a sent body frame. */
export function readFrame(buffer) {
  const bytes = new Uint8Array(buffer);
  const end = 2 + bytes[1];
  return { flags: bytes[0], id: new TextDecoder().decode(bytes.subarray(2, end)), payload: bytes.slice(end) };
}
