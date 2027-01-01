// The life of embedded subtitles across a file switch and the load of their
// track elements (torrent-tv/meta#48, torrent-tv/meta#574).
//
// `SubtitlePlayback` has one `change` listener for the life of the `<video>`
// element, and each embedded track shows the lines of its store, which the
// check gives: `viewing.tracks` is what the stores have, and `showTrack` says
// that one of them has changed. These checks hold that shape against the
// browser's own events, with every network answer released by hand.
//
// No browser, no proxy and no torrent: the `<video>`, its track list, the track
// elements and the transport are fakes, and the timers are node's mock timers.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { SUBTITLE_MAX_INSTALLATION_RECORDS } from "@torrent-tv/contract/actual-trace.js";
import { SubtitlePlayback } from "../public/components/loading/SubtitlePlayback.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { embeddedSubtitleIdentity, subtitleStartChoice } from "../public/domain/subtitle-start.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { line, trackStore } from "./fixtures/material-stores.js";
import { reading, settled } from "./fixtures/file-stores-page.js";
import { seeded } from "./fixtures/seeded-input.js";
import { announceFilm, answer, fail, FakeVideo, fakeTransport, fakeViewing, installSubtitlePage, offering, vtt } from "./fixtures/subtitle-playback.js";
import { setFacts } from "./fixtures/page-facts.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One embedded text track, as the proxy's plan states it; no container default. */
const PLAN = { subtitleTracks: [{ index: 0, textBased: true, language: "eng" }] };

function setUp(t, { honoursAbort = true, fetch = () => assert.fail("provider discovery must not run in this check"),
  registerSourceOnProxy = async () => "source-key", linesOf } = {}) {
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
  if (linesOf) viewing.linesOf = linesOf;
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
    linesOf: viewing.linesOf,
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

  /** Open a file and let its track elements load. */
  async function open(fileIndex) {
    await playback.loadForVideo(fileIndex);
    video.loadTracks();
    await settle();
  }
  const currentTrack = () => video.textTracks[0];
  /** The store of a track has these lines now, and the page is told so. */
  const has = (trackIndex, lines, more = {}) => {
    viewing.tracks.set(trackIndex, { lines, isCut: false, detectedLanguage: null, ...more });
    playback.showTrack(trackIndex);
  };
  return { video, transport, viewing, playback, logged, waitEnds, open, currentTrack, has };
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

const textsOf = (track) => track.cues.map(({ text }) => text);

test("lines the store had before the file's track has loaded are in it once after that (AC 4.1)", async (t) => {
  const { video, playback, currentTrack, has } = setUp(t);
  await playback.loadForVideo(0);
  // The track element has not finished its own load, which would empty the track of what is put into it now.
  has(0, [line(1, "One")]);
  has(0, [line(1, "One"), line(4, "Two")]);
  assert.deepEqual(currentTrack().cues, []);
  video.loadTracks();
  await settle();
  assert.deepEqual(textsOf(currentTrack()), ["One", "Two"]);
});

test("a track that loads after its store was read has the lines without another word of the store (AC 4.1)", async (t) => {
  const { viewing, open, currentTrack } = setUp(t);
  viewing.tracks.set(0, { lines: [line(1, "One")], isCut: false, detectedLanguage: null });
  await open(0);
  assert.deepEqual(textsOf(currentTrack()), ["One"]);
});

test("the track follows its store: a line more, one longer and one taken back (AC 4.1)", async (t) => {
  const { open, currentTrack, has } = setUp(t);
  await open(0);
  has(0, [line(1, "One"), line(4, "Two"), line(7, "Three")]);
  const [one] = currentTrack().cues;
  has(0, [line(1, "One"), line(4, "Two", 6.5), line(9, "Four")]);
  assert.deepEqual(currentTrack().cues.map(({ startTime, endTime, text }) => [startTime, endTime, text]),
    [[1, 3, "One"], [4, 6.5, "Two"], [9, 11, "Four"]]);
  assert.equal(currentTrack().cues[0], one, "a line that stays is not taken off");
});

test("a line about a track is written when something changed in it, and none when nothing did (AC 4.1)", async (t) => {
  const { open, has } = setUp(t);
  const lines = [];
  t.mock.method(console, "debug", (...said) => { lines.push(said.join(" ")); });
  await open(0);
  has(0, [line(1, "One"), line(4, "Two")], { clusters: 3 });
  has(0, [line(1, "One"), line(4, "Two")], { clusters: 3 });
  const material = lines.filter((said) => said.startsWith("[material] track="));
  assert.equal(material.length, 1);
  assert.match(material[0], /^\[material\] track=0 added=2 removed=0 changed=0 lines=2 clusters=/);
});

test("the next file has none of the lines of the one before, also when that one was left before its track had loaded (AC 4.1)", async (t) => {
  const { video, viewing, playback, open, currentTrack, has } = setUp(t);
  await open(0);
  has(0, [line(1, "First file")]);
  viewing.openFile();
  await playback.loadForVideo(1);
  has(0, [line(1, "Left early")]);
  viewing.openFile();
  await open(0);
  video.loadTracks();
  await settle();
  assert.deepEqual(currentTrack().cues, []);
  has(0, [line(5, "This file")]);
  assert.deepEqual(textsOf(currentTrack()), ["This file"]);
});

test("the lines of the next file are put into its track only once that one has loaded (AC 4.1)", async (t) => {
  const { video, viewing, playback, open, currentTrack, has } = setUp(t);
  await open(0);
  viewing.openFile();
  await playback.loadForVideo(1);
  has(0, [line(1, "Second file")]);
  assert.deepEqual(currentTrack().cues, [], "its load would empty the track");
  video.loadTracks();
  await settle();
  assert.deepEqual(textsOf(currentTrack()), ["Second file"]);
});

test("a store of a track that no file on the page has is left alone (AC 4.1)", async (t) => {
  const { video, open, has } = setUp(t);
  has(0, [line(1, "No file is open")]);
  await open(0);
  has(7, [line(1, "A picture of text")]);
  assert.equal(video.textTracks.length, 1);
  assert.deepEqual(textsOf(video.textTracks[0]), ["No file is open"], "what its own store has");
});

test("every track is filled, whichever is chosen, so that one turned on has its lines at once (AC 4.1)", async (t) => {
  const { video, playback, open, has } = setUp(t);
  playback.setPlan(NO_DEFAULT);
  await open(0);
  has(0, [line(1, "English")]);
  has(1, [line(1, "German")]);
  assert.deepEqual([...video.textTracks].map((track) => [track.mode, ...textsOf(track)]), [["disabled", "English"], ["disabled", "German"]]);
});

/** The rows of the subtitle menu on screen, "Off" left out. */
function menuOf() {
  let items = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, (event) => { items = event.detail.items; });
  return () => items.map(({ text }) => text);
}

