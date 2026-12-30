/**
 * @file A tunnel whose socket `ws` itself is closing is terminated when the server ends it (torrent-tv/meta#574, stage 5;
 * `proxy-stores`): `ws` would keep it for up to 30 s. Fake sockets, and real ones on 127.0.0.1. No torrent.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { CAUSES, libraryClosingServer } from "./fixtures/library-closing.js";
import { TunnelProxy, stateOf, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

function setup(t) {
  for (const level of ["debug", "log", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  const tunnelServer = createProxyTunnelServer();
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.ends();
    await settled();
  });
  /** A registered tunnel of `proxy-1` over a fake socket, with the proxy's stores on it. */
  const connect = async (proxy) => {
    const socket = tunnelSocket();
    sockets.push(socket);
    tunnelServer.registerConnection("proxy-1", socket);
    proxy.joins(socket);
    await settled();
    return socket;
  };
  return { tunnelServer, connect };
}

for (const [what, code, reason, end] of [
  ["replaced", 1000, "replaced", ({ connect, proxy }) => connect(proxy)],
  ["closed with all the others", 1012, "server restart", ({ tunnelServer }) => { tunnelServer.closeAll(1012, "server restart"); }],
  ["closed for a bad fact", 1008, "bad store", ({ proxy }) => { proxy.forges("state", stateOf({ cpuLoad: 0.5 }), 7); }]
]) {
  test(`a tunnel that ws is closing and that is ${what} is terminated, one that the server closed is left to finish`,
    { timeout: 5_000 }, async (t) => {
      const { tunnelServer, connect } = setup(t);
      const endsOne = async (closedBy) => {
        const proxy = new TunnelProxy();
        proxy.write({ state: stateOf() });
        const socket = await connect(proxy);
        closedBy(socket);
        await end({ tunnelServer, connect, proxy, socket });
        await settled();
        return socket;
      };

      // Closed by the server: by `closeSocket`, through the close of all tunnels.
      const ours = await endsOne(() => { tunnelServer.closeAll(1008, "closed before"); });
      assert.deepEqual([ours.closes, ours.terminations], [[{ code: 1008, reason: "closed before" }], 0]);
      ours.ends();
      await settled();

      // Closed by `ws`: the socket is closing and the server has called nothing.
      const library = await endsOne((socket) => { socket.readyState = 2; });
      assert.deepEqual([library.closes, library.terminations], [[], 1], `not closed with ${code} ${reason}`);
    });
}

for (const [cause, bytes] of CAUSES) {
  test(`a replaced tunnel that ws closes for ${cause} is gone from the server at once`, { timeout: 30_000 }, async (t) => {
    const { tunnelServer } = setup(t);
    const { server, closing } = await libraryClosingServer(t);
    const socket = await closing(bytes, (accepted) => { tunnelServer.registerConnection("proxy-1", accepted); });
    assert.ok(server.clients.has(socket), "ws keeps the socket");
    tunnelServer.registerConnection("proxy-1", tunnelSocket());
    // Far below the 30 s that `ws` waits.
    if (server.clients.has(socket)) await once(socket, "close", { signal: AbortSignal.timeout(5_000) });
    assert.equal(server.clients.has(socket), false);
    assert.equal(tunnelServer.isConnected("proxy-1"), true);
  });
}
