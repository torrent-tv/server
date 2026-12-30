/**
 * @file `server.js` as a child process with proxies and connecting pages on 127.0.0.1, for the tests of the signalling
 * (torrent-tv/meta#574, stage 5). The proxies and the pages are their stores alone: no torrent, no peer connection.
 */

import { once } from "node:events";
import { WebSocket } from "ws";
import { ConnectingPage } from "./connecting-page.js";
import { startServerProcess } from "./server-process.js";
import { TunnelProxy } from "./tunnel-proxy.js";

/** Variables that would make the server reach or store anything outside the test. */
const OUTSIDE = ["SERVER_PEER", "SERVER_SLOT", "SERVER_CACHE_DIR", "SERVER_CACHE_MIB", "SERVER_CACHE_RESERVE_MIB",
  "STATIC_VOLUME_DIR", "STATIC_RELEASE", "TMDB_READ_TOKEN", "THEPORNDB_API_KEY", "STASHDB_API_KEY", "PROXY_TOKEN"];
/** The longest wait for something the server does; it only turns a hang into a failure. */
const LIMIT_MS = 5_000;
const POLL_MS = 5;

/** Waits until this holds; fails with `what` and, when given, more to say. */
export async function until(holds, what, more = () => "", limit = LIMIT_MS) {
  const deadline = Date.now() + limit;
  while (!await holds()) {
    if (Date.now() > deadline) throw new Error(`${what} never happened\n${more()}`);
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
  }
}

/**
 * Everything the server was sent on these `ws` clients has been read and answered: it answers a ping frame in turn. A client
 * that is closing, which it can be as soon as it opens, is waited for until its `close`.
 */
export async function readBy(...clients) {
  await Promise.all(clients.map(async (client) => {
    if (client.readyState === WebSocket.CLOSED) return;
    const answered = Promise.race([once(client, "pong"), once(client, "close")]);
    if (client.readyState === WebSocket.OPEN) client.ping();
    await answered;
  }));
}

/**
 * A `ws` client that is open; `ended` resolves with `[code, reason]` of its close. `stores` use it from before it opens, so that
 * they get the server's first message.
 */
export async function clientOf(t, url, { headers = {}, stores = null } = {}) {
  const client = new WebSocket(url, { headers });
  stores?.uses(client);
  t.after(() => { client.terminate(); });
  client.on("error", () => {});
  client.ended = new Promise((resolve) => { client.on("close", (code, reason) => { resolve([code, String(reason)]); }); });
  await once(client, "open");
  return client;
}

/** @param {{ env?: object, ready?: RegExp }} [options] - `ready`: what the server writes when it can be used. */
export async function startSignalling(t, { env: extra = {}, ready } = {}) {
  const env = { ...process.env };
  for (const name of OUTSIDE) delete env[name];
  const { port, child, output, exited } = await startServerProcess(t, {
    env: { ...env, ...extra }, ready, preload: [new URL("./attempt-timers.js", import.meta.url).href]
  });
  const wire = {
    port, child, output, exited,
    lines: (beginning) => output().split("\n").filter((line) => line.startsWith(beginning)),
    until: (holds, what) => until(holds, what, output),
    /** Another tunnel of a proxy, or its first. */
    tunnel(proxy) {
      return clientOf(t, `ws://127.0.0.1:${port}/ws/proxy-tunnel`, {
        headers: { "x-proxy-id": proxy.id, "x-proxy-follows-moves": "1" }, stores: proxy
      });
    },
    /** A proxy that is registered and whose stores are synchronized. */
    async proxy(id) {
      const proxy = new TunnelProxy({ id });
      proxy.client = await wire.tunnel(proxy);
      await wire.until(() => proxy.first !== null, `the store of the server for ${id}`);
      return proxy;
    },
    /** Another socket of a page, or its first. */
    socket(page) {
      return clientOf(t, `ws://127.0.0.1:${port}/ws/browser-signal`, { stores: page });
    },
    async page() {
      const page = new ConnectingPage();
      page.client = await wire.socket(page);
      return page;
    },
    /** The time of one attempt is over for all that wait for it. */
    async attemptTimePasses() {
      const before = wire.lines("[test] ").length;
      child.kill("SIGUSR2");
      await wire.until(() => wire.lines("[test] ").length > before, "the end of the time of an attempt");
    }
  };
  return wire;
}
