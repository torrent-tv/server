/**
 * @file A WebSocket client that opens a connection and then answers nothing, not a close frame either (torrent-tv/meta#574,
 * stage 5). It is bytes over TCP on 127.0.0.1, so no library replies for it, and it does not end its side when the server ends
 * its own.
 */

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect } from "node:net";

/** The first byte of a close frame of a server: the last of its message, opcode 8. */
const CLOSE_FRAME = 0x88;
/** What a client sees of a connection that ends without a close frame. */
const NO_CLOSE_FRAME = { code: 1006, reason: "" };

/** The first frame of what a server sent, once it is there whole: its payload and where it ends. */
function frameOf(bytes) {
  if (bytes.length < 2) return null;
  const short = bytes[1] & 0x7f;
  // 126 and 127 say that the length follows in 2 or 8 bytes.
  const start = short === 126 ? 4 : short === 127 ? 10 : 2;
  if (bytes.length < start) return null;
  const length = short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
  const end = start + length;
  return bytes.length < end ? null : { payload: bytes.subarray(start, end), end };
}

/**
 * @param {number} port
 * @param {string} [path]
 * @returns {Promise<{ closed: Promise<{ code: number, reason: string }>, send: (bytes: number[]) => void, destroy: () => void }>}
 *   - `closed`: the close frame the server sent, or 1006 when the connection ended without one; what the server sends before
 *   it is read past. `send`: these bytes as they are, in a segment of their own.
 */
export async function silentClient(port, path = "/") {
  const tcp = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
  tcp.setNoDelay(true);
  const opened = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let buffer = Buffer.alloc(0);
  let isOpen = false;
  tcp.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!isOpen) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      isOpen = true;
      buffer = buffer.subarray(end + 4);
      opened.resolve();
    }
    for (let frame = frameOf(buffer); frame; frame = frameOf(buffer)) {
      if (buffer[0] === CLOSE_FRAME) closed.resolve({ code: frame.payload.readUInt16BE(0), reason: String(frame.payload.subarray(2)) });
      buffer = buffer.subarray(frame.end);
    }
  });
  tcp.on("error", () => {});
  tcp.on("end", () => { closed.resolve(NO_CLOSE_FRAME); });
  tcp.on("close", () => { closed.resolve(NO_CLOSE_FRAME); });
  await once(tcp, "connect");
  tcp.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await opened.promise;
  return { closed: closed.promise, send: (bytes) => { tcp.write(Buffer.from(bytes)); }, destroy: () => { tcp.destroy(); } };
}