test("the language read from the lines names a track whose file states none, and no track whose file does (AC 4.1)", async (t) => {
  const { video, playback, open, has } = setUp(t);
  const menu = menuOf();
  playback.setPlan({ subtitleTracks: [{ index: 0, textBased: true }, { index: 1, textBased: true, language: "ger" }] });
  await open(0);
  const detectedLanguage = { code: "rus", name: "Russian" };
  for (const trackIndex of [0, 1]) has(trackIndex, [line(1, "One")], { detectedLanguage });
  assert.deepEqual(menu().toSorted(), ["German", "Russian"]);
  assert.deepEqual([...video.textTracks].map(({ language }) => language), ["rus", "de"]);
});

test("a track that the proxy has cut is marked in the menu, and only that one (AC 4.1)", async (t) => {
  const { playback, open, has } = setUp(t);
  const menu = menuOf();
  playback.setPlan(NO_DEFAULT);
  await open(0);
  has(1, [line(1, "German")], { isCut: true });
  assert.deepEqual(menu().toSorted(), ["English", "German (incomplete)"]);
});

test("the mark of a cut track goes once the store of the track is not cut (AC 4.1)", async (t) => {
  const { playback, open, has } = setUp(t);
  const menu = menuOf();
  playback.setPlan(NO_DEFAULT);
  await open(0);
  has(1, [line(1, "German")], { isCut: true });
  has(1, [line(1, "German")]);
  assert.deepEqual(menu().toSorted(), ["English", "German"]);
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
  setFacts({ files: { subtitles: files.map(index => ({ index })) } });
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
  setFacts({ files: { subtitles: files.map(index => ({ index })) } });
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

test("of many embedded tracks each has the lines of its own store (AC 4.1)", async (t) => {
  const { video, playback, open, has } = setUp(t);
  playback.setPlan({ subtitleTracks: manyTracks(3) });
  await open(0);
  for (const trackIndex of [2, 0, 1]) has(trackIndex, [line(1, "first"), line(4, `of track ${trackIndex}`)]);
  assert.deepEqual([...video.textTracks].map(textsOf), [0, 1, 2].map((index) => ["first", `of track ${index}`]));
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

test("selected embedded cue installation is observed at the browser track boundary",
  { timeout: 10_000 }, async t => {
    const { video, playback, currentTrack, has } = setUp(t);
    const saved = { ...waitTrace };
    const traces = [];
    let now = 100;
    Object.assign(waitTrace, { enabled: true, now: () => now, emit: event => traces.push(event), current: null });
    t.after(() => Object.assign(waitTrace, saved));
    const action = { id: "opening-with-captions", revision: 1, kind: "open", startedAt: now, targetSeconds: null };
    waitTrace.actual.frame(action, null);
    await playback.loadForVideo(0);
    currentTrack().mode = "showing";
    video.textTracks.fireChange();
    await settle();
    assert.deepEqual(playback.startSelection(), { state: "chosen", fileIndex: 0, trackIndex: 0 });

    const installs = () => traces.filter(row => row.version === 2 && row.event === "subtitle-observation" && row.phase === "installed");
    has(0, [line(1, "First")]);
    assert.deepEqual(currentTrack().cues, []);
    assert.deepEqual(installs(), []);
    now = 150;
    video.loadTracks();
    await settle();
    assert.deepEqual(textsOf(currentTrack()), ["First"]);
    now = 180;
    has(0, [line(1, "First"), line(4, "Second")]);
    assert.deepEqual(textsOf(currentTrack()), ["First", "Second"]);
    assert.deepEqual(installs().map(row => [row.at, row.action, row.revision, row.track]),
      [[150, action.id, action.revision, 0], [180, action.id, action.revision, 0]]);
    assert.ok(installs().every(row => row.selection === installs()[0].selection && row.selection != null));
  });

test("reselecting an embedded track keeps its installation local when the cue store supplies no publication identity",
  { timeout: 10_000 }, async t => {
    const { playback, viewing, open, currentTrack, has } = setUp(t);
    const saved = { ...waitTrace };
    const traces = [];
    let now = 100;
    Object.assign(waitTrace, { enabled: true, now: () => now, emit: event => traces.push(event), current: null });
    t.after(() => Object.assign(waitTrace, saved));
    waitTrace.actual.frame({ id: "opening-with-reselected-captions", revision: 1, kind: "open", startedAt: now,
      targetSeconds: null }, null);
    await open(0);
    playback.toggle();
    await settle();
    assert.deepEqual(viewing.choice, { fileIndex: 0, trackIndex: 0 });
    now = 130;
    has(0, [line(1, "First")]);
    assert.deepEqual(textsOf(currentTrack()), ["First"]);

    now = 150;
    playback.toggle();
    await settle();
    assert.deepEqual(viewing.choice, { off: true });
    now = 170;
    playback.toggle();
    await settle();
    assert.deepEqual(viewing.choice, { fileIndex: 0, trackIndex: 0 });
    now = 190;
    has(0, [line(1, "First"), line(4, "Late")]);
    assert.deepEqual(textsOf(currentTrack()), ["First", "Late"]);

    const rows = traces.filter(row => row.version === 2 && row.event === "subtitle-observation");
    const selected = rows.filter(row => row.phase === "selection" && row.track === 0);
    assert.equal(selected.length, 2);
    assert.ok(selected.every(row => row.selection));
    assert.notEqual(selected[0].selection, selected[1].selection);
    const installed = rows.filter(row => row.phase === "installed" && (row.at === 130 || row.at === 190));
    assert.deepEqual(installed.map(row => [row.at, row.selection, row.track]),
      [[130, selected[0].selection, 0], [190, selected[1].selection, 0]]);
    assert.ok(installed.every(row => row.publication == null),
      "the track and selection identify local installation, but supply no proxy cue publication identity");
  });


test("native cue provenance records only actual selected DOM changes with exact immutable cell stamps",
  { timeout: 10_000 }, async t => {
    const store = trackStore(1);
    const { page: replica, link } = await reading(t, { tracks: { 0: store } });
    const { playback, viewing, open, currentTrack } = setUp(t, { linesOf: (...args) => replica.replicas.linesOf(...args) });
    const saved = { ...waitTrace };
    const traces = [];
    let now = 100;
    Object.assign(waitTrace, { enabled: true, now: () => now, emit: event => traces.push(event), current: null });
    t.after(() => Object.assign(waitTrace, saved));
    waitTrace.actual.frame({ id: "opening-cue-provenance", revision: 1, kind: "open", startedAt: now, targetSeconds: null }, null);
    await open(0);
    const install = () => traces.filter(row => row.version === 2 && row.event === "subtitle-observation" && row.phase === "installed");
    store.write({ cues: { 0: line(1, "Already present") } });
    await settled();
    playback.showTrack(0);
    assert.deepEqual(install(), [], "non-selected track is not an installation claim");
    playback.toggle();
    await settle();
    assert.deepEqual(viewing.choice, { fileIndex: 0, trackIndex: 0 });
    const initial = install().length;
    const track = currentTrack();
    const addCue = track.addCue.bind(track);
    track.addCue = cue => { if (cue.text === "Refused") throw new Error("refused by DOM"); addCue(cue); };
    store.write({ cues: { 0: line(1, "Already present", 4), 1: line(5, "New"), 2: line(9, "Refused") } });
    await settled();
    now = 130;
    playback.showTrack(0);
    assert.deepEqual(track.cues.map(({ text, endTime }) => [text, endTime]), [["Already present", 4], ["New", 7]]);
    assert.equal(install().length, initial + 1);
    const applied = install().at(-1);
    assert.equal(applied.cueCount, 1);
    assert.equal(applied.changedCues, 2);
    assert.deepEqual(applied.records, [[store.id, 0, store.stampOf(0)], [store.id, 1, store.stampOf(1)]]);
    assert.equal(applied.unlinkedCues, 0);
    // Metadata changes and unchanged cues do not make a new exact installation.
    store.write({ track: { clusters: 2, cut: false } });
    await settled();
    playback.showTrack(0);
    assert.equal(install().length, initial + 1);
    const replacement = trackStore(3, [line(5, "New")]);
    await link.names({ tracks: { 0: replacement } });
    playback.showTrack(0);
    assert.deepEqual(textsOf(track), ["New"]);
    const removed = install().at(-1);
    assert.equal(removed.changedCues, 1);
    assert.equal(removed.cueCount, 0);
    assert.deepEqual(removed.records, []);
    assert.equal(removed.unlinkedCues, 1);
  });


test("selected native cue provenance keeps over-cap DOM changes and declares omitted locators unlinked",
  { timeout: 10_000 }, async t => {
    const store = trackStore(1);
    const { page: replica } = await reading(t, { tracks: { 0: store } });
    const { playback, viewing, open, currentTrack } = setUp(t, { linesOf: (...args) => replica.replicas.linesOf(...args) });
    const saved = { ...waitTrace };
    const traces = [];
    let now = 100;
    Object.assign(waitTrace, { enabled: true, now: () => now, emit: event => traces.push(event), current: null });
    t.after(() => Object.assign(waitTrace, saved));
    waitTrace.actual.frame({ id: "opening-cue-bound", revision: 1, kind: "open", startedAt: now, targetSeconds: null }, null);
    await open(0);
    playback.toggle();
    await settle();
    assert.deepEqual(viewing.choice, { fileIndex: 0, trackIndex: 0 });
    const track = currentTrack();
    const installs = () => traces.filter(row => row.version === 2 && row.event === "subtitle-observation" && row.phase === "installed");
    const before = installs().length;
    const changeAt = traces.length;
    const count = SUBTITLE_MAX_INSTALLATION_RECORDS + 2;
    const cues = Array.from({ length: count }, (_, row) => line(row * 3 + 1, `Cue ${row}`));
    store.write({ cues: Object.fromEntries(cues.map((cue, row) => [row, cue])) });
    await settled();
    now = 130;
    playback.showTrack(0);
    assert.deepEqual(textsOf(track), cues.map(cue => cue.text), "tracing cannot discard actual selected cues");
    assert.equal(installs().length, before + 1, "the over-cap installation remains an observation, not a lost record");
    const installed = installs().at(-1);
    assert.equal(installed.cueCount, count);
    assert.equal(installed.changedCues, count);
    assert.equal(installed.records.length, SUBTITLE_MAX_INSTALLATION_RECORDS);
    const expected = new Map(cues.map((_, row) => [row, [store.id, row, store.stampOf(row)]]));
    for (const locator of installed.records) {
      assert.deepEqual(locator, expected.get(locator[1]), "only exact distinct native winning cue records may be linked");
      expected.delete(locator[1]);
    }
    assert.equal(installed.unlinkedCues, expected.size);
    assert.equal(installed.truncated, true);
    assert.ok(!traces.slice(changeAt).some(row => row.event === "loss" && row.reason === "invalid-context"));
  });
