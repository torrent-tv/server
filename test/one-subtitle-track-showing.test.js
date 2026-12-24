// Only the subtitle track in use is showing, whatever tracks are added after it (torrent-tv/meta#261, AC9).
//
// The production `SubtitlePlayback` over a `<video>` that turns tracks on by itself, as Chrome does. No browser, no proxy
// and no torrent: the page is `fixtures/subtitle-playback.js`, and the timers are node's mock timers.

import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { mock, test } from "node:test";
import { SubtitlePlayback } from "../public/components/loading/SubtitlePlayback.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { announceFilm, answer, FakeVideo, fakeTransport, installSubtitlePage, vtt } from "./fixtures/subtitle-playback.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Lets the tasks put off until now run: the browser's own selection of a track, and the page's timers. */
async function laterTask() {
  mock.timers.tick(0);
  await settle();
}

/** Two embedded tracks, the first the container's default, and three subtitle files beside the video. */
const EMBEDDED = [{ index: 0, textBased: true, language: "eng", isDefault: true }, { index: 1, textBased: true, language: "ger" }];
const FILES = [[5, "it", "Italian"], [6, "pl", "Polish"], [7, "sv", "Swedish"]]
  .map(([fileIndex, code, name]) => ({ fileIndex, naming: { code, name } }));

const LANGUAGES = { 1: "fr", 2: "es", 3: "pt", 4: "es" };
const offer = id => ({ provider: "opensubtitles", id: String(id), language: LANGUAGES[id], release: "Film", token: `token-${id}` });
const offerKey = id => `provider:opensubtitles:${id}`;
const textOf = id => vtt(`text of offer ${id}`);

/** What is on when the file's opening track is the only one, and when an offer is. */
const OPENING_ONLY = { showing: ["English"], checked: ["embedded:0"] };
/** How long the page waits for the browser to load the text of an offer (`#loadProvider`). */
const TEXT_LOAD_MS = 5000;
const offerOnly = (id, label) => ({ showing: [label], checked: [offerKey(id)] });

