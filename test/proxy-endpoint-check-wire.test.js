/**
 * @file `server.js` checks the address a proxy reports over a real tunnel
 * (torrent-tv/meta#574, criterion 2.5). The server is a child process and the
 * proxy a `ws` client, both on 127.0.0.1. The only addresses reported are
 * 127.0.0.1, where this test listens, and none. The child's client store is
 * wrapped to print each recorded result, and to fail for one proxy id.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import { eventFrom, isEvent, proxySource } from "./fixtures/contract-events.js";
import { startServerProcess } from "./fixtures/server-process.js";
import { TunnelProxy } from "./fixtures/tunnel-proxy.js";

const storeUrl = new URL("../store/proxy-clients-store.js", import.meta.url).href;
const WIRE_BOUND = { timeout: 60_000 };
/** The longest wait for a line of the server; it only turns a hang into a failure. */
const LINE_BOUND_MS = 10_000;
const FAILING_ID = "proxy-not-stored";
/** Variables that would make the server reach, store or require anything outside this test. */
const OUTSIDE = [
  "SERVER_PEER", "SERVER_SLOT", "SERVER_CACHE_DIR", "SERVER_CACHE_MIB", "SERVER_CACHE_RESERVE_MIB", "STATIC_VOLUME_DIR",
  "STATIC_RELEASE", "TMDB_READ_TOKEN", "THEPORNDB_API_KEY", "STASHDB_API_KEY", "PROXY_TOKEN"
];

/** The store `server.js` gets: the real one, printing `stored <id> <reachable>` for each result. */
const wrappedStore = `
  import { createProxyClientsStore as create } from ${JSON.stringify(storeUrl)};
  export function createProxyClientsStore() {
    const store = create();
    const { setReachability } = store;
    store.setReachability = (id, result) => {
      if (id === ${JSON.stringify(FAILING_ID)}) throw new Error("the result was not stored");
      console.log("stored " + id + " " + result.reachable);
      return setReachability(id, result);
    };
    return store;
  }`;
const asUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const preload = asUrl(`
  import { registerHooks } from "node:module";
  registerHooks({
    resolve(specifier, context, next) {
      return context.parentURL?.endsWith("/server.js") && specifier.endsWith("/proxy-clients-store.js")
        ? { url: ${JSON.stringify(asUrl(wrappedStore))}, format: "module", shortCircuit: true }
        : next(specifier, context);
    }
  });`);

/** Start `server.js` and wait until it serves. */
async function startServer(t) {
  const env = { ...process.env };
  for (const name of OUTSIDE) delete env[name];
  const { port, child, exited, output } = await startServerProcess(t, { env, preload: [preload] });
  /** Resolves when the output holds the text, or when the server has ended; fails when it does not come. */
  const printed = (text) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`the server never wrote ${JSON.stringify(text)}\n${output()}`)); }, LINE_BOUND_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const look = () => { if (output().includes(text)) done(); };
    child.stdout.on("data", look);
    child.stderr?.on("data", look);
    exited.then(done);
    look();
  });
  const healthz = async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/healthz`)).status;
    } catch {
      return "no answer";
    }
  };
  assert.equal(await healthz(), 200, output());
  return {
    output,
    printed,
    healthz,
    async connect(id) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/proxy-tunnel`, { headers: { "x-proxy-id": id } });
      t.after(() => socket.terminate());
      socket.on("error", () => {});
      const proxy = new TunnelProxy({ id });
      proxy.uses(socket);
      await once(socket, "open");
      await printed(`[tunnel] Proxy connected: ${JSON.stringify(id)}`);
      return Object.assign(socket, { proxyId: id, proxy });
    },
    /** Send a link.ping: its reply says the server has read everything before it. */
    async read(socket) {
      if (socket.readyState !== WebSocket.OPEN) return;
      const replied = new Promise((resolve) => {
        socket.on("message", function read(data) {
          if (!isEvent(JSON.parse(String(data)), "link.probe")) return;
          socket.off("message", read);
          resolve();
        });
      });
      const closed = new Promise((resolve) => { socket.once("close", resolve); });
      socket.send(JSON.stringify(eventFrom(proxySource(socket.proxyId), "link.ping", {})));
      await Promise.race([replied, closed]);
    }
  };
}

/** A listener on 127.0.0.1 that answers 200 and counts its connections. */
async function startListener(t) {
  let connections = 0;
  const listener = createServer((_req, res) => { res.end("ok"); });
  listener.on("connection", () => { connections += 1; });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => {
    listener.closeAllConnections();
    listener.close();
  });
  return { port: listener.address().port, connections: () => connections };
}

for (const [name, change] of [
  ["a number as externalIp", { externalIp: 7 }],
  ["an object as externalIp", { externalIp: {} }],
  ["a number as protocol", { protocol: 7 }],
  ["an object as protocol", { protocol: {} }]
]) {
  test(`the server answers /healthz and closes the tunnel after an address with ${name}`, { ...WIRE_BOUND }, async (t) => {
    const listener = await startListener(t);
    const server = await startServer(t);
    const socket = await server.connect("proxy-1");
    const closed = once(socket, "close");
    const address = { externalIp: "127.0.0.1", externalPort: listener.port, protocol: "TCP" };
    socket.proxy.forges("endpoint", address, { ...address, ...change });
    await server.printed("[sync] refused type=proxy.sync");
    const [code, reason] = await closed;
    assert.deepEqual([code, String(reason)], [1008, "bad store"], server.output());
    assert.equal(await server.healthz(), 200, server.output());
    // Another process of the proxy is taken.
    const again = await server.connect("proxy-1");
    again.proxy.write({ endpoint: { externalIp: null, externalPort: 9090, protocol: "TCP" } });
    await server.printed("stored proxy-1 null");
    assert.equal(again.readyState, WebSocket.OPEN, server.output());
    assert.deepEqual(server.output().match(/^stored .*$/gm), ["stored proxy-1 null"], "only the valid address has a result");
    assert.equal(listener.connections(), 0);
  });
}

test("the server keeps the tunnel after a text that is no address", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  socket.proxy.write({ endpoint: { externalIp: "localhost", externalPort: 9090, protocol: "TCP" } });
  await server.printed("endpoint refused");
  await server.read(socket);
  assert.equal(socket.readyState, WebSocket.OPEN, server.output());
  assert.ok(server.output().includes('[reachability] "proxy-1": endpoint refused (externalIp)'), server.output());
  assert.equal(server.output().match(/^stored .*$/gm), null);
});

test("the server does not connect to a loopback address a proxy reports", { ...WIRE_BOUND }, async (t) => {
  const listener = await startListener(t);
  const server = await startServer(t);
  const socket = await server.connect("proxy-1");
  socket.proxy.write({ endpoint: { externalIp: "127.0.0.1", externalPort: listener.port, protocol: "TCP" } });
  await server.printed("stored proxy-1");
  assert.equal(listener.connections(), 0);
  assert.ok(server.output().includes("stored proxy-1 false"), server.output());
});

test("the server logs a check that fails, answers /healthz and checks another proxy", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t);
  const endpoint = { externalIp: null, externalPort: 9090, protocol: "TCP" };
  const failing = await server.connect(FAILING_ID);
  const other = await server.connect("proxy-1");
  failing.proxy.write({ endpoint });
  await server.printed("the result was not stored");
  assert.equal(await server.healthz(), 200, server.output());
  other.proxy.write({ endpoint });
  await server.printed("stored proxy-1 null");
  assert.ok(server.output().includes("stored proxy-1 null"), server.output());
  assert.match(server.output(), /^\[reachability\] .*the result was not stored/m);
});
