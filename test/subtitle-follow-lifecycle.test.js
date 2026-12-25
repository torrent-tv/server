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
import { announceFilm, answer, fail, FakeVideo, fakeTransport, installSubtitlePage, offering, vtt } from "./fixtures/subtitle-playback.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One embedded text track, as the proxy's plan states it; no container default. */
const PLAN = { subtitleTracks: [{ index: 0, textBased: true, language: "eng" }] };

function setUp(t, { honoursAbort = true, fetch = () => assert.fail("provider discovery must not run in this check") } = {}) {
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
  const pageSignal = new AbortController().signal;
  const logged = [];
  const playback = new SubtitlePlayback({
    getVideoElement: () => video,
    getTransport: () => transport,
    getFiles: () => [{ name: "e1.mkv" }, { name: "e2.mkv" }],
    registerSourceOnProxy: async () => "source-key",
    getAbortSignal: () => pageSignal,
    getConsumerId: () => "viewer-1",
    logEvent: line => { logged.push(line); }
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
  return { video, transport, playback, logged, open, currentTrack };
}

test("one change listener serves every episode, and it reports the episode open now", async (t) => {
  const { video, transport, open, currentTrack } = setUp(t);
  await open(0);
  await open(1);
  await open(0);
  await open(1);
  assert.equal(video.textTracks.changeListeners, 1, "a listener per file accumulates and answers for the file it was made for");

  // The viewer switches the track on: the choice is reported for the file that
  // is open, never for the one the listener was created under.
  currentTrack().mode = "showing";
  video.textTracks.fireChange();
  await settle();
  const reported = transport.selections().at(-1);
  assert.equal(reported.fileIndex, 1);
  assert.equal(reported.trackIndex, 0);
  assert.equal(reported.off, false);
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

// --- where the report of the viewer's current choice stands (torrent-tv/meta#261) ---------------------------------

/** Two embedded tracks, the first the container's default, and the subtitle files beside the video. */
const choicesWith = files => ({
  subtitleTracks: [{ index: 0, textBased: true, language: "eng", isDefault: true }, { index: 1, textBased: true, language: "ger" }],
  sidecarSubtitles: files.map(fileIndex => ({ fileIndex, naming: { code: "fra" } }))
});

/**
 * A file open with its default track recorded by the proxy, and the menu key of each other choice. `post(n)` is the n-th
 * report of a choice sent to the proxy; `files` are the subtitle files beside the video.
 */
async function openWithChoices(t, { files = [5], ...options } = {}) {
  const { video, transport, playback, logged } = setUp(t, options);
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
  const post = at => transport.requests.filter(request => request.options.method === "POST")[at];
  answer(post(0));
  await settle();
  assert.equal(playback.startSelection().state, "reported", "the opening track is recorded");
  const keyOf = suffix => keys.find(key => key.endsWith(suffix));
  /** The viewer's choice in the menu, then the `change` event the browser raises for the modes it set. */
  const choose = async (key) => {
    playback.select(key);
    await settle();
    video.textTracks.fireChange();
    await settle();
  };
  return { video, transport, playback, post, logged, keyOf, choose, embedded: keyOf(":embedded:1"), opening: keyOf(":embedded:0"),
    file: keyOf(":sidecar:5") };
}

test("the choice of another embedded track is being reported until the proxy answers it", async (t) => {
  const { playback, embedded } = await openWithChoices(t);
  playback.select(embedded);
  await settle();

  const { state, fileIndex, trackIndex } = playback.startSelection();
  assert.deepEqual({ state, fileIndex, trackIndex }, { state: "reporting", fileIndex: 0, trackIndex: 1 });
});

test("the proxy's answer settles the choice of another embedded track with its moment", async (t) => {
  const { playback, post, logged, embedded } = await openWithChoices(t);
  playback.select(embedded);
  await settle();
  const askedAt = performance.now();
  answer(post(1));
  await settle();

  const { state, trackIndex, reportedAt } = playback.startSelection();
  assert.deepEqual({ state, trackIndex }, { state: "reported", trackIndex: 1 });
  assert.ok(reportedAt >= askedAt, "the moment of this answer, not of the opening track's");
  assert.match(logged.at(-1), /the proxy recorded the choice of embedded track 1/);
});

test("a refused report of another embedded track is refused, not awaited", async (t) => {
  const { playback, post, logged, embedded } = await openWithChoices(t);
  t.mock.method(console, "warn", () => {});
  playback.select(embedded);
  await settle();
  answer(post(1), { status: 500 });
  await settle();

  const { state, trackIndex } = playback.startSelection();
  assert.deepEqual({ state, trackIndex }, { state: "refused", trackIndex: 1 });
  assert.match(logged.at(-1), /the proxy did not record the choice of embedded track 1; playback does not wait for it/);
});

test("the answer for a choice the viewer has replaced does not settle the current one", async (t) => {
  const { playback, post, embedded, opening } = await openWithChoices(t);
  playback.select(embedded);
  await settle();
  playback.select(opening);
  answer(post(1));
  await settle();

  const { state, trackIndex } = playback.startSelection();
  assert.deepEqual({ state, trackIndex }, { state: "reporting", trackIndex: 0 });
});

for (const [name, key] of [["turning subtitles off", () => ""], ["choosing a subtitle file", choices => choices.file]]) {
  test(`${name} leaves no report to wait for`, async (t) => {
    const choices = await openWithChoices(t);
    choices.playback.select(choices.embedded);
    await settle();
    assert.equal(choices.playback.startSelection().state, "reporting");
    choices.playback.select(key(choices));
    await settle();
    assert.equal(choices.playback.startSelection().state, "none");
    answer(choices.post(1));
    await settle();
    answer(choices.post(2));
    await settle();

    assert.equal(choices.playback.startSelection().state, "none", "nor does the proxy's answer make one");
  });
}

// --- what the proxy is told of a choice (torrent-tv/meta#261) -----------------------------------------------------

const told = ({ fileIndex, trackIndex, off }) => ({ fileIndex, trackIndex, off });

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
  test(`a file downloaded from ${provider} after an embedded track is told as no subtitle of the torrent`, async (t) => {
    const choices = await openWithChoices(t, { fetch: offering(provider) });
    await chooseDownloaded(choices, provider);

    assert.ok(choices.post(1), "the choice of the downloaded file is told");
    assert.deepEqual(told(choices.transport.selections()[1]), { fileIndex: 0, trackIndex: null, off: true });
    assert.equal(choices.playback.startSelection().state, "none", "and no gate waits for it");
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

test("a subtitle file beside the video is told as that file of the torrent", async (t) => {
  const { transport, playback, file } = await openWithChoices(t);
  playback.select(file);
  await settle();

  assert.deepEqual(told(transport.selections()[1]), { fileIndex: 5, trackIndex: null, off: false });
});

test("subtitles turned off are told as no subtitle, with the video's own file", async (t) => {
  const { transport, playback } = await openWithChoices(t);
  playback.select("");
  await settle();

  assert.deepEqual(told(transport.selections()[1]), { fileIndex: 0, trackIndex: null, off: true });
});

test("turning subtitles off before any file is open tells the proxy nothing and leaves no report to wait for", async (t) => {
  const { transport, playback } = setUp(t);
  playback.select("");
  await settle();

  assert.deepEqual(transport.requests, []);
  assert.equal(playback.startSelection().state, "none");
});

test("another subtitle file beside the video is told after the first", async (t) => {
  const { transport, playback, keyOf } = await openWithChoices(t, { files: [5, 6] });
  for (const key of [keyOf(":sidecar:5"), keyOf(":sidecar:6")]) {
    playback.select(key);
    await settle();
  }
  answer(transport.requests.findLast(request => request.options.method === "POST"));
  await settle();

  assert.deepEqual(transport.selections().slice(1).map(({ fileIndex }) => fileIndex), [5, 6]);
});

for (const [name, key] of [["an embedded track", choices => choices.embedded], ["a subtitle file", choices => choices.file],
  ["no subtitles", () => ""]]) {
  test(`the choice of ${name} in the menu is told once, with the track event it raises`, async (t) => {
    const choices = await openWithChoices(t);
    await choices.choose(key(choices));
    answer(choices.post(1));
    await settle();

    assert.equal(choices.transport.selections().length, 2, "the opening track and this choice");
  });
}

test("a track event after the proxy recorded the choice does not start its report again", async (t) => {
  const { video, playback, post, embedded } = await openWithChoices(t);
  playback.select(embedded);
  await settle();
  answer(post(1));
  await settle();
  video.textTracks.fireChange();
  await settle();

  assert.equal(playback.startSelection().state, "reported");
});

test("a choice the proxy refused is told again when the viewer makes it again", async (t) => {
  const { transport, playback, post, embedded } = await openWithChoices(t);
  t.mock.method(console, "warn", () => {});
  playback.select(embedded);
  await settle();
  answer(post(1), { status: 500 });
  await settle();
  playback.select(embedded);
  await settle();

  assert.deepEqual(transport.selections().map(({ trackIndex }) => trackIndex), [0, 1, 1]);
});

test("the track event of a choice the proxy has already refused does not tell it again", async (t) => {
  const { video, transport, playback, post, embedded } = await openWithChoices(t);
  t.mock.method(console, "warn", () => {});
  playback.select(embedded);
  await settle();
  answer(post(1), { status: 500 });
  await settle();
  video.textTracks.fireChange();
  await settle();

  assert.equal(transport.selections().length, 2, "the opening track and this choice");
});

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

for (const [last, keyOf, choice] of [
  ["an embedded track", choices => choices.opening, { fileIndex: 0, trackIndex: 0, off: false }],
  ["off", () => "", { fileIndex: 0, trackIndex: null, off: true }]
]) {
  test(`of two choices made while an earlier report is unanswered only the last, ${last}, is told`, async (t) => {
    const choices = await openWithChoices(t);
    const { transport, playback, post, embedded, file } = choices;
    for (const key of [embedded, file, keyOf(choices)]) {
      playback.select(key);
      await settle();
    }
    assert.equal(transport.selections().length, 2, "the report of the first choice is unanswered");
    answer(post(1));
    await settle();
    answer(post(2));
    await settle();

    assert.deepEqual(transport.selections().slice(1).map(told), [{ fileIndex: 0, trackIndex: 1, off: false }, choice]);
  });
}

test("a choice made again after another one is told again", async (t) => {
  const { transport, playback, post, embedded, opening } = await openWithChoices(t);
  for (const [at, key] of [[1, embedded], [2, opening]]) {
    playback.select(key);
    await settle();
    answer(post(at));
    await settle();
  }

  assert.deepEqual(transport.selections().map(({ trackIndex }) => trackIndex), [0, 1, 0]);
});

for (const [name, opened] of [["the next file", 1], ["the same file opened again", 0]]) {
  test(`the same choice in ${name} is told for that file`, async (t) => {
    const { video, transport, playback, post } = await openWithChoices(t);
    const loaded = playback.loadForVideo(opened);
    await settle();
    answer(transport.requests.findLast(request => /&fileIndex=5$/.test(request.url)), { body: vtt("from a file") });
    await loaded;
    video.loadTracks();
    await settle();

    assert.ok(post(1), "the opened file's choice is told");
    assert.deepEqual(told(transport.selections()[1]), { fileIndex: opened, trackIndex: 0, off: false });
  });
}

// --- a track that finishes loading after the viewer's choice (torrent-tv/meta#261) --------------------------------

/** A file whose tracks are in the menu and have not loaded, over `plan`; the subtitle files beside it are `files`. */
async function openUnloaded(t, plan, files = []) {
  const { video, transport, playback } = setUp(t);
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
  return { video, transport, playback, modes, select: suffix => playback.select(keys.find(key => key.endsWith(suffix))) };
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

test("a track chosen before it has loaded is shown once it has, and its report is still awaited",
  async (t) => {
    const { video, transport, playback, modes, select } = await openUnloaded(t, NO_DEFAULT);
    select(":embedded:1");
    video.loadTracks();
    await settle();
    assert.deepEqual(modes(), ["disabled", "showing"]);
    assert.equal(playback.startSelection().state, "reporting");
    video.textTracks.fireChange();
    await settle();
    answer(transport.requests.find(request => request.options.method === "POST"));
    await settle();

    const { state, trackIndex } = playback.startSelection();
    assert.deepEqual({ state, trackIndex }, { state: "reported", trackIndex: 1 });
    assert.equal(transport.selections().length, 1);
  });

test("a track whose report was refused before it has loaded is shown and not told again when it loads", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { video, transport, playback, modes, select } = await openUnloaded(t, NO_DEFAULT);
  select(":embedded:1");
  await settle();
  answer(transport.requests.find(request => request.options.method === "POST"), { status: 500 });
  await settle();
  video.loadTracks();
  await settle();

  assert.deepEqual(modes(), ["disabled", "showing"]);
  assert.equal(transport.selections().length, 1);
  assert.equal(playback.startSelection().state, "refused");
});

for (const [name, chosen, shown, state] of [
  ["another embedded track", ":embedded:1", ["disabled", "showing", "disabled"], "reporting"],
  ["a subtitle file", ":sidecar:5", ["disabled", "disabled", "showing"], "none"]
]) {
  test(`the container's default track that finishes loading after the viewer chose ${name} stays off`,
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

/** Gives the proxy's answer to every report of a choice; each is sent once the one before it has been answered. */
async function answerReports(transport) {
  for (let at = 0; at < transport.selections().length; at += 1) {
    answer(transport.requests.filter(request => request.options.method === "POST")[at]);
    await settle();
  }
}

/** Two embedded tracks that differ in their number only: of one language without a title, or without a language. */
const alike = language => ({ subtitleTracks: [0, 1].map(index => ({ index, textBased: true, language })) });

for (const [tracks, language] of [["of one language without a title", "eng"], ["without a language", undefined]]) {
  for (const [before, chosen] of [[0, 1], [1, 0]]) {
    test(`of two tracks ${tracks} only track ${chosen}, chosen last before they have loaded, is shown and reported`,
      async (t) => {
        const { video, transport, playback, modes, select } = await openUnloaded(t, alike(language));
        select(`:embedded:${before}`);
        select(`:embedded:${chosen}`);
        video.loadTracks();
        await settle();
        mock.timers.tick(0);
        const shown = [0, 1].map(index => index === chosen ? "showing" : "disabled");
        assert.deepEqual(modes(), shown);
        const awaited = playback.startSelection();
        assert.deepEqual([awaited.state, awaited.trackIndex], ["reporting", chosen]);
        await answerReports(transport);

        const recorded = playback.startSelection();
        assert.deepEqual([recorded.state, recorded.trackIndex], ["reported", chosen]);
        assert.deepEqual(modes(), shown);
      });
  }
}

test("a track without a language chosen again after it has loaded is told once", async (t) => {
  const { video, transport, playback, modes, select } = await openUnloaded(t, alike(undefined));
  select(":embedded:0");
  video.loadTracks();
  await settle();
  assert.deepEqual(modes(), ["showing", "disabled"]);
  select(":embedded:0");
  await answerReports(transport);

  assert.equal(transport.selections().length, 1);
  assert.equal(playback.startSelection().state, "reported");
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
 * request without one; `toldHere` is what the proxy was told of this file.
 */
async function openNextAlike(t, plan, chosen, files = []) {
  const opened = await openUnloaded(t, plan, files);
  const { video, transport, playback, select } = opened;
  video.loadTracks();
  await settle();
  mock.timers.tick(0);
  select(chosen);
  video.textTracks.fireChange();
  await answerReports(transport);
  const toldBefore = transport.selections().length;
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
  return { ...opened, answerFile, failFile, toldHere: () => transport.selections().slice(toldBefore).map(told) };
}

const FIRST_TOLD = [{ fileIndex: 1, trackIndex: 0, off: false }];

for (const chosen of [0, 1]) {
  for (const order of [[0, 1], [1, 0]]) {
    test(`track ${chosen} of two alike chosen, the next file shows and tells the first only: loaded ${order.join(", ")}`, async (t) => {
      const { video, transport, modes, toldHere } = await openNextAlike(t, alike("eng"), `:embedded:${chosen}`);
      const elements = [...video.elements];
      for (const index of order) await load(elements[index]);
      video.textTracks.fireChange();
      await answerReports(transport);

      assert.deepEqual(modes(), ["showing", "disabled"]);
      assert.deepEqual(toldHere(), FIRST_TOLD);
    });
  }
}

test("the start waits for the first of two tracks alike, and for no other once both have loaded", async (t) => {
  const { video, transport, playback } = await openNextAlike(t, alike("eng"), ":embedded:1");
  const awaited = () => {
    const { state, trackIndex } = playback.startSelection();
    return [state, trackIndex];
  };
  assert.deepEqual(awaited(), ["reporting", 0], "before any track has loaded");
  video.loadTracks();
  await settle();
  assert.deepEqual(awaited(), ["reporting", 0]);
  await answerReports(transport);

  assert.deepEqual(awaited(), ["reported", 0]);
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
        const { video, transport, modes, answerFile, toldHere } =
          await openNextAlike(t, beside("eng", [[5, declared]]), chosen, [5]);
        const [embedded] = video.elements;
        if (!fileFirst) await load(embedded);
        await answerFile(5, { headers });
        if (fileFirst) await load(embedded);
        mock.timers.tick(0);
        video.textTracks.fireChange();
        await answerReports(transport);

        assert.deepEqual(modes(), ["showing", "disabled"]);
        assert.deepEqual(toldHere(), FIRST_TOLD);
      });
  }
}

for (const chosen of [5, 6]) {
  test(`file ${chosen} of two subtitle files alike chosen, the next file shows and tells the first only`, async (t) => {
    const { video, transport, playback, modes, answerFile, toldHere } =
      await openNextAlike(t, beside("ger", [[5, "en"], [6, "en"]], { isDefault: true }), `:sidecar:${chosen}`, [5, 6]);
    await load(video.elements[0]);
    await answerFile(5);
    await answerFile(6);
    mock.timers.tick(0);
    video.textTracks.fireChange();
    await answerReports(transport);

    assert.deepEqual(modes(), ["disabled", "showing", "disabled"]);
    assert.deepEqual(toldHere(), [{ fileIndex: 5, trackIndex: null, off: false }]);
    assert.equal(playback.startSelection().state, "none", "the start waits for no embedded track");
  });
}

// --- a subtitle file of the remembered language and title that cannot be shown (torrent-tv/meta#261) ---

const refuse = file => ({ answerFile }) => answerFile(file, { status: 422, body: "" });
const FILE_6_TOLD = { fileIndex: 6, trackIndex: null, off: false };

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
  test(`after a subtitle file ${what} the next one alike is shown and told, and none after it`, async (t) => {
    const opened = await openNextWithFiles(t);
    const { video, transport, modes, answerFile, toldHere } = opened;
    await end(opened);
    await answerFile(6);
    video.textTracks.fireChange();
    await answerFile(7);
    // The embedded track, then the files 4, 6 and 7: the one that failed has no track.
    const shown = ["disabled", "disabled", "showing", "disabled"];
    assert.deepEqual(modes(), shown);
    mock.timers.tick(0);
    video.textTracks.fireChange();
    await answerReports(transport);

    assert.deepEqual(modes(), shown);
    assert.deepEqual(toldHere(), [FILE_6_TOLD]);
  });
}

test("the last subtitle file alike is shown when every one before it is refused", async (t) => {
  const opened = await openNextWithFiles(t);
  await refuse(5)(opened);
  await refuse(6)(opened);
  await opened.answerFile(7);
  mock.timers.tick(0);

  assert.deepEqual(opened.modes(), ["disabled", "disabled", "showing"]);
  assert.deepEqual(opened.toldHere(), [{ fileIndex: 7, trackIndex: null, off: false }]);
});

test("nothing is shown, told or waited for when every subtitle file alike is refused", async (t) => {
  const opened = await openNextWithFiles(t);
  for (const file of [5, 6, 7]) await refuse(file)(opened);
  mock.timers.tick(0);
  opened.video.textTracks.fireChange();
  await settle();

  assert.deepEqual(opened.modes(), ["disabled", "disabled"]);
  assert.deepEqual(opened.toldHere(), []);
  assert.equal(opened.playback.startSelection().state, "none");
});

for (const [name, choose, embeddedMode, choice] of [
  ["chose the embedded track", ({ select }) => select(":embedded:0"), "showing", { fileIndex: 1, trackIndex: 0, off: false }],
  ["turned subtitles off", ({ playback }) => playback.select(""), "disabled", { fileIndex: 1, trackIndex: null, off: true }]
]) {
  test(`a viewer who ${name} before a subtitle file alike has loaded keeps that choice`, async (t) => {
    const opened = await openNextWithFiles(t);
    await refuse(5)(opened);
    choose(opened);
    opened.video.textTracks.fireChange();
    await opened.answerFile(6);
    await opened.answerFile(7);
    mock.timers.tick(0);
    await answerReports(opened.transport);

    assert.deepEqual(opened.modes(), [embeddedMode, "disabled", "disabled", "disabled"]);
    assert.deepEqual(opened.toldHere(), [choice]);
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
    await answerReports(opened.transport);

    assert.deepEqual(opened.modes(), [embeddedMode, "disabled", "disabled", "disabled"]);
    assert.deepEqual(opened.toldHere(), [FILE_6_TOLD, choice]);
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
  await answerReports(opened.transport);

  assert.deepEqual(opened.modes(), ["showing", "disabled", "disabled"]);
  assert.deepEqual(opened.toldHere(), FIRST_TOLD);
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
      logEvent: () => {}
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
