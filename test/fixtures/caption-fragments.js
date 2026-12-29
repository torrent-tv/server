/** @file Fragments whose video samples hold caption units (SEI), for the tests of the served hls.js file. */

import { fragment, listedFragment, samplesOfUnits, tfhd } from "./mp4-fragment.js";

const SAMPLE_BYTES = 200;
// One CEA-608 pair in an SEI unit of type 4 (ATSC A/53, part 4: `GA94`, type 3), after its length.
const CAPTION_UNIT = Buffer.from([0, 0, 0, 20, 6, 4, 16, 181, 0, 49, 0x47, 0x41, 0x39, 0x34, 3, 0x41, 0xff, 0xfc, 0x20, 0x20,
  0xff, 0x80, 0x55, 0x55]);

/** The two kinds of run hls.js reads by different code: every column listed, and only size and flags (0x601). */
const RUNS = {
  "every column": (count, media) => listedFragment(count, SAMPLE_BYTES, media),
  "only size and flags": (count, media) => fragment({ header: tfhd(0x8, [3750]), runs: [{ flags: 0x601,
    rows: Array.from({ length: count }, (_, index) => [SAMPLE_BYTES, index === 0 ? 0x02000000 : 0x01010000]) }] }, media)
};

/** Two samples, each a caption unit and a picture unit, both inside the sample. */
export function withCaptions(run) {
  const media = Buffer.alloc(2 * SAMPLE_BYTES, 0x55);
  for (const start of [0, SAMPLE_BYTES]) {
    CAPTION_UNIT.copy(media, start);
    media.writeUInt32BE(SAMPLE_BYTES - CAPTION_UNIT.length - 4, start + CAPTION_UNIT.length);
    media[start + CAPTION_UNIT.length + 4] = 1;
  }
  return RUNS[run](2, media);
}

/** Samples that each begin with a caption unit whose stated length, 2^31 - 1, is far past the sample. */
const unitsPastTheirSample = (count) => {
  const media = samplesOfUnits(count, SAMPLE_BYTES, 6);
  for (let index = 0; index < count; index += 1) media.writeUInt32BE(2 ** 31 - 1, index * SAMPLE_BYTES);
  return media;
};

/** For each kind of run, a fragment of so many of these samples. */
export const PAST_THEIR_SAMPLE = Object.fromEntries(Object.entries(RUNS)
  .map(([run, build]) => [run, count => build(count, unitsPastTheirSample(count))]));

/** Samples that are not rows of units (AV1): their first bytes are no length, and the fifth takes every value. */
export function withoutUnits() {
  const media = Buffer.alloc(256 * SAMPLE_BYTES, 0x55);
  for (let index = 0; index < 256; index += 1) {
    media.writeUInt32BE(0x32a0b810 + index, index * SAMPLE_BYTES);
    media[index * SAMPLE_BYTES + 4] = index;
  }
  return listedFragment(256, SAMPLE_BYTES, media);
}
