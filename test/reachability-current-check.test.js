/**
 * @file The result of an address check is stored only while the connection it
 * was started for is the proxy's current one and the address is the last one
 * it reported (torrent-tv/meta#574, criterion 2.6; `proxy-reachability`). The
 * cases use the real tunnel server, prober and store, wired as in `server.js`,
 * with fake proxy sockets and a fake `fetch` whose answers the test holds
 * back: no case connects to anything.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createReachabilityProber } from "../services/reachability-prober.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const BOUND = { timeout: 5_000 };
/** The period of the prober's round (`services/reachability-prober.js`). */
const ROUND_MS = 5 * 60_000;
/** Two public addresses, only ever given to the fake `fetch`. */
const FIRST = { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" };
const SECOND = { externalIp: "9.9.9.9", externalPort: 9091, protocol: "TCP" };

/** One turn of the event loop: every promise already resolved has run its callbacks. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

function setup(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(console, "log", () => {});
  /** The checks under way, in the order they were started. */
  const checks = [];
  t.mock.method(globalThis, "fetch", (url) => new Promise((resolve, reject) => { checks.push({ url: String(url), resolve, reject }); }));
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  const prober = createReachabilityProber({ clientsStore, tunnelServer });
  tunnelServer.setEndpointHandler((proxyId, endpoint) => { void prober.probe(proxyId, endpoint); });
  prober.start();
  t.after(() => prober.stop());
  return {
    connect() {
      const socket = new EventEmitter();
      socket.readyState = 1;
      socket.send = () => {};
      socket.close = () => { socket.readyState = 2; };
      socket.report = (endpoint) => { socket.emit("message", Buffer.from(JSON.stringify({ type: "proxy-endpoint", endpoint }))); };
      socket.end = () => {
        socket.readyState = 3;
        socket.emit("close", 1006, Buffer.from(""));
      };
      clientsStore.upsertClient({ id: "proxy-1", baseUrl: "" });
      tunnelServer.registerConnection("proxy-1", socket);
      return socket;
    },
    round() { t.mock.timers.tick(ROUND_MS); },
    /** End the check started as number `index`: with that status, or with no answer when it is null. */
    async end(index, endpoint, status) {
      assert.equal(checks[index]?.url, `http://${endpoint.externalIp}:${endpoint.externalPort}/healthz`);
      if (status === null) checks[index].reject(new Error("no answer"));
      else checks[index].resolve({ status });
      await turn();
    },
    stored() {
      const { endpoint, reachable } = clientsStore.listClients()[0];
      return { endpoint, reachable };
    }
  };
}

const NOTHING = { endpoint: null, reachable: null };

/** A proxy whose first address was checked and found reachable. */
async function withStoredAddress(t) {
  const s = setup(t);
  const socket = s.connect();
  socket.report(FIRST);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
  return { ...s, socket };
}

for (const status of [200, null]) {
  test(`a check that ends ${status ? "with an answer" : "without one"} after the proxy connected again is not stored`, { ...BOUND }, async (t) => {
    const s = setup(t);
    s.connect().report(FIRST);
    s.connect();
    await s.end(0, FIRST, status);
    assert.deepEqual(s.stored(), NOTHING);
  });
}

test("a check of an earlier connection leaves the result of the newer one, also for the same address", { ...BOUND }, async (t) => {
  const s = setup(t);
  s.connect().report(FIRST);
  s.connect().report(FIRST);
  await s.end(1, FIRST, 503);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("a check that ends after the proxy left is not stored", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  socket.report(FIRST);
  socket.end();
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
});

test("a check that ends after that of an address reported later leaves the later result", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  socket.report(FIRST);
  socket.report(SECOND);
  await s.end(1, SECOND, 200);
  await s.end(0, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("a check that ends while an address reported later is being checked is not stored", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  socket.report(FIRST);
  socket.report(SECOND);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
  await s.end(1, SECOND, 200);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

for (const change of [{ externalIp: SECOND.externalIp }, { externalPort: SECOND.externalPort }, { protocol: "UDP" }]) {
  test(`an address that differs only in its ${Object.keys(change)[0]} is another one`, { ...BOUND }, async (t) => {
    const s = setup(t);
    const socket = s.connect();
    const later = { ...FIRST, ...change };
    socket.report(FIRST);
    socket.report(later);
    // An address with UDP is stored without a request.
    if (later.protocol === "TCP") await s.end(1, later, 200);
    const result = { endpoint: later, reachable: later.protocol === "TCP" ? true : null };
    assert.deepEqual(s.stored(), result);
    await s.end(0, FIRST, 503);
    assert.deepEqual(s.stored(), result);
  });
}

test("a check goes on being current after an address that was refused", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  socket.report(FIRST);
  socket.report({ ...SECOND, externalPort: 0 });
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
});

test("a check of the round that ends after the proxy connected again is not stored", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.round();
  s.connect();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
});

test("a check of the round that ends after another address was reported is not stored", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.round();
  s.socket.report(SECOND);
  await s.end(2, SECOND, 200);
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("a round that starts while another address is being checked does not store the earlier address", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.socket.report(SECOND);
  s.round();
  await s.end(2, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
  await s.end(1, SECOND, 200);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("the round stores its result for an address stored before the proxy connected again", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.connect();
  s.socket.end();
  s.round();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});
