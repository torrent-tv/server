/**
 * @file What the server asks a proxy about a file is an entry in its store that ends (torrent-tv/meta#574, stage 5, criteria 5.1
 * and 5.5; `proxy-stores`). The tests ask as the page does, by the route `can-serve`; the tunnel route, the tunnel server and
 * the client store are real, the sockets are fakes, and the proxy's side of the stores is the contract's.
 */

import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsCanServePost } from "../routes/api/proxy-clients/can-serve/post.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { offerTo } from "./fixtures/connecting-page.js";
import { TunnelProxy, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 10_000 };
/** The time of ten thousand questions; it only turns a hang into a failure. */
const MANY_BOUND = { timeout: 120_000 };
/** How long a question stays without a verdict, and how many a proxy has open (`design.md`). */
const QUESTION_MS = 2_000;
const MOST_OPEN = 32;

/** The eight fields of a question. */
const FILE = { width: 1920, height: 1080, fps: 25, bitrateKbps: 8_000, codec: "hevc", bitDepth: 10, sourceKey: "torrent:abc", fileIndex: 3 };
const CAN = { copy: [1080], transcode: [720] };

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lines = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  const tunnelServer = createProxyTunnelServer();
  const deps = { tunnelServer, clientsStore: createProxyClientsStore() };
  const app = Fastify();
  app.post("/can-serve", async (req, reply) => handleApiProxyClientsCanServePost(req, reply, deps));
  t.after(() => app.close());
  return {
    tunnelServer,
    storeLines: () => lines.filter((line) => line.startsWith("[sync] stores ")),
    /** The lines about a question of this kind, an id in them with its quotes or without. */
    linesOf: (kind) => lines.filter((line) => line.startsWith(`[sync] question ${kind} `)).map((line) => line.replaceAll('"', "")),
    async connect(proxy) {
      const socket = tunnelSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": proxy.id, "x-proxy-base-url": "http://192.168.1.5:3000" } }, { ...deps, serverToken: "" });
      proxy.joins(socket);
      await settled();
      return socket;
    },
    /** Asks as the page; `reply` is null until the server has answered. Every message on the way has arrived. */
    async asks(mediaInfo = FILE) {
      const asked = { reply: null };
      app.inject({ method: "POST", url: "/can-serve", payload: { mediaInfo } })
        .then((response) => { asked.reply = { status: response.statusCode, ...response.json() }; });
      await settled();
      return asked;
    }
  };
}

const served = (...clients) => ({ status: 200, asked: 1, clients: clients.map((id) => ({ id })) });

test("a proxy is asked with the eight fields and nothing else, and its verdict names it", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy();
  await connect(proxy);
  const asked = await asks({ ...FILE, audioTracks: [{ language: "en" }], container: "matroska", durationSeconds: 60 });
  assert.deepEqual(Object.values(proxy.facts.questions ?? {}), [FILE]);
  assert.equal(asked.reply, null, "nothing is answered before the verdict");
  proxy.answers(CAN);
  await settled();
  assert.deepEqual(asked.reply, served("proxy-1"));
});

test("a file of which only the picture's size is known is asked about", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy();
  await connect(proxy);
  await asks({ width: 1280, height: 720 });
  const known = Object.values(proxy.facts.questions ?? {}).map((question) => Object.entries(question).filter(([, value]) => value !== null));
  assert.deepEqual(known, [[["width", 1280], ["height", 720]]]);
});

for (const [verdict, isNamed] of [
  [{ copy: [1080], transcode: [] }, true], [{ copy: [], transcode: [480] }, true], [{ copy: [], transcode: [] }, false], [null, false]
]) {
  test(`a proxy whose verdict is ${JSON.stringify(verdict)} is ${isNamed ? "" : "not "}named, and its question leaves`, { ...BOUND }, async (t) => {
    const { connect, asks } = setup(t);
    const proxy = new TunnelProxy({ verdict });
    await connect(proxy);
    const { reply } = await asks();
    assert.deepEqual(reply, isNamed ? served("proxy-1") : served());
    assert.deepEqual([proxy.timesAsked, proxy.questions], [1, []]);
  });
}

