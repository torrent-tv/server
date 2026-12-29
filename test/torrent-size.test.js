/**
 * @file What the page states of the torrent in hand when it asks for a proxy:
 * the length of the text it will send and the number of values in it
 * (torrent-tv/meta#588, criterion 10). The texts are written here by hand.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { parseTorrentBytes } from "../public/domain/torrent-parser.js";
import { TorrentSession } from "../public/domain/torrent-session.js";

const BOUND = { timeout: 5_000 };
const encode = (text) => new TextEncoder().encode(text);

// The outer dictionary, the key "info" and its dictionary, four keys and four values.
const ONE_FILE = "d4:infod6:lengthi5e4:name1:a12:piece lengthi16384e6:pieces0:ee";
// A file of the usual form: its dictionary, the keys "length" and "path", a number, a list and a text.
const FILE = "d6:lengthi1e4:pathl1:aee";
const files = (count) => `d4:infod5:filesl${FILE.repeat(count)}e4:name1:a12:piece lengthi16384e6:pieces0:ee`;
// The same torrent with one more key and its value before `info`.
const withEntry = (entry) => `d${entry}${ONE_FILE.slice(1)}`;

const valuesOf = async (text) => (await parseTorrentBytes(encode(text))).values;

test("the number of values of a torrent of one file is every string, key, integer, list and dictionary", { ...BOUND }, async () => {
  assert.equal(await valuesOf(ONE_FILE), 11);
});

for (const [what, entry, more] of [
  ["a key and its empty list", "1:ale", 2],
  ["a list counts itself and what it holds", "1:al1:bi2ee", 4],
  ["a dictionary counts itself, its keys and its values", "1:ad1:bi2ee", 4]
]) {
  test(`in the number of values, ${what}`, { ...BOUND }, async () => {
    assert.equal(await valuesOf(withEntry(entry)), 11 + more);
  });
}

test("a hundred files more give six hundred values more", { ...BOUND }, async () => {
  assert.equal(await valuesOf(files(1)), 17);
  assert.equal(await valuesOf(files(101)) - await valuesOf(files(1)), 600);
});

test("the size of a torrent file is the length of the text that is sent and its number of values", { ...BOUND }, async () => {
  const session = new TorrentSession(() => {});
  const torrentBytes = encode(files(2));
  session.openParsedTorrentDetails({ fileName: "a.torrent", torrentBytes, meta: await parseTorrentBytes(torrentBytes) });
  assert.deepEqual(session.torrentSize(), { bodyBytes: Buffer.from(torrentBytes).toString("base64").length, values: 23 });
});

test("a magnet link has no size, before its files are known and after", { ...BOUND }, () => {
  const session = new TorrentSession(() => {});
  session.openMagnetDetails({ magnetUri: `magnet:?xt=urn:btih:${"a".repeat(40)}` });
  assert.equal(session.torrentSize(), null);
  session.current.files = [{ index: 0 }];
  assert.equal(session.torrentSize(), null);
});

test("with no source there is no size", { ...BOUND }, () => {
  assert.equal(new TorrentSession(() => {}).torrentSize(), null);
});
