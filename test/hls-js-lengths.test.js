import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hlsWorker } from "./fixtures/hls-worker.js";
import { box, fragment, initSegment, listedFragment, mdat, moof, tfhd, traf, trun, words } from "./fixtures/mp4-fragment.js";
import { continued, ordinary, picture, pictureAroundEmpty, pictureOfSplitHeader, pictureWithDecodeTime, piece, shortPes, sound,
  withoutTables } from "./fixtures/mpeg-ts.js";
import { boundUnitReads } from "../utils/hls-js-file.js";

// What the worker of hls.js does with one fragment follows the length of the fragment, whatever times and lengths it
// states (torrent-tv/meta#588). `unchanged` is the installed file, `served` the one the server makes of it. The work is
// counted, not timed; a reading that would not end is ended by the fixture and throws.
const installed = readFileSync(new URL("../node_modules/hls.js/dist/hls.min.js", import.meta.url), "utf8");
const changed = boundUnitReads(installed);
// A worker of its own for each fragment: it keeps the clock of the one before.
const unchanged = (...fragment) => hlsWorker(installed)(...fragment);
const served = (...fragment) => hlsWorker(changed)(...fragment);
const BOUND = { timeout: 30_000 };
const TURN = 2 ** 33;

// Two tracks' runs over one sample, a caption unit and a picture unit, so that each run gives a caption with its time.
const CAPTIONED = Buffer.from([0, 0, 0, 20, 6, 4, 16, 181, 0, 49, 0x47, 0x41, 0x39, 0x34, 3, 0x41, 0xff, 0xfc, 0x20, 0x20, 0xff, 0x80,
  0x55, 0x55, 0, 0, 0, 4, 1, 2, 3, 4]);
/** An init segment that counts `timescale` ticks in a second. */
function initOf(timescale) {
  const bytes = initSegment();
  bytes.writeUInt32BE(timescale, bytes.indexOf("mdhd") + 16);
  return bytes;
}
const tfdtOf = ticks => box("tfdt", [words(0x01000000, Math.floor(ticks / 2 ** 32), ticks % 2 ** 32)]);
/** A fragment whose first run begins at `first` and whose second at `second`, in ticks of the init segment. */
function captionedAt(first, second) {
  const build = offset => moof([first, second].map(ticks => traf([tfhd(), tfdtOf(ticks),
    trun({ flags: 0xf01, rows: [[1, CAPTIONED.length, 0x02000000, 0]], offset })])));
  return Buffer.concat([build(build(0).length + 8), mdat(CAPTIONED)]);
}
const pictures = (...ticks) => piece(...ticks.map(picture));
/** Four pictures, 9000 ticks from the start of the clock. */
const FOUR = pictures(9_000, 12_000, 15_000, 18_000);

/** A valid fragment after an event at tick 1 that lasts 1 tick, of a clock with `timescale` ticks in a second. */
const eventOf = timescale => Buffer.concat([
  box("emsg", [words(0x01000000, timescale, 0, 1, 1, 1), Buffer.from("https://aomedia.org/emsg/ID3\0\0")]), listedFragment(2, 64)]);

for (const [name, init, bytes, position, near] of [
  ["a run that begins at 2^60 s", initOf(1), captionedAt(0, 2 ** 60), 0, captionedAt(0, 0)],
  ["a run that begins at 2^63 s", initOf(1), captionedAt(0, 2 ** 63), 0, captionedAt(0, 0)],
  ["an event with a timescale of 0", initSegment(), eventOf(0), 0, eventOf(90_000)],
  ["an MPEG-TS piece at 1e12 s of the film", null, FOUR, 1e12, FOUR],
  ["an MPEG-TS piece at 1e6 s of the film", null, FOUR, 1e6, FOUR]
]) {
  test(`${name} is read, and its times are not walked to the film's position`, BOUND, () => {
    const { comparisons, messages } = served(init, bytes, { position });
    assert.match(messages, /"nb":\d/, "the media is remuxed");
    // One that finds the time far and one for its step, where a near time takes one.
    const usual = served(init, near).comparisons;
    assert.ok(comparisons <= 2 * usual, `${comparisons} comparisons; ${usual} for times at the position`);
  });
}

