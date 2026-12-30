/**
 * @file The sockets that wait for their client's close frame have a bound (torrent-tv/meta#574, stage 5; `proxy-stores`):
 * `ws` keeps such a socket for up to 30 s. The clients of the first test are real and answer nothing, on 127.0.0.1. No torrent.
 *
 * The count is one for the process, so each test ends every socket it has closed.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import * as storeSocket from "../services/store-socket.js";
import { silentClient } from "./fixtures/silent-client.js";
import { tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const { MAX_CLOSING, closeSocket } = storeSocket;
const CLOSE = { code: 1008, reason: "bad store" };
const NO_CLOSE_FRAME = { code: 1006, reason: "" };

const exported = () => assert.equal(typeof MAX_CLOSING, "number", "store-socket.js exports MAX_CLOSING");

test("with MAX_CLOSING sockets waiting for a close frame the next is ended without one, and a place that is left is taken", { timeout: 20_000 }, async (t) => {
  exported();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const clients = [];
  t.after(async () => {
    const gone = [...server.clients].map((socket) => once(socket, "close"));
    for (const client of clients) client.destroy();
    for (const socket of server.clients) socket.terminate();
    await Promise.all(gone);
    server.close();
  });
  await once(server, "listening");
  /** A new connection, and the server's socket of it closed by the server. */
  const closedOne = async () => {
    const accepted = once(server, "connection");
    const client = await silentClient(server.address().port);
    clients.push(client);
    const [socket] = await accepted;
    closeSocket(socket, CLOSE.code, CLOSE.reason);
    return { client, socket };
  };

  const first = await closedOne();
  assert.deepEqual(await first.client.closed, CLOSE);
  // A socket that closes already takes no second place.
  closeSocket(first.socket, CLOSE.code, CLOSE.reason);
  for (let waiting = 2; waiting <= MAX_CLOSING; waiting += 1) {
    assert.deepEqual(await (await closedOne()).client.closed, CLOSE, `socket ${waiting} has its code and reason`);
  }
  assert.equal(first.socket.readyState, WebSocket.CLOSING);
  assert.deepEqual(await (await closedOne()).client.closed, NO_CLOSE_FRAME, "one more than the bound");

  const left = once(first.socket, "close");
  first.client.destroy();
  await left;
  assert.deepEqual(await (await closedOne()).client.closed, CLOSE, "the place of a socket that has closed is free");
});

test("a tunnel refused for its identity proof takes a place, and is ended without a close frame when none is left", { timeout: 5_000 }, async (t) => {
  exported();
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "debug", () => {});
  const tunnelServer = createProxyTunnelServer();
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.ends();
    await settled();
  });
  const registers = (verified) => {
    const socket = tunnelSocket();
    sockets.push(socket);
    tunnelServer.registerConnection("proxy-1", socket, { verified });
    return socket;
  };

  registers(true);
  for (let waiting = 1; waiting <= MAX_CLOSING; waiting += 1) {
    const refused = registers(false);
    assert.deepEqual([refused.closes, refused.terminations], [[{ code: 1008, reason: "identity proof failed" }], 0]);
  }
  const late = registers(false);
  assert.deepEqual([late.closes, late.terminations], [[], 1]);
});
