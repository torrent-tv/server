import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import { createMediaStore } from "media-chrome/media-store/media-store.js";
import { formatTime } from "media-chrome/utils/time.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { parseVttCues } from "../public/domain/vtt-cues.js";
import { MEDIA_INFO_EVENTS, PLAYER_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const FILE_INDEX = 0;
const SIDECAR_INDEX = 1;
const LATE_INDEX = 2;
const PRIOR = { hash: "a".repeat(40), duration: 96, position: 24, key: "torrent:prior", cue: "Prior source" };
const NEXT = { hash: "b".repeat(40), duration: 48, position: 0, key: "torrent:next", cue: "Replacement source" };
const VIDEO = { fileIndex: FILE_INDEX, name: "Film.mkv", kind: "video", length: 1e9 };
const textFile = (fileIndex, code) => ({ fileIndex, name: `Film.${code}.vtt`, kind: "subtitle", length: 100, naming: { code } });
const sidecar = textFile(SIDECAR_INDEX, "en");
const late = textFile(LATE_INDEX, "ru");
const json = (body) => ({ status: 200, body: JSON.stringify(body) });
const cueFile = (text) => `WEBVTT\n\n00:00:00.000 --> 00:01:00.000\n${text}\n`;
const TIMEOUT = 5_000; // Same runner backstop as test/http-problem-page.test.js.
const HELD_SUBTITLE = "Late prior subtitle";

function offer(proxy, source, sidecars) {
  const files = [VIDEO, ...sidecars];
  proxy.answerWith(/^POST \/api\/sources$/, () => json({ playbackMapVersion: 1, sourceKey: source.key }));
  proxy.answerWith(/^GET \/api\/sources\/[^/]+\/files$/, () => json({
    name: "Film", infoHash: source.hash, files, items: [{ fileIndex: FILE_INDEX }]
  }));
  proxy.answerWith(/^POST \/api\/playback-plan$/, () => json({
    mode: "hls", audioCodec: "aac", videoCodec: "h264", container: "matroska", durationSeconds: source.duration,
    videoWidth: 1280, videoHeight: 720, audioTracks: proxy.film.audioTracks, subtitleTracks: [], sidecarSubtitles: sidecars
  }));
  proxy.answerWith(/^GET \/api\/subtitles$/, ({ query }) => {
    const index = Number(new URLSearchParams(query).get("fileIndex"));
    return { status: 200, headers: { "x-test-subtitle": index === LATE_INDEX ? "held" : "live" },
      body: cueFile(index === LATE_INDEX ? HELD_SUBTITLE : source.cue) };
  });
  return files.map(({ fileIndex, ...file }) => ({ ...file, index: fileIndex, relativePath: file.name, isVideo: file.kind === "video" }));
}

/* test-double: {"collaborator":"media-chrome controller and time control custom elements","reason":"unavailable-dependency","evidence":"The Node runner has no custom element lifecycle or shadow DOM. The pinned package selects its server shim, whose HTMLElement has no shadow root. The test plan records the real control in Chrome Canary.","preserves":"The pinned media store still owns event handling and values. The test receivers mirror changed-property delivery and use the pinned time formatter."} */
function timeControls(video) {
  const controller = document.querySelector("#player__controller");
  const display = document.querySelector("media-time-display");
  const range = document.querySelector("#player__time-range");
  const store = createMediaStore({ media: video });
  controller.mediaStore = store;
  display.localName = "media-time-display";
  range.localName = "media-time-range";
  // The media controller forwards changed state values to its controls.
  // The installed store owns what is recomputed for each media event.
  let previous = {};
  const unsubscribe = store.subscribe((state) => {
    for (const key of ["mediaCurrentTime", "mediaDuration", "mediaSeekable", "mediaPreviewTime"]) {
      if (Object.is(state[key], previous[key])) continue;
      display[key] = range[key] = state[key];
    }
    previous = state;
  });
  const text = () => `${formatTime(display.mediaCurrentTime ?? 0)} / ${formatTime(
    Number.isFinite(display.mediaDuration) ? display.mediaDuration : display.mediaSeekable?.at(-1) ?? 0
  )}`;
  const hover = (seconds) => store.dispatch(new CustomEvent("mediapreviewrequest", { detail: seconds }));
  const preview = () => range.mediaPreviewTime;
  return { text, hover, preview, unsubscribe };
}

function openSource(page, proxy, source, sidecars = [], entry = "parsed torrent") {
  page.durationSeconds = source.duration;
  const files = offer(proxy, source, sidecars);
  if (entry === "magnet link") {
    return page.open({ fileIndex: FILE_INDEX, currentTime: source.position, magnetUri: `magnet:?xt=urn:btih:${source.hash}&dn=Film` });
  }
  return page.openParsed({ infoHash: source.hash, currentTime: source.position, files });
}

async function observesSource(page, proxy, source) {
  await page.until(() => page.state === "ADVANCING" && !page.video.paused && page.video.readyState >= 2,
    `source ${source.key} to play`);
  await page.seesPictureMove();
  const { sourceKey, fileIndex } = JSON.parse(proxy.asked(/^POST \/api\/playback-plan$/).at(-1).body);
  assert.deepEqual({ sourceKey, fileIndex }, { sourceKey: source.key, fileIndex: FILE_INDEX });
}

async function open(page, proxy, source, sidecars) {
  await openSource(page, proxy, source, sidecars);
  await observesSource(page, proxy, source);
}

async function selectSidecar(page) {
  await page.until(() => page.menu.some(({ key }) => key.endsWith(`:sidecar:${SIDECAR_INDEX}`)), "the sidecar appears in the menu");
  const { key } = page.menu.find(({ key }) => key.endsWith(`:sidecar:${SIDECAR_INDEX}`));
  document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.SELECT_SUBTITLE_TRACK, { detail: { key } }));
  await settled();
  const track = page.video.textTracks[0];
  assert.equal(track.mode, "showing");
  return track;
}

