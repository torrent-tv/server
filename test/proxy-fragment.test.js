import assert from "node:assert/strict";
import test from "node:test";
import { watched } from "./fixtures/counted-reads.js";
import { box, COLUMNS, DATA_OFFSET, DEFAULT_BASE_IS_MOOF, DURATION, FIRST_SAMPLE_FLAGS, fragment, initSegment, listedFragment, mdat, moof, SIZE,
  tfdt, tfhd, tfhdOfSize, traf, trun, words } from "./fixtures/mp4-fragment.js";

// Every fragment's box headers are checked before hls.js reads it (torrent-tv/meta#588): what its samples and references
// state has to fit in the boxes that list them and in the fragment. The bounds are lengths of the bytes themselves.
const check = async () => (await import("../public/domain/proxy-fragment.js")).fragmentRefusal;
const refusalOf = async bytes => (await check())(new Uint8Array(bytes));

// Far more than any box here lists, and few enough that a check that walked them would only be slow.
const STATED = 100_000;
const MEDIA = Buffer.alloc(64, 0x55);
/** A track's boxes, then the media. */
const track = (boxes, media = MEDIA) => Buffer.concat([moof([traf(boxes)]), mdat(media)]);
const repeated = (count, value) => Array.from({ length: count }, () => value);
/** A `sidx` that lists `listed` references of 12 bytes and states `stated`. */
const sidx = (version, listed, stated = listed) => box("sidx", [words(version * 2 ** 24, 1, 90_000),
  words(...repeated(version === 0 ? 2 : 4, 0)), words(stated), Buffer.alloc(12 * listed)]);
/** The same bytes with the fragment's own length, or a number past it, stated where `build` puts it. */
const statingItsLength = (build, past = 0) => build(build(1).length + past);

const VALID = {
  "sizes listed per sample": listedFragment(96, 40),
  "one size for all, in the tfhd": fragment({ header: tfhdOfSize(16), runs: [{ rows: [], count: 188 }] }, Buffer.alloc(188 * 16)),
  "a size after every other field of the tfhd": fragment({ header: tfhd(0x1 | 0x2 | 0x8 | 0x10, [0, 0, STATED, STATED, 16]),
    runs: [{ count: 4 }] }, MEDIA),
  // `tfhd` flags 0x020038 and `trun` flags 0xa05: sizes and composition offsets, the duration of all samples in the `tfhd`.
  "sizes and composition offsets, as ffmpeg writes them": fragment({ header: tfhd(0x38, [512, 32, 0x01010000]),
    runs: [{ flags: 0xa05, rows: [[32, 1024], [16, 2048], [16, 0]] }] }, MEDIA),
  "a run of version 1": track([tfhd(), tfdt(), trun({ version: 1, flags: SIZE, rows: [[32], [32]] })]),
  "two runs": fragment({ runs: [{ flags: SIZE | DATA_OFFSET, rows: [[16], [16]] },
    { flags: SIZE | DATA_OFFSET, rows: [[32]], offset: 32 }] }, MEDIA),
  "two tracks and two pairs of moof and mdat": Buffer.concat(repeated(2, Buffer.concat([
    moof(repeated(2, traf([tfhdOfSize(16), tfdt(), trun({ count: 2 })]))), mdat(MEDIA)]))),
  "no samples, and no size of them": track([tfhd(), tfdt(), trun({ count: 0 })]),
  "a segment index before it": Buffer.concat([box("styp", [Buffer.from("msdh0000")]), sidx(0, 1), listedFragment(2, 32)])
};
const OTHER_BODIES = {
  "an init segment": initSegment(),
  "an MPEG-TS piece": Buffer.alloc(188 * 4, Buffer.concat([Buffer.from([0x47, 0x40, 0x11, 0x10]), Buffer.alloc(184, 0xff)])),
  "an empty body": Buffer.alloc(0),
  "boxes that state a size smaller than their header": Buffer.alloc(64, words(2))
};

for (const [name, bytes] of [...Object.entries(VALID).map(([what, body]) => [`a fragment with ${what}`, body]), ...Object.entries(OTHER_BODIES)]) {
  test(`${name} is accepted, and no byte of it changes`, async () => {
    const given = new Uint8Array(bytes);
    assert.equal((await check())(given), null);
    assert.deepEqual(given, new Uint8Array(bytes));
  });
}

