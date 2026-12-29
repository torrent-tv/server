/**
 * @file The check every media fragment of a proxy passes before hls.js reads it (torrent-tv/meta#588): what its boxes
 * state has to fit in the boxes and in the fragment (ISO/IEC 14496-12). It reads the box headers and the listed samples,
 * never the media, and walks the boxes as hls.js does (`findMoofTrafs`).
 */

const HEADER_BYTES = 8;
const REFERENCE_BYTES = 12;

/** The fields of a `tfhd` before its default sample size, each there only with its flag, and their bytes. */
const TFHD_BASE_DATA_OFFSET = 0x1;
const TFHD_FIELDS_BEFORE_SIZE = [[TFHD_BASE_DATA_OFFSET, 8], [0x2, 4], [0x8, 4]];
const TFHD_SAMPLE_SIZE = 0x10;

/** The fields of a `trun` before its samples, each of 4 bytes. */
const TRUN_FIELDS = [0x1, 0x4];
/** What a `trun` may list for every sample, in this order, each of 4 bytes. */
const TRUN_DURATION = 0x100;
const TRUN_SAMPLE_SIZE = 0x200;
const TRUN_COLUMNS = [TRUN_DURATION, TRUN_SAMPLE_SIZE, 0x400, 0x800];

/** A big-endian number of 4 bytes; a byte past the end reads as 0, as in hls.js. */
function uint32(bytes, at) {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

function uint16(bytes, at) {
  return (bytes[at] << 8) | bytes[at + 1];
}

function flagsOf(box) {
  return uint32(box, 0) & 0xffffff;
}

/** How many of these flags are set. */
function countSet(flags, among) {
  return among.filter((flag) => flags & flag).length;
}

/**
 * The bodies of the boxes of one type that stand directly in `bytes`. A stated size of 0 or 1 reaches the end, and a box
 * that ends past the end is cut there.
 *
 * @param {Uint8Array} bytes
 * @param {string} type
 * @returns {Generator<Uint8Array>}
 */
function* boxesOf(bytes, type) {
  const end = bytes.length;
  const wanted = [...type].reduce((name, letter) => name * 256 + letter.charCodeAt(0), 0);
  for (let at = 0; at + HEADER_BYTES <= end;) {
    const size = uint32(bytes, at);
    const next = size > 1 ? at + size : end;
    if (uint32(bytes, at + 4) === wanted) {
      yield bytes.subarray(at + HEADER_BYTES, Math.max(at + HEADER_BYTES, Math.min(next, end)));
    }
    at = next;
  }
}

/** The first byte of the samples that a `tfhd` states, a number of 8 bytes, or 0 when it states none. */
function baseDataOffset(tfhd) {
  if (!tfhd || !(flagsOf(tfhd) & TFHD_BASE_DATA_OFFSET)) return 0;
  // After the version, the flags and the track's id.
  return uint32(tfhd, 8) * 2 ** 32 + uint32(tfhd, 12);
}

/** The size a `tfhd` states for every sample, or null when it states none. */
function defaultSampleSize(tfhd) {
  const flags = tfhd ? flagsOf(tfhd) : 0;
  if (!(flags & TFHD_SAMPLE_SIZE)) return null;
  // After the version, the flags and the track's id.
  let at = 8;
  for (const [flag, bytes] of TFHD_FIELDS_BEFORE_SIZE) {
    if (flags & flag) at += bytes;
  }
  return uint32(tfhd, at);
}

/**
 * What the samples of one run state together, each counted as at least one byte: a sample of none still costs hls.js a pass.
 *
 * @param {Uint8Array} trun
 * @param {number | null} defaultSize
 * @returns {{ bytes: number, refusal: string | null }}
 */
function measureRun(trun, defaultSize) {
  const flags = flagsOf(trun);
  const count = uint32(trun, 4);
  const listAt = 8 + 4 * countSet(flags, TRUN_FIELDS);
  const rowBytes = 4 * countSet(flags, TRUN_COLUMNS);
  // A run without columns lists nothing: its samples are bounded by their bytes alone.
  const listed = rowBytes === 0 ? count : Math.max(0, Math.floor((trun.length - listAt) / rowBytes));
  if (count > listed) {
    return { bytes: 0, refusal: `trun states ${count} samples; its box holds ${listed}` };
  }
  if (!(flags & TRUN_SAMPLE_SIZE)) {
    return count > 0 && defaultSize === null
      ? { bytes: 0, refusal: `trun states ${count} samples; the fragment does not state their size` }
      : { bytes: count * Math.max(1, defaultSize), refusal: null };
  }
  let bytes = 0;
  let sizeAt = listAt + (flags & TRUN_DURATION ? 4 : 0);
  for (let sample = 0; sample < count; sample += 1) {
    bytes += Math.max(1, uint32(trun, sizeAt));
    sizeAt += rowBytes;
  }
  return { bytes, refusal: null };
}

function indexRefusal(sidx) {
  // After the version, the track's id and the timescale: two times of 4 bytes, or of 8 from version 1 on, and 2 bytes unused.
  const countAt = (sidx[0] ? 28 : 20) + 2;
  const count = uint16(sidx, countAt);
  const listed = Math.max(0, Math.floor((sidx.length - countAt - 2) / REFERENCE_BYTES));
  return count > listed ? `sidx states ${count} references; its box holds ${listed}` : null;
}

/**
 * Why a fragment is not given to hls.js. An init segment and an MPEG-TS piece hold none of these boxes and are accepted.
 *
 * @param {Uint8Array} bytes
 * @returns {string | null} The reason, with the stated number and the real one; null for a fragment that is accepted.
 */
export function fragmentRefusal(bytes) {
  for (const sidx of boxesOf(bytes, "sidx")) {
    const refusal = indexRefusal(sidx);
    if (refusal !== null) return refusal;
  }
  let stated = 0;
  for (const moof of boxesOf(bytes, "moof")) {
    for (const traf of boxesOf(moof, "traf")) {
      const tfhd = boxesOf(traf, "tfhd").next().value;
      // hls.js counts the base from the first byte of the fragment; far past it, its steps no longer change the position.
      const base = baseDataOffset(tfhd);
      if (base > bytes.length) return `tfhd states a base of ${base}; the fragment has ${bytes.length}`;
      const defaultSize = defaultSampleSize(tfhd);
      for (const trun of boxesOf(traf, "trun")) {
        const run = measureRun(trun, defaultSize);
        if (run.refusal !== null) return run.refusal;
        stated += run.bytes;
      }
    }
  }
  return stated > bytes.length ? `the samples state ${stated} bytes; the fragment has ${bytes.length}` : null;
}
