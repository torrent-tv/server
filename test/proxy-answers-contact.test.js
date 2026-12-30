/**
 * @file An answer about proxies tells a page how to reach one and nothing the
 * server knows of it (torrent-tv/meta#588, criterion 10). The tunnel route,
 * the store, the tunnel server and the three proxy routes are real; only the
 * proxy sockets are fakes.
 */

import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsCanServePost } from "../routes/api/proxy-clients/can-serve/post.js";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { MAX_PROXY_ID_LENGTH } from "../utils/proxy-id.js";
import { TunnelProxy, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const BASE_URL = "http://192.168.1.7:9090";
const FILM = "a".repeat(40);
const CONTACT = ["baseUrl", "id", "sameNetwork"];
const MEDIA_INFO = { width: 1280, height: 720, fps: 25, bitrateKbps: 2000 };

/** What each proxy says of itself: numbers that are recognised wherever they appear. */
const STATE = {
  metrics: { cpuLoad: 0.123, memFree: 0.456, encodeSpeedX: 7.89, takesBodyBytes: 7654321, takesValues: 98765 },
  holds: [{ infoHash: FILM, progress: 0.4, bytes: 1, wholeFiles: [] }]
};

/** A fake proxy socket that answers a can-serve question as a proxy that can serve 720p, and notes each question. */
function fakeSocket(questioned = () => {}) {
  const socket = tunnelSocket();
  socket.on("sent", (message) => {
    if (message.type !== "can-serve-request") return;
    questioned();
    queueMicrotask(() => socket.receive({ type: "can-serve-response", requestId: message.requestId, offer: { copy: [720], transcode: [] } }));
  });
  return socket;
}

/**
 * The three routes over `ids` connected proxies, each having said its state.
 * `takes[id]`, when given, is what that proxy states it takes of a torrent, in
 * the place of the two numbers of `STATE`.
 */
async function setup(t, ids = ["proxy-1", "proxy-2"], takes = {}) {
  t.mock.method(console, "log", () => {});
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  const deps = { clientsStore, tunnelServer };
  const app = Fastify();
  app.get("/health", async (req, reply) => handleApiProxyClientsHealthGet(req, reply, deps));
  app.post("/choose", async (req, reply) => handleApiProxyClientsChoosePost(req, reply, deps));
  app.post("/can-serve", async (req, reply) => handleApiProxyClientsCanServePost(req, reply, deps));
  t.after(() => app.close());
  const questioned = [];
  const { takesBodyBytes, takesValues, ...otherMetrics } = STATE.metrics;
  for (const id of ids) {
    const socket = fakeSocket(() => questioned.push(id));
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": BASE_URL } }, { ...deps, serverToken: "" });
    const state = takes[id] ? { ...STATE, metrics: { ...otherMetrics, ...takes[id] } } : STATE;
    const proxy = new TunnelProxy({ id });
    proxy.write({ state });
    proxy.joins(socket);
  }
  await settled();
  const ask = async (method, url, payload) => (await app.inject({ method, url, ...(payload ? { payload } : {}) })).json();
  return { app, tunnelServer, ask, questioned };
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
  const { ask } = await setup(t);
  assert.deepEqual(Object.keys(await ask("POST", "/choose", {})).sort(), ["candidates", "chosen", "move"]);
});

test("the chosen proxy and each candidate carry only how to reach them", { ...BOUND }, async (t) => {
  const { ask } = await setup(t);
  const { chosen, candidates } = await ask("POST", "/choose", { infoHash: FILM });
  assert.deepEqual(keysOf([chosen, ...candidates]), [CONTACT, CONTACT, CONTACT]);
});

test("a choice with no proxy left has a null chosen, no move and no candidates", { ...BOUND }, async (t) => {
  const { ask } = await setup(t, ["proxy-1"]);
  assert.deepEqual(await ask("POST", "/choose", { tried: [{ id: "proxy-1", error: "ICE failed" }], current: "proxy-1" }),
    { chosen: null, move: false, candidates: [] });
});

test("each entry of the pool answer carries only how to reach the proxy", { ...BOUND }, async (t) => {
  const { ask } = await setup(t);
  assert.deepEqual(keysOf((await ask("GET", "/health")).clients), [CONTACT, CONTACT]);
});

test("each proxy of the can-serve answer carries only its id", { ...BOUND }, async (t) => {
  const { ask } = await setup(t);
  const { asked, clients } = await ask("POST", "/can-serve", { mediaInfo: MEDIA_INFO });
  assert.equal(asked, 2);
  assert.deepEqual(clients, [{ id: "proxy-1" }, { id: "proxy-2" }]);
});