test("a body cut at any byte gives an answer and never an error", async () => {
  const refusal = await check();
  for (const [name, bytes] of Object.entries({ ...VALID, ...OTHER_BODIES })) {
    for (let length = 0; length <= bytes.length; length += 1) {
      const answer = refusal(new Uint8Array(bytes.subarray(0, length)));
      assert.ok(answer === null || typeof answer === "string", `${name}, ${length} bytes: ${answer}`);
    }
  }
});

// Three listed samples, with each set of columns: what one sample takes in the box differs.
for (const flags of [...COLUMNS, COLUMNS.reduce((all, column) => all | column)]) {
  test(`a run with columns 0x${flags.toString(16)} is accepted with the samples it lists and refused with one more`,
    async () => {
      const rows = repeated(3, COLUMNS.filter(column => flags & column).map(() => 1));
      const stating = count => track([tfhdOfSize(1), tfdt(), trun({ flags: flags | DATA_OFFSET | FIRST_SAMPLE_FLAGS, rows, count })]);
      assert.equal(await refusalOf(stating(3)), null);
      assert.equal(await refusalOf(stating(4)), "trun states 4 samples; its box holds 3");
    });
}

test("a last entry that its box holds only in part is not counted as listed", async () => {
  // Two columns, and the first of them for a fourth sample.
  const run = count => track([tfhd(), tfdt(), trun({ flags: DURATION | SIZE, rows: [[1, 1], [1, 1], [1, 1], [1]], count })]);
  assert.equal(await refusalOf(run(3)), null);
  assert.equal(await refusalOf(run(4)), "trun states 4 samples; its box holds 3");
  // Three references of 12 bytes and 11 bytes of a fourth.
  const index = count => box("sidx", [words(0, 1, 90_000, 0, 0, count), Buffer.alloc(3 * 12 + 11)]);
  assert.equal(await refusalOf(index(3)), null);
  assert.equal(await refusalOf(index(4)), "sidx states 4 references; its box holds 3");
});

test("a run that states 100000 samples and lists one is refused with both numbers", async () => {
  const bytes = fragment({ runs: [{ flags: 0xf01, rows: [[3750, 16, 0, 0]], count: STATED }] }, MEDIA);
  assert.equal(await refusalOf(bytes), "trun states 100000 samples; its box holds 1");
});

test("a run with samples whose size the fragment does not state is refused", async () => {
  for (const header of [[tfhd()], []]) {
    const reason = await refusalOf(track([...header, tfdt(), trun({ count: 7 })]));
    assert.match(String(reason), /\b7 samples\b.*\bsize\b/);
  }
});

const listedSize = size => track([tfhd(), tfdt(), trun({ flags: SIZE, rows: [[size]] })]);
for (const [name, build] of [
  ["a sample's listed size", listedSize],
  ["the size of the tfhd", size => track([tfhdOfSize(size), tfdt(), trun({ count: 1 })])],
  ["samples of one byte", count => track([tfhdOfSize(1), tfdt(), trun({ count })])],
  // A sample of no bytes still costs hls.js a pass.
  ["samples of no bytes", count => track([tfhdOfSize(0), tfdt(), trun({ count })])],
  ["the last of a run's listed samples", size => track([tfhd(), tfdt(),
    trun({ flags: DURATION | SIZE, rows: [[STATED, 1], [STATED, 2], [STATED, size - 3]] })])],
  ["the last of two runs", size => track([tfhd(), tfdt(), trun({ flags: SIZE, rows: [[0]] }), trun({ flags: SIZE, rows: [[size - 1]] })])],
  ["the last of two tracks", size => Buffer.concat([moof([traf([tfhdOfSize(1), trun({ count: 1 })]),
    traf([tfhdOfSize(size - 1), trun({ count: 1 })])]), mdat(MEDIA)])],
  ["the last of two moofs", size => Buffer.concat([track([tfhdOfSize(1), trun({ count: 1 })]), track([tfhdOfSize(size - 1), trun({ count: 1 })])])]
]) {
  test(`${name}: samples of the fragment's own length are accepted, of one byte more refused`, async () => {
    const whole = statingItsLength(build);
    assert.equal(await refusalOf(whole), null);
    const reason = String(await refusalOf(statingItsLength(build, 1)));
    for (const number of [whole.length + 1, whole.length]) assert.match(reason, new RegExp(`\\b${number}\\b`));
  });
}