for (const [name, init, bytes, position, turned] of [
  ["no turn of the clock between them", initOf(1), captionedAt(0, 90_000), 0, false],
  ["one turn between them, the second above", initOf(1), captionedAt(0, TURN + 7), 0, true],
  ["one turn between them, the second below", initOf(1), captionedAt(TURN + 7, 0), 0, true],
  ["half a turn between them", initOf(1), captionedAt(0, TURN / 2), 0, false],
  ["one tick more than half a turn between them", initOf(1), captionedAt(0, TURN / 2 + 1), 0, true],
  ["four turns between them", initOf(1), captionedAt(0, 4 * TURN + 7), 0, true],
  ["a turn of the clock inside an MPEG-TS piece", null, pictures(TURN - 6_000, TURN - 3_000, 0, 3_000), 0, true],
  ["the film one turn further, MPEG-TS", null, FOUR, (TURN + 9_000) / 90_000, true],
  ["the film about a thousand turns further, MPEG-TS", null, FOUR, 1e8, true]
]) {
  test(`times with ${name}: brought to the film's position as by the unchanged file`, BOUND, () => {
    const before = unchanged(init, bytes, { position });
    assert.match(before.messages, /"nb":\d/, "the media is remuxed");
    const within = unchanged(init, init === null ? FOUR : captionedAt(0, 0)).comparisons;
    assert.equal(before.comparisons > within, turned, `${before.comparisons} comparisons, ${within} without a turn`);
    assert.equal(served(init, bytes, { position }).messages, before.messages);
  });
}

/** A fragment of one sample, a unit of messages. */
function withMessages(...body) {
  const unit = Buffer.from([6, ...body]);
  const media = Buffer.concat([words(unit.length), unit]);
  return fragment({ runs: [{ flags: 0xf01, rows: [[3750, media.length, 0x02000000, 0]] }] }, media);
}
/** A user-data message: its type, its length and what it holds. */
const message = (...body) => [5, body.length, ...body];
const INNER = message(...Array(20).fill(0x41));
/** A message that holds another and nothing else. */
const NESTED = message(...INNER);
const messagesIn = reading => (reading.messages.match(/"payloadType":5/g) ?? []).length;

test("a message that ends where its unit ends is read once, not again from its inside", BOUND, () => {
  assert.equal(messagesIn(unchanged(initSegment(), withMessages(...NESTED))), 2, "the unchanged file reads the inner one too");
  assert.equal(messagesIn(served(initSegment(), withMessages(...NESTED))), 1);
});

for (const [name, body, count] of [
  ["one message and the stop bits", [...INNER, 0x80], 1],
  ["two messages and the stop bits", [...INNER, ...INNER, 0x80], 2],
  ["a message that holds the bytes of another, and the stop bits", [...NESTED, 0x80], 1]
]) {
  test(`a unit of ${name} gives the messages of the unchanged file`, BOUND, () => {
    const before = unchanged(initSegment(), withMessages(...body));
    assert.equal(messagesIn(before), count);
    assert.equal(served(initSegment(), withMessages(...body)).messages, before.messages);
  });
}

// Each kind of piece at one length and at twice that: the work for the longer one shows whether it follows the length.
for (const [name, build, few, work] of [
  // At twice the packets the unchanged file reads 2.5 times as many bytes.
  ["packets without a table of programs", withoutTables, 100, { of: "reads", times: 2, options: { countReads: true } }],
  ["PES that continue one picture unit", count => piece(picture(9_000), continued(count), picture(18_000)), 200, { of: "copied", times: 3 }],
  ["empty packets inside the header of a PES", count => piece(pictureAroundEmpty(9_000, count), picture(18_000)), 100, { of: "moved", times: 3 }]
]) {
  test(`${name}: twice as many cost at most ${work.times} times the bytes or entries ${work.of}`, BOUND, () => {
    const [less, more] = [few, 2 * few].map(count => served(null, build(count), work.options)[work.of]);
    assert.ok(less > 0, "the work is seen");
    assert.ok(more <= work.times * less, `${more} ${work.of} for ${2 * few}, ${less} for ${few}`);
  });

  test(`${name} give the messages of the unchanged file`, BOUND, () => {
    assert.equal(served(null, build(few)).messages, unchanged(null, build(few)).messages);
  });
}

