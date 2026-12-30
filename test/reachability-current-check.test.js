/**
 * @file The result of an address check is stored only while the proxy is
 * connected with the store the check was started for, and the address is the
 * last one accepted from it or there is none (torrent-tv/meta#574, criteria
 * 2.6 and 5.2; `proxy-reachability`). The
 * cases use the real tunnel server, prober and store, wired as in `server.js`,
 * with fake proxy sockets and a fake `fetch` whose answers the test holds
 * back: no case connects to anything.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createReachabilityProber } from "../services/reachability-prober.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { offerTo } from "./fixtures/connecting-page.js";
import { TunnelProxy, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
/** The period of the prober's round (`services/reachability-prober.js`). */
const ROUND_MS = 5 * 60_000;
/** Two public addresses, only ever given to the fake `fetch`. */
const FIRST = { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" };
const SECOND = { externalIp: "9.9.9.9", externalPort: 9091, protocol: "TCP" };

/** An address of the contract's form that is none. */
const NO_ADDRESS = { ...SECOND, externalIp: "proxy.example" };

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
    tunnelServer,
    /** A tunnel of a proxy, of a new process unless it is given: the process, with its newest socket. */
    async connect(proxy = new TunnelProxy()) {
      const socket = tunnelSocket();
      clientsStore.upsertClient({ id: "proxy-1", baseUrl: "" });
      tunnelServer.registerConnection("proxy-1", socket);
      proxy.joins(socket);
      await settled();
      proxy.report = async (endpoint) => {
        proxy.write({ endpoint });
        await settled();
      };
      return Object.assign(proxy, { socket });
    },
    round() { t.mock.timers.tick(ROUND_MS); },
    /** End the check started as number `index`: with that status, or with no answer when it is null. */
    async end(index, endpoint, status) {
      assert.equal(checks[index]?.url, `http://${endpoint.externalIp}:${endpoint.externalPort}/healthz`);
      if (status === null) checks[index].reject(new Error("no answer"));
      else checks[index].resolve({ status });
      await settled();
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
  const proxy = await s.connect();
  await proxy.report(FIRST);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
  return { ...s, proxy };
}

for (const status of [200, null]) {
  test(`a check that ends ${status ? "with an answer" : "without one"} after the proxy opened another tunnel is stored`, { ...BOUND }, async (t) => {
    const s = setup(t);
    const proxy = await s.connect();
    await proxy.report(FIRST);
    await s.connect(proxy);
    await s.end(0, FIRST, status);
    assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: status === 200 });
  });

  test(`a check that ends ${status ? "with an answer" : "without one"} after the proxy restarted is not stored`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await (await s.connect()).report(FIRST);
    await s.connect();
    await s.end(0, FIRST, status);
    assert.deepEqual(s.stored(), NOTHING);
  });
}

test("the address of a proxy that restarted is checked again, and a check of the older process leaves its result", { ...BOUND }, async (t) => {
  const s = setup(t);
  await (await s.connect()).report(FIRST);
  await (await s.connect()).report(FIRST);
  await s.end(1, FIRST, 503);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("a check that ends after the proxy left is not stored", { ...BOUND }, async (t) => {
  const s = setup(t);
  const proxy = await s.connect();
  await proxy.report(FIRST);
  proxy.socket.ends();
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
});

test("a check that ends after that of an address reported later leaves the later result", { ...BOUND }, async (t) => {
  const s = setup(t);
  const proxy = await s.connect();
  await proxy.report(FIRST);
  await proxy.report(SECOND);
  await s.end(1, SECOND, 200);
  await s.end(0, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("a check that ends while an address reported later is being checked is not stored", { ...BOUND }, async (t) => {
  const s = setup(t);
  const proxy = await s.connect();
  await proxy.report(FIRST);
  await proxy.report(SECOND);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
  await s.end(1, SECOND, 200);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

for (const change of [{ externalIp: SECOND.externalIp }, { externalPort: SECOND.externalPort }, { protocol: "UDP" }]) {
  test(`an address that differs only in its ${Object.keys(change)[0]} is another one`, { ...BOUND }, async (t) => {
    const s = setup(t);
    const proxy = await s.connect();
    const later = { ...FIRST, ...change };
    await proxy.report(FIRST);
    await proxy.report(later);
    // An address with UDP is stored without a request.
    if (later.protocol === "TCP") await s.end(1, later, 200);
    const result = { endpoint: later, reachable: later.protocol === "TCP" ? true : null };
    assert.deepEqual(s.stored(), result);
    await s.end(0, FIRST, 503);
    assert.deepEqual(s.stored(), result);
  });
}

test("another address written after the proxy opened another tunnel makes the check of the first one late", { ...BOUND }, async (t) => {
  const s = setup(t);
  const proxy = await s.connect();
  await proxy.report(FIRST);
  await s.connect(proxy);
  await proxy.report(SECOND);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
});

test("a check goes on being current after an address that was refused", { ...BOUND }, async (t) => {
  const s = setup(t);
  const proxy = await s.connect();
  await proxy.report(FIRST);
  await proxy.report(NO_ADDRESS);
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
});

test("a check of the round that ends after the proxy opened another tunnel is stored", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.round();
  await s.connect(s.proxy);
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("a check of the round that ends after the proxy restarted is not stored", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.round();
  await s.connect();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
});

test("a check of the round that ends after another address was reported is not stored", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.round();
  await s.proxy.report(SECOND);
  await s.end(2, SECOND, 200);
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("a round that starts while another address is being checked does not store the earlier address", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  await s.proxy.report(SECOND);
  s.round();
  await s.end(2, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
  await s.end(1, SECOND, 200);
  assert.deepEqual(s.stored(), { endpoint: SECOND, reachable: true });
});

test("the round stores its result for an address stored before the proxy restarted, while the new store has none", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  await s.connect();
  s.round();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("the round stores its result for an address stored before, while the new store has only a refused one", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  await (await s.connect()).report(NO_ADDRESS);
  s.round();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("a check that ends after the proxy left is not stored while an offer to it keeps its stores", { ...BOUND }, async (t) => {
  const s = setup(t);
  const offer = offerTo("proxy-1");
  s.tunnelServer.setPageStores({ offersFor: () => new Map([[offer.id, offer]]), offered() {}, full() {}, answered() {},
    proxyChanged() {}, count: () => ({ sockets: 1, offers: 1 }) });
  const proxy = await s.connect();
  await proxy.report(FIRST);
  proxy.socket.ends();
  await s.end(0, FIRST, 200);
  assert.deepEqual(s.stored(), NOTHING);
});

test("the round stores its result after a restart although the old process had reported another address", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  await s.proxy.report(SECOND);
  await s.connect();
  s.round();
  await s.end(2, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: false });
});

test("a round that starts before a new tunnel has brought the proxy's store stores nothing", { ...BOUND }, async (t) => {
  const s = await withStoredAddress(t);
  s.proxy.socket.ends();
  s.tunnelServer.registerConnection("proxy-1", tunnelSocket());
  s.round();
  await s.end(1, FIRST, 503);
  assert.deepEqual(s.stored(), { endpoint: FIRST, reachable: true });
});