/** A file whose tracks have not loaded, with the subtitle files `files`; `providerFetch` is the option of its transport. */
async function openFile(t, files = [], providerFetch = {}) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const transport = fakeTransport();
  const provider = fakeTransport(providerFetch);
  const restore = installSubtitlePage({
    // Read through at call time, so the mocked timers are the ones used.
    window: {
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (...args) => setInterval(...args),
      clearInterval: (id) => clearInterval(id)
    },
    fetch: provider.fetch
  });
  const video = new FakeVideo({ ownTasks: true });
  let items = [];
  const log = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, event => { items = event.detail.items; });
  const playback = new SubtitlePlayback({
    getVideoElement: () => video,
    getTransport: () => transport,
    getFiles: () => [{ name: "e1.mkv" }],
    registerSourceOnProxy: async () => "source-key",
    getAbortSignal: () => new AbortController().signal,
    getConsumerId: () => "viewer-1",
    logEvent: message => { log.push(message); }
  });
  t.after(() => {
    playback.clear();
    restore();
    mock.timers.reset();
  });
  t.mock.method(console, "warn", () => {});
  playback.setPlan({ subtitleTracks: EMBEDDED, sidecarSubtitles: files });
  playback.setTorrentSubtitleFiles(files.map(({ fileIndex }) => ({ index: fileIndex })));
  // Ends with an abort when the test ends before every file is answered.
  playback.loadForVideo(0).catch(() => {});
  await settle();

  // A key of the menu without the number of the file's opening before it.
  const nameOf = key => key.slice(key.indexOf(":") + 1);
  const downloads = () => provider.requests.filter(request => request.url.endsWith("/file"));
  let films = 0;
  return {
    video,
    /** What the page has written to its log. */
    log,
    /** The labels of the tracks that are `showing`, and the entries checked in the menu. */
    shown: () => ({
      showing: [...video.textTracks].filter(track => track.mode === "showing").map(track => track.label),
      checked: items.filter(item => item.checked).map(item => nameOf(item.key))
    }),
    /** The mode of every track of the video, in its order. */
    modes: () => [...video.textTracks].map(track => track.mode),
    /** The tracks of the video as the browser's own controls name them. */
    named: () => [...video.textTracks].map(track => track.label),
    /** The menu's rows from top to bottom. */
    rows: () => items.map(item => item.text),
    /** The offers of the menu from top to bottom. */
    offersInMenu: () => items.map(item => nameOf(item.key)).filter(name => name.startsWith("provider:")),
    offered: () => items.map(item => nameOf(item.key)).filter(name => name.startsWith("provider:")).sort(),
    select: name => playback.select(items.find(item => nameOf(item.key) === name).key),
    /** The provider answers a search for the film, known better than before, with these offers. */
    async offers(...ids) {
      announceFilm(films += 1);
      await settle();
      const search = provider.requests.findLast(request => request.url.endsWith("/search"));
      answer(search, { body: JSON.stringify({ providers: [{ provider: "opensubtitles", status: "complete", items: ids.map(offer) }] }) });
      await settle();
    },
    /** The provider answers the last download, by default with the text of the offer asked for. */
    async download(given) {
      const request = downloads().at(-1);
      const id = JSON.parse(request.options.body).token.replace("token-", "");
      answer(request, { body: textOf(id), ...given });
      await settle();
    },
    async answerFile(fileIndex) {
      answer(transport.requests.find(request => request.url.endsWith(`&fileIndex=${fileIndex}`)), { body: vtt("from a file") });
      await settle();
    },
    async loadTracks() {
      video.loadTracks();
      await settle();
    },
    /** Whether the page has stopped the last download. */
    downloadStopped: () => downloads().at(-1).options.signal.aborted,
    /** The proxy refuses the last report of a choice. */
    async refuseReport() {
      answer(transport.requests.findLast(request => request.options.method === "POST"), { status: 500 });
      await settle();
    },
    /** What the proxy is told of the choices, each report answered in its turn. */
    async told() {
      const reports = () => transport.requests.filter(request => request.options.method === "POST");
      for (let at = 0; at < reports().length; at += 1) {
        answer(reports()[at]);
        await settle();
      }
      return transport.selections().map(({ fileIndex, trackIndex, off }) => ({ fileIndex, trackIndex, off }));
    },
    /** The viewer turns on, in the browser's own controls, the track with this label and every other one off; null for off. */
    async turnOn(label) {
      for (const track of video.textTracks) track.mode = track.label === label ? "showing" : "disabled";
      await laterTask();
    },
    close: () => playback.clear(),
    /** The next file, with the same embedded tracks, opens and they load. */
    async openNext() {
      playback.loadForVideo(1).catch(() => {});
      await settle();
      await this.loadTracks();
      await laterTask();
    }
  };
}

/** The same file opened with its embedded default track. */
async function openShown(t, files, providerFetch) {
  const page = await openFile(t, files, providerFetch);
  await page.loadTracks();
  await laterTask();
  assert.deepEqual(page.shown(), OPENING_ONLY, "the file opens with its default track");
  return page;
}

// --- offers of a provider ---

test("offers that come at once are in the menu, and only the embedded track is showing", async (t) => {
  const page = await openShown(t);
  await page.offers(1, 2, 3);
  await laterTask();

  assert.deepEqual(page.shown(), OPENING_ONLY);
  assert.deepEqual(page.offered(), [1, 2, 3].map(offerKey));
});

test("offers that come one after another are in the menu, and only the embedded track is showing", async (t) => {
  const page = await openShown(t);
  for (const ids of [[1], [1, 2], [1, 2, 3]]) {
    await page.offers(...ids);
    await laterTask();
  }

  assert.deepEqual(page.shown(), OPENING_ONLY);
  assert.deepEqual(page.offered(), [1, 2, 3].map(offerKey));
});

// --- subtitle files of the torrent ---

for (const [name, turns] of [
  ["each after the browser's own selection for the one before", [[5], [6], [7]]],
  ["two of them before the browser's own selection", [[5, 6], [7]]]
]) {
  test(`only the embedded track is showing when subtitle files load one after another, ${name}`, async (t) => {
    const page = await openShown(t, FILES);
    for (const files of turns) {
      for (const file of files) await page.answerFile(file);
      await laterTask();
    }

    assert.deepEqual(page.shown(), OPENING_ONLY);
  });
}

test("a subtitle file that loaded before the embedded track was shown stays off when the next one loads", async (t) => {
  const page = await openFile(t, FILES);
  await page.answerFile(5);
  await laterTask();
  await page.loadTracks();
  await page.answerFile(6);
  await laterTask();

  assert.deepEqual(page.shown(), OPENING_ONLY);
});

