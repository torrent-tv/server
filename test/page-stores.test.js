/**
 * @file The server between the pages that connect and their proxies (torrent-tv/meta#574, stage 5; `signalling-stores`): the
 * offers a proxy gets, whose answer a page gets, and the bounds and the end of an offer. `server.js` runs in a child process;
 * the proxies and the pages are `ws` clients with the contract's stores. No peer connection and no torrent.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { WebSocket, WebSocketServer } from "ws";
import { CONNECT_TIMEOUT_MS } from "../public/domain/connect-deadline.js";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createPageStores } from "../services/page-stores.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { ConnectingPage, offerTo } from "./fixtures/connecting-page.js";
import { candidateOf } from "./fixtures/page-socket.js";
import { readBy, startSignalling, until } from "./fixtures/signalling-wire.js";
import { TunnelProxy, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { later, settled } from "./fixtures/turns.js";

const BOUND = { timeout: 60_000 };
/** The most open offers of one proxy, and the most bytes of the JSON text of one (`bounds.js` of the contract). */
const MAX_OPEN = 32;
const LARGEST_OFFER = 4_000;
/** The most bytes a page socket may have queued when the server sends to it (chosen). */
const MAX_QUEUED = 65_536;
const A = "proxy-a-of-the-pool", B = "proxy-b-of-the-pool";
/** The first characters of the id as a line may hold them, bare or as a JSON text. */
const ID8 = '"?proxy-a-"?';

const offerIds = (proxy) => Object.keys(proxy.facts.offers ?? {});
const answerTo = (offerId, sdp, candidates = []) => ({ [offerId]: { offerId, description: { type: "answer", sdp }, candidates } });

/** An offer whose JSON text has this many bytes, its description of this character as far as whole ones fit. */
function offerOfSize(bytes, character = "x") {
  const offer = offerTo(A, { description: { type: "offer", sdp: "" } });
  const room = bytes - Buffer.byteLength(JSON.stringify(offer));
  const width = Buffer.byteLength(character);
  offer.description.sdp = character.repeat(Math.floor(room / width)) + "x".repeat(room % width);
  return offer;
}

/** The stores of the pages alone, in this process, with its clock and the test's timers. */
function pagesInProcess(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "log", () => {});
  let time = 1_000;
  const now = () => time;
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now, isConnected: () => true,
    onOffersChanged() {}, onSocketsChanged() {} });
  return {
    pageStores,
    /** A socket opened at this time, with the page on it. */
    open(at) {
      time = at;
      const socket = tunnelSocket();
      pageStores.opened(socket);
      const page = new ConnectingPage({ now });
      const connection = page.opened((text) => { socket.receiveText(text); }, () => {});
      const take = (message) => { later(() => { page.receive(connection, message); }); };
      for (const message of socket.sent) take(message);
      socket.on("sent", take);
      return { page, socket };
    }
  };
}

/** This many pages, opened one after another, each with an offer to this proxy that the server has read. */
async function pagesWithOffers(wire, count, proxyId = A) {
  const pages = [];
  for (let at = 0; at < count; at += 1) {
    const page = await wire.page();
    page.id = page.offersTo(proxyId);
    await readBy(page.client);
    pages.push(page);
  }
  return pages;
}

test("a page's offer is among the offers of its proxy as the page wrote it, and the proxy's answer is in the page's store", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const page = await wire.page();
  const offer = offerTo(A, { role: "control", candidates: [candidateOf("candidate:1"), candidateOf("candidate:2", "1")] });
  page.write({ offer });
  await wire.until(() => offerIds(proxy).length > 0, "the offer at the proxy");
  assert.deepEqual(proxy.facts.offers, { [offer.id]: offer });
  await wire.until(() => page.facts.proxyConnected === true, "the word that the proxy is connected");
  const answers = answerTo(offer.id, "the-answer", [candidateOf("candidate:9")]);
  proxy.write({ answers });
  await wire.until(() => page.answer !== null, "the answer at the page");
  assert.deepEqual(page.facts.answer, answers[offer.id]);
});

test("a page that changes its offer 1 000 times has one place among the offers of its proxy", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const page = await wire.page();
  const offer = offerTo(A);
  for (let change = 1; change <= 1_000; change += 1) page.write({ offer: { ...offer, candidates: [candidateOf(`candidate:${change}`)] } });
  await wire.until(() => proxy.facts.offers?.[offer.id]?.candidates[0].candidate === "candidate:1000", "the last change at the proxy");
  assert.deepEqual(new Set(proxy.valuesOf("offers").map((offers) => Object.keys(offers ?? {}).join())), new Set(["", offer.id]));
});

