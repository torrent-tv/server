import assert from "node:assert/strict";
import test from "node:test";
import { createHlsPlayer } from "../public/domain/hls-player.js";

/** The configuration `play` gives hls.js; the player is not made. */
async function configurationOf(t) {
  let configuration = null;
  class FakeHls {
    static DefaultConfig = { errorController: class {} };
    static isSupported() { return true; }
    constructor(given) {
      configuration = given;
      throw new Error("no player in this test");
    }
  }
  const previous = { Hls: globalThis.Hls, document: globalThis.document };
  t.after(() => Object.assign(globalThis, previous));
  Object.assign(globalThis, { Hls: FakeHls, document: { dispatchEvent: () => true } });
  await assert.rejects(createHlsPlayer(() => {}).play({}, "/index.m3u8", {}), /no player in this test/);
  return configuration;
}

// The proxy writes neither kind and the page reads none (torrent-tv/meta#588).
test("hls.js keeps no list of cues for events and ID3 tags", async t => {
  const { enableEmsgMetadataCues, enableID3MetadataCues } = await configurationOf(t);
  assert.deepEqual({ enableEmsgMetadataCues, enableID3MetadataCues }, { enableEmsgMetadataCues: false, enableID3MetadataCues: false });
});

test("the captions inside the picture stay as hls.js has them by itself", async t => {
  assert.equal("enableCEA708Captions" in await configurationOf(t), false);
});
