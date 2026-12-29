// The life of embedded subtitle delivery across a file switch, a reconnect and
// a page the proxy has not yet answered (torrent-tv/meta#48).
//
// Three defects were found here by review on 2026-08-20, and none had a check:
// a listener stayed registered for every episode opened, a delivery wrote its
// read position after the file it belonged to had been left, and a delivery
// that was ending removed the entry of the one that replaced it. Delivery now
// belongs to `SubtitlePlayback`: one `change` listener for the life of the
// `<video>` element, a one-off seed per track, pushes after it, and a
// re-subscription after a reconnect. These checks hold that shape against the
// browser's own events, with every network answer released by hand.
//
// No browser, no proxy and no torrent: the `<video>`, its track list, the track
// elements and the transport are fakes, and the timers are node's mock timers.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { SubtitlePlayback } from "../public/components/loading/SubtitlePlayback.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { embeddedSubtitleIdentity, subtitleStartChoice } from "../public/domain/subtitle-start.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";
import { announceFilm, answer, fail, FakeVideo, fakeTransport, fakeViewing, installSubtitlePage, offering, vtt } from "./fixtures/subtitle-playback.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One embedded text track, as the proxy's plan states it; no container default. */
const PLAN = { subtitleTracks: [{ index: 0, textBased: true, language: "eng" }] };

function setUp(t, { honoursAbort = true, fetch = () => assert.fail("provider discovery must not run in this check"),
  registerSourceOnProxy = async () => "source-key" } = {}) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const restore = installSubtitlePage({
    // Read through at call time, so the mocked timers are the ones used.
    window: {
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (...args) => setInterval(...args),
      clearInterval: (id) => clearInterval(id)
    },
    // Provider discovery is not asked for a file with no media information; a check that announces some gives `fetch`.
    fetch
  });

  const video = new FakeVideo();
  const transport = fakeTransport({ honoursAbort });
  const viewing = fakeViewing();
  const pageSignal = new AbortController().signal;
  const logged = [];
  /** What the choice was each time a wait for the one before it was told to look again. */
  const waitEnds = [];
  const playback = new SubtitlePlayback({
    getVideoElement: () => video,
    getTransport: () => transport,
    getFiles: () => [{ name: "e1.mkv" }, { name: "e2.mkv" }],
    registerSourceOnProxy,
    getAbortSignal: () => pageSignal,
    getConsumerId: () => "viewer-1",
    logEvent: line => { logged.push(line); },
    viewing,
    subtitleWaitMayEnd: () => { waitEnds.push(viewing.choice); }
  });
  playback.setPlan(PLAN);
  // One hook, in this order: the component is cleared while the fakes it
  // reaches for still stand, and only then are the globals given back.
  t.after(() => {
    playback.clear();
    restore();
    mock.timers.reset();
  });

  /** Open a file, let its track elements load, and let the first seed go out. */
  async function open(fileIndex) {
    await playback.loadForVideo(fileIndex);
    video.loadTracks();
    await settle();
  }
  const currentTrack = () => video.textTracks[0];
  return { video, transport, viewing, playback, logged, waitEnds, open, currentTrack };
}

test("one change listener serves every episode, and it writes the choice for the episode open now", async (t) => {
  const { video, viewing, open, currentTrack } = setUp(t);
  await open(0);
  await open(1);
  await open(0);
  await open(1);
  assert.equal(video.textTracks.changeListeners, 1, "a listener per file accumulates and answers for the file it was made for");

  // The viewer switches the track on: the choice is written for the file that
  // is open, never for the one the listener was created under.
  currentTrack().mode = "showing";
  video.textTracks.fireChange();
  await settle();
  assert.deepEqual(viewing.changes, [{ fileIndex: 1, trackIndex: 0 }]);
});

test("a seed answered after its file was left writes neither cues nor its read position into the next file", async (t) => {
  const { transport, playback, open, currentTrack } = setUp(t, { honoursAbort: false });
  await open(0);
  const [leftBehind] = transport.seeds(0);
  assert.ok(leftBehind, "opening a file asks for the cues the proxy has already read");

  await open(1);
  const [current] = transport.seeds(1);
  // The answer for the file that was left arrives first, with a cursor far
  // ahead of anything the new file has been told.
  answer(leftBehind, { body: vtt("from the episode left behind"), headers: { "x-subtitle-cursor": "7" } });
  await settle();
  assert.deepEqual(currentTrack().cues, [], "cues of the file that was left landed in the one open now");

  answer(current, { body: vtt("this episode"), headers: { "x-subtitle-cursor": "2" } });
  await settle();
  assert.deepEqual(currentTrack().cues.map((cue) => cue.text), ["this episode"]);

  // After a reconnect the page asks from where IT left off. A cursor written
  // by the stale seed would ask from 7 and lose cues 3-7 of this episode.
  playback.onTransportReconnected();
  await settle();
  const resubscribed = transport.seeds(1).at(-1);
  assert.notEqual(resubscribed, current);
  assert.match(resubscribed.url, /&since=2$/);
});

test("a seed still waiting for the proxy stops at its next step once its file is left", async (t) => {
  const { transport, open } = setUp(t);
  await open(0);
  // An older proxy that has not read the track yet and does not push: the seed
  // asks again after its poll interval.
  answer(transport.seeds(0)[0], { status: 202 });
  await settle();
  mock.timers.tick(5_000);
  await settle();
  assert.equal(transport.seeds(0).length, 2, "a seed waiting on a proxy that does not push asks again");
  answer(transport.seeds(0)[1], { status: 202 });
  await settle();

  await open(1);
  const asksForNext = transport.seeds(1).length;
  mock.timers.tick(5_000);
  await settle();
  assert.equal(transport.seeds(0).length, 2, "the seed of a file that was left asked the proxy again");
  assert.equal(transport.seeds(1).length, asksForNext, "the stale seed's step disturbed the open file's own seed");
});

