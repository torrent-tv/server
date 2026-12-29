import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PAST_THEIR_SAMPLE, withCaptions, withoutUnits } from "./fixtures/caption-fragments.js";
import { hlsWorker } from "./fixtures/hls-worker.js";
import { initSegment, listedFragment } from "./fixtures/mp4-fragment.js";

// hls.js reads each caption unit of a video sample over the length the unit states. In the file the server serves the
// reading ends with the sample (torrent-tv/meta#588). The file runs here as its own worker, as in the page.
const installed = readFileSync(new URL("../node_modules/hls.js/dist/hls.min.js", import.meta.url), "utf8");
const edited = async (text = installed) => (await import("../utils/hls-js-file.js")).boundUnitReads(text);
const BOUND = { timeout: 30_000 };

for (const [run, build] of Object.entries(PAST_THEIR_SAMPLE)) {
  test(`caption units that state more than their sample are read no further than the fragment, in a run with ${run}`,
    { ...BOUND }, async () => {
      const few = build(100);
      assert.ok(hlsWorker(installed)(initSegment(), few).captionBytes > few.length, "the unchanged file reads past the samples");
      const many = build(1_000);
      const { captionBytes } = hlsWorker(await edited())(initSegment(), many);
      assert.ok(captionBytes > 0, "the units are read");
      assert.ok(captionBytes <= many.length, `${captionBytes} bytes read of ${many.length}`);
    });
}

for (const [name, init, fragment, captions] of [
  ["H.264 without a caption unit", initSegment(), listedFragment(96, 400), false],
  ["H.264 with a caption unit, in a run with every column", initSegment(), withCaptions("every column"), true],
  ["H.264 with a caption unit, in a run with only size and flags", initSegment(), withCaptions("only size and flags"), true],
  ["AV1", initSegment("av01"), withoutUnits(), false]
]) {
  test(`a valid fragment of ${name} gives the messages of the unchanged file, and its caption units are read as there`, { ...BOUND }, async () => {
    const before = hlsWorker(installed)(init, fragment);
    assert.match(before.messages, /"moof|"data1":"\d+ bytes/, "the media is remuxed");
    if (captions) assert.ok(before.captionBytes > 0, "the caption unit is read");
    const after = hlsWorker(await edited())(init, fragment);
    assert.equal(after.messages, before.messages);
    if (captions) assert.equal(after.captionBytes, before.captionBytes);
  });
}

test("the changed file says at its end that it was changed, on a line of its own", async () => {
  const lines = text => text.trimEnd().split("\n");
  const changed = lines(await edited());
  assert.equal(changed.length, lines(installed).length + 1);
  assert.match(changed.at(-1), /^\s*(?:\/\/|\/\*).*(?:chang|modif)/i);
});

const CHANGED = ["e.subarray(re,re+ne)", "e.subarray(Ae,Ae+Ie)"];
// The steps, searches, copies and waits whose length a playlist or a fragment would decide.
const BOUNDED = [
  "for(r=t<e?-za:za;Math.abs(e-t)>4294967296;)e+=r;return e",
  "n>0&&n<r&&(r=n)",
  "if(o<u)a+=o;",
  "r=Math.min(a+18612,e.length-Ia)+1",
  "p.data=ht(p.data,t.subarray(0,f))",
  "E.data=ht(E.data,t)",
  "function ht(e,t){",
  "for(;l[0].length<19&&l.length>1;)l[0]=ht(l[0],l[1]),l.splice(1,1);",
  "k<1e4&&g",
  "v+=p}if(g)return 0",
  'new Array(L+1).join(".")',
  "for(var a,s,o,l,u=!1,d=n.length;d--;){var h=n[d],f=(a=h[0],s=h[1],o=t,l=r,Math.min(s,l)-Math.max(a,o));if(f>=0&&" +
    "(h[0]=Math.min(h[0],t),h[1]=Math.max(h[1],r),u=!0,f/(r-t)>.5))return}if(u||n.push([t,r]),this.config",
  "f.getCueById(v)||",
  "e.cues&&!e.cues.getCueById(t.id))try{if(e.addCue(t),!e.cues.getCueById(t.id))throw new Error(\"addCue is failed for: \"+t)}",
  "i.id=t.id,e.addCue(i)}",
  "function Vl(e,t){"
];
for (const [expression, options] of [...CHANGED.map(found => [found, {}]), ...BOUNDED.map(found => [found, {}])]) {
  test(`a file of hls.js without ${expression.slice(0, 60)}, or with two of it, is refused by name`, options, async () => {
    assert.equal(installed.split(expression).length, 2, "the installed file has it once");
    for (const [times, text] of [[0, installed.replace(expression, "e.subarray(0)")], [2, `${installed}\n${expression}`]]) {
      await assert.rejects(edited(text), error => error.message.includes(`${expression} ${times} times`));
    }
  });
}
