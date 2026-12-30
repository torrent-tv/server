/**
 * @file The rows the server writes for the opening trace of a page (torrent-tv/meta#574, stage 5; `signalling-in-stores`): one
 * when it first puts an offer into the offers of a proxy, and one when it first gives the answer, joined by the offer's id.
 * `server.js` runs in a child process with the stores of a page and a proxy. No torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { offerTo } from "./fixtures/connecting-page.js";
import { candidateOf } from "./fixtures/page-socket.js";
import { readBy, startSignalling } from "./fixtures/signalling-wire.js";

const BOUND = { timeout: 60_000 };
const PROXY = "private-proxy-a";
const OFFER = "v=0 private-offer-fixture";
const ANSWER = "v=0 private-answer-fixture";
const CANDIDATE = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The rows of the relay in the server's output. */
const rows = (wire) => wire.lines("[actual-action-trace] ").map((line) => JSON.parse(line.slice(line.indexOf("{"))))
  .filter(({ producer, row }) => producer === "relay" && row === "Signal");
const joined = (wire) => rows(wire).map(({ phase, link }) => [phase, link]);

const traced = (fields) => offerTo(PROXY, { description: { type: "offer", sdp: OFFER }, openingTrace: true, ...fields });
const answerTo = (offerId, candidates = []) => ({ [offerId]: { offerId, description: { type: "answer", sdp: ANSWER }, candidates } });
const has = (proxy, id) => () => proxy.facts.offers?.[id] !== undefined;

test("an offer that is observed makes one row at its first way to the proxy and one at its first answer, both with the offer's id", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(PROXY);
  const page = await wire.page();
  const offer = traced();
  page.write({ offer });
  await wire.until(has(proxy, offer.id), "the offer at the proxy");
  assert.equal(proxy.facts.offers[offer.id].openingTrace, true, "the proxy is told that the page observes");
  await wire.until(() => rows(wire).length === 1, "the row of the offer");
  page.write({ offer: { ...offer, candidates: [candidateOf(CANDIDATE)] } });
  await wire.until(() => proxy.facts.offers[offer.id].candidates.length === 1, "the change at the proxy");
  proxy.write({ answers: answerTo(offer.id) });
  await wire.until(() => page.answer === ANSWER, "the answer at the page");
  proxy.write({ answers: answerTo(offer.id, [candidateOf(CANDIDATE)]) });
  await wire.until(() => page.facts.answer.candidates.length === 1, "the change at the page");
  await readBy(page.client, proxy.client);
  assert.deepEqual(joined(wire), [["signal-forward", offer.id], ["signal-answer", offer.id]]);
  const [forward, answer] = rows(wire);
  assert.match(forward.resource, UUID);
  assert.equal(answer.resource, forward.resource, "one id of the socket");
  assert.notEqual(forward.resource, offer.id);
  const written = JSON.stringify(rows(wire));
  for (const secret of [PROXY, OFFER, ANSWER, CANDIDATE, page.source]) assert.equal(written.includes(secret), false, secret);
});

test("an offer that waits for its proxy makes its row when the proxy registers", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const page = await wire.page();
  const offer = traced();
  page.write({ offer });
  await wire.until(() => page.facts.proxyConnected === false, "the word that the proxy has no tunnel");
  assert.deepEqual(rows(wire), []);
  const proxy = await wire.proxy(PROXY);
  await wire.until(has(proxy, offer.id), "the offer at the proxy");
  await wire.until(() => rows(wire).length === 1, "the row of the offer");
  assert.deepEqual(joined(wire), [["signal-forward", offer.id]]);
});

test("an answer of another proxy to an observed offer makes no row", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const [proxy, stranger] = [await wire.proxy(PROXY), await wire.proxy("private-proxy-b")];
  const page = await wire.page();
  const offer = traced();
  page.write({ offer });
  await wire.until(has(proxy, offer.id), "the offer at the proxy");
  stranger.write({ answers: answerTo(offer.id) });
  await readBy(stranger.client);
  await wire.until(() => rows(wire).length === 1, "the row of the offer");
  assert.deepEqual(joined(wire), [["signal-forward", offer.id]]);
});

test("two observed offers have a row each with an id of its own socket, and an offer that is not observed has none", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const proxy = await wire.proxy(PROXY);
  const offers = [traced(), traced({ role: "control" }), offerTo(PROXY)];
  for (const offer of offers) {
    const page = await wire.page();
    page.write({ offer });
    await wire.until(has(proxy, offer.id), "the offer at the proxy");
    proxy.write({ answers: { ...proxy.own("answers"), ...answerTo(offer.id) } });
    await wire.until(() => page.answer === ANSWER, "the answer at the page");
  }
  assert.equal(Object.hasOwn(proxy.facts.offers[offers[2].id], "openingTrace"), false);
  assert.deepEqual(joined(wire), offers.slice(0, 2).flatMap(({ id }) => [["signal-forward", id], ["signal-answer", id]]));
  assert.equal(new Set(rows(wire).map(({ resource }) => resource)).size, 2);
});