test("a proxy that pushes ends the seed: nothing is asked again", async (t) => {
  const { transport, open } = setUp(t);
  await open(0);
  answer(transport.seeds(0)[0], { status: 202, headers: { "x-subtitle-delivery": "push" } });
  await settle();
  mock.timers.tick(60_000);
  await settle();
  assert.equal(transport.seeds(0).length, 1);
});

test("cues pushed while a track is still loading are held, then added once it has loaded", async (t) => {
  const { video, playback, currentTrack } = setUp(t);
  await playback.loadForVideo(0);
  // The track element exists and has not finished its own load: cues put into
  // it now would be emptied by that load.
  playback.onCues({ fileIndex: 0, trackIndex: 0, cursor: 1, cues: [{ id: 1, startSeconds: 1, endSeconds: 2, text: "held" }] });
  assert.deepEqual(currentTrack().cues, []);

  video.loadTracks();
  await settle();
  assert.deepEqual(currentTrack().cues.map((cue) => cue.text), ["held"]);
});

test("a push for a file that was left is dropped, and so is a push held for it", async (t) => {
  const { video, playback, open, currentTrack } = setUp(t);
  await playback.loadForVideo(0);
  playback.onCues({ fileIndex: 0, trackIndex: 0, cursor: 1, cues: [{ id: 1, startSeconds: 1, endSeconds: 2, text: "held for the old file" }] });
  // The file is left before its track has loaded.
  await open(1);
  video.loadTracks();
  await settle();
  playback.onCues({ fileIndex: 0, trackIndex: 0, cursor: 2, cues: [{ id: 2, startSeconds: 3, endSeconds: 4, text: "late push" }] });
  assert.deepEqual(currentTrack().cues, []);

  playback.onCues({ fileIndex: 1, trackIndex: 0, cursor: 1, cues: [{ id: 1, startSeconds: 5, endSeconds: 6, text: "this episode" }] });
  assert.deepEqual(currentTrack().cues.map((cue) => cue.text), ["this episode"]);
});

test("reconnects close together ask once; the next reconnect asks from the newest cursor", async (t) => {
  const { transport, playback, open } = setUp(t);
  await open(0);
  answer(transport.seeds(0)[0], { body: vtt("first"), headers: { "x-subtitle-cursor": "3" } });
  await settle();
  playback.onCues({ fileIndex: 0, trackIndex: 0, cursor: 5, cues: [{ id: 5, startSeconds: 4, endSeconds: 5, text: "pushed" }] });

  playback.onTransportReconnected();
  playback.onTransportReconnected();
  await settle();
  assert.equal(transport.seeds(0).length, 2, "two reconnects in a row asked twice from the same cursor");
  assert.match(transport.seeds(0)[1].url, /&since=5$/);

  answer(transport.seeds(0)[1], { body: vtt("first", "missed while away"), headers: { "x-subtitle-cursor": "6" } });
  await settle();
  playback.onTransportReconnected();
  await settle();
  assert.equal(transport.seeds(0).length, 3);
  assert.match(transport.seeds(0)[2].url, /&since=6$/);
});

test("leaving a file cancels its seed request, and the cancellation is not reported as a failure", async (t) => {
  const { transport, open } = setUp(t);
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  t.after(() => { console.warn = warn; });
  await open(0);
  const [request] = transport.seeds(0);
  await open(1);
  assert.equal(request.options.signal.aborted, true);
  await settle();
  assert.deepEqual(warnings.filter((line) => line.includes("seed")), []);
});

// --- the viewer's current choice, and the fact it is written as (torrent-tv/meta#261, torrent-tv/meta#574) ----------

/** Two embedded tracks, the first the container's default, and the subtitle files beside the video. */
const choicesWith = files => ({
  subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }, { index: 1, textBased: true, language: "ger" }],
  sidecarSubtitles: files.map(fileIndex => ({ fileIndex, naming: { code: "fra" } }))
});

/**
 * A file open with its default track, and the menu key of each other choice. `chosen()` is what was written after the
 * opening track; `files` are the subtitle files beside the video.
 */
async function openWithChoices(t, { files = [5], ...options } = {}) {
  const { video, transport, viewing, playback, logged, waitEnds } = setUp(t, options);
  let keys = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, event => { keys = event.detail.items.map(item => item.key); });
  playback.setPlan(choicesWith(files));
  playback.setTorrentSubtitleFiles(files.map(index => ({ index })));
  const loaded = playback.loadForVideo(0);
  for (const file of files) {
    await settle();
    answer(transport.requests.find(request => request.url.endsWith(`&fileIndex=${file}`)), { body: vtt("from a file") });
  }
  await loaded;
  video.loadTracks();
  await settle();
  const keyOf = suffix => keys.find(key => key.endsWith(suffix));
  /** The viewer's choice in the menu, then the `change` event the browser raises for the modes it set. */
  const choose = async (key) => {
    playback.select(key);
    await settle();
    video.textTracks.fireChange();
    await settle();
  };
  return { video, transport, viewing, playback, logged, waitEnds, keyOf, choose, chosen: () => viewing.changes.slice(1),
    embedded: keyOf(":embedded:1"), opening: keyOf(":embedded:0"), file: keyOf(":sidecar:5") };
}

test("the track a file opens with is written as the choice, and the start waits for it", async (t) => {
  const { viewing, playback } = await openWithChoices(t);

  assert.deepEqual(viewing.changes, [{ fileIndex: 0, trackIndex: 0 }]);
  assert.deepEqual(playback.startSelection(), { state: "chosen", fileIndex: 0, trackIndex: 0 });
});

test("the start waits for no track of a file whose source could not be registered", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { viewing, playback } = setUp(t, { registerSourceOnProxy: async () => { throw new Error("no source"); } });
  playback.setPlan(choicesWith([]));
  await playback.loadForVideo(0);

  assert.deepEqual(viewing.changes, [{ fileIndex: 0, trackIndex: 0 }, { off: true }]);
  assert.deepEqual(playback.startSelection(), { state: "none" });
});