test("a question without a verdict ends after two seconds with one line, and a verdict after that changes nothing", { ...BOUND }, async (t) => {
  const { connect, asks, linesOf } = setup(t);
  const proxy = new TunnelProxy({ id: "proxy-with-a-long-id" });
  await connect(proxy);
  const asked = await asks();
  const [id] = proxy.questions;
  assert.ok(id, "the proxy is asked");
  t.mock.timers.tick(QUESTION_MS - 1);
  await settled();
  assert.deepEqual([asked.reply, proxy.questions, linesOf("unanswered")], [null, [id], []]);
  t.mock.timers.tick(1);
  await settled();
  assert.deepEqual([asked.reply, proxy.questions], [served(), []]);
  const line = [`[sync] question unanswered proxy=proxy-wi ms=${QUESTION_MS}`];
  assert.deepEqual(linesOf("unanswered"), line);

  proxy.write({ verdicts: { [id]: CAN } });
  await settled();
  const next = await asks();
  assert.equal(next.reply, null, "the late verdict ends no other question");
  proxy.answers(CAN);
  await settled();
  assert.deepEqual(next.reply, served(proxy.id));
  assert.deepEqual(linesOf("unanswered"), line);
});

test("a question that has its verdict writes no line when its two seconds have passed", { ...BOUND }, async (t) => {
  const { connect, asks, linesOf } = setup(t);
  await connect(new TunnelProxy({ verdict: CAN }));
  assert.deepEqual((await asks()).reply, served("proxy-1"));
  t.mock.timers.tick(QUESTION_MS);
  await settled();
  assert.deepEqual([linesOf("unanswered"), linesOf("refused")], [[], []]);
});

test("a question ends at once, without a verdict, when the last tunnel of its proxy closes", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy();
  const first = await connect(proxy);
  const second = await connect(proxy);
  const asked = await asks();
  assert.equal(proxy.questions.length, 1);
  first.ends(1000, "replaced");
  await settled();
  assert.equal(asked.reply, null, "one tunnel is still open");
  second.ends();
  await settled();
  assert.deepEqual(asked.reply, served());
});

test("a proxy that comes back after its last tunnel has closed has no question of before", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const before = new TunnelProxy();
  const tunnel = await connect(before);
  await asks();
  assert.equal(before.questions.length, 1);
  tunnel.ends();
  await settled();
  const after = new TunnelProxy();
  await connect(after);
  assert.deepEqual([after.first !== null, after.questions], [true, []]);
  await asks();
  assert.equal(after.questions.length, 1);
});

for (const closesFirst of [false, true]) {
  test(`a question asked before a renewal ends with the verdict that comes ${closesFirst ? "after the earlier tunnel closed" : "with both tunnels open"}`,
    { ...BOUND }, async (t) => {
      const { connect, asks } = setup(t);
      const proxy = new TunnelProxy();
      const first = await connect(proxy);
      const asked = await asks();
      const open = proxy.questions;
      assert.equal(open.length, 1);
      await connect(proxy);
      if (closesFirst) first.ends(1000, "replaced");
      await settled();
      assert.deepEqual([asked.reply, proxy.questions], [null, open], "the question stays");
      proxy.answers(CAN);
      await settled();
      assert.deepEqual([asked.reply, proxy.questions], [served("proxy-1"), []]);
    });
}

test("a verdict on a question of another proxy ends nothing", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const [asked, stranger] = [new TunnelProxy(), new TunnelProxy({ id: "proxy-2", verdict: null })];
  await connect(asked);
  await connect(stranger);
  const question = await asks();
  const [id] = asked.questions;
  assert.ok(id, "the proxy is asked");
  stranger.write({ verdicts: { [id]: { copy: [], transcode: [] } } });
  await settled();
  assert.deepEqual([question.reply, asked.questions], [null, [id]]);
  asked.answers(CAN);
  await settled();
  assert.deepEqual(question.reply, { status: 200, asked: 2, clients: [{ id: "proxy-1" }] });
});

