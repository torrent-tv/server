/**
 * @file The sockets of the page stores and of the tunnels that wait for their client's close frame have one bound
 * (torrent-tv/meta#574, stage 5; `proxy-stores`, `signalling-stores`). Fake sockets; no torrent.
 *
 * The count is one for the process: this file has it for itself, and ends every socket it has closed.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createPageStores } from "../services/page-stores.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import * as storeSocket from "../services/store-socket.js";
import { tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const A = "proxy-a-of-the-pool";

test("the closing sockets of pages and tunnels have one bound together", { timeout: 5_000 }, async (t) => {
  const { MAX_CLOSING, MAX_PAGE_SOCKETS } = storeSocket;
  assert.equal(typeof MAX_CLOSING, "number", "store-socket.js exports MAX_CLOSING");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "debug", () => {});
  const tunnelServer = createProxyTunnelServer();
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now: Date.now, isConnected: () => true,
    onOffersChanged() {}, onSocketsChanged() {} });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.ends();
    await settled();
  });
  const opens = (open) => {
    const socket = tunnelSocket();
    sockets.push(socket);
    open(socket);
    return socket;
  };
  const page = () => opens((socket) => { handleWsBrowserSignal(socket, {}, { pageStores }); });
  const tunnel = () => opens((socket) => { tunnelServer.registerConnection(A, socket); });
  const endsAtOnce = (socket) => { assert.deepEqual([socket.closes, socket.terminations], [[], 1]); };
  const closedWith = (socket, code, reason) => { assert.deepEqual([socket.closes, socket.terminations], [[{ code, reason }], 0]); };

  // As many pages as the server takes at once, then replaced tunnels of one proxy up to the bound.
  const pages = Array.from({ length: MAX_PAGE_SOCKETS }, page);
  pageStores.closeAll(1012, "server restart");
  for (const socket of pages) closedWith(socket, 1012, "server restart");
  let current = tunnel();
  for (let waiting = pages.length; waiting < MAX_CLOSING; waiting += 1) {
    const replaced = current;
    current = tunnel();
    closedWith(replaced, 1000, "replaced");
  }

  const late = page();
  pageStores.closeAll(1012, "server restart");
  endsAtOnce(late);
  tunnel();
  endsAtOnce(current);

  pages[0].ends(1012);
  await settled();
  const next = page();
  pageStores.closeAll(1012, "server restart");
  closedWith(next, 1012, "server restart");
});
