/**
 * @file MPEG-TS pieces built packet by packet (ISO/IEC 13818-1): H.264 on PID 256 and, where a test asks, AAC of 48 kHz on
 * PID 257. Times are in ticks of 90 kHz.
 */

const PACKET_BYTES = 188;
const PAYLOAD_BYTES = 184;
const PMT_PID = 0x1000;
const PICTURE = 0x100;
const SOUND = 0x101;
export const AAC_FRAME_TICKS = 1920;

/** One packet: stuffing fills what the payload, of at most 184 bytes, leaves. */
export function packet(pid, starts, payload) {
  const bytes = Buffer.alloc(PACKET_BYTES, 0xff);
  const left = PAYLOAD_BYTES - payload.length;
  bytes.set([0x47, (starts ? 0x40 : 0) | (pid >> 8), pid & 0xff, left > 0 ? 0x30 : 0x10]);
  if (left > 0) bytes[4] = left - 1;
  if (left > 1) bytes[5] = 0;
  bytes.set(payload, 4 + left);
  return bytes;
}

/** A table: its id, then what it holds. The checksum is not read by hls.js and is 0. */
const table = (id, body) => Buffer.from([0, id, 0xb0, body.length + 9, 0, 1, 0xc1, 0, 0, ...body, 0, 0, 0, 0]);
const PROGRAMS = packet(0, true, table(0, [0, 1, 0xf0, 0]));
const STREAMS = packet(PMT_PID, true, table(2, [0xe1, 0, 0xf0, 0, 0x1b, 0xe1, 0, 0xf0, 0, 0x0f, 0xe1, 1, 0xf0, 0]));

const timestamp = ticks => [0x21 | ((Math.floor(ticks / 2 ** 30) & 7) << 1), Math.floor(ticks / 2 ** 22) & 0xff,
  1 | ((Math.floor(ticks / 2 ** 15) & 0x7f) << 1), Math.floor(ticks / 2 ** 7) & 0xff, 1 | ((ticks & 0x7f) << 1)];
/** A PES packet, without a time when `ticks` is null. */
const pes = (stream, ticks, body) => Buffer.from([0, 0, 1, stream, 0, 0, 0x80,
  ...(ticks === null ? [0, 0] : [0x80, 5, ...timestamp(ticks)]), ...body]);

const DELIMITER = [0, 0, 0, 1, 0x09, 0xf0];
const PARAMETERS = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1e, 0xd9, 0, 0xa0, 0x47, 0xfe, 0x88, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80];
const KEY_PICTURE = [0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21, 0x55, 0x55];
const picturePes = ticks => pes(0xe0, ticks, [...DELIMITER, ...PARAMETERS, ...KEY_PICTURE]);

/** One key picture in a packet of its own. */
export const picture = ticks => packet(PICTURE, true, picturePes(ticks));
/** The same picture with the header of its PES split over three packets. */
export function pictureOfSplitHeader(ticks) {
  const whole = picturePes(ticks);
  return Buffer.concat([packet(PICTURE, true, whole.subarray(0, 5)), packet(PICTURE, false, whole.subarray(5, 9)),
    packet(PICTURE, false, whole.subarray(9))]);
}
/**
 * The same picture with a time of decoding, which ends the 19 bytes of the header, in three packets. The first holds 18
 * bytes of the header, the last only bytes of the picture.
 */
export function pictureWithDecodeTime(ticks, decodeTicks) {
  const whole = Buffer.from([0, 0, 1, 0xe0, 0, 0, 0x80, 0xc0, 10, ...timestamp(ticks), ...timestamp(decodeTicks),
    ...DELIMITER, ...PARAMETERS, ...KEY_PICTURE]);
  return Buffer.concat([packet(PICTURE, true, whole.subarray(0, 18)), packet(PICTURE, false, whole.subarray(18, 40)),
    packet(PICTURE, false, whole.subarray(40))]);
}
/** A PES of 10 bytes: less than the longest header. */
export const shortPes = packet(PICTURE, true, pes(0xe0, null, [0x55]));
/** `count` PES, each with more bytes of the picture before it and no start code. */
export const continued = count => Buffer.concat(Array.from({ length: count },
  (_, index) => packet(PICTURE, true, pes(0xe0, null, Buffer.alloc(PAYLOAD_BYTES - 9, 0x55 + (index % 32))))));
/**
 * The same picture with `count` packets between the first 3 bytes of its header and the rest. The stuffing of each states
 * one byte more than the packet has, so it holds nothing.
 */
export function pictureAroundEmpty(ticks, count) {
  const whole = picturePes(ticks);
  const empty = packet(PICTURE, false, []);
  empty[4] = PAYLOAD_BYTES;
  return Buffer.concat([packet(PICTURE, true, whole.subarray(0, 3)), ...Array.from({ length: count }, () => empty),
    packet(PICTURE, false, whole.subarray(3))]);
}

/** One AAC frame of 16 bytes with its header (ADTS). */
const frame = [0xff, 0xf1, 0x4c, 0x80, 0x02, 0x1f, 0xfc, ...Array(9).fill(0x55)];
export const sound = ticks => packet(SOUND, true, pes(0xc0, ticks, frame));

/** A piece: the two tables, then what the test puts after them. */
export const piece = (...packets) => Buffer.concat([PROGRAMS, STREAMS, ...packets]);
/** `count` packets of the PID that means "no content", and no table. */
export const withoutTables = count => Buffer.concat(Array.from({ length: count },
  () => packet(0x1fff, false, Buffer.alloc(PAYLOAD_BYTES, 0x55))));
/** A piece as ffmpeg orders it: a table hls.js does not use (PID 17), the two tables, then picture and sound in turn. */
export const ordinary = (from = 0) => Buffer.concat([packet(0x11, true, table(0x42, [0xff, 1, 0xff])), piece(
  ...Array.from({ length: 6 }, (_, index) => Buffer.concat([picture(from + 126_000 + 3_840 * index),
    sound(from + 126_000 + 3_840 * index), sound(from + 126_000 + 3_840 * index + AAC_FRAME_TICKS)])))]);
