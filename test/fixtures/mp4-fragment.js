/**
 * @file Fragmented MP4 as a proxy sends it, built byte by byte: an init segment, and fragments whose boxes state what a
 * test wants them to state (ISO/IEC 14496-12).
 */

/** Big-endian 32-bit words. */
export function words(...values) {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => { bytes.writeUInt32BE(value >>> 0, 4 * index); });
  return bytes;
}

/**
 * One box. `stated` replaces the size in its header; its real length stays.
 *
 * @param {string} type
 * @param {Uint8Array[]} parts
 * @param {number} [stated]
 */
export function box(type, parts, stated) {
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(stated ?? body.length + 8);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
}

/** An init segment with one video track of the given sample entry (`avc1`, `av01`). */
export function initSegment(entry = "avc1") {
  const avcC = box("avcC", [Buffer.from([1, 0x64, 0, 0x28, 0xff, 0xe0, 0])]);
  return Buffer.concat([
    box("ftyp", [Buffer.from("isom0000")]),
    box("moov", [
      box("trak", [
        box("tkhd", [words(0, 0, 0, 1, 0)]),
        box("mdia", [
          box("mdhd", [words(0, 0, 0, 90_000, 0, 0)]),
          box("hdlr", [words(0, 0), Buffer.from("vide"), Buffer.alloc(13)]),
          box("minf", [box("stbl", [box("stsd", [words(0, 1), box(entry, [Buffer.alloc(78), avcC])])])])
        ])
      ]),
      box("mvex", [box("trex", [words(0, 1, 1, 0, 0, 0)])])
    ])
  ]);
}

// The columns a `trun` may list per sample, and the fields before them.
export const DATA_OFFSET = 0x1;
export const FIRST_SAMPLE_FLAGS = 0x4;
export const DURATION = 0x100;
export const SIZE = 0x200;
export const FLAGS = 0x400;
export const COMPOSITION = 0x800;
export const COLUMNS = [DURATION, SIZE, FLAGS, COMPOSITION];

/**
 * A `trun`: `rows` holds one array of column values per listed sample.
 *
 * @param {{ flags?: number, version?: number, count?: number, offset?: number, rows?: number[][], stated?: number }} run -
 *   `count` is the stated number of samples (the listed ones when absent), `stated` the size in the box header.
 */
export function trun({ flags = DATA_OFFSET, version = 0, rows = [], count = rows.length, offset = 0, stated }) {
  return box("trun", [words(version * 2 ** 24 + flags, count), flags & DATA_OFFSET ? words(offset) : words(),
    flags & FIRST_SAMPLE_FLAGS ? words(0x02000000) : words(), words(...rows.flat())], stated);
}

export const DEFAULT_BASE_IS_MOOF = 0x020000;

/** A `tfhd` with the fields after the track's id. */
export const tfhd = (flags = 0, fields = []) => box("tfhd", [words(DEFAULT_BASE_IS_MOOF | flags, 1, ...fields)]);
/** A `tfhd` that states one size for every sample. */
export const tfhdOfSize = size => tfhd(0x10, [size]);
export const tfdt = () => box("tfdt", [words(0x01000000, 0, 0)]);
export const traf = (boxes, stated) => box("traf", boxes, stated);
export const moof = (trafs, stated) => box("moof", [box("mfhd", [words(0, 1)]), ...trafs], stated);
export const mdat = bytes => box("mdat", [bytes]);

/**
 * A fragment of one track: `runs` as `trun` takes them, their offsets counted from the first byte of the media.
 *
 * @param {{ runs: object[], header?: Buffer }} track
 * @param {Buffer} media
 */
export function fragment({ runs, header = tfhd() }, media) {
  const build = start => moof([traf([header, tfdt(), ...runs.map(run => trun({ ...run, offset: start + (run.offset ?? 0) }))])]);
  return Buffer.concat([build(build(0).length + 8), mdat(media)]);
}

/** `count` samples of `size` bytes, each one unit after its length; `type` is the unit's first byte. */
export function samplesOfUnits(count, size, type = 1) {
  const media = Buffer.alloc(count * size, 0x55);
  for (let index = 0; index < count; index += 1) {
    media.writeUInt32BE(size - 4, index * size);
    media[index * size + 4] = type;
  }
  return media;
}

/** A fragment as the proxy writes it: duration, size, flags and composition offset of every sample (flags 0xf01). */
export function listedFragment(count, size, media = samplesOfUnits(count, size)) {
  const rows = Array.from({ length: count }, (_, index) => [3750, size, index === 0 ? 0x02000000 : 0x01010000, 0]);
  return fragment({ runs: [{ flags: 0xf01, rows }] }, media);
}