test("an offer that came before the embedded track was shown stays off when a subtitle file loads", async (t) => {
  const page = await openFile(t, FILES);
  await page.offers(1);
  await laterTask();
  await page.loadTracks();
  await page.answerFile(5);
  await laterTask();

  assert.deepEqual(page.shown(), OPENING_ONLY);
});

// --- an offer the viewer chooses ---

test("until the text of a chosen offer has loaded only the embedded track is showing", async (t) => {
  const page = await openShown(t);
  await page.offers(1, 2, 3);
  await laterTask();
  page.select(offerKey(2));
  await page.download();
  await laterTask();

  assert.deepEqual(page.shown(), OPENING_ONLY);
});

test("a chosen offer whose text has loaded is the only track showing, with that text", async (t) => {
  const page = await openShown(t);
  await page.offers(1, 2, 3);
  await laterTask();
  page.select(offerKey(2));
  await page.download();
  await page.loadTracks();
  await laterTask();

  assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
  const { src } = page.video.elements.find(element => element.track.mode === "showing");
  assert.equal(await resolveObjectURL(src).text(), textOf(2));
});

test("a chosen offer stays the only track showing when further offers come", async (t) => {
  const page = await openShown(t);
  await page.offers(1);
  page.select(offerKey(1));
  await page.download();
  await page.loadTracks();
  await laterTask();
  assert.deepEqual(page.shown(), offerOnly(1, "French"));
  await page.offers(1, 2, 3);
  await laterTask();

  assert.deepEqual(page.shown(), offerOnly(1, "French"));
  assert.deepEqual(page.offered(), [1, 2, 3].map(offerKey));
});

test("a chosen offer is still showing once the time its text had to load in has passed", async (t) => {
  const page = await openShown(t);
  await page.offers(1);
  page.select(offerKey(1));
  await page.download();
  await page.loadTracks();
  mock.timers.tick(TEXT_LOAD_MS);
  await settle();

  assert.deepEqual(page.shown(), offerOnly(1, "French"));
});

test("another track chosen as soon as the text of an offer has loaded is the only one showing", async (t) => {
  const page = await openShown(t);
  await page.offers(2);
  page.select(offerKey(2));
  await page.download();
  page.video.loadTracks();
  page.select("embedded:1");
  await settle();
  await laterTask();

  assert.deepEqual(page.shown(), GERMAN_ONLY);
  assert.deepEqual(page.named(), ["English", "German"]);
});

test("an offer turned on in the browser's own controls while its text loads is the one checked in the menu", async (t) => {
  const page = await openShown(t);
  await page.offers(2);
  page.select(offerKey(2));
  await page.download();
  await laterTask();
  await page.turnOn("Spanish (loading)");

  assert.deepEqual(page.shown(), offerOnly(2, "Spanish (loading)"));
});

test("an offer turned on in the browser's own controls while its text loads is the only track showing once it has loaded", async (t) => {
  const page = await openShown(t);
  await page.offers(2);
  page.select(offerKey(2));
  await page.download();
  await laterTask();
  await page.turnOn("Spanish (loading)");
  await page.loadTracks();
  await laterTask();

  assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
  assert.deepEqual(page.modes(), ["disabled", "disabled", "showing"]);
});

test("two offers of one language whose texts have loaded are told apart by the number of their cues", async (t) => {
  const page = await openShown(t);
  await page.offers(2, 4);
  for (const [id, body] of [[2, vtt("one")], [4, vtt("one", "two")]]) {
    page.select(offerKey(id));
    await page.download({ body });
    await page.loadTracks();
  }

  assert.deepEqual(page.rows(), ["English", "German", "Spanish", "1 cues", "2 cues"]);
});

test("an offer left for another track has no track in the video after the next search", async (t) => {
  const page = await openShown(t);
  await page.offers(1);
  page.select(offerKey(1));
  await page.download();
  await page.loadTracks();
  page.select("embedded:0");
  await page.offers(1, 2);

  assert.deepEqual(page.offered(), [1, 2].map(offerKey));
  assert.deepEqual([...page.video.textTracks].map(track => track.label), ["English", "German"]);
});

// --- a chosen offer whose text does not load ---