test("a proxy with 32 open questions is asked no other, with one line, and the page gets 503 when it is the only one", { ...BOUND }, async (t) => {
  const { connect, asks, linesOf } = setup(t);
  const proxy = new TunnelProxy({ id: "proxy-with-a-long-id" });
  await connect(proxy);
  const open = [];
  for (let n = 0; n < MOST_OPEN; n += 1) open.push(await asks({ ...FILE, fileIndex: n }));
  assert.equal(proxy.questions.length, MOST_OPEN);
  assert.deepEqual(linesOf("refused"), []);

  assert.equal((await asks()).reply?.status, 503);
  assert.deepEqual(linesOf("refused"), [`[sync] question refused proxy=proxy-wi open=${MOST_OPEN} limit=${MOST_OPEN}`]);
  assert.equal(proxy.questions.length, MOST_OPEN);
  assert.ok(open.every(({ reply }) => reply === null), "the 32 stay open");

  proxy.answers(CAN);
  await settled();
  assert.deepEqual(open.map(({ reply }) => reply), open.map(() => served(proxy.id)));
  const next = await asks();
  assert.equal(proxy.questions.length, 1, "there is room again");
  proxy.answers(CAN);
  await settled();
  assert.deepEqual(next.reply, served(proxy.id));
});

test("a proxy at its bound counts as one that did not answer while another can be asked, and two at theirs give 503", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const full = new TunnelProxy({ id: "proxy-full" });
  await connect(full);
  for (let n = 0; n < MOST_OPEN; n += 1) await asks({ ...FILE, fileIndex: n });
  assert.equal(full.questions.length, MOST_OPEN);
  const other = new TunnelProxy({ id: "proxy-other" });
  const tunnel = await connect(other);
  const asked = await asks();
  other.answers(CAN);
  await settled();
  assert.deepEqual(asked.reply, { status: 200, asked: 2, clients: [{ id: "proxy-other" }] });
  assert.equal(tunnel.closes.length, 0);

  for (let n = 0; n < MOST_OPEN; n += 1) await asks({ ...FILE, fileIndex: n });
  assert.equal(other.questions.length, MOST_OPEN);
  assert.equal((await asks()).reply?.status, 503);

  // One that was asked and gave no verdict is still one that was asked.
  const leaving = await connect(new TunnelProxy({ id: "proxy-leaves" }));
  const unanswered = await asks();
  leaving.ends();
  await settled();
  assert.deepEqual(unanswered.reply, { status: 200, asked: 3, clients: [] });
});

test("a question above 4 000 bytes is not asked, and the proxy counts as one that did not answer", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy({ verdict: CAN });
  const socket = await connect(proxy);
  assert.deepEqual((await asks({ ...FILE, codec: "x".repeat(4_000) })).reply, served());
  assert.deepEqual([proxy.timesAsked, socket.closes], [0, []]);
  assert.deepEqual((await asks()).reply, served("proxy-1"), "the next question is asked");
});

test("a description without a width and a height that are numbers is answered 400, and nobody is asked", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy({ verdict: CAN });
  await connect(proxy);
  const wrong = [undefined, null, "720", {}, [720], true].flatMap((value) => [{ ...FILE, width: value }, { ...FILE, height: value }]);
  const statuses = [];
  for (const mediaInfo of wrong) statuses.push((await asks(mediaInfo)).reply?.status);
  assert.deepEqual(statuses, wrong.map(() => 400));
  assert.equal(proxy.timesAsked, 0);
});

test("ten thousand questions leave at most one byte more in both stores than one", { ...MANY_BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy({ verdict: CAN });
  await connect(proxy);
  assert.deepEqual((await asks()).reply, served("proxy-1"));
  const afterOne = proxy.storeBytes;
  for (let n = 1; n < 10_000; n += 1) await asks();
  assert.equal(proxy.questions.length, 0);
  const more = proxy.storeBytes.map((bytes, index) => bytes - afterOne[index]);
  assert.ok(more.every((bytes) => bytes <= 1), `more bytes: ${more}`);
});

/** A string of this character that makes the JSON text of the value around it `bytes` long, as far as whole ones fit. */
function filled(bytes, around, character = "x") {
  const room = bytes - Buffer.byteLength(JSON.stringify(around("")));
  const width = Buffer.byteLength(JSON.stringify(character)) - 2;
  return around(character.repeat(Math.floor(room / width)) + "x".repeat(room % width));
}