test("the changes of an offer that the server reads in one turn make one write of the offers", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const page = await wire.page();
  const offer = offerTo(A);
  page.write({ offer });
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  const before = proxy.seen.length;
  // One piece of the connection, so that the server reads all of it at once.
  page.client._socket.cork();
  for (let change = 1; change <= 10; change += 1) page.write({ offer: { ...offer, candidates: [candidateOf(`candidate:${change}`)] } });
  await settled();
  page.client._socket.uncork();
  await wire.until(() => proxy.facts.offers?.[offer.id]?.candidates[0]?.candidate === "candidate:10", "the last change at the proxy");
  await readBy(page.client, proxy.client);
  assert.equal(proxy.seen.length, before + 1);
});

// Whose answer a page gets.

test("an answer reaches the page only from the proxy its offer was made to", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const [asked, stranger] = [await wire.proxy(A), await wire.proxy(B)];
  const page = await wire.page();
  const id = page.offersTo(A);
  await wire.until(() => offerIds(asked).length === 1, "the offer at the proxy");
  assert.deepEqual(offerIds(stranger), []);
  stranger.write({ answers: answerTo(id, "the-stranger's-answer") });
  await readBy(stranger.client);
  asked.write({ answers: answerTo(id, "the-answer") });
  await wire.until(() => page.answer !== null, "the answer at the page");
  await readBy(stranger.client, page.client);
  assert.deepEqual(page.valuesOf("answer").filter(Boolean).map(({ description }) => description.sdp), ["the-answer"]);
});

test("an answer to an offer reaches no other page of the same proxy", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [first, second] = await pagesWithOffers(wire, 2);
  await wire.until(() => offerIds(proxy).length === 2, "both offers at the proxy");
  proxy.write({ answers: answerTo(second.id, "the-second-answer") });
  await wire.until(() => second.answer !== null, "the answer at the second page");
  await readBy(first.client);
  assert.equal(first.answer, null);
});

// A proxy without a tunnel.

test("an offer to a proxy without a tunnel waits, and the proxy has it when it registers, with nothing more from the page", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const page = await wire.page();
  let sent = 0;
  const id = page.offersTo(A);
  await wire.until(() => page.facts.proxyConnected === false, "the word that the proxy has no tunnel");
  const { send } = page.client;
  page.client.send = (text) => {
    if (text.includes("v=0 offer")) sent += 1;
    send.call(page.client, text);
  };
  const proxy = await wire.proxy(A);
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  await wire.until(() => page.facts.proxyConnected === true, "the word that the proxy is connected");
  proxy.write({ answers: answerTo(id, "the-answer") });
  await wire.until(() => page.answer !== null, "the answer at the page");
  assert.equal(sent, 0);
});

test("a page is told when its proxy loses its last tunnel, and not when it loses an older one", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  await wire.until(() => page.facts.proxyConnected === true, "the word that the proxy is connected");
  const second = await wire.tunnel(proxy);
  await readBy(second);
  proxy.client.close();
  await once(proxy.client, "close");
  await readBy(second, page.client);
  second.close();
  await wire.until(() => page.facts.proxyConnected === false, "the word that the proxy has no tunnel");
  assert.deepEqual(page.valuesOf("proxyConnected").filter((value) => value !== undefined), [true, false]);
});

test("an open offer keeps the stores of a proxy whose last tunnel closed, and they go when the page leaves", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  proxy.client.close();
  await wire.until(() => page.facts.proxyConnected === false, "the word that the proxy has no tunnel");
  assert.deepEqual(wire.lines("[sync] store dropped"), []);
  page.client.close();
  await wire.until(() => wire.lines("[sync] store dropped").length === 1, "the end of the stores");
});

test("the answer a proxy gave before a page opened another socket is given to that socket at once", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  proxy.write({ answers: answerTo(page.id, "the-answer") });
  await wire.until(() => page.answer !== null, "the answer at the page");
  // The same offer on another socket, as of a page that has read no answer.
  const again = new ConnectingPage();
  again.offersTo(A, { id: page.id });
  again.client = await wire.socket(again);
  await wire.until(() => again.answer === "the-answer", "the answer on the other socket");
  page.client.close();
  await once(page.client, "close");
  await readBy(again.client, proxy.client);
  assert.deepEqual(offerIds(proxy), [page.id], "the end of the older socket leaves the offer");
});