test("an offer whose text loads just before the time it has for that ends is the only track showing", async (t) => {
  const page = await openShown(t);
  await page.offers(1);
  page.select(offerKey(1));
  await page.download();
  mock.timers.tick(TEXT_LOAD_MS - 1);
  await settle();
  await page.loadTracks();

  assert.deepEqual(page.shown(), offerOnly(1, "French"));
});

test("a download that ends after another track was chosen puts no track in the video", async (t) => {
  const page = await openShown(t, [], { honoursAbort: false });
  await page.offers(2);
  page.select(offerKey(2));
  page.select("embedded:1");
  await page.download();
  await laterTask();

  assert.deepEqual(page.shown(), GERMAN_ONLY);
  assert.deepEqual(page.named(), ["English", "German"]);
});

test("an offer left for another track during its download leaves the menu when the next search does not have it", async (t) => {
  const page = await openShown(t);
  await page.offers(1, 2);
  page.select(offerKey(2));
  await settle();
  page.select("embedded:1");
  await settle();
  await page.offers(1);

  assert.deepEqual(page.offered(), [offerKey(1)]);
});

test("an offer whose text the browser cannot load leaves the menu when the next search does not have it", async (t) => {
  const page = await openShown(t);
  await page.offers(1, 2, 3);
  page.select(offerKey(2));
  await page.download();
  page.video.failTracks();
  await settle();
  await page.offers(1, 3);

  assert.deepEqual(page.offered(), [1, 3].map(offerKey));
});

const GERMAN_ONLY = { showing: ["German"], checked: ["embedded:1"] };

for (const [name, end, expected] of [
  ["whose download is refused", page => page.download({ status: 502, body: "" }), OPENING_ONLY],
  ["whose text the browser cannot load", async (page) => {
    await page.download();
    page.video.failTracks();
  }, OPENING_ONLY],
  ["whose text the browser does not load in time", async (page) => {
    await page.download();
    mock.timers.tick(TEXT_LOAD_MS);
  }, OPENING_ONLY],
  ["replaced by another track during its download", page => page.select("embedded:1"), GERMAN_ONLY],
  ["replaced by another track while the browser loads its text", async (page) => {
    await page.download();
    page.select("embedded:1");
  }, GERMAN_ONLY]
]) {
  /** The file with three offers, the second chosen and ended without its text. */
  const openEnded = async (t) => {
    const page = await openShown(t);
    await page.offers(1, 2, 3);
    await laterTask();
    page.select(offerKey(2));
    await settle();
    await end(page);
    await settle();
    await laterTask();
    return page;
  };

  test(`an offer ${name} stays in the menu, and the embedded track in use is the only one showing`, async (t) => {
    const page = await openEnded(t);

    assert.deepEqual(page.shown(), expected);
    assert.deepEqual(page.offered(), [1, 2, 3].map(offerKey));
  });

  test(`an offer ${name} leaves only the embedded tracks in the video`, async (t) => {
    const page = await openEnded(t);

    assert.deepEqual([...page.video.textTracks].map(track => track.label), ["English", "German"]);
  });

  test(`an offer ${name} loads its text when it is chosen again`, async (t) => {
    const page = await openEnded(t);
    page.select(offerKey(2));
    await page.download();
    await page.loadTracks();
    await laterTask();

    assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
    const { src } = page.video.elements.find(element => element.track.mode === "showing");
    assert.equal(await resolveObjectURL(src).text(), textOf(2));
  });
}

// --- an offer turned on in the browser's own controls while its text loads ---

/** No track is on; the player checks "Off" when no entry is checked (`subtitleMenuState`). */
const OFF = { showing: [], checked: [] };

