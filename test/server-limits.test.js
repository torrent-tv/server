/**
 * @file The server takes a bounded number of proxies and pages (torrent-tv/meta#574, AC 5.1; `server-limits`). The proxies are
 * fake sockets over the real tunnel route, tunnel server and client store; the pages are `ws` clients of `server.js` as a child
 * process on 127.0.0.1.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createPageStores } from "../services/page-stores.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import * as storeSocket from "../services/store-socket.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { ConnectingPage } from "./fixtures/connecting-page.js";
import { clientOf, readBy, startSignalling } from "./fixtures/signalling-wire.js";
import { tunnelSocket } from "./fixtures/tunnel-proxy.js";

const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
/** The two limits (`design.md`). */
const MOST_PROXIES = 100;
const MOST_PAGES = 300;
const HOST = "webauth.courses";
const FULL = [{ code: 1013, reason: "server full" }];
const REFUSED_PROXY = `[tunnel] refused: full open=${MOST_PROXIES} limit=${MOST_PROXIES}`;

function setup(t) {
  const lines = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  const tunnelServer = createProxyTunnelServer();
  const clientsStore = createProxyClientsStore();
  const connect = (id) => {
    const socket = tunnelSocket();
    t.after(() => { socket.ends(); });
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, { tunnelServer, clientsStore, serverToken: "", publicHost: HOST });
    return socket;
  };
  return {
    tunnelServer, connect,
    refusals: () => lines.filter((line) => line.startsWith("[tunnel] refused")),
    /** The first `count` proxies, each with one tunnel. */
    connectMany: (count) => Array.from({ length: count }, (_, n) => ({ id: `proxy-${n}`, socket: connect(`proxy-${n}`) })),
    isStored: (id) => clientsStore.listClients().some((client) => client.id === id)
  };
}

/** A proxy with a key; `proves` answers the challenge on this socket. */
function keyed() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const id = `k1-${createHash("sha256").update(raw).digest("hex")}`;
  return { id, proves(socket) {
    const [challenge] = eventsOf(socket.sent, "identity.challenge");
    assert.ok(challenge, "the server sent no identity.challenge");
    const text = `torrent-tv proxy tunnel v1\n${challenge.data.nonce}\n${HOST}`;
    socket.receive(eventFrom(proxySource(id), "identity.proof", {
      publicKey: raw.toString("base64url"), signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
    }, { causationid: challenge.id }));
  } };
}

for (const [kind, id] of [["with a key", `k1-${"0".repeat(64)}`], ["without a key", "one-more"]]) {
  test(`the 101st proxy, ${kind}, is closed with 1013 and one line before any message, and the 100 stay`, { ...BOUND }, (t) => {
    const { tunnelServer, connect, connectMany, refusals, isStored } = setup(t);
    const proxies = connectMany(MOST_PROXIES);
    assert.ok(proxies.every((proxy) => tunnelServer.isConnected(proxy.id)));
    assert.deepEqual(refusals(), []);
    const late = connect(id);
    assert.deepEqual([late.closes, late.sent], [FULL, []]);
    assert.deepEqual(refusals(), [REFUSED_PROXY]);
    assert.deepEqual([tunnelServer.isConnected(id), isStored(id)], [false, false]);
    assert.ok(proxies.every((proxy) => tunnelServer.isConnected(proxy.id) && proxy.socket.closes.length === 0));
  });
}

test("the place of a proxy whose last tunnel closed is free at once", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany } = setup(t);
  const [first] = connectMany(MOST_PROXIES);
  assert.deepEqual(connect("one-more").closes, FULL);
  first.socket.ends();
  assert.deepEqual(connect("one-more").closes, []);
  assert.equal(tunnelServer.isConnected("one-more"), true);
  assert.deepEqual(connect("another").closes, FULL);
});

test("on a full server a registered proxy opens its second tunnel, with a key and without", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany, refusals } = setup(t);
  const proxy = keyed();
  proxy.proves(connect(proxy.id));
  const [other] = connectMany(MOST_PROXIES - 1);
  assert.equal(tunnelServer.isConnected(proxy.id), true);
  assert.deepEqual(connect("one-more").closes, FULL, "the server is full");
  const before = refusals().length;

  const renewed = connect(proxy.id);
  proxy.proves(renewed);
  assert.deepEqual([connect(other.id).closes, renewed.closes], [[], []]);
  assert.equal(refusals().length, before);
  assert.deepEqual([tunnelServer.isConnected(proxy.id), tunnelServer.isConnected(other.id)], [true, true]);
});

test("a proxy with two tunnels has one place, and one that has not proven its key has none", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany } = setup(t);
  const proxies = connectMany(MOST_PROXIES - 1);
  for (const { id } of proxies) connect(id);
  for (let n = 0; n < 5; n += 1) connect(keyed().id);
  assert.deepEqual(connect("the-last").closes, []);
  assert.equal(tunnelServer.isConnected("the-last"), true);
  assert.deepEqual(connect("one-more").closes, FULL);
});

test("of two proxies that prove their keys for the last place one is registered, and the other closed with 1013", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany, refusals, isStored } = setup(t);
  connectMany(MOST_PROXIES - 1);
  const [quick, slow] = [keyed(), keyed()];
  const [quickSocket, slowSocket] = [connect(quick.id), connect(slow.id)];
  quick.proves(quickSocket);
  slow.proves(slowSocket);
  assert.deepEqual([quickSocket.closes, slowSocket.closes], [[], FULL]);
  assert.deepEqual([quick, slow].map(({ id }) => [tunnelServer.isConnected(id), isStored(id)]), [[true, true], [false, false]]);
  assert.deepEqual(refusals(), [REFUSED_PROXY]);
});

