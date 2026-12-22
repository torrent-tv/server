import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The page builds the transcode wait inside one large method that needs a
// browser, so these two joins are read from its source, as
// test/prebuffer-supply-line.test.js cuts the page's methods out of it
// (torrent-tv/meta#239).
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the request report names the seek's restating window as the reason streams stopped", () => {
  assert.match(source, /getRequestStreams: \(now\) =>\s*this\.#hlsPlayer\.requestStreams\(now, this\.#seekPosition\.restating \? "seek-restatement" : null\)/);
});

test("the playlist wait shows each progress read through the shared handler for the file being opened, with a stop check bound to its attempt",
  () => {
    assert.match(source, /onTranscodeProgress: \(progress\) =>\s*this\.#showWaitProgress\(progress, fileIndex, \(\) => playerEpoch !== this\.#playbackEpoch\)/);
  });