for (const [name, end, expected] of [
  ["fails", page => page.video.failTracks(), OFF],
  ["takes too long", () => mock.timers.tick(TEXT_LOAD_MS), OFF],
  ["is stopped by the choice of another track in the menu", page => page.select("embedded:1"), GERMAN_ONLY]
]) {
  /** Offers 2 and 4; offer 2 is turned on, and `English` off, in the browser's own controls before its load ends. */
  const openEnded = async (t) => {
    const page = await openShown(t);
    await page.offers(2, 4);
    page.select(offerKey(2));
    await page.download();
    await laterTask();
    await page.turnOn("Spanish (loading)");
    assert.deepEqual(page.shown(), offerOnly(2, "Spanish (loading)"), "the offer is on while its text loads");
    end(page);
    await settle();
    await laterTask();
    return page;
  };
  const isOn = expected === OFF ? "no track is on" : "that track is the only one on";

  test(`when the load of an offer turned on in the browser's own controls ${name}, ${isOn} and the offer stays in the menu`, async (t) => {
    const page = await openEnded(t);

    assert.deepEqual(page.shown(), expected);
    assert.deepEqual(page.offersInMenu(), [2, 4].map(offerKey));
  });

  test(`when the load of an offer turned on in the browser's own controls ${name}, it leaves the menu with a search without it, and ${isOn}`, async (t) => {
    const page = await openEnded(t);
    await page.offers(4);
    await laterTask();

    assert.deepEqual(page.offersInMenu(), [offerKey(4)]);
    assert.deepEqual(page.shown(), expected);
  });

  test(`when the load of an offer turned on in the browser's own controls ${name}, the next file opens with ${expected === OFF
    ? "no track on" : "that track"}`, async (t) => {
    const page = await openEnded(t);
    await page.openNext();

    assert.deepEqual(page.shown(), expected);
    assert.deepEqual(page.named(), ["English", "German"]);
  });
}

const OPENING_TOLD = { fileIndex: 0, trackIndex: 0, off: false };
/** What an offer is told as. */
const OFF_TOLD = { fileIndex: 0, trackIndex: null, off: true };
const GERMAN_TOLD = { fileIndex: 0, trackIndex: 1, off: false };

/** Offer 2 turned on in the browser's own controls while its text loads, and that told to the proxy. */
async function openOwnTrackOn(t) {
  const page = await openShown(t);
  await page.offers(2, 4);
  page.select(offerKey(2));
  await page.download();
  await laterTask();
  await page.told();
  await page.turnOn("Spanish (loading)");
  return page;
}

for (const [name, leave] of [["another file opens", () => {}], ["the file is closed and another opens", page => page.close()]]) {
  test(`when ${name} during the load of an offer turned on in the browser's own controls, that records no choice`, async (t) => {
    const page = await openOwnTrackOn(t);
    assert.deepEqual(await page.told(), [OPENING_TOLD, OFF_TOLD]);
    leave(page);
    await laterTask();
    await page.openNext();

    assert.deepEqual(page.shown(), OPENING_ONLY, "the next file opens with its default track");
    assert.deepEqual(page.named(), ["English", "German"]);
    assert.deepEqual(await page.told(), [OPENING_TOLD, OFF_TOLD, { ...OPENING_TOLD, fileIndex: 1 }]);
    assert.deepEqual(page.log.filter(line => line.includes("turned off")), []);
  });
}

test("the download of an offer is stopped when another file opens", async (t) => {
  const page = await openShown(t);
  await page.offers(2);
  page.select(offerKey(2));
  await settle();
  assert.equal(page.downloadStopped(), false);
  await page.openNext();

  assert.equal(page.downloadStopped(), true);
});

for (const [where, choose] of [
  ["in the browser's own controls", page => page.turnOn("German")],
  ["in the menu", page => page.select("embedded:1")]
]) {
  test(`another track chosen ${where} after a loading offer was turned on is the only choice recorded then`, async (t) => {
    const page = await openOwnTrackOn(t);
    await page.told();
    await choose(page);
    await laterTask();
    await page.loadTracks();

    assert.deepEqual(page.shown(), GERMAN_ONLY);
    assert.deepEqual(page.named(), ["English", "German"]);
    assert.deepEqual(await page.told(), [OPENING_TOLD, OFF_TOLD, GERMAN_TOLD]);
    assert.deepEqual(page.log.filter(line => line.includes("turned off")), []);
    await page.openNext();
    assert.deepEqual(page.shown(), GERMAN_ONLY);
  });
}

test("off is told after the load of an offer turned on in the browser's own controls fails, when the proxy refused the report before", async (t) => {
  const page = await openOwnTrackOn(t);
  await page.refuseReport();
  page.video.failTracks();
  await settle();
  await laterTask();

  assert.deepEqual(await page.told(), [OPENING_TOLD, OFF_TOLD, OFF_TOLD]);
});