test("a wait for the choice is told to look again once for each change of it", async (t) => {
  const { viewing, waitEnds, choose, embedded } = await openWithChoices(t);
  await choose(embedded);
  await choose(embedded);

  assert.deepEqual(waitEnds, viewing.changes);
});

test("another embedded track is written as the choice at once, and the start waits for it", async (t) => {
  const { playback, chosen, embedded } = await openWithChoices(t);
  playback.select(embedded);

  assert.deepEqual(chosen(), [{ fileIndex: 0, trackIndex: 1 }]);
  assert.deepEqual(playback.startSelection(), { state: "chosen", fileIndex: 0, trackIndex: 1 });
});

for (const [name, key] of [["turning subtitles off", () => ""], ["choosing a subtitle file", choices => choices.file]]) {
  test(`${name} leaves no track to wait for`, async (t) => {
    const choices = await openWithChoices(t);
    choices.playback.select(choices.embedded);
    await settle();
    assert.equal(choices.playback.startSelection().state, "chosen");
    choices.playback.select(key(choices));
    await settle();

    assert.deepEqual(choices.playback.startSelection(), { state: "none" });
  });
}

test("no choice is sent to the proxy as a request", async (t) => {
  const { transport, choose, chosen, embedded, file } = await openWithChoices(t);
  for (const key of [embedded, file, ""]) await choose(key);

  assert.equal(chosen().length, 3, "every choice is written");
  assert.deepEqual(transport.selections(), []);
});

/** Announces the film, so that the file is offered, chooses it and lets it load. */
async function chooseDownloaded({ video, playback, keyOf }, provider) {
  announceFilm();
  await settle();
  playback.select(keyOf(`:provider:${provider}:1`));
  await settle();
  video.loadTracks();
  await settle();
}

for (const provider of ["opensubtitles", "jimaku"]) {
  test(`a file downloaded from ${provider} after an embedded track is written as no subtitle of the torrent`, async (t) => {
    const choices = await openWithChoices(t, { fetch: offering(provider) });
    await chooseDownloaded(choices, provider);

    assert.deepEqual(choices.chosen(), [{ off: true }]);
    assert.deepEqual(choices.playback.startSelection(), { state: "none" }, "and no gate waits for it");
  });
}

test("after a file downloaded from a provider the next file opens with its default track, not with one of that language", async (t) => {
  const choices = await openWithChoices(t, { fetch: offering("opensubtitles") });
  await chooseDownloaded(choices, "opensubtitles");
  const { video, playback } = choices;
  playback.setPlan({ subtitleTracks: [
    { index: 0, textBased: true, language: "eng" }, { index: 1, textBased: true, language: "ger", isDefault: true }
  ] });
  await playback.loadForVideo(1);
  video.loadTracks();
  await settle();

  assert.deepEqual([...video.textTracks].map(track => track.mode), ["disabled", "showing"]);
});

test("turning subtitles off before any file is open asks the proxy nothing and leaves no track to wait for", async (t) => {
  const { transport, playback } = setUp(t);
  playback.select("");
  await settle();

  assert.deepEqual(transport.requests, []);
  assert.equal(playback.startSelection().state, "none");
});

test("another subtitle file beside the video is written after the first", async (t) => {
  const { playback, chosen, keyOf } = await openWithChoices(t, { files: [5, 6] });
  for (const key of [keyOf(":sidecar:5"), keyOf(":sidecar:6")]) {
    playback.select(key);
    await settle();
  }

  assert.deepEqual(chosen(), [{ fileIndex: 5, trackIndex: null }, { fileIndex: 6, trackIndex: null }]);
});

for (const [name, key, choice] of [["an embedded track", choices => choices.embedded, { fileIndex: 0, trackIndex: 1 }],
  ["a subtitle file", choices => choices.file, { fileIndex: 5, trackIndex: null }], ["no subtitles", () => "", { off: true }]]) {
  test(`the choice of ${name} in the menu is one change, with the track event it raises`, async (t) => {
    const choices = await openWithChoices(t);
    await choices.choose(key(choices));

    assert.deepEqual(choices.chosen(), [choice]);
  });
}

for (const [name, key, line] of [
  ["a track", choices => choices.embedded, /^subtitles \{"code":"\w+","releaser":null\} remembered for the next episode$/],
  ["no subtitles", () => "", /^subtitles turned off — the next episode will open without them$/]
]) {
  test(`the choice of ${name} in the menu says what the next episode opens with, once`, async (t) => {
    const choices = await openWithChoices(t);
    await choices.choose(key(choices));

    assert.equal(choices.logged.filter(said => line.test(said)).length, 1);
  });
}

test("a choice made again after another one is written again", async (t) => {
  const { viewing, playback, embedded, opening } = await openWithChoices(t);
  for (const key of [embedded, opening]) {
    playback.select(key);
    await settle();
  }

  assert.deepEqual(viewing.changes.map(({ trackIndex }) => trackIndex), [0, 1, 0]);
});

for (const [name, opened] of [["the next file", 1], ["the same file opened again", 0]]) {
  test(`the same choice in ${name} is written into the store of that file`, async (t) => {
    const { video, transport, viewing, playback, chosen } = await openWithChoices(t);
    viewing.openFile();
    const loaded = playback.loadForVideo(opened);
    await settle();
    answer(transport.requests.findLast(request => /&fileIndex=5$/.test(request.url)), { body: vtt("from a file") });
    await loaded;
    video.loadTracks();
    await settle();

    assert.deepEqual(chosen(), [{ fileIndex: opened, trackIndex: 0 }]);
  });
}

// --- a track that finishes loading after the viewer's choice (torrent-tv/meta#261) --------------------------------