async function assertActiveSidecar(page, track, expectedText) {
  const element = page.video.elements.find((element) => element.track === track);
  assert.ok(element, "the selected native track is attached to the video");
  assert.equal(track.mode, "showing");
  const body = resolveObjectURL(element.src);
  assert.equal(body?.type, "text/vtt", "the attached track reads a WebVTT Blob");
  const cues = parseVttCues(await body.text());
  const activeCues = cues.filter(({ startSeconds, endSeconds }) => startSeconds <= page.video.currentTime && page.video.currentTime < endSeconds);
  assert.deepEqual(activeCues.map(({ text }) => text), [expectedText]);
  return element;
}

function assertEmptyMedia(video) {
  assert.equal(video.src, "", "the retiring video releases its source URL");
  assert.equal(video.paused, true);
  assert.equal(video.readyState, 0);
  assert.equal(video.currentTime, 0);
  assert.ok(Number.isNaN(video.duration));
  assert.equal(video.seekable.length, 0);
  assert.equal(video.buffered.length, 0);
}

test("the player retires outgoing time at close and displays the advancing replacement", { timeout: TIMEOUT }, async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy, { player: true });
  const controls = timeControls(page.video);
  t.after(controls.unsubscribe);
  await open(page, proxy, PRIOR, [sidecar]);
  await selectSidecar(page);
  assert.equal(controls.text(), `${formatTime(page.video.currentTime)} / ${formatTime(PRIOR.duration)}`);
  assert.ok(page.video.currentTime >= PRIOR.position);
  controls.hover(PRIOR.position);
  assert.equal(controls.preview(), PRIOR.position);
  page.clickClose();
  assert.equal(page.state, "IDLE");
  assertEmptyMedia(page.video);
  const retiredTime = controls.text();
  const retiredPreview = controls.preview();
  await settled();
  await open(page, proxy, NEXT);
  assert.ok(page.video.currentTime > NEXT.position);
  const replacementTime = `${formatTime(page.video.currentTime)} / ${formatTime(NEXT.duration)}`;
  assert.equal(controls.text(), replacementTime);
  page.video.dispatchEvent(new Event("timeupdate"));
  assert.equal(controls.text(), replacementTime, "a queued event reads the new source's own time");
  await page.until(() => page.video.currentTime >= 1, "the replacement advances to its first whole second");
  assert.equal(controls.text(), `${formatTime(page.video.currentTime)} / ${formatTime(NEXT.duration)}`);
  assert.deepEqual({ time: retiredTime, preview: retiredPreview }, { time: "0:00 / 0:00", preview: undefined },
    "elapsed time, duration and seek preview are discarded before queued media events");
});

async function playingDirectly(t) {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy, { player: true });
  const controls = timeControls(page.video);
  t.after(controls.unsubscribe);
  const address = "https://seed.invalid/source-presentation/";
  await page.openFromAddress({ currentTime: PRIOR.position, address });
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime > PRIOR.position && page.video.readyState >= 2,
    "the video advances from its direct address");
  assert.ok(page.video.src.startsWith(address), "the outgoing video reads from its direct address");
  assert.ok(page.video.buffered.length > 0);
  assert.equal(controls.text(), `${formatTime(page.video.currentTime)} / ${formatTime(page.video.duration)}`);
  controls.hover(PRIOR.position);
  assert.equal(controls.preview(), PRIOR.position);
  return { controls, page, proxy };
}