test("a sample of 4000000000 bytes is refused with both numbers", async () => {
  const bytes = listedSize(4_000_000_000);
  const reason = String(await refusalOf(bytes));
  for (const number of [4_000_000_000, bytes.length]) assert.match(reason, new RegExp(`\\b${number}\\b`));
});

test("runs that share one stretch of the media are counted each", async () => {
  const runs = repeated(40, { count: 64 });
  const bytes = fragment({ header: tfhdOfSize(1), runs }, MEDIA);
  assert.ok(40 * 64 > bytes.length);
  assert.notEqual(await refusalOf(bytes), null);
});

/** A fragment of one sample of 16 bytes whose `tfhd` states a base of the samples, 64 bits, and then `fields` more. */
const based = (base, flags = 0x8 | 0x10, fields = [3750, 16]) =>
  track([tfhd(0x1 | flags, [Math.floor(base / 2 ** 32), base % 2 ** 32, ...fields]), tfdt(), trun({ count: 1 })]);

test("a tfhd with a base of 0 or of the fragment's own length is accepted", async () => {
  for (const base of [0, based(0).length]) assert.equal(await refusalOf(based(base)), null, `${base}`);
});

for (const [name, base] of [["one byte past the fragment", based(0).length + 1], ["of 2^32", 2 ** 32], ["of 2^55", 2 ** 55]]) {
  test(`a tfhd with a base ${name} is refused with both numbers`, async () => {
    const bytes = based(base);
    const reason = String(await refusalOf(bytes));
    for (const number of [base, bytes.length]) assert.match(reason, new RegExp(`\\b${number}\\b`));
  });
}

test("the base of the last of two tracks is checked too", async () => {
  const second = traf([tfhd(0x1 | 0x10, [0, STATED, 1]), tfdt(), trun({ count: 1 })]);
  assert.match(String(await refusalOf(Buffer.concat([moof([traf([tfhdOfSize(1), tfdt(), trun({ count: 1 })]), second]), mdat(MEDIA)]))),
    /\b100000\b/);
});

test("the size of the samples is read after a base", async () => {
  const bytes = size => based(16, 0x2 | 0x8 | 0x10, [1, 3750, size]);
  assert.equal(await refusalOf(bytes(bytes(0).length)), null);
  assert.match(String(await refusalOf(bytes(bytes(0).length + 1))), new RegExp(`\\b${bytes(0).length + 1}\\b`));
});

test("a base that its tfhd announces and does not hold reads as 0", async () => {
  assert.equal(await refusalOf(track([box("tfhd", [words(DEFAULT_BASE_IS_MOOF | 0x1, 1)]), tfdt(), trun({ flags: SIZE, rows: [[16]] })])), null);
});

for (const version of [0, 1]) {
  test(`a sidx of version ${version} is accepted with the references it lists and refused with one more`, async () => {
    assert.equal(await refusalOf(sidx(version, 3)), null);
    assert.match(String(await refusalOf(sidx(version, 3, 4))), /\b4 references\b.*\b3\b/);
    assert.match(String(await refusalOf(sidx(version, 0, 65_535))), /\b65535 references\b.*\b0\b/);
  });
}

test("the samples after an accepted sidx are checked", async () => {
  const run = count => Buffer.concat([sidx(0, 1), track([tfhdOfSize(1), tfdt(), trun({ flags: SIZE, rows: [[1]], count })])]);
  assert.equal(await refusalOf(run(1)), null);
  assert.equal(await refusalOf(run(2)), "trun states 2 samples; its box holds 1");
});

// hls.js walks the boxes so (`findMoofTrafs`), and the check has to see the boxes hls.js will see.
const lists = (samples, count, stated) => trun({ flags: SIZE, rows: repeated(samples, [1]), count, stated });
for (const [name, wrap] of [
  ["a moof of stated size 0", boxes => moof([traf(boxes)], 0)],
  ["a traf of stated size 1", boxes => moof([traf(boxes, 1)])],
  ["a moof that ends past the fragment", boxes => moof([traf(boxes)], STATED)],
  ["a traf that ends past its moof", boxes => moof([traf(boxes, STATED)])]
]) {
  test(`${name} reaches the end of what holds it`, async () => {
    assert.equal(await refusalOf(wrap([tfhd(), lists(3, 3)])), null);
    assert.equal(await refusalOf(wrap([tfhd(), lists(3, 4)])), "trun states 4 samples; its box holds 3");
  });
}