test("the 301st page socket is closed with 1013 and one line, the others stay, and a place that is left is taken", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const open = (stores) => clientOf(t, `ws://127.0.0.1:${wire.port}/ws/browser-signal`, { stores });
  const pages = [];
  for (let n = 0; n < MOST_PAGES; n += 1) pages.push(await open());
  await readBy(...pages);
  assert.ok(pages.every(({ readyState }) => readyState === 1));

  const late = await open();
  const closed = await Promise.race([late.ended, readBy(late).then(() => "it stays open")]);
  assert.deepEqual(closed, [1013, "server full"]);
  await wire.until(() => wire.lines("[signal] refused").length > 0, "the line of the refused page");
  assert.deepEqual(wire.lines("[signal] refused"), [`[signal] refused: full open=${MOST_PAGES} limit=${MOST_PAGES}`]);
  await readBy(...pages);
  assert.ok(pages.every(({ readyState }) => readyState === 1));

  pages[0].close();
  await pages[0].ended;
  // The server has written the number of its page sockets anew, so the place is free.
  await wire.until(() => wire.lines("[sync] stores ").at(-1)?.includes(` sockets=${MOST_PAGES - 1} `), "the free place");
  const page = new ConnectingPage();
  await open(page);
  page.offersTo("no-such-proxy");
  await wire.until(() => page.facts.proxyConnected === false, "the server's word to the page that took the place");
  // The one too many was at no time among the sockets.
  assert.deepEqual(wire.lines("[sync] stores ").filter((line) => line.includes(` sockets=${MOST_PAGES + 1} `)), []);
});

// A refused socket waits for its client's close frame too.

/** Each new refused socket has the code while fewer than `MAX_CLOSING` wait, and the next is ended without a close frame. */
function refusesWithinTheBound(connect) {
  const { MAX_CLOSING } = storeSocket;
  assert.equal(typeof MAX_CLOSING, "number", "store-socket.js exports MAX_CLOSING");
  for (let waiting = 1; waiting <= MAX_CLOSING; waiting += 1) {
    const refused = connect(waiting);
    assert.deepEqual([refused.closes, refused.terminations], [FULL, 0], `refused socket ${waiting}`);
  }
  const late = connect(MAX_CLOSING + 1);
  assert.deepEqual([late.closes, late.terminations], [[], 1], "one more than the bound");
}

test("proxies refused for want of a place take places among the closing sockets, and one more is ended at once", { ...BOUND }, (t) => {
  const { connect, connectMany } = setup(t);
  connectMany(MOST_PROXIES);
  refusesWithinTheBound((n) => connect(`late-${n}`));
});

test("pages refused for want of a place take places among the closing sockets, and one more is ended at once", { ...BOUND }, (t) => {
  t.mock.method(console, "log", () => {});
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now: Date.now, isConnected: () => true,
    onOffersChanged() {}, onSocketsChanged() {} });
  const sockets = [];
  t.after(() => {
    pageStores.closeAll(1012, "server restart");
    for (const socket of sockets) socket.ends();
  });
  const opens = () => {
    const socket = tunnelSocket();
    sockets.push(socket);
    pageStores.opened(socket);
    return socket;
  };
  for (let page = 0; page < MOST_PAGES; page += 1) opens();
  refusesWithinTheBound(opens);
});

// A tunnel that is closing still holds its socket.

test("a tunnel that is closing keeps its proxy's place until its close, and a new tunnel of that proxy is taken", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany } = setup(t);
  const proxies = connectMany(MOST_PROXIES);
  // As `ws` leaves a socket after a close frame or a protocol error, until the `close` event.
  for (const { socket } of proxies) socket.readyState = 2;
  assert.deepEqual(connect("one-more").closes, FULL);
  const renewal = connect(proxies[0].id);
  assert.deepEqual([renewal.closes, tunnelServer.isConnected(proxies[0].id)], [[], true]);
  proxies[1].socket.ends();
  const next = connect("one-after");
  assert.deepEqual([next.closes, tunnelServer.isConnected("one-after")], [[], true]);
});

// A release closes everyone at once.

test("the close of all tells each of 300 pages and 100 tunnels its code", { ...BOUND }, (t) => {
  const { tunnelServer, connect, connectMany } = setup(t);
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now: Date.now, isConnected: () => true,
    onOffersChanged() {}, onSocketsChanged() {} });
  const pages = Array.from({ length: MOST_PAGES }, () => {
    const socket = tunnelSocket();
    t.after(() => { socket.ends(); });
    handleWsBrowserSignal(socket, {}, { pageStores });
    return socket;
  });
  const tunnels = connectMany(MOST_PROXIES).map(({ socket }) => socket);

  pageStores.closeAll(1012, "server restart");
  tunnelServer.closeAll(1012, "server restart");

  const sockets = [...pages, ...tunnels];
  const told = sockets.filter(({ closes, terminations }) => closes.length === 1 && closes[0].code === 1012 && terminations === 0);
  assert.deepEqual([told.length, sockets.filter(({ terminations }) => terminations > 0).length], [MOST_PAGES + MOST_PROXIES, 0]);
  // They are as many as may wait: the closing tunnels keep their places, and a proxy refused now is ended at once.
  const late = connect("one-more");
  assert.deepEqual([late.closes, late.terminations], [[], 1]);
});
