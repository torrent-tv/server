/**
 * `unit` with `rest` after it. The space grows to twice what is needed, so that a picture unit that goes on in many PES is
 * not copied whole each time.
 */
function joinUnit(unit, rest) {
  const length = unit.length + rest.length;
  let { room } = unit;
  let bytes = unit;
  if (!(room >= length)) {
    room = 2 * length;
    bytes = new Uint8Array(room);
    bytes.set(unit);
  }
  const joined = new Uint8Array(bytes.buffer, bytes.byteOffset, length);
  joined.set(rest, unit.length);
  joined.room = room;
  return joined;
}

/**
 * Whether one of the times that hls.js keeps for the captions covers more than half of a caption. The caption is then
 * added to them. The times stay sorted and apart, so they are found by halving and each is joined once.
 */
function cueSeen(ranges, start, end) {
  if (!(end >= start)) return false;
  let first = 0;
  let after = ranges.length;
  while (first < after) {
    const middle = (first + after) >> 1;
    if (ranges[middle][1] < start) first = middle + 1;
    else after = middle;
  }
  let seen = false;
  let from = start;
  let to = end;
  for (; after < ranges.length && ranges[after][0] <= end; after += 1) {
    const range = ranges[after];
    seen = seen || (Math.min(range[1], end) - Math.max(range[0], start)) / (end - start) > 0.5;
    from = Math.min(from, range[0]);
    to = Math.max(to, range[1]);
  }
  if (after === first + 1) {
    ranges[first][0] = from;
    ranges[first][1] = to;
  } else {
    ranges.splice(first, after - first, [from, to]);
  }
  return seen;
}

/**
 * The cue of a text track with this id, or null. The cues are remembered by id, so the track is not searched for each new
 * one; a cue that has been removed from the track has another `track`.
 */
function cueOf(track, id) {
  let cues = track.cueIds;
  if (!cues) {
    cues = track.cueIds = new Map();
    for (let index = track.cues.length - 1; index >= 0; index -= 1) cues.set(track.cues[index].id, track.cues[index]);
  }
  const cue = cues.get(id);
  return cue && cue.track === track ? cue : null;
}

/**
 * A function as one line, so that the lines of `hls.min.js` after it keep the numbers its source map has. It holds only
 * while the body has no line comment and ends its statements with semicolons.
 */
const oneLine = (helper) => String(helper).replace(/\n\s*/g, " ");

/**
 * What `hls.min.js` 1.7.5 has, and what it has instead. A read, a step, a search, a copy or a wait that a number of a
 * playlist or of a fragment would decide is bounded by what the answer holds.
 */
const EDITS = [
  // The two reads of a caption unit, one for each kind of run (`parseSampleData` of `src/utils/mp4-tools.ts`), ended where
  // the video sample ends: at `sampleOffset + size` in the first, at `sampleEnd` in the second.
  ["e.subarray(re,re+ne)", "e.subarray(re,Math.min(re+ne,q+Q))"],
  ["e.subarray(Ae,Ae+Ie)", "e.subarray(Ae,Math.min(Ae+Ie,Se))"],
  // `normalizePts`: the turns of the 33-bit clock are taken in one step.
  [
    "for(r=t<e?-za:za;Math.abs(e-t)>4294967296;)e+=r;return e",
    "return r=t<e?-za:za,Math.abs(e-t)>4294967296&&(e+=r*Math.ceil((Math.abs(e-t)-4294967296)/za)),e"
  ],
  // `computeReloadInterval`: a growing playlist is not asked for again sooner than 500 ms.
  ["n>0&&n<r&&(r=n)", "n>0&&n<r&&(r=Math.max(n,500))"],
  // `parseSEIMessageFromNALu`: a message that ends where its unit ends is stepped over.
  ["if(o<u)a+=o;", "if(o<=u)a+=o;"],
  // `syncOffset` of the MPEG-TS demuxer: five packets are searched, and the window does not move on.
  ["r=Math.min(a+18612,e.length-Ia)+1", "r=Math.min(940,e.length-Ia)+1"],
  // `parseNALu`: a unit that goes on in the next PES.
  ["p.data=ht(p.data,t.subarray(0,f))", "p.data=joinUnit(p.data,t.subarray(0,f))"],
  ["E.data=ht(E.data,t)", "E.data=joinUnit(E.data,t)"],
  ["function ht(e,t){", `${oneLine(joinUnit)}function ht(e,t){`],
  // `parsePES`: empty packets are taken out of the list at once.
  [
    "for(;l[0].length<19&&l.length>1;)l[0]=ht(l[0],l[1]),l.splice(1,1);",
    "for(var taken=1;l[0].length<19&&taken<l.length;)l[0]=ht(l[0],l[taken++]);l.splice(1,taken-1);"
  ],
  // `remuxAudio`: the bound on a filled gap holds for the gaps of one piece together.
  ["k<1e4&&g", "(v.filled=(v.filled||0)+k)<1e4&&g"],
  // `_trySkipBufferHole`: a step is at least the hole that the player steps over without asking.
  ["v+=p}if(g)return 0", "v+=Math.max(p,n.maxBufferHole)}if(g)return 0"],
  // The name of a variant that differs only in its address is as long as its number, not as many dots.
  ['new Array(L+1).join(".")', '"."+L'],
  // `addCues`, `newCue` and `addCueToTrack`: the captions of the picture.
  [
    "for(var a,s,o,l,u=!1,d=n.length;d--;){var h=n[d],f=(a=h[0],s=h[1],o=t,l=r,Math.min(s,l)-Math.max(a,o));if(f>=0&&" +
      "(h[0]=Math.min(h[0],t),h[1]=Math.max(h[1],r),u=!0,f/(r-t)>.5))return}if(u||n.push([t,r]),this.config",
    "if(cueSeen(n,t,r))return;if(this.config"
  ],
  ["f.getCueById(v)||", "cueOf(e,v)||"],
  [
    'e.cues&&!e.cues.getCueById(t.id))try{if(e.addCue(t),!e.cues.getCueById(t.id))throw new Error("addCue is failed for: "+t)}',
    'e.cues&&!cueOf(e,t.id))try{if(e.addCue(t),t.track!==e)throw new Error("addCue is failed for: "+t);e.cueIds.set(t.id,t)}'
  ],
  ["i.id=t.id,e.addCue(i)}", "i.id=t.id,e.addCue(i),e.cueIds.set(i.id,i)}"],
  ["function Vl(e,t){", `${oneLine(cueSeen)}${oneLine(cueOf)}function Vl(e,t){`]
];

/** Apache-2.0, section 4b, asks a changed file to say so. */
const NOTICE = "// Changed by torrent-tv/server: reads, steps and waits are bounded by what an answer holds (utils/hls-js-file.js).";

/**
 * hls.js with what it does for a playlist or a fragment bounded by what the answer holds, whatever times and lengths the
 * answer states (torrent-tv/meta#588). hls.js has no settings for it.
 *
 * @param {string} text - The installed `hls.min.js`.
 * @returns {string}
 * @throws {Error} When an expression to change is not in the text exactly once: the file is of another version of hls.js.
 */
export function boundUnitReads(text) {
  let changed = text;
  for (const [found, replacement] of EDITS) {
    const parts = changed.split(found);
    if (parts.length !== 2) {
      throw new Error(`hls.min.js has ${found} ${parts.length - 1} times, not once: it cannot be bounded`);
    }
    changed = parts.join(replacement);
  }
  return `${changed.trimEnd()}\n${NOTICE}\n`;
}