/** A file whose tracks are in the menu and have not loaded, over `plan`; the subtitle files beside it are `files`. */
async function openUnloaded(t, plan, files = []) {
  const { video, transport, viewing, playback } = setUp(t);
  let keys = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, event => { keys = event.detail.items.map(item => item.key); });
  playback.setPlan(plan);
  playback.setTorrentSubtitleFiles(files.map(index => ({ index })));
  const loaded = playback.loadForVideo(0);
  for (const file of files) {
    await settle();
    answer(transport.requests.find(request => request.url.endsWith(`&fileIndex=${file}`)), { body: vtt("from a file") });
  }
  await loaded;
  const modes = () => [...video.textTracks].map(track => track.mode);
  return { video, transport, viewing, playback, modes, select: suffix => playback.select(keys.find(key => key.endsWith(suffix))) };
}

/** Two embedded tracks, none of them the container's default. */
const NO_DEFAULT = { subtitleTracks: [{ index: 0, textBased: true, language: "eng" }, { index: 1, textBased: true, language: "ger" }] };

test("the subtitles key pressed before any track has loaded turns on the one the file opens with", async (t) => {
  const [first, second] = NO_DEFAULT.subtitleTracks;
  const { video, playback, modes } = await openUnloaded(t, { subtitleTracks: [first, { ...second, isDefault: true }] });
  playback.toggle();
  video.loadTracks();
  await settle();

  assert.deepEqual(modes(), ["disabled", "showing"]);
});

test("a track chosen before it has loaded is shown once it has, and the choice stays the one written", async (t) => {
  const { video, viewing, playback, modes, select } = await openUnloaded(t, NO_DEFAULT);
  select(":embedded:1");
  const chosen = { fileIndex: 0, trackIndex: 1 };
  assert.deepEqual(viewing.changes, [chosen], "written before the track has loaded");
  video.loadTracks();
  await settle();
  assert.deepEqual(modes(), ["disabled", "showing"]);
  video.textTracks.fireChange();
  await settle();

  assert.deepEqual(viewing.changes, [chosen]);
  assert.deepEqual(playback.startSelection(), { state: "chosen", ...chosen });
});

for (const [name, chosen, shown, state, options] of [
  ["another embedded track", ":embedded:1", ["disabled", "showing", "disabled"], "chosen"],
  ["a subtitle file", ":sidecar:5", ["disabled", "disabled", "showing"], "none", {}]
]) {
  test(`the container's default track that finishes loading after the viewer chose ${name} stays off`, options,
    async (t) => {
      const { video, playback, modes, select } = await openUnloaded(t, choicesWith([5]), [5]);
      select(chosen);
      video.loadTracks();
      await settle();
      mock.timers.tick(0);

      assert.deepEqual(modes(), shown);
      assert.equal(playback.startSelection().state, state);
    });
}

for (const [name, choose, shown] of [
  ["turned subtitles off", ({ playback }) => playback.select(""), ["disabled", "disabled"]],
  ["chose another track", ({ select }) => select(":embedded:1"), ["disabled", "showing"]]
]) {
  test(`a viewer who ${name} right after the default track had loaded keeps that choice`, async (t) => {
    const opened = await openUnloaded(t, choicesWith([]));
    opened.video.loadTracks();
    await settle();
    assert.deepEqual(opened.modes(), ["showing", "disabled"], "the file opens with its default track");
    choose(opened);

    assert.deepEqual(opened.modes(), shown);
  });
}

test("a track turned on in the browser's own controls right after both had loaded stays on, before its `change` and after", async (t) => {
  const { video, modes } = await openUnloaded(t, choicesWith([]));
  video.loadTracks();
  await settle();
  video.textTracks[0].mode = "disabled";
  video.textTracks[1].mode = "showing";
  mock.timers.tick(0);
  assert.deepEqual(modes(), ["disabled", "showing"]);
  video.textTracks.fireChange();
  mock.timers.tick(0);

  assert.deepEqual(modes(), ["disabled", "showing"]);
});

/** Two embedded tracks that differ in their number only: of one language without a title, or without a language. */
const alike = language => ({ subtitleTracks: [0, 1].map(index => ({ index, textBased: true, language })) });

for (const [tracks, language] of [["of one language without a title", "eng"], ["without a language", undefined]]) {
  for (const [before, chosen] of [[0, 1], [1, 0]]) {
    test(`of two tracks ${tracks} only track ${chosen}, chosen last before they have loaded, is shown and written last`,
      async (t) => {
        const { video, viewing, playback, modes, select } = await openUnloaded(t, alike(language));
        select(`:embedded:${before}`);
        select(`:embedded:${chosen}`);
        video.loadTracks();
        await settle();
        mock.timers.tick(0);
        const shown = [0, 1].map(index => index === chosen ? "showing" : "disabled");
        assert.deepEqual(modes(), shown);
        video.textTracks.fireChange();
        await settle();

        assert.deepEqual(modes(), shown);
        assert.deepEqual(viewing.changes, [before, chosen].map(trackIndex => ({ fileIndex: 0, trackIndex })));
        assert.deepEqual(playback.startSelection(), { state: "chosen", fileIndex: 0, trackIndex: chosen });
      });
  }
}

test("a track without a language chosen again after it has loaded is one change", async (t) => {
  const { video, viewing, modes, select } = await openUnloaded(t, alike(undefined));
  select(":embedded:0");
  video.loadTracks();
  await settle();
  assert.deepEqual(modes(), ["showing", "disabled"]);
  select(":embedded:0");
  await settle();

  assert.deepEqual(viewing.changes, [{ fileIndex: 0, trackIndex: 0 }]);
});

// --- a choice made in the browser's own controls: a mode and its `change`, no menu ---

