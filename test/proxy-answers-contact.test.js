/**
 * @file An answer about proxies tells a page how to reach one and nothing the
 * server knows of it (torrent-tv/meta#588, criterion 10). The tunnel route,
 * the store, the tunnel server and the three proxy routes are real; only the
 * proxy sockets are fakes.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsCanServePost } from "../routes/api/proxy-clients/can-serve/post.js";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const BOUND = { timeout: 5_000 };
const BASE_URL = "http://192.168.1.7:9090";
const FILM = "a".repeat(40);
const CONTACT = ["baseUrl", "id", "sameNetwork"];
const MEDIA_INFO = { width: 1280, height: 720, fps: 25, bitrateKbps: 2000 };

/** What each proxy says of itself: numbers that are recognised wherever they appear. */
const STATE = {
  type: "proxy-state",
  metrics: { cpuLoad: 0.123, memFree: 0.456, encodeSpeedX: 7.89 },
  holds: [{ infoHash: FILM, progress: 0.4, bytes: 1, wholeFiles: [] }]
};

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

/** The three routes over `ids` connected proxies, each having said its state. */
function setup(t, ids = ["proxy-1", "proxy-2"]) {
  t.mock.method(console, "log", () => {});
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  const deps = { clientsStore, tunnelServer };
  const app = Fastify();
  app.get("/health", async (req, reply) => handleApiProxyClientsHealthGet(req, reply, deps));
  app.post("/choose", async (req, reply) => handleApiProxyClientsChoosePost(req, reply, deps));
  app.post("/can-serve", async (req, reply) => handleApiProxyClientsCanServePost(req, reply, deps));
  t.after(() => app.close());
  for (const id of ids) {
    const socket = fakeSocket();
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": BASE_URL } }, { ...deps, serverToken: "" });
    socket.emit("message", Buffer.from(JSON.stringify(STATE)));
  }
  const ask = async (method, url, payload) => (await app.inject({ method, url, ...(payload ? { payload } : {}) })).json();
  return { tunnelServer, ask };
}

/** The three answers for a viewer opening the film the proxies hold. */
async function answersOf(ask) {
  return {
    choose: await ask("POST", "/choose", { infoHash: FILM, current: "proxy-2" }),
    health: await ask("GET", "/health"),
    canServe: await ask("POST", "/can-serve", { mediaInfo: MEDIA_INFO })
  };
}

const keysOf = (entries) => entries.map((entry) => Object.keys(entry).sort());

test("an answer to a choice is the chosen proxy, whether to move and the candidates", { ...BOUND }, async (t) => {
  const { ask } = setup(t);
  assert.deepEqual(Object.keys(await ask("POST", "/choose", {})).sort(), ["candidates", "chosen", "move"]);
});

test("the chosen proxy and each candidate carry only how to reach them", { ...BOUND }, async (t) => {
  const { ask } = setup(t);
  const { chosen, candidates } = await ask("POST", "/choose", { infoHash: FILM });
  assert.deepEqual(keysOf([chosen, ...candidates]), [CONTACT, CONTACT, CONTACT]);
});

test("a choice with no proxy left has a null chosen, no move and no candidates", { ...BOUND }, async (t) => {
  const { ask } = setup(t, ["proxy-1"]);
  assert.deepEqual(await ask("POST", "/choose", { tried: [{ id: "proxy-1", error: "ICE failed" }], current: "proxy-1" }),
    { chosen: null, move: false, candidates: [] });
});

test("each entry of the pool answer carries only how to reach the proxy", { ...BOUND }, async (t) => {
  const { ask } = setup(t);
  assert.deepEqual(keysOf((await ask("GET", "/health")).clients), [CONTACT, CONTACT]);
});

test("each proxy of the can-serve answer carries only its id", { ...BOUND }, async (t) => {
  const { ask } = setup(t);
  const { asked, clients } = await ask("POST", "/can-serve", { mediaInfo: MEDIA_INFO });
  assert.equal(asked, 2);
  assert.deepEqual(clients, [{ id: "proxy-1" }, { id: "proxy-2" }]);
});

test("no answer holds what a proxy measured or holds, or why the choice was narrowed", { ...BOUND }, async (t) => {
  const { ask } = setup(t);
  for (const [route, answer] of Object.entries(await answersOf(ask))) {
    const text = JSON.stringify(answer);
    assert.deepEqual(["0.123", "0.456", "7.89", "rttMs", "score", "holds", "narrowedBy"].filter((word) => text.includes(word)), [], `${route}: ${text}`);
  }
});

test("a fact the server comes to store about a proxy is in no answer", { ...BOUND }, async (t) => {
  const { tunnelServer, ask } = setup(t);
  const stateOf = tunnelServer.stateOf.bind(tunnelServer);
  t.mock.method(tunnelServer, "stateOf", (id) => {
    const state = stateOf(id);
    return { ...state, metrics: { ...state.metrics, laterFact: 4321.5 } };
  });
  for (const [route, answer] of Object.entries(await answersOf(ask))) {
    assert.ok(!JSON.stringify(answer).includes("4321.5"), `${route}: ${JSON.stringify(answer)}`);
  }
});
