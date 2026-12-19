/**
 * @file A proxy has an id and a base URL and no display name
 * (torrent-tv/meta#538). Every proxy that connects is stored after its checks,
 * whether or not it sends `x-proxy-name`; the server ignores that header; no
 * proxy answer carries a `name`. The tunnel route, the store, the tunnel
 * server and the five proxy routes are real, wired as `server.js` wires them;
 * only the proxy socket is a fake.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsCanServePost } from "../routes/api/proxy-clients/can-serve/post.js";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsGet } from "../routes/api/proxy-clients/get.js";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleApiProxyClientsRegisterPost } from "../routes/api/proxy-clients/register/post.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const BOUND = { timeout: 5_000 };
const BASE_URL = "http://192.168.1.7:9090";
const MEDIA_INFO = { width: 1280, height: 720, fps: 25, bitrateKbps: 2000 };

/** A fake proxy socket that answers a can-serve question as a proxy that can serve 720p. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.close = () => {};
  socket.send = (data) => {
    const message = JSON.parse(data);
    if (message.type === "can-serve-request") {
      queueMicrotask(() => socket.emit("message", Buffer.from(JSON.stringify({
        type: "can-serve-response", requestId: message.requestId, offer: { copy: [720], transcode: [] }
      })), false));
    }
  };
  return socket;
}

/** The store, the tunnel server and the routes, and a way to open a legacy-id tunnel as a proxy would. */
function setup(t) {
  t.mock.method(console, "log", () => {});
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  const app = Fastify();
  app.get("/api/proxy-clients", async (req, reply) => handleApiProxyClientsGet(req, reply, { clientsStore, tunnelServer }));
  app.get("/api/proxy-clients/health", async (req, reply) => handleApiProxyClientsHealthGet(req, reply, { clientsStore, tunnelServer }));
  app.post("/api/proxy-clients/choose", async (req, reply) => handleApiProxyClientsChoosePost(req, reply, { clientsStore, tunnelServer }));
  app.post("/api/proxy-clients/can-serve", async (req, reply) => handleApiProxyClientsCanServePost(req, reply, { clientsStore, tunnelServer }));
  app.post("/api/proxy-clients/register", async (req, reply) => handleApiProxyClientsRegisterPost(req, reply));
  t.after(() => app.close());
  const connect = (id, extraHeaders = {}) => {
    const socket = fakeSocket();
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": BASE_URL, ...extraHeaders } }, { tunnelServer, clientsStore, serverToken: "" });
    return socket;
  };
  const ask = async (method, url, payload) => (await app.inject({ method, url, ...(payload ? { payload } : {}) })).json();
  return { clientsStore, tunnelServer, connect, ask };
}

/** The records carry timestamps; a fixed clock makes two registries comparable. */
function fixClock(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-19T10:00:00.000Z") });
}

/** Every answer of the proxy routes for the proxies connected now. */
async function answersOf({ ask }) {
  return {
    list: await ask("GET", "/api/proxy-clients"),
    health: await ask("GET", "/api/proxy-clients/health"),
    choose: await ask("POST", "/api/proxy-clients/choose", {}),
    canServe: await ask("POST", "/api/proxy-clients/can-serve", { mediaInfo: MEDIA_INFO })
  };
}

test("a legacy proxy that sends no name is stored with its id and base URL", { ...BOUND, todo: "AC-3" }, (t) => {
  const { clientsStore, connect } = setup(t);
  connect("legacy-1");
  assert.deepEqual(clientsStore.listClients().map(({ id, baseUrl }) => ({ id, baseUrl })), [{ id: "legacy-1", baseUrl: BASE_URL }]);
});

test("a legacy proxy that sends no name is listed by GET /api/proxy-clients", { ...BOUND, todo: "AC-3" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1");
  const { clients } = await ask("GET", "/api/proxy-clients");
  assert.deepEqual(clients.map(({ id, baseUrl }) => ({ id, baseUrl })), [{ id: "legacy-1", baseUrl: BASE_URL }]);
});

test("a legacy proxy that sends no name can be chosen", { ...BOUND, todo: "AC-3" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1");
  const answer = await ask("POST", "/api/proxy-clients/choose", {});
  assert.equal(answer.chosen?.id, "legacy-1");
  assert.deepEqual(answer.candidates.map(({ id }) => id), ["legacy-1"]);
});

test("a legacy proxy that sends no name is listed in clients of the health answer", { ...BOUND, todo: "AC-3" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1");
  assert.deepEqual((await ask("GET", "/api/proxy-clients/health")).clients.map(({ id }) => id), ["legacy-1"]);
});

for (const [what, headers] of [
  ["a name", { "x-proxy-name": encodeURIComponent("Гостиная") }],
  ["a name that is not valid percent-encoding", { "x-proxy-name": "%E0%A4%A" }],
  ["an empty name", { "x-proxy-name": "" }]
]) {
  test(`a proxy that sends ${what} is handled exactly like one that sends none`, { ...BOUND, todo: "AC-4" }, async (t) => {
    fixClock(t);
    const without = setup(t);
    without.connect("legacy-1");
    const withHeader = setup(t);
    withHeader.connect("legacy-1", headers);
    assert.deepEqual(withHeader.clientsStore.listClients(), without.clientsStore.listClients());
    assert.equal(withHeader.clientsStore.listClients().length, 1);
    assert.deepEqual(await answersOf(withHeader), await answersOf(without));
  });
}

test("the entries of GET /api/proxy-clients carry no name", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1", { "x-proxy-name": "Kitchen" });
  const { clients } = await ask("GET", "/api/proxy-clients");
  assert.equal(clients.length, 1);
  assert.deepEqual(Object.keys(clients[0]).sort(), ["baseUrl", "createdAt", "id", "lastSeenAt"]);
});

test("each entry of clients of the health answer carries no name", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1", { "x-proxy-name": "Kitchen" });
  const { clients } = await ask("GET", "/api/proxy-clients/health");
  assert.equal(clients.length, 1);
  assert.equal("name" in clients[0], false);
});

test("chosen and every candidate of the choose answer carry no name", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1", { "x-proxy-name": "Kitchen" });
  connect("legacy-2");
  const answer = await ask("POST", "/api/proxy-clients/choose", {});
  assert.ok(answer.chosen, "a proxy was chosen");
  assert.equal("name" in answer.chosen, false);
  assert.equal(answer.candidates.length, 2);
  assert.deepEqual(answer.candidates.filter((candidate) => "name" in candidate), []);
});

test("each proxy of the can-serve answer carries no name", { ...BOUND, todo: "AC-5" }, async (t) => {
  const { connect, ask } = setup(t);
  connect("legacy-1", { "x-proxy-name": "Kitchen" });
  const answer = await ask("POST", "/api/proxy-clients/can-serve", { mediaInfo: MEDIA_INFO });
  assert.equal(answer.asked, 1);
  assert.deepEqual(answer.clients.map(({ id }) => id), ["legacy-1"]);
  assert.equal("name" in answer.clients[0], false);
});

test("the record of a stored proxy has no name", { ...BOUND, todo: "AC-5" }, (t) => {
  const { clientsStore, connect } = setup(t);
  connect("legacy-1", { "x-proxy-name": "Kitchen" });
  assert.equal(clientsStore.listClients().length, 1);
  assert.equal("name" in clientsStore.listClients()[0], false);
});