for (const [name, language, isDefault] of [["of the same language", "eng", false], ["the container's default", undefined, true]]) {
  test(`a track chosen in the browser's own controls stays the only one when another, ${name}, loads later`,
    async (t) => {
      const { subtitleTracks: [first, second] } = alike(language);
      const { video, playback, modes } = await openUnloaded(t, { subtitleTracks: [first, { ...second, isDefault }] });
      const [chosen, later] = video.elements;
      chosen.load();
      await settle();
      mock.timers.tick(0);
      chosen.track.mode = "showing";
      video.textTracks.fireChange();
      later.load();
      await settle();
      mock.timers.tick(0);

      assert.deepEqual(modes(), ["showing", "disabled"]);
      assert.equal(playback.startSelection().trackIndex, 0);
    });
}

test("subtitles turned off in the browser's own controls right after the default track had loaded stay off",
  async (t) => {
    const { video, playback, modes } = await openUnloaded(t, choicesWith([]));
    const [opening, later] = video.elements;
    opening.load();
    await settle();
    assert.equal(opening.track.mode, "showing", "the file opens with its default track");
    opening.track.mode = "disabled";
    video.textTracks.fireChange();
    later.load();
    await settle();
    mock.timers.tick(0);

    assert.deepEqual(modes(), ["disabled", "disabled"]);
    assert.equal(playback.startSelection().state, "none");
  });

// --- the next file ---

const TITLED = [{ textBased: true, language: "eng", isDefault: true }, { textBased: true, language: "ger", title: "Team A" },
  { textBased: true, language: "ger", title: "Team B" }, { textBased: true }];
const planOf = tracks => ({ subtitleTracks: tracks.map((track, index) => ({ ...track, index })) });

const inMenu = suffix => ({ select }) => select(suffix);
const inBrowser = index => ({ video }) => { video.textTracks[index].mode = "showing"; };

for (const [name, choose, shown] of [
  ["the track chosen in the browser's own controls in the file before", inBrowser(2), ["disabled", "showing", "disabled", "disabled"]],
  ["the track of the language and title chosen in the file before", inMenu(":embedded:2"), ["disabled", "showing", "disabled", "disabled"]],
  ["no subtitles after they were turned off", ({ playback }) => playback.select(""), ["disabled", "disabled", "disabled", "disabled"]],
  ["its default track after the choice of a track without a language", inMenu(":embedded:3"), ["disabled", "disabled", "disabled", "showing"]]
]) {
  test(`the next file opens with ${name}`, async (t) => {
    const opened = await openUnloaded(t, planOf(TITLED));
    const { video, playback, modes } = opened;
    video.loadTracks();
    await settle();
    mock.timers.tick(0);
    video.textTracks[0].mode = "disabled";
    choose(opened);
    video.textTracks.fireChange();
    // The same tracks in the opposite order, so that a number carried over would name another track.
    playback.setPlan(planOf(TITLED.toReversed()));
    await playback.loadForVideo(1);
    video.loadTracks();
    await settle();
    mock.timers.tick(0);

    assert.deepEqual(modes(), shown);
  });
}

// --- the next file holds several tracks of the remembered language and title (torrent-tv/meta#261) ---

/** Lets a track element load, and the page act on it. */
async function load(element) {
  element.load();
  await settle();
}

/**
 * The next file with the same tracks, opened after the viewer chose `chosen` in the file before; none of its tracks has
 * loaded. `answerFile` gives the proxy's answer for a subtitle file, by default the file itself, and `failFile` ends its
 * request without one; `writtenHere` is what was written as the choice in this file.
 */
async function openNextAlike(t, plan, chosen, files = []) {
  const opened = await openUnloaded(t, plan, files);
  const { video, transport, viewing, playback, select } = opened;
  video.loadTracks();
  await settle();
  mock.timers.tick(0);
  select(chosen);
  video.textTracks.fireChange();
  await settle();
  const writtenBefore = viewing.changes.length;
  viewing.openFile();
  void playback.loadForVideo(1);
  await settle();
  const requestOf = file => transport.requests.findLast(request => request.url.endsWith(`&fileIndex=${file}`));
  const answerFile = async (file, given) => {
    answer(requestOf(file), { body: vtt("from a file"), ...given });
    await settle();
  };
  const failFile = async (file) => {
    fail(requestOf(file));
    await settle();
  };
  return { ...opened, answerFile, failFile, writtenHere: () => viewing.changes.slice(writtenBefore) };
}

const FIRST_WRITTEN = [{ fileIndex: 1, trackIndex: 0 }];

for (const chosen of [0, 1]) {
  for (const order of [[0, 1], [1, 0]]) {
    test(`track ${chosen} of two alike chosen, the next file shows and writes the first only: loaded ${order.join(", ")}`, async (t) => {
      const { video, modes, writtenHere } = await openNextAlike(t, alike("eng"), `:embedded:${chosen}`);
      const elements = [...video.elements];
      for (const index of order) await load(elements[index]);
      video.textTracks.fireChange();
      await settle();

      assert.deepEqual(modes(), ["showing", "disabled"]);
      assert.deepEqual(writtenHere(), FIRST_WRITTEN);
    });
  }
}

test("the start waits for the first of two tracks alike, and for no other once both have loaded", async (t) => {
  const { video, playback } = await openNextAlike(t, alike("eng"), ":embedded:1");
  const first = { state: "chosen", fileIndex: 1, trackIndex: 0 };
  assert.deepEqual(playback.startSelection(), first, "before any track has loaded");
  video.loadTracks();
  await settle();

  assert.deepEqual(playback.startSelection(), first);
});

/** An embedded track, not the container's default, and the subtitle files beside the video. */
const beside = (language, files, extra = {}) => ({
  subtitleTracks: [{ index: 0, textBased: true, language, ...extra }],
  sidecarSubtitles: files.map(([fileIndex, code]) => ({ fileIndex, naming: { code } }))
});

