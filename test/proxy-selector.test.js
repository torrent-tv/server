/**
 * @file The page names a proxy by its id (torrent-tv/meta#538): the argument of
 * `onConnecting` and the console warning of a failed connection. The server's
 * answer carries no display name, so the chosen proxy here has none. The
 * WebRTC connection is replaced by one that cannot be made.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxySelector } from "../public/components/proxy-selector/proxy-selector.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";

const BOUND = { timeout: 5_000 };

/** A chosen proxy as the server answers it now: an id and the base URL, no name. */
const chosenProxy = { id: "proxy-1", baseUrl: "http://192.168.1.7:9090", sameNetwork: false };

/** The page's fetch: the first choice is the proxy above, the next one is none. */
function answerChoices(t) {
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    asked += 1;
    return { ok: true, json: async () => ({ chosen: asked === 1 ? chosenProxy : null, move: false, candidates: [] }) };
  });
}

/** A peer connection that cannot be created, so every connect fails at once. */
function refuseConnections(t) {
  const original = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = class { constructor() { throw new Error("no connection in the test"); } };
  t.after(() => { globalThis.RTCPeerConnection = original; });
}

/** Run one selection that fails after the proxy was chosen; return what the page announced and warned. */
async function failedSelection(t) {
  answerChoices(t);
  refuseConnections(t);
  const warnings = [];
  t.mock.method(console, "warn", (...args) => { warnings.push(args.join(" ")); });
  const announced = [];
  await assert.rejects(new ProxySelector().chooseBestProxy({ onConnecting: (proxyId) => announced.push(proxyId) }), { code: "NO_PROXY_AVAILABLE" });
  return { announced, warnings };
}

test("onConnecting is called with the id of the chosen proxy", { ...BOUND }, async (t) => {
  const { announced } = await failedSelection(t);
  assert.deepEqual(announced, ["proxy-1"]);
});

test("the warning about a proxy that could not be connected to names it by its id", { ...BOUND }, async (t) => {
  const { warnings } = await failedSelection(t);
  const warning = warnings.find((line) => line.startsWith("[proxy-selector] could not connect to"));
  assert.ok(warning?.startsWith("[proxy-selector] could not connect to proxy-1;"), String(warning));
});

/** What `betterProxyIdFor` gives the page holding "proxy-in-hand" for one answer of the server. */
async function idToMoveTo(t, answer, ok = true) {
  t.mock.method(globalThis, "fetch", async () => ({ ok, status: ok ? 200 : 500, json: async () => answer }));
  return new ProxySelector().betterProxyIdFor({ current: "proxy-in-hand" });
}

test("the page moves to the chosen proxy when the server says to move", { ...BOUND }, async (t) => {
  assert.equal(await idToMoveTo(t, { chosen: chosenProxy, move: true, candidates: [chosenProxy] }), "proxy-1");
});

for (const [what, answer, ok] of [
  ["the server says to stay", { chosen: chosenProxy, move: false, candidates: [chosenProxy] }],
  ["the answer has no move", { chosen: chosenProxy, candidates: [chosenProxy] }],
  ["no proxy is chosen", { chosen: null, move: false, candidates: [] }],
  ["the request fails", {}, false]
]) {
  test(`the page keeps its proxy when ${what}`, { ...BOUND }, async (t) => {
    assert.equal(await idToMoveTo(t, answer, ok), "");
  });
}

const FILM = "a".repeat(40);

/** The bodies of the questions of one `chooseBestProxy` over a server whose first proxy cannot be connected to. */
async function questionsOf(t, about) {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ chosen: bodies.length === 1 ? chosenProxy : null, move: false, candidates: [] }) };
  });
  t.mock.method(WebRtcProxy.prototype, "connect", async () => { throw new Error("no connection in the test"); });
  t.mock.method(WebRtcProxy.prototype, "close", () => {});
  t.mock.method(console, "warn", () => {});
  await assert.rejects(new ProxySelector().chooseBestProxy(about), { code: "NO_PROXY_AVAILABLE" });
  return bodies;
}