test("an answer written while the proxy renews its tunnel reaches the page", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  const newer = await wire.tunnel(proxy);
  proxy.write({ answers: answerTo(page.id, "the-answer") });
  proxy.client.close(1000, "replaced");
  await wire.until(() => page.answer === "the-answer", "the answer at the page");
  await readBy(newer);
  assert.deepEqual(offerIds(proxy), [page.id]);
});

// The end of an offer.

test("an offer that is taken back, or whose page leaves, is no longer among the offers", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [connected, leaves, stays] = await pagesWithOffers(wire, 3);
  await wire.until(() => offerIds(proxy).length === 3, "the offers at the proxy");
  connected.write({ offer: {} });
  leaves.client.close();
  await wire.until(() => offerIds(proxy).length === 1, "the end of the two offers");
  assert.deepEqual(offerIds(proxy), [stays.id]);
  await readBy(connected.client);
  assert.equal(connected.client.readyState, 1, "the socket of the connected page stays open");
});

test("an offer that is not taken back within the time of an attempt closes its socket, and its place is free", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const idle = await pagesWithOffers(wire, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  await wire.attemptTimePasses();
  const ends = await Promise.all(idle.map(({ client }) => client.ended));
  assert.deepEqual(new Set(ends.map(([code, reason]) => `${code} ${reason}`)), new Set(["1008 attempt over"]));
  const lines = wire.lines("[signal] attempt over");
  assert.equal(lines.length, MAX_OPEN);
  for (const line of lines) assert.match(line, new RegExp(`^\\[signal\\] attempt over proxy=${ID8}$`));
  const [next] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).join() === next.id, "the offer of the next page alone");
});

test("a page that took its offer back within the time of an attempt keeps its socket after it", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [connected, idle] = await pagesWithOffers(wire, 2);
  connected.write({ offer: {} });
  await wire.until(() => offerIds(proxy).join() === idle.id, "the end of the offer of the connected page");
  await wire.attemptTimePasses();
  assert.equal((await idle.client.ended)[0], 1008);
  await readBy(connected.client);
  assert.equal(connected.client.readyState, 1);
  assert.equal(wire.lines("[signal] attempt over").length, 1);
});

test("a page that has left, or was closed for its offer, gets no line when the time of an attempt has passed", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const tooLarge = await wire.page();
  tooLarge.write({ offer: offerOfSize(LARGEST_OFFER + 1) });
  assert.equal((await tooLarge.client.ended)[1], "offer too large");
  const [leaves, idle] = await pagesWithOffers(wire, 2);
  leaves.client.close();
  await once(leaves.client, "close");
  await readBy(idle.client);
  await wire.attemptTimePasses();
  assert.equal((await idle.client.ended)[1], "attempt over");
  assert.equal(wire.lines("[signal] attempt over").length, 1);
});

test("an offer written again after it was taken back has the time of an attempt anew", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  const offer = page.own("offer");
  page.write({ offer: {} });
  await wire.until(() => offerIds(proxy).length === 0, "the end of the offer");
  page.write({ offer });
  await wire.until(() => offerIds(proxy).length === 1, "the offer again");
  await wire.attemptTimePasses();
  await wire.until(() => page.client.readyState > 1, "the end of the attempt");
  assert.deepEqual(await page.client.ended, [1008, "attempt over"]);
});

test("the time of an attempt runs from the first writing of the offer, and the newest open socket is known", { ...BOUND }, async (t) => {
  const { pageStores, open } = pagesInProcess(t);
  assert.equal(pageStores.latestOpenedAt(), null);
  const [first, second] = [open(1_000), open(2_000)];
  assert.equal(pageStores.latestOpenedAt(), 2_000);
  const offer = offerTo(A);
  first.page.write({ offer });
  await settled();
  t.mock.timers.tick(CONNECT_TIMEOUT_MS - 1);
  first.page.write({ offer: { ...offer, candidates: [candidateOf("candidate:1")] } });
  await settled();
  assert.deepEqual(first.socket.closes, []);
  t.mock.timers.tick(1);
  assert.deepEqual(first.socket.closes, [{ code: 1008, reason: "attempt over" }]);
  pageStores.closeAll(1012, "restart");
  assert.deepEqual(second.socket.closes, [{ code: 1012, reason: "restart" }]);
  assert.deepEqual(pageStores.count(), { sockets: 0, offers: 0 });
});