for (const [name, chosen, declared, headers] of [
  ["after the choice of that track", ":embedded:0", "en", {}],
  ["after the choice of that file", ":sidecar:5", "en", {}],
  ["when the file's language is read from its text", ":embedded:0", undefined, { "x-subtitle-language": "en" }]
]) {
  for (const fileFirst of [true, false]) {
    test(`of an embedded track and a subtitle file alike only the track is shown ${name}, the file loaded ${fileFirst ? "first" : "last"}`,
      async (t) => {
        const { video, modes, answerFile, writtenHere } =
          await openNextAlike(t, beside("eng", [[5, declared]]), chosen, [5]);
        const [embedded] = video.elements;
        if (!fileFirst) await load(embedded);
        await answerFile(5, { headers });
        if (fileFirst) await load(embedded);
        mock.timers.tick(0);
        video.textTracks.fireChange();
        await settle();

        assert.deepEqual(modes(), ["showing", "disabled"]);
        assert.deepEqual(writtenHere(), FIRST_WRITTEN);
      });
  }
}

for (const chosen of [5, 6]) {
  test(`file ${chosen} of two subtitle files alike chosen, the next file shows and writes the first only`, async (t) => {
    const { video, playback, modes, answerFile, writtenHere } =
      await openNextAlike(t, beside("ger", [[5, "en"], [6, "en"]], { isDefault: true }), `:sidecar:${chosen}`, [5, 6]);
    await load(video.elements[0]);
    await answerFile(5);
    await answerFile(6);
    mock.timers.tick(0);
    video.textTracks.fireChange();
    await settle();

    assert.deepEqual(modes(), ["disabled", "showing", "disabled"]);
    assert.deepEqual(writtenHere(), [{ fileIndex: 5, trackIndex: null }]);
    assert.equal(playback.startSelection().state, "none", "the start waits for no embedded track");
  });
}

// --- a subtitle file of the remembered language and title that cannot be shown (torrent-tv/meta#261) ---

const refuse = file => ({ answerFile }) => answerFile(file, { status: 422, body: "" });
const FILE_6_WRITTEN = { fileIndex: 6, trackIndex: null };

/**
 * The next file with an embedded track of another language, the container's default, which has loaded, and four subtitle
 * files: 4 of another language, loaded, then 5, 6 and 7 of the remembered one, not answered yet.
 */
async function openNextWithFiles(t) {
  t.mock.method(console, "warn", () => {});
  const plan = beside("ger", [[4, "fr"], [5, "en"], [6, "en"], [7, "en"]], { isDefault: true });
  const opened = await openNextAlike(t, plan, ":sidecar:5", [4, 5, 6, 7]);
  await load(opened.video.elements[0]);
  await opened.answerFile(4);
  return opened;
}

for (const [what, end] of [
  ["the proxy refuses to convert", refuse(5)],
  ["whose fetch fails", ({ failFile }) => failFile(5)],
  ["that is no WebVTT", ({ answerFile }) => answerFile(5, { body: "<html></html>" })]
]) {
  test(`after a subtitle file ${what} the next one alike is shown and written, and none after it`, async (t) => {
    const opened = await openNextWithFiles(t);
    const { video, modes, answerFile, writtenHere } = opened;
    await end(opened);
    await answerFile(6);
    video.textTracks.fireChange();
    await answerFile(7);
    // The embedded track, then the files 4, 6 and 7: the one that failed has no track.
    const shown = ["disabled", "disabled", "showing", "disabled"];
    assert.deepEqual(modes(), shown);
    mock.timers.tick(0);
    video.textTracks.fireChange();
    await settle();

    assert.deepEqual(modes(), shown);
    assert.deepEqual(writtenHere(), [FILE_6_WRITTEN]);
  });
}

test("the last subtitle file alike is shown when every one before it is refused", async (t) => {
  const opened = await openNextWithFiles(t);
  await refuse(5)(opened);
  await refuse(6)(opened);
  await opened.answerFile(7);
  mock.timers.tick(0);

  assert.deepEqual(opened.modes(), ["disabled", "disabled", "showing"]);
  assert.deepEqual(opened.writtenHere(), [{ fileIndex: 7, trackIndex: null }]);
});

test("nothing is shown, written or waited for when every subtitle file alike is refused", async (t) => {
  const opened = await openNextWithFiles(t);
  for (const file of [5, 6, 7]) await refuse(file)(opened);
  mock.timers.tick(0);
  opened.video.textTracks.fireChange();
  await settle();

  assert.deepEqual(opened.modes(), ["disabled", "disabled"]);
  assert.deepEqual(opened.writtenHere(), []);
  assert.equal(opened.playback.startSelection().state, "none");
});

for (const [name, choose, embeddedMode, choice] of [
  ["chose the embedded track", ({ select }) => select(":embedded:0"), "showing", { fileIndex: 1, trackIndex: 0 }],
  ["turned subtitles off", ({ playback }) => playback.select(""), "disabled", { off: true }]
]) {
  test(`a viewer who ${name} before a subtitle file alike has loaded keeps that choice`, async (t) => {
    const opened = await openNextWithFiles(t);
    await refuse(5)(opened);
    choose(opened);
    opened.video.textTracks.fireChange();
    await opened.answerFile(6);
    await opened.answerFile(7);
    mock.timers.tick(0);
    await settle();

    assert.deepEqual(opened.modes(), [embeddedMode, "disabled", "disabled", "disabled"]);
    assert.deepEqual(opened.writtenHere(), [choice]);
  });

  test(`a viewer who ${name} right after a subtitle file alike was shown keeps that choice`, async (t) => {
    const opened = await openNextWithFiles(t);
    await refuse(5)(opened);
    await opened.answerFile(6);
    assert.deepEqual(opened.modes(), ["disabled", "disabled", "showing"]);
    choose(opened);
    opened.video.textTracks.fireChange();
    await opened.answerFile(7);
    mock.timers.tick(0);
    await settle();

    assert.deepEqual(opened.modes(), [embeddedMode, "disabled", "disabled", "disabled"]);
    assert.deepEqual(opened.writtenHere(), [FILE_6_WRITTEN, choice]);
  });
}