test("no answer holds what a proxy measured or holds, or why the choice was narrowed", { ...BOUND }, async (t) => {
  const { ask, tunnelServer } = await setup(t);
  assert.deepEqual(tunnelServer.stateOf("proxy-1")?.metrics, STATE.metrics, "the server has what the proxy measured");
  for (const [route, answer] of Object.entries(await answersOf(ask))) {
    const text = JSON.stringify(answer);
    assert.deepEqual(["0.123", "0.456", "7.89", "7654321", "98765", "rttMs", "score", "holds", "narrowedBy"].filter((word) => text.includes(word)), [], `${route}: ${text}`);
  }
});

test("a fact the server comes to store about a proxy is in no answer", { ...BOUND }, async (t) => {
  const { tunnelServer, ask } = await setup(t);
  assert.ok(tunnelServer.stateOf("proxy-1") && tunnelServer.stateOf("proxy-2"), "the server has the states of both");
  const stateOf = tunnelServer.stateOf.bind(tunnelServer);
  t.mock.method(tunnelServer, "stateOf", (id) => {
    const state = stateOf(id);
    return { ...state, metrics: { ...state.metrics, laterFact: 4321.5 } };
  });
  for (const [route, answer] of Object.entries(await answersOf(ask))) {
    assert.ok(!JSON.stringify(answer).includes("4321.5"), `${route}: ${JSON.stringify(answer)}`);
  }
});

// The size of the torrent a page states with its question.

const statusOf = async (app, torrent) => (await app.inject({ method: "POST", url: "/choose", payload: { torrent } })).statusCode;

for (const [what, torrent] of [
  ["a negative body length", { bodyBytes: -1, values: 1 }],
  ["a negative number of values", { bodyBytes: 1, values: -1 }],
  ["a fractional number", { bodyBytes: 1.5, values: 1 }],
  ["a number that is not a safe integer", { bodyBytes: 1, values: 2 ** 53 }],
  ["no number of values", { bodyBytes: 1 }],
  ["no body length", { values: 1 }],
  ["a number sent as text", { bodyBytes: "1", values: 1 }],
  ["an array", [1, 1]],
  ["a number", 5],
  ["a text", "torrent"],
  ["false", false]
]) {
  test(`a torrent stated as ${what} is answered 400`, { ...BOUND }, async (t) => {
    const { app } = await setup(t);
    assert.equal(await statusOf(app, torrent), 400);
  });
}

test("no torrent, a null one and one of zeros are answered", { ...BOUND }, async (t) => {
  const { app } = await setup(t);
  for (const torrent of [undefined, null, { bodyBytes: 0, values: 0 }]) assert.equal(await statusOf(app, torrent), 200, String(JSON.stringify(torrent)));
});

// The proxies that can serve a described file, when the size of the torrent is stated.

/** A torrent of 2 KiB (rounded up) and 10 values. */
const TORRENT = { bodyBytes: 1025, values: 10 };
const AMPLE = { takesBodyBytes: 1_000_000, takesValues: 100_000 };
const TOO_FEW_BYTES = { takesBodyBytes: 1024, takesValues: 100_000 };

/** A can-serve question about the described file, and what came of it. */
async function canServe(ask, more = {}) {
  return ask("POST", "/can-serve", { mediaInfo: MEDIA_INFO, ...more });
}

const canServeLines = () => console.log.mock.calls.map((call) => call.arguments.join(" "))
  .filter((line) => line.startsWith("[proxy-choice] can serve:"));

test("a proxy that would refuse the torrent is neither asked nor named as one that can serve",
  { ...BOUND }, async (t) => {
    const { ask, questioned } = await setup(t, ["proxy-1", "proxy-2"], { "proxy-1": TOO_FEW_BYTES, "proxy-2": AMPLE });
    const { asked, clients } = await canServe(ask, { torrent: TORRENT });
    assert.deepEqual([questioned, asked, clients], [["proxy-2"], 1, [{ id: "proxy-2" }]]);
  });

test("either number below the torrent's leaves a proxy out, and an equal one or none stated does not",
  { ...BOUND }, async (t) => {
    const { ask, questioned } = await setup(t, ["bytes", "values", "both", "equal", "silent", "one-enough"], {
      bytes: { takesBodyBytes: 1024 },
      values: { takesValues: 9 },
      both: { takesBodyBytes: 1024, takesValues: 9 },
      equal: { takesBodyBytes: 1025, takesValues: 10 },
      silent: {},
      "one-enough": { takesValues: 10 }
    });
    const { clients } = await canServe(ask, { torrent: TORRENT });
    const left = ["equal", "silent", "one-enough"];
    assert.deepEqual([questioned, clients.map(({ id }) => id)], [left, left]);
  });

