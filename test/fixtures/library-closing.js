/**
 * @file A socket of a real `ws` server that `ws` itself is closing, for the tests of the server (torrent-tv/meta#574,
 * stage 5): its client is bytes over TCP on 127.0.0.1 and leaves its side open. No torrent.
 */

import { once } from "node:events";
import { MAX_MESSAGE_BYTES } from "@torrent-tv/contract/envelope.js";
import { WebSocket, WebSocketServer } from "ws";
import { silentClient } from "./silent-client.js";

/** How long `ws` may take to see what the client sent; it only turns a hang into a failure. */
const LIMIT_MS = 5_000;
/** The mask of a client's frame that leaves its bytes as they are. */
const NO_MASK = [0, 0, 0, 0];

/** What a client sends that makes `ws` close the socket, by name. */
export const CAUSES = [
  ["a close frame of the client", [0x88, 0x82, ...NO_MASK, 0x03, 0xe8]],
  ["a protocol error", [0x81, 0x01, 0x61]],
  // The head of a text frame of 1 MiB: its length alone is refused.
  ["a message over the limit", [0x81, 0xff, 0, 0, 0, 0, 0, 0x10, 0, 0, ...NO_MASK]]
];

export async function libraryClosingServer(t) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: MAX_MESSAGE_BYTES });
  const clients = [];
  t.after(async () => {
    const gone = [...server.clients].map((socket) => once(socket, "close"));
    for (const client of clients) client.destroy();
    for (const socket of server.clients) socket.terminate();
    await Promise.all(gone);
    server.close();
  });
  await once(server, "listening");
  return {
    server,
    /**
     * A new connection, whose socket `takes` gets with its client, and which `ws` closes after `bytes` of the client.
     *
     * @returns {Promise<import("ws").WebSocket>}
     */
    async closing(bytes, takes) {
      const accepted = once(server, "connection");
      const client = await silentClient(server.address().port);
      clients.push(client);
      const [socket] = await accepted;
      socket.on("error", () => {});
      takes(socket, client);
      client.send(bytes);
      const deadline = Date.now() + LIMIT_MS;
      while (socket.readyState === WebSocket.OPEN) {
        if (Date.now() > deadline) throw new Error("ws does not close the socket");
        await new Promise((resolve) => { setTimeout(resolve, 5); });
      }
      return socket;
    }
  };
}