test("the proxies already tried stand in tried from the first question with their errors, before those that could not be connected to",
  { ...BOUND }, async (t) => {
    const before = [{ id: "proxy-8", error: "no-capacity" }, { id: "proxy-9", error: "ICE failed" }];
    const bodies = await questionsOf(t, { infoHash: FILM, onlyIds: ["proxy-1", "proxy-8"], tried: before });
    assert.deepEqual(bodies.map(({ infoHash, onlyIds, tried }) => ({ infoHash, onlyIds, tried })), [
      { infoHash: FILM, onlyIds: ["proxy-1", "proxy-8"], tried: before },
      { infoHash: FILM, onlyIds: ["proxy-1", "proxy-8"], tried: [...before, { id: "proxy-1", error: "no connection in the test" }] }
    ]);
  });

/** What `onUnreachable` was told in a selection that was given `proxies` in turn and could connect to none. */
async function toldUnreachable(t, proxies) {
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const chosen = proxies[asked] ?? null;
    asked += 1;
    return { ok: true, json: async () => ({ chosen, move: false, candidates: [] }) };
  });
  t.mock.method(WebRtcProxy.prototype, "connect", async function connect() { throw new Error(`no route to ${this.proxyId}`); });
  t.mock.method(WebRtcProxy.prototype, "close", () => {});
  t.mock.method(console, "warn", () => {});
  const told = [];
  await assert.rejects(new ProxySelector().chooseBestProxy({ onUnreachable: (one) => told.push(one) }));
  return told;
}

test("each proxy that could not be connected to is told to the caller with its error", { ...BOUND }, async (t) => {
  assert.deepEqual(await toldUnreachable(t, [chosenProxy, { ...chosenProxy, id: "proxy-2" }]), [
    { id: "proxy-1", error: "no route to proxy-1" },
    { id: "proxy-2", error: "no route to proxy-2" }
  ]);
});

test("a proxy on the viewer's own network that cannot be connected to is not told as unreachable", { ...BOUND }, async (t) => {
  assert.deepEqual(await toldUnreachable(t, [{ ...chosenProxy, sameNetwork: true }]), []);
});

test("with no refusal the first question has no tried", { ...BOUND }, async (t) => {
  const [first] = await questionsOf(t, { infoHash: FILM });
  assert.equal("tried" in first, false);
});

const TORRENT = { bodyBytes: 925_204, values: 2_355 };

test("both kinds of question of the selector state the torrent", { ...BOUND }, async (t) => {
  const connecting = await questionsOf(t, { infoHash: FILM, torrent: TORRENT });
  assert.deepEqual(connecting.map((body) => body.torrent), [TORRENT, TORRENT]);
  let asked = null;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    asked = JSON.parse(options.body);
    return { ok: true, json: async () => ({ chosen: null, move: false, candidates: [] }) };
  });
  await new ProxySelector().betterProxyIdFor({ current: "proxy-in-hand", torrent: TORRENT });
  assert.deepEqual(asked.torrent, TORRENT);
});

test("a question for a magnet link states no torrent", { ...BOUND }, async (t) => {
  const bodies = await questionsOf(t, { infoHash: FILM, torrent: null });
  assert.deepEqual(bodies.map((body) => "torrent" in body), [false, false]);
});

// A proxy that has no place for another connection.

const FULL = "The proxy has no place for another connection.";
const BUSY = { code: "NO_PROXY_AVAILABLE", message: "Every video source is busy right now. Try again.", canRetry: true };
const NONE_THERE = { code: "NO_PROXY_AVAILABLE", message: "No video source is available right now. Try again later.", canRetry: false };

const SERVER_FULL = { code: "SERVER_FULL", message: "The server is full, try again.", canRetry: true };