test("when every proxy would refuse the torrent, none is asked and the list is empty",
  { ...BOUND }, async (t) => {
    const { ask, questioned } = await setup(t, ["proxy-1", "proxy-2"], { "proxy-1": TOO_FEW_BYTES, "proxy-2": TOO_FEW_BYTES });
    assert.deepEqual([await canServe(ask, { torrent: TORRENT }), questioned], [{ asked: 0, clients: [] }, []]);
  });

for (const [what, more] of [["no torrent", {}], ["a null torrent", { torrent: null }]]) {
  test(`with ${what} stated, every proxy is asked which can serve`, { ...BOUND }, async (t) => {
    const { ask, questioned } = await setup(t, ["proxy-1", "proxy-2"], { "proxy-1": TOO_FEW_BYTES });
    const { clients } = await canServe(ask, more);
    assert.deepEqual([questioned, clients.length], [["proxy-1", "proxy-2"], 2]);
  });
}

test("a can-serve question with a torrent that is not two whole numbers from 0 is answered 400",
  { ...BOUND }, async (t) => {
    const { app } = await setup(t);
    const wrong = [
      { bodyBytes: -1, values: 1 }, { bodyBytes: 1.5, values: 1 }, { bodyBytes: 2 ** 53, values: 1 },
      { bodyBytes: 1 }, { values: 1 }, { bodyBytes: "1", values: 1 }, [1, 2], 7, "torrent"
    ];
    const codes = [];
    for (const torrent of wrong) {
      codes.push((await app.inject({ method: "POST", url: "/can-serve", payload: { mediaInfo: MEDIA_INFO, torrent } })).statusCode);
    }
    assert.deepEqual(codes, wrong.map(() => 400));
  });

test("a proxy left out for memory is counted in the log with the size of the torrent",
  { ...BOUND }, async (t) => {
    const { ask } = await setup(t, ["proxy-1", "proxy-2"], { "proxy-1": TOO_FEW_BYTES, "proxy-2": AMPLE });
    await canServe(ask, { torrent: TORRENT });
    assert.deepEqual(canServeLines(), ["[proxy-choice] can serve: 1 of 2 left out for memory; torrent 2 KiB, 10 value(s)"]);
  });

test("the log line counts the proxies left out, of those connected", { ...BOUND }, async (t) => {
  const { ask } = await setup(t, ["proxy-1", "proxy-2", "proxy-3"], { "proxy-1": TOO_FEW_BYTES, "proxy-2": TOO_FEW_BYTES, "proxy-3": AMPLE });
  await canServe(ask, { torrent: TORRENT });
  assert.deepEqual(canServeLines(), ["[proxy-choice] can serve: 2 of 3 left out for memory; torrent 2 KiB, 10 value(s)"]);
});

test("nobody left out for memory writes no line", { ...BOUND }, async (t) => {
  const { ask } = await setup(t, ["proxy-1", "proxy-2"], { "proxy-1": AMPLE, "proxy-2": AMPLE });
  await canServe(ask, { torrent: TORRENT });
  assert.deepEqual(canServeLines(), []);
});

// The proxy the page is connected to holds the torrent already and is not sent it again.

test("the proxy in hand is asked and named whatever memory it states, and another below the torrent is not",
  { ...BOUND }, async (t) => {
    const ids = ["proxy-1", "proxy-2", "proxy-3"];
    const { ask, questioned } = await setup(t, ids, { "proxy-1": TOO_FEW_BYTES, "proxy-2": TOO_FEW_BYTES, "proxy-3": AMPLE });
    const { asked, clients } = await canServe(ask, { torrent: TORRENT, current: "proxy-1" });
    const left = ["proxy-1", "proxy-3"];
    assert.deepEqual([questioned, asked, clients.map(({ id }) => id)], [left, 2, left]);
    assert.deepEqual(canServeLines(), ["[proxy-choice] can serve: 1 of 3 left out for memory; torrent 2 KiB, 10 value(s)"]);
  });

const canServeStatus = async (app, current) =>
  (await app.inject({ method: "POST", url: "/can-serve", payload: { mediaInfo: MEDIA_INFO, current } })).statusCode;

test("a can-serve question whose proxy in hand is not an id is answered 400",
  { ...BOUND }, async (t) => {
    const { app } = await setup(t);
    const codes = [];
    const wrong = [5, false, {}, ["proxy-1"], "x".repeat(MAX_PROXY_ID_LENGTH + 1)];
    for (const current of wrong) codes.push(await canServeStatus(app, current));
    assert.deepEqual(codes, wrong.map(() => 400));
  });

test("no proxy in hand, a null one and an id of the greatest length are answered", { ...BOUND }, async (t) => {
  const { app } = await setup(t);
  for (const current of [undefined, null, "x".repeat(MAX_PROXY_ID_LENGTH)]) {
    assert.equal(await canServeStatus(app, current), 200, String(current));
  }
});