test("a line about an offer holds the proxy id it names escaped", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const page = await wire.page();
  page.offersTo("proxy\nforged");
  await wire.until(() => page.facts.proxyConnected === false, "the word that the proxy has no tunnel");
  await wire.attemptTimePasses();
  await page.client.ended;
  assert.deepEqual(wire.lines("[signal] attempt over"), ["[signal] attempt over proxy=proxy\\u000afo"]);
});

test("a page that sends 30 messages that are no event has 20 lines and one that says how many more", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const page = await wire.page();
  for (let at = 0; at < 30; at += 1) page.client.send("{}");
  await readBy(page.client);
  page.client.close();
  await wire.until(() => wire.lines("[contract] dropped more=").length === 1, "the line with the number of the others");
  assert.equal(wire.lines("[contract] dropped type=").length, 20);
  assert.match(wire.lines("[contract] dropped more=")[0], /^\[contract\] dropped more=10 from=page-[0-9a-f]{8}$/);
});

// Which offers have a place.

test("an offer made late on an older socket takes no place from the 32 that have one", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const late = await wire.page();
  const pages = await pagesWithOffers(wire, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  late.offersTo(A);
  assert.deepEqual(await late.client.ended, [1013, "proxy full"]);
  await readBy(...pages.map(({ client }) => client), proxy.client);
  assert.deepEqual(offerIds(proxy).toSorted(), pages.map(({ id }) => id).toSorted());
});

test("of two sockets of one attempt the newer has the offer", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [page] = await pagesWithOffers(wire, 1);
  const again = new ConnectingPage();
  again.offersTo(A, { id: page.id, candidates: [candidateOf("candidate:2")] });
  again.client = await wire.socket(again);
  await wire.until(() => proxy.facts.offers?.[page.id]?.candidates.length === 1, "the newer offer at the proxy");
});

test("a page that opens another socket keeps its place among those that wait for a proxy", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const [oldest, ...others] = await pagesWithOffers(wire, MAX_OPEN + 1);
  const again = new ConnectingPage();
  again.offersTo(A, { id: oldest.id });
  again.client = await wire.socket(again);
  await wire.until(() => again.facts.proxyConnected === false, "the offer of the other socket");
  const proxy = new TunnelProxy({ id: A });
  await wire.tunnel(proxy);
  assert.deepEqual(await others.at(-1).client.ended, [1013, "proxy full"]);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  assert.deepEqual(offerIds(proxy).toSorted(), [oldest, ...others.slice(0, -1)].map(({ id }) => id).toSorted());
  assert.equal(oldest.client.readyState, 1);
});

test("an observed offer that has no place makes no row of its way to the proxy", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  await pagesWithOffers(wire, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  const late = await wire.page();
  late.offersTo(A, { openingTrace: true });
  assert.deepEqual(await late.client.ended, [1013, "proxy full"]);
  await readBy(proxy.client);
  assert.deepEqual(wire.lines("[actual-action-trace]"), []);
});

// The bounds.

for (const [what, second] of [
  ["another id", () => offerTo(A)],
  ["another proxy", (first) => ({ ...first, proxyId: B })]
]) {
  test(`an offer with ${what} on the same socket closes it, and reaches no proxy`, { ...BOUND }, async (t) => {
    const wire = await startSignalling(t);
    const [proxy, other] = [await wire.proxy(A), await wire.proxy(B)];
    const page = await wire.page();
    const first = offerTo(A);
    page.write({ offer: first });
    await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
    page.write({ offer: second(first) });
    assert.deepEqual(await page.client.ended, [1008, "another offer"]);
    await wire.until(() => offerIds(proxy).length === 0, "the end of the offer");
    await readBy(other.client);
    assert.deepEqual(new Set([...proxy.seen, ...other.seen].flatMap(({ offers }) => Object.keys(offers ?? {}))), new Set([first.id]));
  });
}

// One socket has one store of the page.

/** The events of `connecting.sync` this page's socket sends from now on: the last one, and a way to send another. */
function keptEvents(page) {
  const { send } = page.client;
  let last = null;
  page.client.send = (text) => {
    if (JSON.parse(text).type.endsWith(".connecting.sync")) last = text;
    send.call(page.client, text);
  };
  return { sent: () => JSON.parse(last), sendAs: (event) => { send.call(page.client, JSON.stringify(event)); } };
}

/** A sender the server must not write: a long one that no other line has a reason to hold. */
const REFUSED_SOURCE = `/viewers/refused-${"x".repeat(1_000)}`;