/** Pictures at the start, and frames of sound with these gaps between them, in seconds. */
function soundWithGaps(...gaps) {
  let ticks = 9_000;
  return piece(picture(9_000), picture(12_000), sound(ticks), ...gaps.map(seconds => sound(ticks += seconds * 90_000)), picture(18_000));
}
/** The frames of silence hls.js put into each gap, as it says in its log. */
const filled = reading => [...reading.messages.matchAll(/Injecting (\d+) audio frames/g)].map(([, count]) => Number(count));

test("of three gaps of 9.9 s in the sound of one piece only the first is filled", BOUND, () => {
  assert.deepEqual(filled(unchanged(null, soundWithGaps(9.9, 9.9, 9.9))), [463, 463, 463]);
  assert.deepEqual(filled(served(null, soundWithGaps(9.9, 9.9, 9.9))), [463]);
});

for (const [name, gaps, frames] of [
  ["one gap of 9.9 s", [9.9], [463]],
  ["gaps of 5 s and 4 s", [5, 4], [233, 187]],
  ["one gap of 12 s, which is left", [12], []]
]) {
  test(`${name} in the sound of a piece: silence as in the unchanged file`, BOUND, () => {
    const before = unchanged(null, soundWithGaps(...gaps));
    assert.deepEqual(filled(before), frames);
    assert.equal(served(null, soundWithGaps(...gaps)).messages, before.messages);
  });
}

test("the gaps of one piece do not count for the next", BOUND, () => {
  const read = hlsWorker(changed);
  for (const continues of [false, true, false]) assert.deepEqual(filled(read(null, soundWithGaps(9.9), { continues })), [463]);
});

/** An MPEG-TS piece after 100 bytes that are no packet; the packet at `damaged` has no sync byte. */
function afterOtherBytes(bytes, damaged) {
  const packets = Buffer.from(bytes);
  if (damaged !== undefined) packets[188 * damaged] = 0;
  return Buffer.concat([Buffer.alloc(100, 0x55), packets]);
}
for (const [name, bytes, found] of [
  ["three packets after other bytes", afterOtherBytes(piece(picture(9_000))), true],
  ["ten packets after other bytes", afterOtherBytes(pictures(...Array.from({ length: 8 }, (_, index) => 9_000 + 3_000 * index))), true],
  ["packets after other bytes, the fourth without its sync byte", afterOtherBytes(FOUR, 3), false]
]) {
  test(`${name}: ${found ? "found" : "no MPEG-TS"}, as by the unchanged file`, BOUND, () => {
    const before = unchanged(null, bytes);
    assert.equal(/"nb":\d/.test(before.messages), found);
    assert.equal(served(null, bytes).messages, before.messages);
  });
}

// The order of tables, boxes and flags is that of the pieces the proxy's ffmpeg writes.
for (const [name, init, bytes] of [
  ["an MPEG-TS piece of picture and sound", null, ordinary()],
  ["an MPEG-TS piece whose picture has a header split over three packets", null, piece(pictureOfSplitHeader(9_000), picture(18_000))],
  ["an MPEG-TS piece whose picture has a time of decoding split between two packets", null,
    piece(pictureWithDecodeTime(12_001, 9_001), picture(18_000))],
  ["an MPEG-TS piece with a PES of 10 bytes", null, piece(picture(9_000), shortPes, picture(18_000))],
  ["an fMP4 piece with sizes and composition offsets", initSegment(), fragment({ header: tfhd(0x38, [512, 400, 0x01010000]),
    runs: [{ flags: 0xa05, rows: [[400, 1024], [300, 2048], [300, 0]] }] }, Buffer.concat([400, 300, 300].map(size =>
    Buffer.concat([words(size - 4), Buffer.alloc(size - 4, 0x41)]))))]
]) {
  test(`${name}, as ffmpeg writes it, gives the messages of the unchanged file`, BOUND, () => {
    const before = unchanged(init, bytes);
    assert.match(before.messages, /"nb":\d/, "the media is remuxed");
    assert.equal(served(init, bytes).messages, before.messages);
  });
}