test("the subtitles key turns the subtitle file the file opened with off and on again", async (t) => {
  const opened = await openNextWithFiles(t);
  await refuse(5)(opened);
  await opened.answerFile(6);
  await opened.answerFile(7);
  mock.timers.tick(0);
  opened.playback.toggle();
  assert.deepEqual(opened.modes(), ["disabled", "disabled", "disabled", "disabled"]);
  opened.playback.toggle();

  assert.deepEqual(opened.modes(), ["disabled", "disabled", "showing", "disabled"]);
});

/** Two embedded tracks, the second the container's default. */
const SECOND_DEFAULT = { subtitleTracks: NO_DEFAULT.subtitleTracks.map(track => ({ ...track, isDefault: track.index === 1 })) };

test("the subtitles key turns the container's default, not the first in the menu, off and on again", async (t) => {
  const { video, playback, modes } = await openUnloaded(t, SECOND_DEFAULT);
  video.loadTracks();
  await settle();
  assert.deepEqual(modes(), ["disabled", "showing"]);
  playback.toggle();
  assert.deepEqual(modes(), ["disabled", "disabled"]);
  playback.toggle();

  assert.deepEqual(modes(), ["disabled", "showing"]);
});

test("the subtitles key pressed before the tracks of the next file have loaded turns on the one that file opens with", async (t) => {
  const { video, playback, modes } = await openUnloaded(t, SECOND_DEFAULT);
  video.loadTracks();
  await settle();
  void playback.loadForVideo(1);
  await settle();
  playback.toggle();
  video.loadTracks();
  await settle();

  assert.deepEqual(modes(), ["disabled", "showing"]);
});

test("the subtitles key turns on the first track of a file that opened with none", async (t) => {
  const { video, playback, modes } = await openUnloaded(t, NO_DEFAULT);
  video.loadTracks();
  await settle();
  assert.deepEqual(modes(), ["disabled", "disabled"]);
  playback.toggle();

  assert.deepEqual(modes(), ["showing", "disabled"]);
});

test("the subtitles key turns the last of two tracks chosen in the menu off and on again", async (t) => {
  const { video, playback, modes, select } = await openUnloaded(t, NO_DEFAULT);
  video.loadTracks();
  await settle();
  select(":embedded:0");
  select(":embedded:1");
  playback.toggle();
  assert.deepEqual(modes(), ["disabled", "disabled"]);
  playback.toggle();

  assert.deepEqual(modes(), ["disabled", "showing"]);
});

for (const [when, loadedBefore] of [["after it has loaded", true], ["before it has loaded", false]]) {
  test(`the subtitles key turns a track picked in the browser's own controls ${when} off and on again`, async (t) => {
    const { video, playback, modes } = await openUnloaded(t, { subtitleTracks: ["eng", "ger", "fra"].map((language, index) =>
      ({ index, textBased: true, language, isDefault: index === 1 })) });
    const [first, opening, picked] = [...video.elements];
    for (const element of [first, opening]) await load(element);
    if (loadedBefore) await load(picked);
    video.textTracks.fireChange();
    opening.track.mode = "disabled";
    picked.track.mode = "showing";
    video.textTracks.fireChange();
    if (!loadedBefore) await load(picked);
    mock.timers.tick(0);
    assert.deepEqual(modes(), ["disabled", "disabled", "showing"]);
    playback.toggle();
    video.textTracks.fireChange();
    assert.deepEqual(modes(), ["disabled", "disabled", "disabled"]);
    playback.toggle();

    assert.deepEqual(modes(), ["disabled", "disabled", "showing"]);
  });
}

test("the file opened after one whose first subtitle file was refused shows its own first", async (t) => {
  const opened = await openNextWithFiles(t);
  await refuse(5)(opened);
  await opened.answerFile(6);
  await opened.answerFile(7);
  void opened.playback.loadForVideo(0);
  await settle();
  for (const file of [4, 5, 6, 7]) await opened.answerFile(file);
  mock.timers.tick(0);

  // The embedded track has not loaded: it is hidden until then.
  assert.deepEqual(opened.modes(), ["hidden", "disabled", "showing", "disabled", "disabled"]);
});

test("no subtitle file is shown beside an embedded track alike, whichever of the files load", async (t) => {
  t.mock.method(console, "warn", () => {});
  const opened = await openNextAlike(t, beside("eng", [[5, "en"], [6, "en"], [7, "en"]]), ":embedded:0", [5, 6, 7]);
  const [embedded] = opened.video.elements;
  await refuse(5)(opened);
  await opened.answerFile(6);
  await load(embedded);
  await opened.answerFile(7);
  mock.timers.tick(0);
  opened.video.textTracks.fireChange();
  await settle();

  assert.deepEqual(opened.modes(), ["showing", "disabled", "disabled"]);
  assert.deepEqual(opened.writtenHere(), FIRST_WRITTEN);
});

// --- the work on many embedded tracks stays in proportion to their number (torrent-tv/meta#584) ---

const manyTracks = (count) => Array.from({ length: count }, (_value, index) =>
  ({ index, textBased: true, language: "eng", title: `Track ${index}` }));

/** Collects the rows of each subtitle menu the page publishes from here on. */
function publishedMenus() {
  const menus = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, (event) => menus.push(event.detail.items));
  return menus;
}

const trackRows = (menu) => menu.filter((item) => item.kind === "radio");

test("the embedded tracks of a plan are published to the menu once, however many they are", async (t) => {
  const { playback } = setUp(t);
  const menus = publishedMenus();
  playback.setPlan({ subtitleTracks: manyTracks(50) });
  await playback.loadForVideo(0);
  assert.equal(menus.filter((menu) => menu.length > 0).length, 1);
  assert.equal(trackRows(menus.at(-1)).length, 50);
});