for (const [what, about] of [
  ["another subject", () => ({ subject: randomUUID() })],
  ["another source", () => ({ source: REFUSED_SOURCE })],
  ["another subject and source", () => ({ subject: randomUUID(), source: REFUSED_SOURCE })]
]) {
  test(`a connecting.sync with ${what} than the first of its socket closes it, and its offer leaves`, { ...BOUND }, async (t) => {
    const wire = await startSignalling(t);
    const proxy = await wire.proxy(A);
    const page = await wire.page();
    const events = keptEvents(page);
    const offer = offerTo(A);
    page.write({ offer });
    await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
    page.write({ offer: { ...offer, candidates: [candidateOf("candidate:1")] } });
    await wire.until(() => proxy.facts.offers[offer.id]?.candidates.length === 1, "a second event of the same store");
    assert.equal(page.client.readyState, 1);

    events.sendAs({ ...events.sent(), ...about() });
    const end = await Promise.race([page.client.ended, readBy(page.client).then(() => "it stays open")]);
    assert.deepEqual(end, [1008, "another store"]);
    await wire.until(() => offerIds(proxy).length === 0, "the end of the offer");
    assert.equal(wire.output().includes("refused-x"), false, "a line holds the refused source");
  });
}

test("of 1 000 offers with different ids on one socket the proxy gets at most the first", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const page = await wire.page();
  // Until the server has read the page's store the first time, what the page writes is one message, with the last offer alone.
  await wire.until(() => wire.lines("[sync] first store=").some((line) => line.includes(" type=connecting.sync ")), "the first reading of the page's store");
  const ids = Array.from({ length: 1_000 }, () => page.offersTo(A));
  assert.deepEqual(await page.client.ended, [1008, "another offer"]);
  await readBy(proxy.client);
  const got = new Set(proxy.seen.flatMap(({ offers }) => Object.keys(offers ?? {})));
  got.delete(ids[0]);
  assert.deepEqual([...got], []);
  const [next] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).join() === next.id, "the offer of the next page alone");
});

test("an offer of 4 000 bytes is taken, and one of 4 001 bytes closes the socket", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const [fits, tooLarge, wide] = [await wire.page(), await wire.page(), await wire.page()];
  const taken = offerOfSize(LARGEST_OFFER);
  fits.write({ offer: taken });
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  tooLarge.write({ offer: offerOfSize(LARGEST_OFFER + 1) });
  assert.deepEqual(await tooLarge.client.ended, [1008, "offer too large"]);
  // Fewer characters than bytes: the bytes count.
  wide.write({ offer: offerOfSize(LARGEST_OFFER + 1, "é") });
  assert.deepEqual(await wide.client.ended, [1008, "offer too large"]);
  await readBy(proxy.client, fits.client);
  assert.deepEqual(proxy.facts.offers, { [taken.id]: taken });
  assert.equal(fits.client.readyState, 1);
});

