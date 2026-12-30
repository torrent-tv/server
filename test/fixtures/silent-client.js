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

/**
 * @param {number} port
 * @returns {Promise<{ closed: Promise<{ code: number, reason: string }>, send: (bytes: number[]) => void, destroy: () => void }>}
 *   - `closed`: the close frame the server sent, or 1006 when the connection ended without one. The server sends nothing else
 *   to this client before it. `send`: these bytes as they are.
 */
export async function silentClient(port) {
  const tcp = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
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
    if (buffer[0] === CLOSE_FRAME && buffer.length >= 2 + buffer[1]) {
      closed.resolve({ code: buffer.readUInt16BE(2), reason: String(buffer.subarray(4, 2 + buffer[1])) });
    }
  });
  tcp.on("error", () => {});
  tcp.on("end", () => { closed.resolve(NO_CLOSE_FRAME); });
  tcp.on("close", () => { closed.resolve(NO_CLOSE_FRAME); });
  await once(tcp, "connect");
  tcp.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await opened.promise;
  return { closed: closed.promise, send: (bytes) => { tcp.write(Buffer.from(bytes)); }, destroy: () => { tcp.destroy(); } };
}