test("a failed load of an offer that was not turned on leaves the choice of the file as it was", async (t) => {
  const page = await openShown(t);
  await page.offers(2);
  page.select(offerKey(2));
  await page.download();
  page.video.failTracks();
  await settle();
  await laterTask();

  assert.deepEqual(await page.told(), [OPENING_TOLD]);
  await page.openNext();
  assert.deepEqual(page.shown(), OPENING_ONLY);
});

/** Offer 2 turned on in the browser's own controls while its text loads, then chosen in the menu, and its text downloaded again. */
async function openChosenOverItself(t) {
  const page = await openOwnTrackOn(t);
  page.select(offerKey(2));
  await laterTask();
  await page.download();
  await laterTask();
  return page;
}

test("an offer turned on in the browser's own controls and then chosen in the menu loads its text again, with no track on", async (t) => {
  const page = await openChosenOverItself(t);

  assert.deepEqual(page.shown(), OFF);
  assert.deepEqual(page.named(), ["English", "German", "Spanish (loading)"]);
});

test("an offer turned on in the browser's own controls and then chosen in the menu is the only track showing once its text has loaded", async (t) => {
  const page = await openChosenOverItself(t);
  await page.loadTracks();
  await laterTask();

  assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
  assert.deepEqual(page.modes(), ["disabled", "disabled", "showing"]);
  const { src } = page.video.elements.find(element => element.track.mode === "showing");
  assert.equal(await resolveObjectURL(src).text(), textOf(2));
});

for (const [name, end] of [["fails", page => page.video.failTracks()], ["takes too long", () => mock.timers.tick(TEXT_LOAD_MS)]]) {
  test(`no track is on when the second load of an offer turned on in the browser's own controls and then chosen in the menu ${name}`, async (t) => {
    const page = await openChosenOverItself(t);
    end(page);
    await settle();
    await laterTask();

    assert.deepEqual(page.shown(), OFF);
    assert.deepEqual(page.named(), ["English", "German"]);
    assert.deepEqual(page.offersInMenu(), [2, 4].map(offerKey));
  });
}

// --- another choice in the browser's own controls while an offer loads ---

for (const [choice, label, expected, told] of [
  ["another track turned on", "German", GERMAN_ONLY, GERMAN_TOLD],
  ["subtitles turned off", null, OFF, OFF_TOLD]
]) {
  for (const [moment, begin, arrive] of [
    ["during the download of an offer", () => {}, async (page) => {
      await page.download();
      await page.loadTracks();
    }],
    ["while the browser loads the text of an offer", page => page.download(), page => page.loadTracks()]
  ]) {
    /** Offers 2 and 4; the choice is made in the browser's own controls while offer 2 loads. */
    const openChosen = async (t) => {
      const page = await openShown(t);
      await page.offers(2, 4);
      page.select(offerKey(2));
      await settle();
      await begin(page);
      await laterTask();
      await page.turnOn(label);
      return page;
    };
    const openArrived = async (t) => {
      const page = await openChosen(t);
      await arrive(page);
      await laterTask();
      return page;
    };

    test(`${choice} in the browser's own controls ${moment} stands when the text arrives, and the offer has no track in the video`, async (t) => {
      const page = await openArrived(t);

      assert.deepEqual(page.shown(), expected);
      assert.deepEqual(page.named(), ["English", "German"]);
      assert.deepEqual(page.offersInMenu(), [2, 4].map(offerKey));
    });

    test(`${choice} in the browser's own controls ${moment} is the last choice the proxy is told`, async (t) => {
      const page = await openArrived(t);

      assert.deepEqual(await page.told(), [OPENING_TOLD, told]);
    });

    test(`${choice} in the browser's own controls ${moment} is what the next file opens with`, async (t) => {
      const page = await openArrived(t);
      await page.openNext();

      assert.deepEqual(page.shown(), expected);
    });

    test(`after ${choice} in the browser's own controls ${moment}, the offer leaves the menu with a search without it`, async (t) => {
      const page = await openChosen(t);
      await page.offers(4);

      assert.deepEqual(page.offersInMenu(), [offerKey(4)]);
      assert.deepEqual(page.named(), ["English", "German"]);
    });

    test(`after ${choice} in the browser's own controls ${moment}, the offer chosen again is the only track showing, with its text`, async (t) => {
      const page = await openArrived(t);
      page.select(offerKey(2));
      await page.download();
      await page.loadTracks();
      await laterTask();

      assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
      const { src } = page.video.elements.find(element => element.track.mode === "showing");
      assert.equal(await resolveObjectURL(src).text(), textOf(2));
    });
  }
}