/**
 * One `chooseBestProxy` over a server that names each of these proxies until it is tried, where no connection can be made:
 * `ends[id]` is the code of its error. Resolves with the error, the proxies asked and what the caller was told.
 */
async function selectionOver(t, proxies, ends, options = {}) {
  const errors = { PROXY_FULL: FULL, SERVER_FULL: SERVER_FULL.message };
  const asked = [], told = [];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    const { tried = [] } = JSON.parse(body);
    return { ok: true, json: async () => ({ chosen: proxies.find(({ id }) => !tried.some((one) => one.id === id)) ?? null, move: false, candidates: [] }) };
  });
  t.mock.method(WebRtcProxy.prototype, "connect", async function connect() {
    asked.push(this.proxyId);
    const code = ends[this.proxyId];
    throw code ? Object.assign(new Error(errors[code]), { code, canRetry: code === "SERVER_FULL" }) : new Error("no route");
  });
  t.mock.method(WebRtcProxy.prototype, "close", () => {});
  t.mock.method(console, "warn", () => {});
  const error = await new ProxySelector().chooseBestProxy({ onUnreachable: (one) => told.push(one), ...options })
    .then(() => assert.fail("a connection was made"), (failure) => failure);
  return { error: { code: error.code, message: error.message, canRetry: error.canRetry }, asked, told };
}

for (const sameNetwork of [true, false]) {
  const where = sameNetwork ? "on the viewer's own network" : "on another network";

  test(`a full proxy ${where} is named as tried, another one is asked, and the viewer reads that all are busy`, { ...BOUND }, async (t) => {
    const proxies = [{ ...chosenProxy, sameNetwork }, { ...chosenProxy, id: "proxy-2" }];
    const { error, asked, told } = await selectionOver(t, proxies, { "proxy-1": "PROXY_FULL" });
    assert.deepEqual(asked, ["proxy-1", "proxy-2"]);
    assert.deepEqual(told, [{ id: "proxy-1", error: FULL, code: "PROXY_FULL" }, { id: "proxy-2", error: "no route" }]);
    assert.deepEqual(error, BUSY);
  });

  test(`a full proxy ${where} that is the only one is asked once, and the viewer reads that all are busy`, { ...BOUND }, async (t) => {
    const { error, asked } = await selectionOver(t, [{ ...chosenProxy, sameNetwork }], { "proxy-1": "PROXY_FULL" });
    assert.deepEqual(asked, ["proxy-1"]);
    assert.deepEqual(error, BUSY);
  });
}

test("a proxy that was full in an earlier selection makes all busy in the next one, without being asked again", { ...BOUND }, async (t) => {
  const tried = [{ id: "proxy-1", error: "another text", code: "PROXY_FULL" }];
  const { error, asked } = await selectionOver(t, [chosenProxy], {}, { tried });
  assert.deepEqual(asked, []);
  assert.deepEqual(error, BUSY);
});

test("proxies that could not be reached leave the text that none is available, whatever their error says", { ...BOUND }, async (t) => {
  const { error, asked } = await selectionOver(t, [chosenProxy], {}, { tried: [{ id: "proxy-9", error: FULL }] });
  assert.deepEqual(asked, ["proxy-1"]);
  assert.deepEqual(error, NONE_THERE);
});

for (const sameNetwork of [true, false]) {
  test(`a full server ends the selection of a proxy on ${sameNetwork ? "the viewer's own" : "another"} network with its error, and none is named as tried`, { ...BOUND }, async (t) => {
    const proxies = [{ ...chosenProxy, sameNetwork }, { ...chosenProxy, id: "proxy-2" }];
    const { error, asked, told } = await selectionOver(t, proxies, { "proxy-1": "SERVER_FULL" });
    assert.deepEqual([asked, told], [["proxy-1"], []]);
    assert.deepEqual(error, SERVER_FULL);
  });
}