test("the menu published for the embedded tracks holds every one, in the plan's order", async (t) => {
  const { playback } = setUp(t);
  const menus = publishedMenus();
  playback.setPlan({ subtitleTracks: manyTracks(5) });
  await playback.loadForVideo(0);
  assert.deepEqual(trackRows(menus.at(-1)).map((item) => item.key.split(":").slice(1).join(":")),
    ["embedded:0", "embedded:1", "embedded:2", "embedded:3", "embedded:4"]);
});

test("after a reconnect each embedded track is asked again, and each answer lands in its own track", async (t) => {
  const { video, transport, playback, open } = setUp(t);
  playback.setPlan({ subtitleTracks: manyTracks(3) });
  await open(0);
  for (const request of transport.seeds(0)) answer(request, { body: vtt("first") });
  await settle();
  playback.onTransportReconnected();
  await settle();
  const again = transport.seeds(0).slice(3);
  assert.deepEqual(again.map((request) => Number(/&trackIndex=(\d+)/.exec(request.url)[1])), [0, 1, 2]);
  again.forEach((request, index) => answer(request, { body: vtt("first", `of track ${index}`) }));
  await settle();
  assert.deepEqual([...video.textTracks].map((track) => track.cues.map((cue) => cue.text)),
    [0, 1, 2].map((index) => ["first", `of track ${index}`]));
});

/** A page for more than one `SubtitlePlayback`, each with its own `<video>`, on a plan of its own. */
function manyPages(t) {
  const restore = installSubtitlePage({
    window: { setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {} },
    fetch: () => assert.fail("provider discovery must not run in this check")
  });
  t.after(restore);
  // Only the last menu is kept: one that lists every track is published for each track added.
  let menu = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, (event) => { menu = event.detail.items; });
  return async (subtitleTracks) => {
    const video = new FakeVideo();
    const transport = fakeTransport();
    const playback = new SubtitlePlayback({
      getVideoElement: () => video,
      getTransport: () => transport,
      getFiles: () => [{ name: "e1.mkv" }, { name: "e2.mkv" }],
      registerSourceOnProxy: async () => "source-key",
      getAbortSignal: () => new AbortController().signal,
      getConsumerId: () => "viewer-1",
      logEvent: () => {},
      viewing: fakeViewing()
    });
    let fileIndex = 0;
    /** Opens the next file on the same page. */
    const openWith = async (tracks, sidecarSubtitles) => {
      playback.setPlan({ subtitleTracks: tracks, sidecarSubtitles });
      await playback.loadForVideo(fileIndex++);
    };
    await openWith(subtitleTracks);
    return { video, playback, menu: () => menu, openWith };
  };
}

/**
 * Tracks of as many languages, so that today's publication for each added track is linear in the tracks before it: with
 * one language for all, today's menu of 500 of them takes minutes to build.
 */
const tracksOfManyLanguages = (count) => Array.from({ length: count }, (_value, index) => ({
  index,
  textBased: true,
  language: [676, 26, 1].map((place) => String.fromCharCode(97 + (Math.floor(index / place) % 26))).join("")
}));

test("turning subtitles on among many tracks, none of which the file opens with, takes time proportional to them",
  async (t) => {
    const openPage = manyPages(t);
    await assertTimeInProportion({
      n: 32,
      // Fewer runs than elsewhere: today each larger one opens its files for seconds.
      runs: 3,
      prepare: async (n) => {
        // The viewer chose a track of the file before, so that every file that follows is searched for its counterpart.
        const { playback, menu, openWith } = await openPage([{ index: 0, textBased: true, language: "jpn", title: "Signs" }]);
        playback.select(trackRows(menu())[0].key);
        // Neither the tracks nor the many subtitle files the plan declares beside them answer that choice.
        const sidecarSubtitles = Array.from({ length: n * 128 },
          (_value, index) => ({ fileIndex: index + 1, naming: { code: "fra" } }));
        await openWith(tracksOfManyLanguages(n), sidecarSubtitles);
        return () => playback.toggle();
      }
    });
  });

test("for generated plans the toggle turns on the track it turned on before", async (t) => {
  const openPage = manyPages(t);
  const random = seeded(584_013);
  const track = (index) => ({
    index,
    textBased: random.chance(0.85),
    isEnabled: random.pick([undefined, true, true, false]),
    language: random.pick(["eng", "rus", "und"]),
    title: random.pick([undefined, "Signs"]),
    ...(random.chance(0.3) ? { declaresDefault: true } : {}),
    isDefault: random.chance(0.3)
  });
  for (let round = 0; round < 500; round += 1) {
    const tracks = random.list(6, track);
    // Half the time the viewer chose a track of the file before, which this file may or may not answer.
    const chosenBefore = random.chance(0.5)
      ? { index: 0, textBased: true, language: random.pick(["eng", "rus"]), title: random.pick([undefined, "Signs"]) }
      : null;
    const offered = tracks.filter((one) => one.textBased && one.isEnabled !== false);
    // What the toggle asked of every track before: the one the file opens with, else the first of the menu.
    const choice = subtitleStartChoice({
      tracks,
      sidecars: undefined,
      remembered: chosenBefore && embeddedSubtitleIdentity(chosenBefore)
    });
    const opensWith = offered.findIndex((one) => one.index === choice?.planIndex);
    const expected = offered.length === 0 ? [] : [Math.max(0, opensWith)];

    const { video, playback, menu, openWith } = await openPage(chosenBefore ? [chosenBefore] : tracks);
    if (chosenBefore) {
      playback.select(trackRows(menu())[0].key);
      await openWith(tracks);
    }
    playback.toggle();
    assert.deepEqual(
      [...video.textTracks].flatMap((one, index) => one.mode === "showing" ? [index] : []),
      expected,
      JSON.stringify({ tracks, chosenBefore })
    );
  }
});