// --- an offer chosen again after its text did not load ---

/** The menu with offers 2 and 4: the two embedded tracks, the language of the offers, and the offers, which nothing tells apart. */
const ROWS = ["English", "German", "Spanish", "Spanish", "Spanish"];

/** What each attempt to load offer 2 ends with, the choice of the offer again included, and the track in use then. */
for (const [name, chooseAgain, inUse, inUseModes] of [
  ["failed", async (page) => {
    page.video.failTracks();
    await settle();
    page.select(offerKey(2));
  }, OPENING_ONLY, ["showing", "disabled"]],
  ["took too long", async (page) => {
    mock.timers.tick(TEXT_LOAD_MS);
    await settle();
    page.select(offerKey(2));
  }, OPENING_ONLY, ["showing", "disabled"]],
  ["was stopped by the choice of another track", async (page) => {
    page.select("embedded:1");
    await laterTask();
    page.select(offerKey(2));
  }, GERMAN_ONLY, ["disabled", "showing"]],
  ["was stopped by the choice of the same offer", page => page.select(offerKey(2)), OPENING_ONLY, ["showing", "disabled"]]
]) {
  /** Offers 2 and 4 of one language; the browser loads the text of offer 2 for the second time. */
  const openSecondLoad = async (t) => {
    const page = await openShown(t);
    await page.offers(2, 4);
    page.select(offerKey(2));
    await page.download();
    await laterTask();
    await chooseAgain(page);
    await page.download();
    await laterTask();
    return page;
  };

  test(`while an offer whose load ${name} loads again, only the embedded track in use is showing`, async (t) => {
    const page = await openSecondLoad(t);

    assert.deepEqual(page.shown(), inUse);
    assert.deepEqual(page.modes(), [...inUseModes, "hidden"]);
  });

  test(`while an offer whose load ${name} loads again, its track is a subtitle track of its language, named as loading`, async (t) => {
    const page = await openSecondLoad(t);

    assert.deepEqual(page.named(), ["English", "German", "Spanish (loading)"]);
    const { kind, srclang } = page.video.elements[2];
    assert.deepEqual({ kind, srclang }, { kind: "subtitles", srclang: "es" });
  });

  test(`an offer whose load ${name} is the only track showing once it has loaded again, with its text`, async (t) => {
    const page = await openSecondLoad(t);
    await page.loadTracks();
    await laterTask();

    assert.deepEqual(page.shown(), offerOnly(2, "Spanish"));
    assert.deepEqual(page.modes(), ["disabled", "disabled", "showing"]);
    const { src } = page.video.elements.find(element => element.track.mode === "showing");
    assert.equal(await resolveObjectURL(src).text(), textOf(2));
  });

  test(`after an offer whose load ${name} fails to load again, only the embedded track in use is showing`, async (t) => {
    const page = await openSecondLoad(t);
    page.video.failTracks();
    await settle();
    await laterTask();

    assert.deepEqual(page.shown(), inUse);
    assert.deepEqual(page.modes(), inUseModes, "the offer has no track in the video");
  });

  test(`an offer whose load ${name}, and failed again, leaves the menu when the next search does not have it`, async (t) => {
    const page = await openSecondLoad(t);
    page.video.failTracks();
    await settle();
    await page.offers(4);

    assert.deepEqual(page.offersInMenu(), [offerKey(4)]);
  });

  test(`an offer whose load ${name} stays in the menu when a search without it ends while it loads again`, async (t) => {
    const page = await openSecondLoad(t);
    await page.offers(4);

    assert.deepEqual(page.offered(), [2, 4].map(offerKey));
  });

  for (const [end, finish] of [["loads", page => page.loadTracks()], ["fails to load", page => page.video.failTracks()]]) {
    test(`an offer whose load ${name} has one entry, with its text and in its place in the menu, while and after it ${end} again`, async (t) => {
      const page = await openSecondLoad(t);
      const inPlace = [2, 4].map(offerKey);
      assert.deepEqual(page.offersInMenu(), inPlace);
      assert.deepEqual(page.rows(), ROWS);
      await finish(page);
      await settle();
      await laterTask();

      assert.deepEqual(page.offersInMenu(), inPlace);
      assert.deepEqual(page.rows(), ROWS);
    });
  }
}