test("a verdicts fact without the id of an open question does not end it", { ...BOUND }, async (t) => {
  const { connect, asks } = setup(t);
  const proxy = new TunnelProxy();
  await connect(proxy);
  const first = await asks();
  const [id] = proxy.questions;
  const second = await asks();
  proxy.write({ verdicts: { [id]: CAN } });
  await settled();
  assert.deepEqual([first.reply, second.reply], [served("proxy-1"), null]);
});

test("the line with the numbers counts the open questions of all proxies", { ...BOUND }, async (t) => {
  const { connect, asks, storeLines } = setup(t);
  await connect(new TunnelProxy());
  await asks();
  await asks();
  await connect(new TunnelProxy({ id: "proxy-2" }));
  assert.match(storeLines().at(-1), /^\[sync\] stores proxies=2 sockets=0 questions=2 offers=0 heap=\d+$/);
});

// The one store of the server holds the offers and the questions, and it has room for one message.

/** The open offers as the pages would give them, and the ids that were told that the proxy has no place for them. */
function pagesOf(tunnelServer) {
  const pages = { open: new Map(), refused: [] };
  tunnelServer.setPageStores({
    offersFor: () => new Map(pages.open),
    offered() {},
    full(_proxyId, id) {
      pages.refused.push(id);
      pages.open.delete(id);
    },
    answered() {},
    proxyChanged() {},
    count: () => ({ sockets: pages.open.size, offers: pages.open.size })
  });
  return pages;
}

/** An offer of 4 000 bytes of which the store holds nearly twice as many. */
const largeOffer = (id) => filled(4_000, (sdp) => offerTo("proxy-1", { id, description: { type: "offer", sdp } }), "\\");
/** A file with the longest texts the contract takes, of which the store holds four times as many bytes. */
const LARGE_FILE = { ...FILE, codec: "\\".repeat(256), sourceKey: "\\".repeat(256) };

test("offers for which the store has no room are told that the proxy is full, and the others are written", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, asks } = setup(t);
  const pages = pagesOf(tunnelServer);
  const proxy = new TunnelProxy();
  await connect(proxy);
  for (let n = 0; n < MOST_OPEN; n += 1) await asks(LARGE_FILE);
  assert.equal(proxy.questions.length, MOST_OPEN);
  const small = offerTo(proxy.id);
  const ids = [small.id];
  pages.open.set(small.id, small);
  for (let n = 1; n < MOST_OPEN; n += 1) {
    const offer = largeOffer(offerTo(proxy.id).id);
    ids.push(offer.id);
    pages.open.set(offer.id, offer);
  }
  tunnelServer.offersChanged(proxy.id);
  await settled();
  const written = Object.keys(proxy.facts.offers ?? {});
  assert.ok(written.length > 0 && pages.refused.length > 0, `written ${written.length}, refused ${pages.refused.length}`);
  assert.deepEqual([...written, ...pages.refused].toSorted(), ids.toSorted());

  // One that has grown gives way, and not one that stands in the store unchanged.
  const before = pages.refused.length;
  pages.open.set(small.id, largeOffer(small.id));
  tunnelServer.offersChanged(proxy.id);
  await settled();
  assert.deepEqual(pages.refused.slice(before), [small.id]);
  assert.deepEqual(Object.keys(proxy.facts.offers).toSorted(), written.filter((id) => id !== small.id).toSorted());
});

test("a question for which the store has no room is not asked, then or later", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, asks } = setup(t);
  const pages = pagesOf(tunnelServer);
  const proxy = new TunnelProxy();
  await connect(proxy);
  for (let n = 0; n < MOST_OPEN; n += 1) {
    const offer = largeOffer(offerTo(proxy.id).id);
    pages.open.set(offer.id, offer);
  }
  tunnelServer.offersChanged(proxy.id);
  await settled();
  let refused = null;
  for (let n = 0; n < MOST_OPEN && !refused; n += 1) {
    const asked = await asks(LARGE_FILE);
    if (asked.reply) refused = asked;
  }
  assert.deepEqual(refused?.reply, served(), "a question had no room");
  const open = proxy.questions.length;
  pages.open.clear();
  tunnelServer.offersChanged(proxy.id);
  await settled();
  await asks();
  assert.equal(proxy.questions.length, open + 1);
});
