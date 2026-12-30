/**
 * @file A page socket that `ws` itself is closing is terminated when the server ends its page (torrent-tv/meta#574, stage 5;
 * `signalling-stores`): the page's place is free then, and `ws` would keep the socket for up to 30 s. Fake sockets, and real
 * ones on 127.0.0.1. No peer connection and no torrent.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { CONNECT_TIMEOUT_MS } from "../public/domain/connect-deadline.js";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createPageStores } from "../services/page-stores.js";
import { ConnectingPage } from "./fixtures/connecting-page.js";
import { CAUSES, libraryClosingServer } from "./fixtures/library-closing.js";
import { tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { later, settled } from "./fixtures/turns.js";

const A = "proxy-a-of-the-pool";

function setup(t) {
  for (const level of ["debug", "log", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now: Date.now, isConnected: () => true,
    onOffersChanged() {}, onSocketsChanged() {} });
  return { pageStores };
}

for (const [what, end] of [
  ["whose attempt is over", ({ t }) => { t.mock.timers.tick(CONNECT_TIMEOUT_MS); }],
  ["whose proxy is full", ({ pageStores, id }) => { pageStores.full(A, id, 32); }],
  ["ended with the server", ({ pageStores }) => { pageStores.closeAll(1012, "server restart"); }]
]) {
  test(`a page that ws is closing, ${what}, is terminated, one that the server closed is left to finish`,
    { timeout: 5_000 }, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { pageStores } = setup(t);
      const sockets = [];
      t.after(async () => {
        for (const socket of sockets) socket.ends();
        await settled();
      });
      /** A page with an offer over a fake socket. */
      const opened = async () => {
        const page = new ConnectingPage();
        const socket = tunnelSocket();
        sockets.push(socket);
        handleWsBrowserSignal(socket, {}, { pageStores });
        const connection = page.opened((text) => { socket.receiveText(text); }, () => {});
        const take = (message) => { later(() => { page.receive(connection, message); }); };
        for (const message of socket.sent) take(message);
        socket.on("sent", take);
        const id = page.offersTo(A);
        await settled();
        return { socket, id };
      };

      // The server's own close of a page ends the page too, so a socket it closed is one whose page it ends no more.
      const ours = await opened();
      end({ t, pageStores, id: ours.id });
      await settled();
      assert.equal(ours.socket.closes.length, 1);
      pageStores.closeAll(1012, "server restart");
      assert.deepEqual([ours.socket.closes.length, ours.socket.terminations], [1, 0]);

      const library = await opened();
      library.socket.readyState = 2;
      end({ t, pageStores, id: library.id });
      await settled();
      assert.deepEqual([library.socket.closes, library.socket.terminations], [[], 1]);
      assert.deepEqual(pageStores.count(), { sockets: 0, offers: 0 });
    });
}

for (const [cause, bytes] of CAUSES) {
  test(`the socket of a page that ws closes for ${cause} is gone from the server when the page is ended`,
    { timeout: 30_000 }, async (t) => {
      const { pageStores } = setup(t);
      const { server, closing } = await libraryClosingServer(t);
      const socket = await closing(bytes, (accepted) => { handleWsBrowserSignal(accepted, {}, { pageStores }); });
      assert.ok(server.clients.has(socket), "ws keeps the socket");
      pageStores.closeAll(1012, "server restart");
      // Far below the 30 s that `ws` waits.
      if (server.clients.has(socket)) await once(socket, "close", { signal: AbortSignal.timeout(5_000) });
      assert.equal(server.clients.has(socket), false);
      assert.deepEqual(pageStores.count(), { sockets: 0, offers: 0 });
    });
}
