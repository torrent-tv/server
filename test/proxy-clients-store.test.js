import test from "node:test";
import assert from "node:assert/strict";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { assertLinearTime, seededRandom } from "./fixtures/linear-time.js";

test("disconnected proxy records expire after their idle period", () => {
  const store = createProxyClientsStore();
  const record = store.upsertClient({ id: "old", baseUrl: "http://old" });

  assert.equal(store.pruneDisconnected({
    isConnected: () => false,
    now: Date.parse(record.lastSeenAt) + 1001,
    maxIdleMs: 1000
  }), 1);
  assert.deepEqual(store.listClients(), []);
});

test("connected proxies and recently disconnected proxies keep their records", () => {
  const store = createProxyClientsStore();
  const old = store.upsertClient({ id: "connected", baseUrl: "http://connected" });
  old.lastSeenAt = new Date(Date.now() - 120_000).toISOString();
  const recent = store.upsertClient({ id: "recent", baseUrl: "http://recent" });
  const now = Date.now();

  assert.equal(store.pruneDisconnected({
    isConnected: (id) => id === "connected",
    now,
    maxIdleMs: 60_000
  }), 0);
  assert.deepEqual(store.listClients().map(({ id }) => id), ["connected", "recent"]);
  assert.ok(now - Date.parse(recent.lastSeenAt) < 60_000);
});

test("a record made from an id and a base URL has no name", () => {
  const store = createProxyClientsStore();
  const record = store.upsertClient({ id: "proxy-1", baseUrl: "http://192.168.1.7:9090/" });

  assert.deepEqual(Object.keys(record).sort(), ["baseUrl", "createdAt", "endpoint", "id", "lastProbedAt", "lastSeenAt", "reachable"]);
  assert.equal(record.baseUrl, "http://192.168.1.7:9090");
});

test("a record made by a reachability report before the proxy is stored has no name", () => {
  const store = createProxyClientsStore();
  const record = store.setReachability("proxy-1", { endpoint: null, reachable: true, lastProbedAt: "2026-12-19T10:00:00.000Z" });

  assert.equal("name" in record, false);
});

test("a reachability report keeps the base URL of a stored proxy and adds no name", () => {
  const store = createProxyClientsStore();
  store.upsertClient({ id: "proxy-1", baseUrl: "http://192.168.1.7:9090" });
  const record = store.setReachability("proxy-1", { endpoint: null, reachable: false, lastProbedAt: "2026-12-19T10:00:00.000Z" });

  assert.equal(record.baseUrl, "http://192.168.1.7:9090");
  assert.equal("name" in record, false);
});

test("a base URL of many slashes is trimmed in time in proportion to it", () => {
  const store = createProxyClientsStore();
  assertLinearTime((baseUrl) => store.upsertClient({ id: "proxy-1", baseUrl }), (n) => `${"/".repeat(n)}x`, 2_000);
});

test("a base URL is trimmed as before", () => {
  const store = createProxyClientsStore();
  const { text } = seededRandom(583);
  const named = ["", "/", "////", "http://a", "http://a///", "http://a/b//", " http://a/ ", "http://a/ /", "//x"];
  const generated = Array.from({ length: 20_000 }, () => text(["/", "/", "a", ":", " ", "\t", "\n", "\u00a0"], 12));
  for (const baseUrl of [...named, ...generated]) {
    assert.equal(store.upsertClient({ id: "proxy-1", baseUrl }).baseUrl, baseUrl.trim().replace(/\/+$/, ""), JSON.stringify(baseUrl));
  }
});
