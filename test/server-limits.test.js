/**
 * @file The server takes a bounded number of proxies and pages (torrent-tv/meta#574, AC 5.1; `server-limits`). The proxies are
 * fake sockets over the real tunnel route, tunnel server and client store; the pages are `ws` clients of `server.js` as a child
 * process on 127.0.0.1.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createPageStores } from "../services/page-stores.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import * as storeSocket from "../services/store-socket.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, isEvent, proxySource } from "./fixtures/contract-events.js";
import { ConnectingPage } from "./fixtures/connecting-page.js";
import { CAUSES, libraryClosingServer } from "./fixtures/library-closing.js";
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

/** A proxy with a key; `proof` is its answer to a challenge and `proves` gives it on a fake socket, as this proxy or under `as`. */
function keyed() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const id = `k1-${createHash("sha256").update(raw).digest("hex")}`;
  const proof = (challenge, as = id) => {
    const text = `torrent-tv proxy tunnel v1\n${challenge.data.nonce}\n${HOST}`;
    return eventFrom(proxySource(as), "identity.proof", {
      publicKey: raw.toString("base64url"), signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
    }, { causationid: challenge.id });
  };
  return { id, proof, proves(socket, as) {
    const [challenge] = eventsOf(socket.sent, "identity.challenge");
    assert.ok(challenge, "the server sent no identity.challenge");
    socket.receive(proof(challenge, as));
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

// A tunnel in the identity challenge is none of the registered ones yet (AC 5.8).

/** The fact of a refusal of the challenge: its line says the bound. */
const REFUSED_IN_CHALLENGE = /^\[tunnel\] refused: .*limit=100$/;

/** Whether the server asks this socket for its proof and waits for it. */
const isAsked = (socket) => eventsOf(socket.sent, "identity.challenge").length === 1 && socket.closes.length === 0;
/** This many proxies with a key, each with one tunnel that has its challenge. */
const inChallenge = (connect, count) => Array.from({ length: count }, () => {
  const proxy = keyed();
  return { id: proxy.id, proxy, socket: connect(proxy.id) };
});
/** One more socket is asked for its proof, and the one after it is refused: one place was free. */
function takesExactlyOne(connect) {
  const one = connect(keyed().id);
  const next = connect(keyed().id);
  assert.ok(isAsked(one), "the free place is not taken");
  assert.deepEqual([next.closes, next.sent], [FULL, []]);
}

test("while 100 tunnels wait for their proof the next one is closed with 1013 and one line, before any message", { ...BOUND }, (t) => {
  const { tunnelServer, connect, refusals, isStored } = setup(t);
  let told = 0;
  tunnelServer.setRefusalHandler(() => { told += 1; });
  const waiting = inChallenge(connect, MOST_PROXIES);
  assert.ok(waiting.every(({ socket }) => isAsked(socket)));
  assert.deepEqual(refusals(), []);
  const late = keyed();
  const socket = connect(late.id);
  assert.deepEqual([socket.closes, socket.sent], [FULL, []]);
  assert.equal(refusals().length, 1);
  assert.match(refusals()[0], REFUSED_IN_CHALLENGE);
  // Not the number of registered tunnels: none is, and the line would say the server is empty.
  assert.match(refusals()[0], / challenged=100 /);
  assert.equal(told, 1);
  assert.deepEqual([tunnelServer.isConnected(late.id), isStored(late.id)], [false, false]);
  assert.ok(waiting.every((one) => isAsked(one.socket)));
});

test("a second tunnel of a registered proxy waits for its proof like any other", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const proxy = keyed();
  const first = connect(proxy.id);
  proxy.proves(first);
  inChallenge(connect, MOST_PROXIES);
  assert.deepEqual(connect(proxy.id).closes, FULL);
  assert.deepEqual([tunnelServer.isConnected(proxy.id), first.closes], [true, []]);
});

test("a tunnel that is registered leaves its place in the challenge, once", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const [first] = inChallenge(connect, MOST_PROXIES);
  first.proxy.proves(first.socket);
  assert.equal(tunnelServer.isConnected(first.id), true);
  takesExactlyOne(connect);
  first.socket.ends();
  assert.deepEqual(connect(keyed().id).closes, FULL);
});

