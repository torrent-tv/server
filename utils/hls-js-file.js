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

// Exact 1.7.5 owners. These are optional observation calls, not alternative
// callbacks or substitutes for the library's clock, queue or buffer values.
const DELIVERY_EDITS = [
  // audio-stream-controller: MAIN assignment, pending payload cache and its
  // consuming (not announcing) branch.
  ["if(this.initPTS=o,this.log(", 'if(this.initPTS=o,this.hls?.__ttvDelivery?.("available",this,r,o[l]),this.log('],
  ["payload:l.flush().buffer,networkDetails:null};this._handleFragmentLoadProgress(h)",
    'payload:l.flush().buffer,networkDetails:null};this.hls?.__ttvDelivery?.("consume",this,a,this.initPTS[s.cc]);this._handleFragmentLoadProgress(h)'],
  ["cache.push(new Uint8Array(n)),this.state!==Un.STOPPED",
    'cache.push(new Uint8Array(n)),this.hls?.__ttvDelivery?.("hold",this,this.waitingData),this.state!==Un.STOPPED'],
  ["t&&(this.fragmentTracker.removeFragment(t.frag),this.waitingData=null)",
    't&&(this.hls?.__ttvDelivery?.("abandon",t),this.fragmentTracker.removeFragment(t.frag),this.waitingData=null)'],
  // The actual audio-stream controller install follows assignment to its
  // own Level and last-loaded pointer; cached parser events never pass here.
  ["u.details=n,this.levelLastLoaded=u,this.startFragRequested",
    'u.details=n,this.levelLastLoaded=u,this.hls?.__ttvDelivery?.("playlistInstalled",this,u,n,t,l),this.startFragRequested'],
  // Read only after the actual selected native idle guards accept details.
  ["if(!o||this.waitForLive(s)||this.waitForCdnTuneIn(o))return this.state=Un.WAITING_TRACK,void(this.startFragRequested=!1);var l=this.getBufferOutput()",
    'if(!o||this.waitForLive(s)||this.waitForCdnTuneIn(o))return this.state=Un.WAITING_TRACK,void(this.startFragRequested=!1);this.hls?.__ttvDelivery?.("playlistRead",this,s,o,n);var l=this.getBufferOutput()'],
  // Capture the changed selection before any HLS listener can synchronously
  // discard old requests or start loading data from the new rendition.
  ["this.currentTrack=n,this.hls.trigger(G.AUDIO_TRACK_SWITCHING", 'this.currentTrack=n,this.hls?.__ttvDelivery?.("selection","alt-audio",e,n),this.hls.trigger(G.AUDIO_TRACK_SWITCHING'],
  ['this.hls.trigger(G.LEVEL_SWITCHING,u);var d=o.details', 'this.hls?.__ttvDelivery?.("selection","main",u.level,o),this.hls.trigger(G.LEVEL_SWITCHING,u);var d=o.details'],
  // base-stream-controller's actual init bypass.
  ["var t,r=this,i=e.initSegment;if(!this.bitrateTest&&W(e)&&i&&!i.data)",
    'var t,r=this,i=e.initSegment;if(!this.bitrateTest&&W(e)&&i?.data)this.hls?.__ttvDelivery?.("retainedInit",e,i);if(!this.bitrateTest&&W(e)&&i&&!i.data)'],
  // MAIN's timestamp publication has the exact parser metadata and part.
  // The public timestamp event drops both, so the audio hook can only consume
  // the relationship when it sees the actual offset object from this edge.
  ["var S=qa(this.initPTS);r.trigger(G.INIT_PTS_FOUND",
    'var S=qa(this.initPTS);r.__ttvDelivery?.("mainClock",this,s,o,e.chunkMeta,S[s.cc]);r.trigger(G.INIT_PTS_FOUND'],
  // Transmuxer-interface: input dispatch and worker/inline return.
  ["if(this.frag=n,this.part=a,this.workerContext)", 'if(this.frag=n,this.part=a,this.hls?.__ttvDelivery?.("parse",this,n,a,l,u),this.workerContext)'],
  ["r.flush=function(e){var t=this;e.transmuxing.start=self.performance.now();",
    'r.flush=function(e){var t=this;e.transmuxing.start=self.performance.now();this.hls?.__ttvDelivery?.("flush",this,e);'],
  ['case"flush":a.onFlush(t.data);break',
    'case"flush":a.hls?.__ttvDelivery?.("flushed",a,t.data);a.onFlush(t.data);break'],
  ["this.onFlush(t)},r.configureTransmuxer", 'this.hls?.__ttvDelivery?.("flushed",this,t),this.onFlush(t)},r.configureTransmuxer'],
  ["r.reset=function(){if(this.frag=null,this.part=null,this.workerContext)",
    'r.reset=function(){if(this.hls?.__ttvDelivery?.("resetParser",this),this.frag=null,this.part=null,this.workerContext)'],
  ['r.transmuxerError=function(e,t,r){this.hls&&', 'r.transmuxerError=function(e,t,r){this.hls?.__ttvDelivery?.("parseFailed",this,t),this.hls&&'],
  ["t.data=t.data||{},t.data.frag=a.frag",
    't.data=t.data||{},t.event===G.ERROR&&t.data.details===B.FRAG_PARSING_ERROR&&r.__ttvDelivery?.("parseFailed",a,t.data.chunkMeta),t.data.frag=a.frag'],
  ["e.chunkMeta.transmuxing.end=self.performance.now(),this.onTransmuxComplete(e)",
    'e.chunkMeta.transmuxing.end=self.performance.now(),this.hls?.__ttvDelivery?.("parsed",this,e.chunkMeta,e.remuxResult),this.onTransmuxComplete(e)'],
  // Actual init submission can use the enclosing media fragment's numeric SN.
  ["this.hls.trigger(G.BUFFER_APPENDING,o)}this.tickImmediate()",
    'this.hls?.__ttvDelivery?.("init",o),this.hls.trigger(G.BUFFER_APPENDING,o)}this.tickImmediate()'],
  ["null!=a&&a.byteLength&&n.hls.trigger(G.BUFFER_APPENDING,{type:e,data:a,frag:r,part:null,chunkMeta:i,parent:r.type})",
    'if(null!=a&&a.byteLength){var q={type:e,data:a,frag:r,part:null,chunkMeta:i,parent:r.type};n.hls?.__ttvDelivery?.("init",q),n.hls.trigger(G.BUFFER_APPENDING,q)}'],
  // buffer-controller: register before synchronous queue reentry. Native
  // append and matching operation ack (including error handling) are separate.
  ["this.append(w,a,this.isPending(this.tracks[a]))",
    'this.hls?.__ttvDelivery?.("queue",w,t,"audio"===a&&this.operationQueue?.audioBlocking(),!!this.currentOp(a),this.isPending(this.tracks[a])),this.append(w,a,this.isPending(this.tracks[a]))'],
  ["n.appendBuffer(e)},r.appendTimeoutHandler", 'this.hls?.__ttvDelivery?.("execute",this.currentOp(t),t,n),n.appendBuffer(e)},r.appendTimeoutHandler'],
  ["var t={};if(r.sourceBuffers.forEach",
    'r.hls?.__ttvDelivery?.("ack",w);var t={};if(r.sourceBuffers.forEach'],
  ["return void r.insertNext([h,w,c],a)", 'return r.hls?.__ttvDelivery?.("error",w,!0),void r.insertNext([h,w,c],a)'],
  ['f&&(r.getFragmentAppendProgress(o).errored=!0);var g={type:',
    'r.hls?.__ttvDelivery?.("error",w,!1),f&&(r.getFragmentAppendProgress(o).errored=!0);var g={type:'],
  ["t[u]=d,a.buffer=l}catch", 't[u]=d,a.buffer=l,this.hls?.__ttvDelivery?.("created",n,l,a.id)}catch'],
  ["this.removeBufferListeners(e),this.addBufferListener(e,\"updatestart\"", 'this.hls?.__ttvDelivery?.("attached",e,i,t.id),this.removeBufferListeners(e),this.addBufferListener(e,"updatestart"'],
  ['s.remove(d,h)},r.appendExecutor', 'this.hls?.__ttvDelivery?.("remove",this.currentOp(e),e,s),s.remove(d,h)},r.appendExecutor'],
  ['i.log("Remove request "+t+"-"+r+" from "+e+" Source Buffer complete', 'i.hls?.__ttvDelivery?.("ack",i.currentOp(e)),i.log("Remove request "+t+"-"+r+" from "+e+" Source Buffer complete'],
  ['i.warn("Failed to remove "+t+"-"+r+', 'i.hls?.__ttvDelivery?.("error",i.currentOp(e),!1),i.warn("Failed to remove "+t+"-"+r+'],
  ["if(this.removeBuffer(e),r)try", 'if(this.hls?.__ttvDelivery?.("retired",e,r),this.removeBuffer(e),r)try']
];

function observeDelivery(text) {
  let changed = text;
  for (const [found, replacement] of DELIVERY_EDITS) {
    const parts = changed.split(found);
    // An unsupported pin still plays with all the existing read guards, but
    // the player reports that it cannot see append execution internals.
    if (parts.length !== 2) return text;
    changed = parts.join(replacement);
  }
  return changed;
}

/** Apache-2.0, section 4b, asks a changed file to say so. */
const NOTICE = "// Changed by torrent-tv/server: reads, steps and waits are bounded; optional delivery observations are exposed (utils/hls-js-file.js).";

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
  return `${observeDelivery(changed).trimEnd()}\n${NOTICE}\n`;
}