test("closing a directly addressed video releases the media and seek preview", { timeout: TIMEOUT }, async (t) => {
  const { controls, page } = await playingDirectly(t);
  page.clickClose();
  assert.equal(page.state, "IDLE");
  assertEmptyMedia(page.video);
  assert.equal(controls.preview(), undefined);
});

for (const entry of ["parsed torrent", "magnet link"]) {
  test(`opening a ${entry} retires the directly addressed source without an explicit close`, { timeout: TIMEOUT }, async (t) => {
    const { controls, page, proxy } = await playingDirectly(t);
    const opening = openSource(page, proxy, NEXT, [], entry);
    assertEmptyMedia(page.video);
    const retiredTime = controls.text();
    const retiredPreview = controls.preview();
    await opening;
    await observesSource(page, proxy, NEXT);
    assert.equal(controls.text(), `${formatTime(page.video.currentTime)} / ${formatTime(NEXT.duration)}`);
    assert.deepEqual({ time: retiredTime, preview: retiredPreview }, { time: "0:00 / 0:00", preview: undefined },
      "the replacement does not inherit the previous time display or seek preview");
  });
}

test("closing the source disables its showing track before an unsubtitled replacement advances", { timeout: TIMEOUT }, async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy, { player: true });
  await open(page, proxy, PRIOR, [sidecar]);
  const track = await selectSidecar(page);
  const element = await assertActiveSidecar(page, track, PRIOR.cue);
  page.clickClose();
  assert.equal(element.video, null);
  await settled();
  await open(page, proxy, NEXT);
  assert.equal(page.video.textTracks.length, 0);
  assert.deepEqual(page.menu, []);
  assert.equal(element.modeAtRemoval, "disabled", "the outgoing sidecar stops showing its cues before detachment");
});

test("a previous sidecar body cannot republish cues or menu entries alongside the replacement sidecar", { timeout: TIMEOUT }, async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy, { player: true });
  const releaseBody = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  const readFinished = Promise.withResolvers();
  const fetch = ProxyTransport.prototype.fetch;
  /* test-double: {"collaborator":"ProxyTransport.prototype.fetch","reason":"unreachable-fault","evidence":"WebRtcProxy resolves fetch at the final body frame and its buffered text() resolves immediately. Holding wire frames delays fetch itself, so the real wire interface cannot pause the subtitle reader after fetch has resolved.","preserves":"Delegates every request to real fetch() and exposes its unchanged response metadata. Only the marked sidecar response gets a controllable body read."} */
  t.mock.method(ProxyTransport.prototype, "fetch", async function (...args) {
    const response = await fetch.apply(this, args);
    if (response.headers.get("x-test-subtitle") === "held") {
      const readText = response.text.bind(response);
      /* test-double: {"collaborator":"data-channel response.text","reason":"unreachable-fault","evidence":"The real response decodes an already buffered body and has no frame to withhold after text() starts.","preserves":"Returns the genuine decoded body, with completion released only after the replacement source advances."} */
      response.text = async () => {
        readStarted.resolve();
        await releaseBody.promise;
        const body = await readText();
        readFinished.resolve(body);
        return body;
      };
    }
    return response;
  });
  const evidence = [];
  document.addEventListener(MEDIA_INFO_EVENTS.SUBTITLE_EVIDENCE, (event) => { evidence.push(event.detail.vtt); });
  await open(page, proxy, PRIOR, [sidecar, late]);
  await selectSidecar(page);
  await readStarted.promise;
  page.clickClose();
  await settled();
  await open(page, proxy, NEXT, [sidecar]);
  const replacement = await selectSidecar(page);
  await assertActiveSidecar(page, replacement, NEXT.cue);
  const menu = page.menu;
  assert.deepEqual(evidence, [cueFile(PRIOR.cue), cueFile(NEXT.cue)]);
  releaseBody.resolve();
  assert.equal(await readFinished.promise, cueFile(HELD_SUBTITLE));
  await settled();
  assert.deepEqual([...page.video.textTracks], [replacement]);
  await assertActiveSidecar(page, replacement, NEXT.cue);
  assert.deepEqual(page.menu, menu);
  assert.deepEqual(evidence, [cueFile(PRIOR.cue), cueFile(NEXT.cue)]);
});