test("a tunnel refused for its proof leaves its place in the challenge, once", { ...BOUND }, (t) => {
  const { connect } = setup(t);
  const [first] = inChallenge(connect, MOST_PROXIES);
  // The proof of another key under the id of this tunnel.
  keyed().proves(first.socket, first.id);
  assert.deepEqual(first.socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  takesExactlyOne(connect);
  first.socket.ends();
  assert.deepEqual(connect(keyed().id).closes, FULL);
});

test("a tunnel that proved itself to a server that has filled meanwhile leaves its place in the challenge", { ...BOUND }, (t) => {
  const { connect, connectMany } = setup(t);
  const [first] = inChallenge(connect, MOST_PROXIES);
  const [registered] = connectMany(MOST_PROXIES);
  first.proxy.proves(first.socket);
  assert.deepEqual(first.socket.closes, FULL);
  registered.socket.ends();
  takesExactlyOne(connect);
});

test("a tunnel without a proof for 10 s leaves its place in the challenge, once", { ...BOUND }, (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { connect } = setup(t);
  const [first] = inChallenge(connect, 1);
  t.mock.timers.tick(5_000);
  inChallenge(connect, MOST_PROXIES - 1);
  t.mock.timers.tick(5_000);
  assert.deepEqual(first.socket.closes, [{ code: 1008, reason: "identity proof required" }]);
  takesExactlyOne(connect);
  first.socket.ends();
  assert.deepEqual(connect(keyed().id).closes, FULL);
});

test("a tunnel that its client closes leaves its place in the challenge", { ...BOUND }, (t) => {
  const { connect } = setup(t);
  const [first] = inChallenge(connect, MOST_PROXIES);
  first.socket.ends(1000);
  takesExactlyOne(connect);
});

test("100 proxies that come back at once are all registered", { ...BOUND }, (t) => {
  const { tunnelServer, connect, refusals } = setup(t);
  const back = inChallenge(connect, MOST_PROXIES);
  for (const { proxy, socket } of back) proxy.proves(socket);
  assert.ok(back.every(({ id, socket }) => tunnelServer.isConnected(id) && socket.closes.length === 0));
  assert.deepEqual(refusals(), []);
});

test("a proxy without a key is registered while 100 tunnels wait for their proof", { ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  inChallenge(connect, MOST_PROXIES);
  assert.deepEqual(connect("without-a-key").closes, []);
  assert.equal(tunnelServer.isConnected("without-a-key"), true);
});

for (const [cause, bytes] of CAUSES) {
  test(`a tunnel in the challenge that ws closes for ${cause} leaves its place at its close`, { ...BOUND }, async (t) => {
    const { tunnelServer, clientsStore, connect } = setup(t);
    const library = await libraryClosingServer(t);
    inChallenge(connect, MOST_PROXIES - 1);
    let client;
    const socket = await library.closing(bytes, (accepted, its) => {
      client = its;
      handleWsProxyTunnel(accepted, { headers: { "x-proxy-id": keyed().id } }, { tunnelServer, clientsStore, serverToken: "", publicHost: HOST });
    });
    // It is closing and not closed: its place is held.
    assert.deepEqual(connect(keyed().id).closes, FULL);
    const closed = once(socket, "close");
    client.destroy();
    await closed;
    takesExactlyOne(connect);
  });
}

// The same on a running server.

/** A tunnel to the running server: `challenged` resolves with the challenge, `registered` with the first message of its store. */
async function tunnelTo(t, wire, proxy) {
  const challenged = Promise.withResolvers();
  const registered = Promise.withResolvers();
  const client = await clientOf(t, `ws://127.0.0.1:${wire.port}/ws/proxy-tunnel`, {
    headers: { "x-proxy-id": proxy.id },
    stores: { uses: (socket) => { socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (isEvent(message, "identity.challenge")) challenged.resolve(message);
      if (isEvent(message, "server.sync")) registered.resolve("registered");
    }); } }
  });
  return { proxy, client, challenged: challenged.promise, registered: registered.promise };
}

test("on a running server 100 proxies that come back at once are asked, the next is closed with 1013, and all 100 are registered", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t, { env: { SERVER_PUBLIC_HOST: HOST } });
  const back = await Promise.all(Array.from({ length: MOST_PROXIES }, () => tunnelTo(t, wire, keyed())));
  const challenges = await Promise.all(back.map((one) => Promise.race([one.challenged, one.client.ended])));
  assert.ok(challenges.every((challenge) => !Array.isArray(challenge)), "a proxy that came back was closed");

  const late = await tunnelTo(t, wire, keyed());
  assert.deepEqual(await late.client.ended, [1013, "server full"]);
  await wire.until(() => wire.lines("[tunnel] refused").length === 1, "the line of the refusal");
  assert.deepEqual(wire.lines("[tunnel] refused"), ["[tunnel] refused: full challenged=100 limit=100"]);

  back.forEach(({ proxy, client }, n) => { client.send(JSON.stringify(proxy.proof(challenges[n]))); });
  const ends = await Promise.all(back.map((one) => Promise.race([one.registered, one.client.ended])));
  assert.deepEqual(ends.filter((end) => end !== "registered"), []);
  await wire.until(() => wire.lines("[tunnel] Proxy connected:").length === MOST_PROXIES, "the lines of the registrations");
});