test("the 33rd offer to one proxy closes its socket with 1013, and the others and other proxies go on", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const [proxy, other] = [await wire.proxy(A), await wire.proxy(B)];
  const pages = await pagesWithOffers(wire, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  const late = await wire.page();
  late.offersTo(A);
  assert.deepEqual(await late.client.ended, [1013, "proxy full"]);
  const lines = wire.lines("[signal] refused");
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^\\[signal\\] refused: proxy full proxy=${ID8} open=32 limit=32$`));
  await pagesWithOffers(wire, 1, B);
  await wire.until(() => offerIds(other).length === 1, "an offer to another proxy");
  await readBy(...pages.map(({ client }) => client), proxy.client);
  assert.deepEqual(offerIds(proxy).toSorted(), pages.map(({ id }) => id).toSorted());
  assert.ok(pages.every(({ client }) => client.readyState === 1));
  // A place is free again as soon as one page is connected.
  pages[0].write({ offer: {} });
  await wire.until(() => offerIds(proxy).length === MAX_OPEN - 1, "a free place");
  const [next] = await pagesWithOffers(wire, 1);
  await wire.until(() => offerIds(proxy).includes(next.id), "the offer that takes the free place");
});

test("a change of one of 32 offers is no offer more", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const pages = await pagesWithOffers(wire, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  const { id, client } = pages[5];
  pages[5].write({ offer: { ...pages[5].own("offer"), candidates: [candidateOf("candidate:1")] } });
  await wire.until(() => proxy.facts.offers[id]?.candidates.length === 1, "the change at the proxy");
  assert.equal(client.readyState, 1);
});

test("when a proxy registers for which more than 32 pages wait, the 32 oldest stay", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const pages = await pagesWithOffers(wire, MAX_OPEN + 2);
  await wire.until(() => pages.every(({ facts, client }) => facts.proxyConnected === false || client.readyState > 1), "the word that the proxy has no tunnel");
  const proxy = new TunnelProxy({ id: A });
  await wire.tunnel(proxy);
  for (const late of pages.slice(MAX_OPEN)) assert.deepEqual(await late.client.ended, [1013, "proxy full"]);
  const stay = pages.slice(0, MAX_OPEN);
  await wire.until(() => offerIds(proxy).length === MAX_OPEN, "the offers at the proxy");
  assert.deepEqual(offerIds(proxy).toSorted(), stay.map(({ id }) => id).toSorted());
  assert.ok(stay.every(({ client }) => client.readyState === 1));
});

// What the server says and refuses.

test("each change of the number of proxies or of page sockets writes one line with the numbers", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const numbers = () => wire.lines("[sync] stores ").map((line) => {
    const [, ...found] = /^\[sync\] stores proxies=(\d+) sockets=(\d+) questions=(\d+) offers=(\d+) heap=\d+$/.exec(line) ?? assert.fail(line);
    return found.map(Number);
  });
  const step = async (act, expected) => {
    const before = numbers().length;
    const made = await act();
    await wire.until(() => numbers().length > before, "the line with the numbers");
    assert.deepEqual(numbers().slice(before), [expected]);
    return made;
  };
  const proxy = await step(() => wire.proxy(A), [1, 0, 0, 0]);
  const page = await step(() => wire.page(), [1, 1, 0, 0]);
  page.offersTo(A);
  await wire.until(() => offerIds(proxy).length === 1, "the offer at the proxy");
  const second = await step(() => wire.page(), [1, 2, 0, 1]);
  await step(() => { second.client.close(); }, [1, 1, 0, 1]);
  await step(() => { page.client.close(); }, [1, 0, 0, 0]);
  await step(() => { proxy.client.close(); }, [0, 0, 0, 0]);
});

test("the messages of the page and the proxy before the stores are dropped with a line, and both connections go on", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(A);
  const page = await wire.page();
  page.client.send(JSON.stringify({ type: "offer", proxyId: A, sdp: "v=0" }));
  page.client.send(JSON.stringify({ type: "candidate", proxyId: A, candidate: "candidate:1" }));
  proxy.client.send(JSON.stringify({ type: "signal", sessionId: "s", signal: { type: "answer", sdp: "v=0" } }));
  await wire.until(() => wire.lines("[contract] dropped").length === 3, "the lines of the dropped messages");
  const seen = [];
  proxy.client.on("message", (data) => { seen.push(JSON.parse(String(data)).type); });
  const id = page.offersTo(A);
  await wire.until(() => offerIds(proxy).join() === id, "the offer at the proxy");
  assert.equal(seen.includes("signal"), false);
});

// A page that does not read, and a proxy that has no tunnel.

/** The lines the server writes in this process; the timers are the test's. */
function inProcess(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lines = [];
  const keep = (...args) => { lines.push(args.join(" ")); };
  for (const level of ["debug", "log", "info", "warn", "error"]) t.mock.method(console, level, keep);
  return { lines, keep };
}

/** A socket of this page through its route, over a fake socket. */
function socketOf(pageStores, page) {
  const socket = tunnelSocket();
  handleWsBrowserSignal(socket, {}, { pageStores });
  const connection = page.opened((text) => { socket.receiveText(text); }, () => {});
  const take = (message) => { later(() => { page.receive(connection, message); }); };
  for (const message of socket.sent) take(message);
  socket.on("sent", take);
  socket.on("close", () => { page.closed(connection); });
  return socket;
}

const notReading = (queued) => new RegExp(`^\\[signal\\] page-[0-9a-f]{8}: not reading, queued=${queued} limit=${MAX_QUEUED}$`);

test("a page socket with more than the bound queued gets nothing, is ended with one line, and its offer leaves", { ...BOUND }, async (t) => {
  const { lines, keep } = inProcess(t);
  const changed = [];
  const pageStores = createPageStores({ createReader, createWriter, log: keep, now: Date.now, isConnected: () => true,
    onOffersChanged: (proxyId) => { changed.push(proxyId); }, onSocketsChanged() {} });
  const page = new ConnectingPage();
  const socket = socketOf(pageStores, page);
  const id = page.offersTo(A);
  await settled();

  socket.bufferedAmount = MAX_QUEUED;
  pageStores.answered(A, answerTo(id, "the-answer"));
  await settled();
  assert.equal(page.answer, "the-answer", "at the bound it still sends");
  assert.equal(socket.terminations, 0);

  socket.bufferedAmount = MAX_QUEUED + 1;
  const before = socket.sent.length;
  changed.length = 0;
  pageStores.answered(A, answerTo(id, "another-answer"));
  await settled();
  assert.equal(socket.sent.length, before, "above the bound it sends nothing");
  assert.deepEqual([socket.terminations, socket.closes], [1, []]);
  const found = lines.filter((line) => line.includes("not reading"));
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], notReading(MAX_QUEUED + 1));
  assert.deepEqual(pageStores.count(), { sockets: 0, offers: 0 });
  assert.deepEqual(changed, [A]);
});

test("a page whose client does not read is ended while its queue is within the bound and one answer", { timeout: 30_000 }, async (t) => {
  const lines = [];
  for (const level of ["debug", "log", "warn"]) t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  const pageStores = createPageStores({ createReader, createWriter, log: (line) => { lines.push(line); }, now: Date.now,
    isConnected: () => true, onOffersChanged() {}, onSocketsChanged() {} });
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    pageStores.closeAll(1012, "restart");
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  const accepted = once(server, "connection");
  const page = new ConnectingPage();
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => { client.terminate(); });
  client.on("error", () => {});
  page.uses(client);
  const [socket] = await accepted;
  handleWsBrowserSignal(socket, {}, { pageStores });
  const id = page.offersTo(A);
  await until(() => pageStores.count().offers === 1, "the offer at the server");

  client.pause();
  for (let change = 1; change <= 20_000 && socket.readyState === WebSocket.OPEN; change += 1) {
    pageStores.answered(A, answerTo(id, `${change} ${"x".repeat(3_000)}`));
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
    assert.ok(socket.bufferedAmount <= MAX_QUEUED + 2 * LARGEST_OFFER, `the queue has ${socket.bufferedAmount} bytes`);
  }
  await until(() => pageStores.count().sockets === 0, "the end of the socket");
  const found = lines.filter((line) => line.includes("not reading"));
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], notReading("[1-9]\\d*"));
});

/** The tunnel server and the stores of the pages in this process, wired as `server.js` wires them. */
function serverInProcess(t) {
  inProcess(t);
  const tunnelServer = createProxyTunnelServer();
  const pageStores = createPageStores({ createReader, createWriter, log: () => {}, now: Date.now,
    isConnected: (proxyId) => tunnelServer.isConnected(proxyId), onOffersChanged: (proxyId) => tunnelServer.offersChanged(proxyId),
    onSocketsChanged() {} });
  tunnelServer.setPageStores(pageStores);
  const registered = () => {
    const socket = tunnelSocket();
    tunnelServer.registerConnection(A, socket);
    return socket;
  };
  const opened = async (fields) => {
    const page = new ConnectingPage();
    const socket = socketOf(pageStores, page);
    const id = page.offersTo(A, fields);
    await settled();
    return { page, socket, id };
  };

  return { registered, opened };
}

test("a page gets the answer of the proxy that has a tunnel, and none of one that has left", { ...BOUND }, async (t) => {
  const { registered, opened } = serverInProcess(t);

  const gone = new TunnelProxy({ id: A });
  const goneSocket = gone.joins(registered());
  const broken = await opened();
  const other = await opened();
  assert.deepEqual(offerIds(gone).toSorted(), [broken.id, other.id].toSorted());
  broken.socket.ends();
  await settled();
  gone.write({ answers: answerTo(broken.id, "the-answer-of-A") });
  await settled();
  goneSocket.ends();
  await settled();
  assert.equal(other.page.facts.proxyConnected, false);

  const again = await opened({ id: broken.id });
  assert.equal(again.page.answer, null, "no answer of a proxy without a tunnel");

  const next = new TunnelProxy({ id: A });
  const nextSocket = registered();
  await settled();
  // The new process has a tunnel and has said nothing yet.
  again.page.write({ offer: { ...again.page.own("offer"), candidates: [candidateOf("candidate:1")] } });
  await settled();
  assert.equal(again.page.answer, null, "no answer of the old process beside the tunnel of the new one");
  next.joins(nextSocket);
  await settled();
  assert.ok(offerIds(next).includes(broken.id), "the new process has the offer");
  next.write({ answers: answerTo(broken.id, "the-answer-of-B") });
  await settled();
  assert.deepEqual(again.page.valuesOf("answer").filter(Boolean).map(({ description }) => description.sdp), ["the-answer-of-B"]);
});

test("a page has the answer of a proxy that came back with the store the answer is in", { ...BOUND }, async (t) => {
  const { registered, opened } = serverInProcess(t);

  const proxy = new TunnelProxy({ id: A });
  const first = proxy.joins(registered());
  const broken = await opened();
  // Another page's offer keeps the stores of the proxy while it has no tunnel.
  await opened();
  broken.socket.ends();
  await settled();
  proxy.write({ answers: answerTo(broken.id, "the-answer") });
  await settled();
  first.ends();
  await settled();

  const again = await opened({ id: broken.id });
  assert.equal(again.page.answer, null, "no answer of a proxy without a tunnel");

  const second = registered();
  await settled();
  assert.equal(again.page.answer, null, "no answer while the new tunnel has not named its store");
  proxy.joins(second);
  await settled();
  assert.equal(again.page.answer, "the-answer");
});

test("a page gets no answer while the only tunnel that carries its store is closing", { ...BOUND }, async (t) => {
  const { registered, opened } = serverInProcess(t);

  const proxy = new TunnelProxy({ id: A });
  const first = proxy.joins(registered());
  const broken = await opened();
  // Another page's offer keeps the stores of the proxy.
  await opened();
  broken.socket.ends();
  await settled();
  proxy.write({ answers: answerTo(broken.id, "the-answer") });
  await settled();
  // The server replaces the first tunnel, whose close has not arrived; the second has not named its store.
  const second = registered();
  await settled();
  assert.equal(first.readyState, 2);

  const again = await opened({ id: broken.id });
  assert.equal(again.page.answer, null);
  proxy.joins(second);
  await settled();
  assert.equal(again.page.answer, "the-answer");
});

// A close with bytes still queued.

for (const [what, code, reason, act] of [
  ["another offer", 1008, "another offer", ({ page }) => { page.offersTo(A); }],
  ["an offer too large", 1008, "offer too large", ({ page }) => {
    page.write({ offer: { ...page.own("offer"), description: { type: "offer", sdp: "x".repeat(LARGEST_OFFER) } } });
  }],
  ["another store", 1008, "another store", ({ socket }) => {
    new ConnectingPage().opened((text) => { socket.receiveText(text); }, () => {});
  }],
  ["a bad fact", 1008, "bad store", ({ page }) => {
    page.forges("offer", { ...page.own("offer"), candidates: [candidateOf("candidate:1")] }, 7);
  }],
  ["an attempt that is over", 1008, "attempt over", ({ t }) => { t.mock.timers.tick(CONNECT_TIMEOUT_MS); }],
  ["a full proxy", 1013, "proxy full", ({ pageStores, id }) => { pageStores.full(A, id, MAX_OPEN); }],
  ["the end of the server", 1012, "server restart", ({ pageStores }) => { pageStores.closeAll(1012, "server restart"); }]
]) {
  test(`a page socket closed for ${what} with a byte queued is terminated, and one with none is closed with ${code}`, { ...BOUND }, async (t) => {
    const { lines, keep } = inProcess(t);
    const pageStores = createPageStores({ createReader, createWriter, log: keep, now: Date.now, isConnected: () => true,
      onOffersChanged() {}, onSocketsChanged() {} });
    const pages = [];
    for (const queued of [0, 1]) {
      const page = new ConnectingPage();
      const socket = socketOf(pageStores, page);
      const id = page.offersTo(A);
      await settled();
      socket.bufferedAmount = queued;
      pages.push({ t, pageStores, page, socket, id, queued });
    }
    // A tick and `closeAll` end both at once, so the queues are set before the first act.
    for (const each of pages) await act(each);
    await settled();

    for (const { socket, queued } of pages) {
      assert.deepEqual([socket.terminations, socket.closes], queued ? [1, []] : [0, [{ code, reason }]], `with ${queued} bytes queued`);
    }
    assert.deepEqual(pageStores.count(), { sockets: 0, offers: 0 });
    assert.equal(pageStores.offersFor(A).size, 0);
    assert.deepEqual(lines.filter((line) => line.includes("not reading")), []);
  });
}
