/**
 * @file `POST /api/proxy-clients/register` writes nothing and echoes the id of
 * the request and ignores its name, so a proxy released earlier keeps running
 * (torrent-tv/meta#475).
 */

import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsGet } from "../routes/api/proxy-clients/get.js";
import { handleApiProxyClientsRegisterPost } from "../routes/api/proxy-clients/register/post.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const BOUND = { timeout: 5_000 };

/** The two routes wired as server.js wires them, over a real store and tunnel server. */
async function appWith(t, { connectedIds = [] } = {}) {
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  for (const id of connectedIds) {
    tunnelServer.registerConnection(id, { readyState: 1, on() {}, close() {}, send() {} });
  }
  let upserts = 0;
  const upsertClient = clientsStore.upsertClient;
  clientsStore.upsertClient = (...args) => { upserts += 1; return upsertClient(...args); };
  const app = Fastify();
  app.post("/api/proxy-clients/register", async (req, reply) =>
    handleApiProxyClientsRegisterPost(req, reply)
  );
  app.get("/api/proxy-clients", async (req, reply) =>
    handleApiProxyClientsGet(req, reply, { clientsStore, tunnelServer })
  );
  t.after(() => app.close());
  return { app, clientsStore, upserts: () => upserts };
}

const register = (app, body) => app.inject({ method: "POST", url: "/api/proxy-clients/register", payload: body });

test("the register route answers 200 with the id of the request and no name", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { app } = await appWith(t);
  const response = await register(app, { id: "legacy-1", name: "Kitchen", baseUrl: "http://192.168.1.9:3000" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { client: { id: "legacy-1" } });
});

test("the register route stores no record for a new id and does not call upsertClient", BOUND, async (t) => {
  const { app, clientsStore, upserts } = await appWith(t);
  await register(app, { id: "legacy-1", name: "Kitchen", baseUrl: "http://192.168.1.9:3000" });
  assert.deepEqual(clientsStore.listClients(), []);
  assert.equal(upserts(), 0);
});

test("the register route leaves the record of a connected proxy with the same id as it was", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { app, clientsStore } = await appWith(t, { connectedIds: ["legacy-1"] });
  clientsStore.upsertClient({ id: "legacy-1", baseUrl: "http://10.0.0.2:3000" });
  const before = structuredClone(clientsStore.listClients());
  const listBefore = (await app.inject({ method: "GET", url: "/api/proxy-clients" })).json();
  const response = await register(app, { id: "legacy-1", name: "Intruder", baseUrl: "http://evil.example:3000" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(clientsStore.listClients(), before);
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/proxy-clients" })).json(), listBefore);
});

test("GET /api/proxy-clients is the same after a register call", BOUND, async (t) => {
  const { app } = await appWith(t, { connectedIds: ["legacy-1"] });
  const before = (await app.inject({ method: "GET", url: "/api/proxy-clients" })).json();
  await register(app, { id: "legacy-1", name: "Kitchen", baseUrl: "http://192.168.1.9:3000" });
  await register(app, { id: "legacy-2", name: "Garage", baseUrl: "http://192.168.1.10:3000" });
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/proxy-clients" })).json(), before);
});

test("the register route still answers 400 when the request has no id", BOUND, async (t) => {
  const { app } = await appWith(t);
  const response = await register(app, { name: "Kitchen", baseUrl: "http://192.168.1.9:3000" });
  assert.equal(response.statusCode, 400);
});

test("the register route still answers 400 when the request has no baseUrl", BOUND, async (t) => {
  const { app } = await appWith(t);
  const response = await register(app, { id: "legacy-1", name: "Kitchen" });
  assert.equal(response.statusCode, 400);
});
