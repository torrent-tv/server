import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The page builds the transcode wait inside one large method that needs a
// browser, so this join is read from its source, as
// test/prebuffer-supply-line.test.js cuts the page's methods out of it
// (torrent-tv/meta#239).
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the request report names the seek's restating window as the reason streams stopped", () => {
  assert.match(source, /getRequestStreams: \(now\) =>\s*this\.#hlsPlayer\.requestStreams\(now, this\.#seekPosition\.restating \? "seek-restatement" : null\)/);
});
