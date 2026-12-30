/**
 * @file A message that arrives in very many pieces is refused (`websocket-messages`): `ws` keeps each piece of a message it has
 * not read whole. `server.js` runs in a child process, its clients are on 127.0.0.1. No torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { MAX_MESSAGE_BYTES } from "@torrent-tv/contract/envelope.js";
import { silentClient } from "./fixtures/silent-client.js";
import { clientOf, readBy, startSignalling } from "./fixtures/signalling-wire.js";

const WIRE_BOUND = { timeout: 60_000 };
/** The most fragments of one message: the largest message in pieces of 1 KiB. */
const MAX_FRAGMENTS = MAX_MESSAGE_BYTES / 1024;
/** The most pieces in which the bytes of a frame may wait: pieces of 512 bytes, under the 536 of the default TCP segment over IPv4. */
const MAX_CHUNKS = MAX_MESSAGE_BYTES / 512;
/** A message of the largest size that the contract reads and drops with a line, so that taking it is seen. */
const LARGEST = Buffer.from("{}".padEnd(MAX_MESSAGE_BYTES));
/** The head of a text frame of the largest size, with a mask that leaves its bytes as they are. */
const HEAD = [0x81, 0xff, 0, 0, 0, 0, 0, 0x04, 0, 0, 0, 0, 0, 0];
const DROPPED = /^\[contract\] dropped type=- reason=type path=\/type from=page-[0-9a-f]{8}$/;

/** These bytes in this many pieces of nearly the same size. */
const piecesOf = (bytes, count) => Array.from({ length: count },
  (_, n) => bytes.subarray(Math.floor((n * bytes.length) / count), Math.floor(((n + 1) * bytes.length) / count)));
/** Long enough for the server to read what was sent before the next is sent. */
const aPause = () => new Promise((resolve) => { setTimeout(resolve, 1); });

/** A page socket of the server over bytes of TCP, with the head of one frame sent. */
async function rawPage(t, wire) {
  const client = await silentClient(wire.port, "/ws/browser-signal");
  t.after(() => { client.destroy(); });
  client.send(HEAD);
  await aPause();
  return client;
}

/** A page socket of the server over `ws`, and one message of the largest size sent on it in this many fragments. */
async function inFragments(t, wire, count) {
  const client = await clientOf(t, `ws://127.0.0.1:${wire.port}/ws/browser-signal`);
  piecesOf(LARGEST, count).forEach((piece, n) => { client.send(piece, { binary: false, fin: n === count - 1 }); });
  return client;
}

test("a message of the largest size in 256 fragments is taken", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const client = await inFragments(t, wire, MAX_FRAGMENTS);
  await wire.until(() => wire.lines("[contract] dropped").length === 1, "the message");
  assert.match(wire.lines("[contract] dropped")[0], DROPPED);
  assert.equal(client.readyState, 1);
});

test("a message in 257 fragments closes its socket with 1008", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const client = await inFragments(t, wire, MAX_FRAGMENTS + 1);
  const end = await Promise.race([client.ended, readBy(client).then(() => "it stays open")]);
  assert.deepEqual(end, [1008, ""]);
  assert.deepEqual(wire.lines("[contract] dropped"), []);
});

test("a message of the largest size whose bytes arrive in up to 512 pieces is taken", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const client = await rawPage(t, wire);
  // The head is read already, so these are all the pieces that wait.
  for (const piece of piecesOf(LARGEST, MAX_CHUNKS)) {
    client.send(piece);
    await aPause();
  }
  await wire.until(() => wire.lines("[contract] dropped").length === 1, "the message");
  assert.match(wire.lines("[contract] dropped")[0], DROPPED);
});

test("a frame whose bytes arrive one at a time closes its socket with 1008", { ...WIRE_BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const client = await rawPage(t, wire);
  let end = null;
  void client.closed.then((frame) => { end = frame; });
  // Twice the bound: the server may read several of them as one piece, and a bound twice as large takes them all.
  for (let sent = 0; sent < 2 * MAX_CHUNKS && !end; sent += 1) {
    client.send([0x20]);
    await aPause();
  }
  await wire.until(() => end !== null, "the close of the socket");
  assert.deepEqual(end, { code: 1008, reason: "" });
});
