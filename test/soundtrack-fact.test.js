import assert from "node:assert/strict";
import test from "node:test";
import { stopNetReporter } from "../public/domain/net-report.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

/** The page copies the first to the browser, and has the second re-encoded. */
const [PLAYED] = ["aac", "dts"];

/** The page with a proxy whose film has a soundtrack of each of these codecs; undefined is one the proxy cannot name. */
async function pageWith(t, codecs, options) {
  const proxy = new ProxyProcess(options);
  proxy.film.audioTracks = codecs.map((codec, index) => ({ index, codec, language: "eng" }));
  const page = await ViewingPage.load(t, proxy);
  t.after(stopNetReporter);
  page.audioTracks = codecs.map((_codec, id) => ({ id, name: `Track ${id}` }));
  return { page, proxy };
}
const statedBy = ({ body }) => {
  const { audioTrackIndex = 0, transcodeAudio } = JSON.parse(body);
  return { trackIndex: audioTrackIndex, browserPlays: !transcodeAudio };
};

test("of two soundtracks of one language the chosen one stays in a session opened again, and the next episode looks the choice up", async (t) => {
  const { page, proxy } = await pageWith(t, [PLAYED]);
  const inLanguages = (...languages) => languages.map((language, index) => ({ index, codec: PLAYED, language }));
  proxy.film.audioTracks = inLanguages("rus", "eng", "eng");
  // The film has one soundtrack for the player, so another one is another session.
  page.audioTracks = [{ id: 0, name: "Track 0" }];
  await page.play({ currentTime: 100 });
  await page.selectAudioTrack(2);
  await page.until(() => proxy.sessionStarts.length === 2, "the session is opened again");
  assert.equal(statedBy(proxy.sessionStarts[1]).trackIndex, 2, "the second of the two plays");
  await page.until(() => page.state === "ADVANCING", "the film plays");
  // The next episode has the chosen language at another place than the track it opens on.
  proxy.film.audioTracks = inLanguages("rus", "eng");
  await page.selectFile(3);
  await page.until(() => proxy.sessionStarts.length === 3, "the next episode is asked for");
  assert.equal(statedBy(proxy.sessionStarts[2]).trackIndex, 1);
});