test("a stated size of 2 is followed by a box 2 bytes on", async () => {
  // The last 2 bytes of that size are the first 2 of the size of the moof, which reaches the end.
  const after = count => Buffer.concat([Buffer.alloc(2), moof([traf([tfhd(), lists(3, count)])], 0x20000)]);
  assert.equal(await refusalOf(after(3)), null);
  assert.equal(await refusalOf(after(4)), "trun states 4 samples; its box holds 3");
});

test("a trun that states a size past its traf holds the samples up to the end of the traf", async () => {
  for (const stated of [0, 1, STATED]) {
    assert.equal(await refusalOf(track([tfhd(), lists(3, 3, stated)])), null);
    assert.equal(await refusalOf(track([tfhd(), lists(3, 4, stated)])), "trun states 4 samples; its box holds 3");
  }
});

test("the first tfhd of a traf states the size", async () => {
  assert.equal(await refusalOf(track([tfhdOfSize(1), tfhdOfSize(STATED), trun({ count: 1 })])), null);
  assert.notEqual(await refusalOf(track([tfhd(), tfhdOfSize(1), trun({ count: 1 })])), null);
});

test("a field past the end of its box reads as 0, not as the bytes of the next box", async () => {
  // The next box's header states 20 bytes: read as a size, 10 samples would state more than the fragment.
  const cut = track([box("tfhd", [words(DEFAULT_BASE_IS_MOOF | 0x10, 1)]), tfdt(), trun({ count: 10 })]);
  assert.ok(cut.length < 10 * 20);
  assert.equal(await refusalOf(cut), null);
  assert.equal(await refusalOf(track([tfhd(), box("trun", [words(SIZE)]), tfdt()])), null);
  // The offset of the media is announced and not there.
  assert.equal(await refusalOf(track([tfhdOfSize(1), box("trun", [words(DATA_OFFSET, 2)])])), null);
  assert.equal(await refusalOf(Buffer.concat([box("sidx", [words(0, 1)]), track([tfhd(), tfdt()])])), null);
});

/** The bytes, and how many of them were read: by index, by a view, or as a whole by a method such as `indexOf`. */
async function readsOf(bytes) {
  let reads = 0;
  const saved = {};
  for (const [name, width] of [["getUint8", 1], ["getUint16", 2], ["getUint32", 4], ["getInt32", 4], ["getBigUint64", 8]]) {
    const read = DataView.prototype[name];
    saved[name] = read;
    DataView.prototype[name] = function (...args) { reads += width; return read.apply(this, args); };
  }
  try {
    const answer = (await check())(watched(new Uint8Array(bytes), count => { reads += count; }));
    assert.ok(reads > 0, "the reads of the check are not seen");
    return { reads, refused: answer !== null };
  } finally {
    Object.assign(DataView.prototype, saved);
  }
}

for (const [name, build, few, many] of [
  ["samples of a run that lists one", count => fragment({ runs: [{ flags: 0xf01, rows: [[3750, 16, 0, 0]], count }] }, MEDIA), 2, STATED],
  ["samples of one stated size", count => track([tfhdOfSize(1), tfdt(), trun({ count })]), 1_000, STATED],
  ["references of a sidx that lists one", count => sidx(0, 1, count), 2, 65_535]
]) {
  test(`${name}: ${many} stated are refused with no more reads than ${few}`, async () => {
    const [less, more] = [await readsOf(build(few)), await readsOf(build(many))];
    assert.deepEqual([less.refused, more.refused], [true, true]);
    assert.ok(more.reads <= less.reads, `${more.reads} reads for ${many}, ${less.reads} for ${few}`);
  });
}

test("an accepted fragment is read by its boxes and listed samples, not by its media or a stated count", async () => {
  const reads = async bytes => (await readsOf(bytes)).reads;
  assert.equal(await reads(listedFragment(8, 4_000)), await reads(listedFragment(8, 40)), "the media is read");
  const ofOneSize = count => fragment({ header: tfhdOfSize(1), runs: [{ count }] }, Buffer.alloc(1_000));
  assert.equal(await reads(ofOneSize(1_000)), await reads(ofOneSize(1)), "samples nothing lists are walked");
});
