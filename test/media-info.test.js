/**
 * @file What the page asks the metadata service, how the answers become names
 * and pictures, and that an answer for a replaced choice changes nothing.
 *
 * The component runs against an `EventTarget` standing in for `document` and a
 * `fetch` whose answers the test releases by hand, so the order of events is
 * the test's to choose.
 */

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import {
  artFor,
  episodeEvidenceOf,
  episodeLabel,
  pictureIdentification,
  playlistNaming,
  pageTitle,
  releaseIdentification,
  seasonFiles,
  seasonsAgree,
  shapeOf,
  isSelfTitledPlaceholder,
  workIdentityFor
} from "../public/domain/media-info.js";
import { playlistRows } from "../public/domain/playlist-groups.js";
import * as mediaInfo from "../public/domain/media-info.js";
import { LOADING_EVENTS, MEDIA_INFO_EVENTS } from "../public/shared/events.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";
import { onFact, senderTo, setFacts } from "./fixtures/page-facts.js";
import { pageFacts } from "../public/shared/page-facts.js";

const marker = (season, episodes, extra = {}) => ({
  season,
  episodes,
  part: null,
  special: false,
  showHint: "",
  titleHint: "",
  ...extra
});

test("a series is identified from every name known, with the show names the files state", () => {
  const request = releaseIdentification({
    selectionNames: ["Avatar. The Last Airbender 1 - LostFilm.TV [1080p].torrent"],
    contents: {
      name: "Avatar. The Last Airbender 1 - LostFilm.TV [1080p]",
      shape: "series",
      items: [
        { fileIndex: 0, episode: marker(1, [1], { showHint: "Avatar.The.Last.Airbender" }) },
        { fileIndex: 1, episode: marker(1, [2], { showHint: "Avatar.The.Last.Airbender" }) }
      ]
    },
    filesByIndex: new Map()
  });
  assert.equal(request.kindHint, "tv");
  assert.deepEqual(request.names, [
    "Avatar. The Last Airbender 1 - LostFilm.TV [1080p].torrent",
    "Avatar. The Last Airbender 1 - LostFilm.TV [1080p]",
    "Avatar.The.Last.Airbender"
  ]);
});

test("self-titled zero-number container tags do not create a special episode", () => {
  const container = { title: "Moana", seriesTitle: "Moana", season: 0, episode: 0, episodeTitle: "MOÁNA" };
  assert.equal(isSelfTitledPlaceholder(container), true);
  const naming = playlistNaming({
    markers: { 0: marker(0, [0]) },
    episodes: {},
    containers: { 0: container },
    files: [{ index: 0, name: "Moana.mp4" }]
  });
  assert.equal(naming.groupKey({ index: 0 }), null);
  assert.equal(naming.fileLabel({ index: 0 }, { grouped: false }), null);
  assert.equal(pageTitle({ ...{
    work: { title: "Moana" }, markers: { 0: marker(0, [0]) }, episodes: {}, containers: { 0: container }
  } }, 0), "Torrent TV | Moana");
});

test("artwork identity follows the work, not later details of that work", () => {
  const initial = { work: { kind: "tv", tmdbId: 40165, title: "Frankenstein", images: [] } };
  const enriched = { work: { kind: "tv", tmdbId: 40165, title: "Frankenstein", year: 2004, images: [{ file: "poster.jpg" }] } };
  const corrected = { work: { kind: "movie", tmdbId: 1062722, title: "Frankenstein", year: 2025, images: [] } };
  assert.equal(workIdentityFor(initial, 0), workIdentityFor(enriched, 0));
  assert.notEqual(workIdentityFor(enriched, 0), workIdentityFor(corrected, 0));
});

test("the episode titles sent as evidence are the best-titled season's, without parts or specials", () => {
  const evidence = episodeEvidenceOf([
    { episode: marker(1, [1], { titleHint: "A" }) },
    { episode: marker(2, [1], { titleHint: "B" }) },
    { episode: marker(2, [2], { titleHint: "C" }) },
    { episode: marker(2, [3], { titleHint: "D", part: 1 }) },
    { episode: marker(0, [1], { titleHint: "E", special: true }) }
  ]);
  assert.deepEqual(evidence, { season: 2, titles: ["B", "C"] });
  assert.equal(episodeEvidenceOf([{ episode: marker(1, [1]) }]), null);
});

test("pictures not known to be one work get no identification of the whole release", () => {
  assert.equal(
    releaseIdentification({
      selectionNames: ["Despicable_Me_Trilogy.torrent"],
      contents: { shape: "undetermined", items: [{ fileIndex: 0 }, { fileIndex: 1 }] },
      filesByIndex: new Map()
    }),
    null
  );
});

test("a proxy that states no shape is believed only for a single picture", () => {
  assert.equal(shapeOf({ items: [{ fileIndex: 0 }] }), "single");
  assert.equal(shapeOf({ items: [{ fileIndex: 0 }, { fileIndex: 1 }] }), "undetermined");
});

test("one picture of an undetermined release is asked about by its own name and folder", () => {
  assert.deepEqual(pictureIdentification({ relativePath: "Trilogy/Despicable.Me.2.2013.mkv" }, {}), {
    names: ["Despicable.Me.2.2013", "Trilogy"],
    kindHint: null
  });
  assert.deepEqual(pictureIdentification({ relativePath: "Season_01/s01e01_Pilot.avi" }, { episode: marker(1, [1]) }).names, [
    "s01e01_Pilot"
  ]);
  assert.deepEqual(pictureIdentification({ relativePath: "Zero.Dark.Thirty/VIDEO_TS/VTS_01_1.VOB" }, {}).names, [
    "VTS_01_1", "VIDEO_TS", "Zero.Dark.Thirty"
  ]);
});

test("a single-picture release carries its descriptor-root folder with that file", () => {
  const request = releaseIdentification({
    selectionNames: [],
    contents: { shape: "single", items: [{ fileIndex: 0 }] },
    filesByIndex: new Map([[0, { relativePath: "Zero.Dark.Thirty/VIDEO_TS/VTS_01_1.VOB" }]])
  });
  assert.deepEqual(request.names, ["VTS_01_1", "VIDEO_TS", "Zero.Dark.Thirty"]);
});

test("a series lacking a season the files name is not this release", () => {
  const items = [{ episode: marker(1, [1]) }, { episode: marker(0, [1], { special: true }) }];
  assert.equal(seasonsAgree(items, { seasons: [{ number: 0 }, { number: 1 }] }), true);
  assert.equal(seasonsAgree(items, { seasons: [{ number: 1 }] }), false);
  assert.equal(seasonsAgree([{ episode: marker(null, [3]) }], { seasons: [{ number: 0 }] }), false);
  assert.equal(seasonsAgree([{ episode: null }], { seasons: [] }), true);
});

test("a season request carries every file of that season and nothing of another", () => {
  const work = { seasons: [{ number: 1 }, { number: 2 }] };
  const items = [
    { fileIndex: 3, episode: marker(1, [1], { titleHint: "Pilot" }) },
    { fileIndex: 4, episode: marker(2, [1]) },
    { fileIndex: 5, episode: marker(1, [2]) },
    { fileIndex: 6, episode: null }
  ];
  assert.deepEqual(seasonFiles(items, work, 1).map((file) => file.key), ["3", "5"]);
});

test("a marker without a season belongs to the work's only season", () => {
  const work = { seasons: [{ number: 0 }, { number: 1 }] };
  assert.deepEqual(seasonFiles([{ fileIndex: 0, episode: marker(null, [1]) }], work, 1).map((file) => file.key), ["0"]);
});

test("a matched episode is named by its number in the show and its title", () => {
  assert.equal(episodeLabel({ episodes: [{ number: 2, name: "Murder in the Mews" }], part: null }), "2. Murder in the Mews");
  assert.equal(episodeLabel({ episodes: [{ number: 1, name: "Peril at End House" }], part: 2 }), "1. Peril at End House (part 2)");
  assert.equal(episodeLabel({ episodes: [{ number: 1, name: "A" }, { number: 2, name: "B" }], part: null }), "1–2. A / B");
  assert.equal(episodeLabel({ episodes: [{ number: 3, name: "C" }], part: null }, { withSeason: 4 }), "S4 E3. C");
});

test("the playlist names matched files and their season folder, and keeps the rest", () => {
  const files = [
    { index: 0, relativePath: "Season_01/s01e01.avi", displayName: "Season_01/s01e01" },
    { index: 1, relativePath: "Season_01/s01e02.avi", displayName: "Season_01/s01e02" },
    { index: 2, relativePath: "Season_02/s02e01.avi", displayName: "Season_02/s02e01" },
    { index: 3, relativePath: "Season_02/s02e02.avi", displayName: "Season_02/s02e02" }
  ];
  const state = {
    selection: 1,
    work: { title: "Show" },
    seasons: { 1: "Season 1" },
    episodes: {
      0: { season: 1, episodes: [{ number: 1, name: "Pilot", still: null }], part: null },
      1: { season: 1, episodes: [{ number: 2, name: "Second", still: null }], part: null },
      2: { season: 2, episodes: [{ number: 1, name: "Third", still: null }], part: null }
    },
    pictures: {}
  };
  const rows = playlistRows(files, playlistNaming(state));
  assert.equal(rows[0].label, "Season 1");
  assert.deepEqual(rows[0].files.map((file) => file.label), ["1. Pilot", "2. Second"]);
  assert.equal(rows[1].label, "Season_02", "not every file of the folder is matched, so the folder keeps its name");
  assert.deepEqual(rows[1].files.map((file) => file.label), ["1. Third", "s02e02"]);
});

test("without metadata the playlist is what it was", () => {
  const files = [{ index: 0, relativePath: "a.mkv", displayName: "a" }];
  assert.deepEqual(playlistRows(files, playlistNaming(null)), playlistRows(files));
});

test("the loading picture is the episode's frame, then the work's wide image, then its poster", () => {
  const state = {
    selection: 1,
    work: { backdrop: "backdrop12.jpg", poster: "poster1234.jpg" },
    seasons: {},
    episodes: { 0: { season: 1, episodes: [{ number: 1, name: "", still: "stillframe.jpg" }], part: null } },
    pictures: {}
  };
  assert.equal(artFor(state, 0), "/api/metadata/image/w780/stillframe.jpg");
  assert.equal(artFor(state, 1), "/api/metadata/image/w780/backdrop12.jpg");
  assert.equal(artFor({ ...state, work: { poster: "poster1234.jpg" } }, 1), "/api/metadata/image/w342/poster1234.jpg");
  assert.equal(artFor(null, 0), null);
});

test("an answer for a replaced choice of release changes nothing on screen", async () => {
  const target = new EventTarget();
  Object.assign(target, { readyState: "complete" });
  globalThis.document = target;
  /** @type {Array<{ body: any, resolve: (value: any) => void }>} */
  const pending = [];
  globalThis.fetch = (_url, init) =>
    new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      pending.push({ body: JSON.parse(init.body), resolve });
    });
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  await import("../public/components/media-info/media-info.js");

  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  const send = senderTo(target);
  const film = (name) => ({ name, shape: "single", items: [{ fileIndex: 0, episode: null }] });

  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["First.2001.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: film("First.2001.mkv"), files: [{ index: 0, relativePath: "First.2001.mkv" }] });
  const firstAnswer = pending.find((request) => request.body.names.includes("First.2001.mkv") && request.body.names.length > 1);
  assert.ok(firstAnswer, "the release was identified once its contents arrived");

  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 2, names: ["Second.2002.mkv"] });
  firstAnswer.resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 1, title: "First" } }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(published.every((state) => state === null || state.work?.title !== "First"));
  assert.equal(published.at(-1), null);
});

test("the component keeps nothing of the file list the proxy's answer carries", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  globalThis.fetch = () => new Promise(() => {});
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  const component = new MediaInfoController();
  const send = senderTo(target);
  const announce = () => {
    const files = [{ fileIndex: 0, name: "Film.2001.mkv", length: 1e9 }];
    send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Film.2001.mkv"] });
    send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Film.2001.mkv", shape: "single", files, items: [{ fileIndex: 0 }] },
      files: [{ index: 0, relativePath: "Film.2001.mkv" }] });
    return [new WeakRef(files), new WeakRef(files[0])];
  };
  const list = announce();
  await new Promise((resolve) => setImmediate(resolve));
  setFlagsFromString("--expose-gc");
  runInNewContext("gc")();
  assert.deepEqual(list.map((kept) => kept.deref()), [undefined, undefined]);
  assert.ok(component, "the component is still there");
  assert.equal(pageFacts(target).get("mediaInfo").releaseName, "Film.2001.mkv");
});

test("late container and duration evidence rerun a completed card while preserving source facts and database searches", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  const movie = { kind: "movie", tmdbId: 377, title: "A Nightmare on Elm Street", year: 1984 };
  const movieSearch = { provider: "tmdb", kind: "movie", query: "a nightmare on elm street", status: "complete", totalResults: 1, truncated: false,
    results: [{ id: 377, name: movie.title, originalName: movie.title, year: 1984 }] };
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["A.Nightmare.on.Elm.Street.720p.rus.LostFilm.TV.mp4"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, {
    selection: 1,
    contents: { name: "A.Nightmare.on.Elm.Street.720p.rus.LostFilm.TV.mp4", infoHash: "0123456789abcdef0123456789abcdef01234567", shape: "single", items: [{ fileIndex: 0 }] },
    files: [{ index: 0, relativePath: "A.Nightmare.on.Elm.Street.720p.rus.LostFilm.TV.mp4" }]
  });
  pending[0].resolve(Response.json({ status: "identified", work: movie, searches: [movieSearch] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work, null, "the preparation is retained but does not identify the pictures before their shape is known");
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "tv", tmdbId: 25879, title: "A Nightmare on Elm Street: Real Nightmares", identification: "prefix" } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work.tmdbId, 25879);

  const container = { title: "Кошмар на улице Вязов", seriesTitle: "Кошмар на улице Вязов", itemYear: 1984, season: 0, episode: 0 };
  send(MEDIA_INFO_EVENTS.CONTAINER, { selection: 1, fileIndex: 0, container });
  assert.equal(pending.length, 3, "new container evidence re-identifies an already shown work");
  assert.deepEqual(pending[2].body.container, container);
  assert.equal(pending[2].body.source.fileIndex, 0);
  pending[2].resolve(Response.json({ status: "identified", work: movie, searches: [movieSearch], ranked: [{ tmdbId: 377, year: 1984, score: 40 }] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work.tmdbId, 377);

  send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 5479, audioLanguages: ["rus"] });
  assert.equal(pending.length, 4, "measured duration re-identifies an already shown work");
  assert.equal(pending[3].body.durationSeconds, 5479);
  assert.deepEqual(pending[3].body.container, container);
  pending[3].resolve(Response.json({ status: "identified", work: movie, searches: [movieSearch] }));
  await new Promise(resolve => setImmediate(resolve));

  const identification = published.at(-1).identification;
  assert.equal(identification.sources.containers[0].itemYear, 1984);
  assert.equal(identification.sources.durations[0], 5479);
  assert.equal(identification.normalized.tmdbId, 377);
  assert.equal(identification.databaseSearches[0].results[0].id, 377);
  assert.ok(identification.attempts.some(attempt => attempt.phase === "preparation"));
  assert.ok(identification.attempts.some(attempt => attempt.ranked.length === 1));
});

test("container facts restored by the server trigger a fresh identification before the card is updated", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  const container = { title: "A Nightmare on Elm Street", itemYear: 1984, season: 0, episode: 0 };

  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["A.Nightmare.on.Elm.Street.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, {
    selection: 1,
    contents: { name: "A.Nightmare.on.Elm.Street.mkv", infoHash: "0123456789abcdef0123456789abcdef01234567", shape: "single", items: [{ fileIndex: 0 }] },
    files: [{ index: 0, relativePath: "A.Nightmare.on.Elm.Street.mkv" }]
  });
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "tv", tmdbId: 25879, title: "Wrong result" }, container }));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(pending.length, 3);
  assert.deepEqual(pending[2].body.container, container);
  assert.equal(published.at(-1).work, null, "the answer without restored container evidence is not shown");
  pending[2].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 377, title: "A Nightmare on Elm Street" } }));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(published.at(-1).work.tmdbId, 377);
  assert.equal(published.at(-1).identification.sources.containers[0].itemYear, 1984);
});

test("a new evidence result that rejects every candidate clears the stale work from the card", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));

  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["A.Nightmare.on.Elm.Street.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, {
    selection: 1,
    contents: { name: "A.Nightmare.on.Elm.Street.mkv", shape: "single", items: [{ fileIndex: 0 }] },
    files: [{ index: 0, relativePath: "A.Nightmare.on.Elm.Street.mkv" }]
  });
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 23437, title: "Wrong result" } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work.tmdbId, 23437);

  send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 5479 });
  pending[2].resolve(Response.json({ status: "not-found", ranked: [{ tmdbId: 23437, contradiction: "duration-mismatch" }] }));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(published.at(-1).work, null);
});


test("subtitle evidence arriving after a work is found reruns identification and is retained", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Princessa.Mononoke.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Princessa.Mononoke.mkv", shape: "single", items: [{ fileIndex: 0, episode: null }] }, files: [{ index: 0, relativePath: "Princessa.Mononoke.mkv" }] });
  const vtt = `WEBVTT\n\nNOTE TORRENT-TV-METADATA\n${JSON.stringify({ titles: ["Princess Mononoke"], years: [1997] })}\n\n`;
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 1, title: "Wrong" } }));
  await new Promise(resolve => setImmediate(resolve));
  send(MEDIA_INFO_EVENTS.SUBTITLE_EVIDENCE, { fileIndex: 0, vtt });
  assert.equal(pending.length, 3);
  assert.deepEqual(pending[2].body.subtitleEvidence, { titles: ["Princess Mononoke"], years: [1997] });
  assert.equal(pending[2].body.durationSeconds, undefined);
  send(MEDIA_INFO_EVENTS.SUBTITLE_EVIDENCE, { fileIndex: 0, vtt });
  assert.equal(pending.length, 3);
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 2, names: ["Another.2000.mkv"] });
  pending[2].resolve(Response.json({ status: "not-found" }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4, "a late answer cannot retry a new selection with old evidence");
});

test("probed duration and audio refine a choice among several works and ignore old selections", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS, APP_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Title.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Title.mkv", shape: "single", items: [{ fileIndex: 0 }] }, files: [{ index: 0, relativePath: "Title.mkv" }] });
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 2, identification: "scored" } }));
  await new Promise(resolve => setImmediate(resolve));
  send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 7200, audioLanguages: ["ja"] });
  assert.equal(pending.length, 3);
  assert.equal(pending[2].body.durationSeconds, 7200);
  assert.deepEqual(pending[2].body.audioLanguages, ["ja"]);
  send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 7200 });
  assert.equal(pending.length, 3);
  send(APP_EVENTS.RESET_TO_PICKER);
  pending[2].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 1 } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1), null);
  send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 7200 });
  assert.equal(pending.length, 3);
});

test("the category a torrent states is sent with every request, and the hash asks again once for a release that was not found", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Scene.Name.2025.mkv"], category: "adult" });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Scene.Name.2025.mkv", shape: "single", items: [{ fileIndex: 0 }] }, files: [{ index: 0, relativePath: "Scene.Name.2025.mkv" }] });
  assert.equal(pending.length, 2);
  assert.ok(pending.every(request => request.body.category === "adult" && request.body.fingerprint === undefined));
  pending[1].resolve(Response.json({ status: "not-found" }));
  await new Promise(resolve => setImmediate(resolve));
  const fingerprint = { hash: "8e245d9679d31e12", size: 12909756 };
  send(MEDIA_INFO_EVENTS.FINGERPRINT, { selection: 1, fileIndex: 0, fingerprint });
  assert.equal(pending.length, 3);
  assert.deepEqual(pending[2].body.fingerprint, fingerprint);
  assert.equal(pending[2].body.category, "adult");
  send(MEDIA_INFO_EVENTS.FINGERPRINT, { selection: 1, fileIndex: 0, fingerprint });
  assert.equal(pending.length, 3, "a hash is asked about once");
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 2, names: ["Other.mkv"] });
  assert.equal(pending[3].body.category, undefined, "the next choice does not inherit the category");
});

test("a release is identified again when its fingerprint arrives after the first answer", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Known.Film.1999.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Known.Film.1999.mkv", shape: "single", items: [{ fileIndex: 0 }] }, files: [{ index: 0, relativePath: "Known.Film.1999.mkv" }] });
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 3, title: "Known Film" } }));
  await new Promise(resolve => setImmediate(resolve));
  const fingerprint = { hash: "8e245d9679d31e12", size: 12909756 };
  send(MEDIA_INFO_EVENTS.FINGERPRINT, { selection: 1, fileIndex: 0, fingerprint });
  assert.equal(pending.length, 3);
  assert.deepEqual(pending[2].body.fingerprint, fingerprint);
  assert.deepEqual(published.at(-1).fingerprints, { 0: fingerprint });
});

function identifiedById({ tmdbId, kind, ...display }) {
  const identification = "external-id";
  return {
    status: "identified",
    work: { sources: { tmdb: { tmdbId, kind, identification } }, normalized: { kind: kind === "tv" ? "series" : kind, ...display } },
    diagnostics: { selection: { status: "identified", providers: ["tmdb"], tmdbId, kind, identification } }
  };
}

test("a confirmed OpenSubtitles hash match starts a separate direct lookup and replaces fuzzy metadata only when it returns", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const published = [];
  onFact("mediaInfo", (state) => published.push(state));
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["A.Nightmare.on.Elm.Street.1984.mkv"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "A.Nightmare.on.Elm.Street.1984.mkv", shape: "single", items: [{ fileIndex: 0 }] }, files: [{ index: 0, relativePath: "A.Nightmare.on.Elm.Street.1984.mkv" }] });
  pending[1].resolve(Response.json({ status: "identified", work: { kind: "movie", tmdbId: 377, title: "A Nightmare on Elm Street" } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work.tmdbId, 377);
  send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { kind: "movie", tmdbId: 23437 } });
  assert.equal(pending.length, 3, "the metadata request is fire-and-forget");
  assert.equal(published.at(-1).work.tmdbId, 377, "the existing answer stays visible while the direct lookup is pending");
  assert.deepEqual(pending[2].body.record, { type: "tmdb", id: "23437", kind: "movie" });
  assert.equal(pending[2].body.hashIdentity, true);
  pending[2].resolve(Response.json(identifiedById({ kind: "movie", tmdbId: 23437, title: "A Nightmare on Elm Street" })));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).work.sources.tmdb.tmdbId, 23437);
});

test("the address names the work of the open file: its database, number, kind, category and episode", async () => {
  const { addressRecord } = await import("../public/domain/media-info.js");
  const work = { sources: { tmdb: { kind: "tv", tmdbId: 67075, anime: true }, anilist: { id: 21662, format: "TV" } }, normalized: { isAnime: true } };
  const state = { work, episodes: { 27: { source: "tmdb", season: 1, episodes: [{ number: 3, name: "Army of Ours: Sortie at Dawn", still: null }] } } };
  assert.deepEqual(addressRecord(state, 27), { type: "tmdb", id: "67075", kind: "tv", category: "anime", season: 1, episode: 3 });
  // A picture of a pack names its own work, not the release's.
  const pack = { work: null, pictures: { 4: { sources: { tmdb: { kind: "movie", tmdbId: 1368 } } } } };
  assert.deepEqual(addressRecord(pack, 4), { type: "tmdb", id: "1368", kind: "movie", category: null, season: null, episode: null });
  assert.equal(addressRecord(pack, 5), null);
  // Only AniList knows it.
  assert.equal(addressRecord({ work: { sources: { anilist: { id: 21662, format: "MOVIE" } } } }, 0).type, "anilist");
  const imdbOnly = { work: { sources: { tmdb: { kind: "movie", imdbId: "tt0111161" } } } };
  assert.deepEqual(addressRecord(imdbOnly, 0), { type: "imdb", id: "tt0111161", kind: "movie", category: null, season: null, episode: null });
  assert.equal(addressRecord(null, 0), null);
});

test("episode numbers of a release are evidence, with no season where the name states none", async () => {
  const { episodeNumbersOf } = await import("../public/domain/media-info.js");
  const items = [
    { episode: { season: null, episodes: [1] } },
    { episode: { season: 1, episodes: [2, 3] } },
    { episode: { season: 0, episodes: [1], special: true } },
    { episode: null }
  ];
  assert.deepEqual(episodeNumbersOf(items), [{ season: null, episode: 1 }, { season: 1, episode: 2 }, { season: 1, episode: 3 }]);
});

test("the work the address names, and when the torrent was made, go with every request", async () => {
  const target = new EventTarget();
  globalThis.document = target;
  const pending = [];
  globalThis.fetch = (_url, init) => new Promise(resolve => pending.push({ body: JSON.parse(init.body), resolve }));
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
  new MediaInfoController();
  const send = senderTo(target);
  const record = { type: "tmdb", id: "67075", kind: "tv", category: "anime", season: 1, episode: 1 };
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Drifters"], createdAt: 1482921955, record, recordFileIndex: 27 });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Drifters", shape: "series", items: [
    { fileIndex: 27, episode: { season: null, episodes: [1] } }, { fileIndex: 28, episode: { season: null, episodes: [2] } }
  ] }, files: [{ index: 27, relativePath: "Drifters/[HorribleSubs] Drifters - 01 [1080p].mkv" }, { index: 28, relativePath: "Drifters/[HorribleSubs] Drifters - 02 [1080p].mkv" }] });
  assert.equal(pending.length, 2);
  for (const { body } of pending) {
    assert.deepEqual(body.record, { type: "tmdb", id: "67075", kind: "tv" });
    assert.equal(body.torrentCreatedAt, 1482921955);
  }
  assert.deepEqual(pending[1].body.episodeNumbers, [{ season: null, episode: 1 }, { season: null, episode: 2 }]);
});

// The work on a release's files stays in proportion to their number (torrent-tv/meta#584).

test("the episode evidence of many titled episodes of one season is made in time proportional to them",
  async () => {
    await assertTimeInProportion({
      n: 1000,
      prepare: (n) => {
        const items = Array.from({ length: n }, (_value, index) =>
          ({ episode: marker(1, [index + 1], { titleHint: `Title ${index}` }) }));
        return () => episodeEvidenceOf(items);
      }
    });
  });

/**
 * The page's media information, on a release whose series is identified.
 *
 * @param {{ items: object[], work: object, onEpisodes?: (body: string) => void, wantedEarlier?: number[] }} release
 * @returns {Promise<(fileIndexes: number[]) => void>} Asks for the names of those files.
 */
async function identifiedSeries({ items, work, onEpisodes = () => {}, wantedEarlier = [], files = [],
  workNow = () => work }) {
  // The module makes its own controller on the document it is first imported under.
  globalThis.document = new EventTarget();
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const target = new EventTarget();
  globalThis.document = target;
  globalThis.fetch = (url, init) => {
    if (url !== "/api/metadata/episodes") {
      const current = workNow();
      const answer = JSON.parse(init.body).hashIdentity ? identifiedById(current) : { status: "identified", work: current };
      return Promise.resolve(Response.json(answer));
    }
    onEpisodes(init.body);
    // Never answered; one promise for each request, so that what waits for it can be collected.
    return new Promise(() => {});
  };
  new MediaInfoController();
  let identified = false;
  onFact("mediaInfo", (state) => { identified ||= Boolean(state?.work); });
  const send = senderTo(target);
  const want = (fileIndexes) => send(MEDIA_INFO_EVENTS.WANT_FILES, { fileIndexes });
  send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: ["Show"] });
  send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1, contents: { name: "Show", shape: "series", items }, files });
  want(wantedEarlier);
  while (!identified) await new Promise((resolve) => setImmediate(resolve));
  return want;
}

test("the seasons of many files, each of its own season, are asked in time proportional to them",
  async () => {
    await assertTimeInProportion({
      n: 2000,
      runs: 3,
      prepare: async (n) => {
        const items = Array.from({ length: n }, (_value, index) => ({ fileIndex: index, episode: marker(index + 1, [1]) }));
        const work = { kind: "tv", tmdbId: 7, seasons: items.map((_item, index) => ({ number: index + 1 })) };
        const want = await identifiedSeries({ items, work });
        const fileIndexes = items.map((item) => item.fileIndex);
        return () => want(fileIndexes);
      }
    });
  });

/** Files with numbered seasons, with none and specials, and the works that hold them. */
function generatedRelease(random) {
  const unnumbered = random.chance(0.4);
  const items = Array.from({ length: 1 + random.int(8) }, (_value, fileIndex) => ({
    fileIndex,
    episode: random.chance(0.15) ? null : marker(unnumbered ? null : random.pick([null, 1, 2, 3]), [fileIndex + 1], {
      special: random.chance(0.15) || random.pick([false, undefined]),
      part: random.pick([null, undefined, 1]),
      titleHint: random.pick(["", "Pilot", "x".repeat(200)])
    })
  }));
  const named = items.map((item) => item.episode?.season).filter(Number.isInteger);
  const only = unnumbered || random.chance(0.3);
  const numbers = new Set([0, ...named, ...(only && named.length === 0 ? [1] : []), ...(only ? [] : [4, 5])]);
  return { items, work: { kind: "tv", tmdbId: 7, seasons: [...numbers].map((number) => ({ number })) } };
}

test("generated files are given the season and the season files they had before", () => {
  const random = seeded(584_016);
  for (let round = 0; round < 5_000; round += 1) {
    const { items, work } = generatedRelease(random);
    for (const item of items) assert.equal(mediaInfo.seasonOf(item.episode, work), before.seasonOf(item.episode, work));
    for (let season = 0; season <= 5; season += 1) {
      assert.deepEqual(seasonFiles(items, work, season), before.seasonFiles(items, work, season), JSON.stringify(items));
    }
  }
});

test("the season resolver answers for generated files as the season rule did", () => {
  assert.equal(typeof mediaInfo.seasonResolver, "function", "public/domain/media-info.js exports seasonResolver");
  const random = seeded(584_026);
  for (let round = 0; round < 5_000; round += 1) {
    const { items, work } = generatedRelease(random);
    const resolve = mediaInfo.seasonResolver(work);
    for (const item of items) assert.equal(resolve(item.episode), before.seasonOf(item.episode, work));
  }
  // Season 0 stated by a marker that does not call itself special stays season 0.
  assert.equal(mediaInfo.seasonResolver({ seasons: [{ number: 2 }] })(marker(0, [1])), 0);
});

test("the files of generated releases are grouped by season as each season's files were", () => {
  assert.equal(typeof mediaInfo.seasonFilesBySeason, "function",
    "public/domain/media-info.js exports seasonFilesBySeason");
  const random = seeded(584_036);
  for (let round = 0; round < 5_000; round += 1) {
    const { items, work } = generatedRelease(random);
    const bySeason = mediaInfo.seasonFilesBySeason(items, work);
    for (let season = 0; season <= 5; season += 1) {
      assert.deepEqual(bySeason.get(season) ?? [], before.seasonFiles(items, work, season), JSON.stringify(items));
    }
  }
});

test("generated items give the episode evidence they gave before", () => {
  const random = seeded(584_007);
  for (let round = 0; round < 3_000; round += 1) {
    const items = Array.from({ length: random.int(random.chance(0.02) ? 120 : 8) }, () => ({
      episode: random.chance(0.1) ? null : marker(random.pick([0, 1, 2, 3, null, "1"]), [1], {
        special: random.chance(0.1),
        part: random.pick([null, null, undefined, 1]),
        titleHint: random.pick(["", " ", "A", " B ", "x".repeat(200), undefined])
      })
    }));
    assert.deepEqual(episodeEvidenceOf(items), before.episodeEvidenceOf(items), JSON.stringify(items));
  }
});

test("the same seasons are asked for, in the same order and with the same files, as before", async () => {
  const random = seeded(584_046);
  for (let round = 0; round < 300; round += 1) {
    const { items, work } = generatedRelease(random);
    const wanted = () => random.list(6, () => random.int(items.length + 1));
    const earlier = wanted();
    const later = wanted();
    const asked = [];
    const want = await identifiedSeries({
      items, work, wantedEarlier: earlier,
      onEpisodes: (body) => asked.push({ season: JSON.parse(body).season, files: JSON.parse(body).files })
    });
    want(later);

    const expected = [];
    const seasons = new Set();
    for (const fileIndex of [...earlier, ...later]) {
      const season = before.seasonOf(items[fileIndex]?.episode, work);
      if (season === null || seasons.has(season)) continue;
      seasons.add(season);
      const files = before.seasonFiles(items, work, season);
      if (files.length > 0) expected.push({ season, files });
    }
    assert.deepEqual(asked, JSON.parse(JSON.stringify(expected)), JSON.stringify({ items, earlier, later }));
  }
});

test("the season group of a file with no season follows the work's regular seasons", () => {
  const groupOf = (numbers) => playlistNaming({
    work: numbers && { seasons: numbers.map((number) => ({ number })) },
    markers: { 0: marker(null, [1]) },
    episodes: {}
  }).groupKey({ index: 0 });
  assert.equal(groupOf([0, 3]), "season:3");
  assert.equal(groupOf([1, 2]), null);
  assert.equal(groupOf([0]), null);
  assert.equal(groupOf([]), null);
  assert.equal(groupOf(null), null);
  const normalized = { normalized: { seasons: [{ number: 3 }] } };
  assert.equal(playlistNaming({ work: normalized, markers: { 0: marker(null, [1]) }, episodes: {} })
    .groupKey({ index: 0 }), "season:3");
});

test("the season groups of files with no season are found in time proportional to them", async () => {
  await assertTimeInProportion({
    n: 1000,
    prepare: (size) => {
      const files = Array.from({ length: size }, (_, index) => ({ index }));
      const state = {
        work: { seasons: files.map((file) => ({ number: file.index + 1 })) },
        markers: Object.fromEntries(files.map((file) => [file.index, marker(null, [file.index + 1])])),
        episodes: {}
      };
      return () => {
        const naming = playlistNaming(state);
        for (const file of files) naming.groupKey(file);
      };
    }
  });
});

/** Two files of two seasons of one series, and what the page asks of their episodes. */
async function twoSeasons(wantedEarlier) {
  const items = [1, 2].map((season, fileIndex) => ({ fileIndex, episode: marker(season, [1]) }));
  const seasons = [{ number: 1 }, { number: 2 }];
  let work = { kind: "tv", tmdbId: 7, seasons };
  const asked = [];
  await identifiedSeries({
    items, work, wantedEarlier, workNow: () => work,
    files: items.map(({ fileIndex }) => ({ index: fileIndex, name: `Show ${fileIndex}.mkv` })),
    onEpisodes: (body) => asked.push(JSON.parse(body).season)
  });
  return {
    asked,
    chooseAnotherWork: () => { work = { kind: "tv", tmdbId: 8, seasons }; },
    send: (type, detail) => {
      if (type === LOADING_EVENTS.FILE_CHOSEN) setFacts({ chosenFile: detail.fileIndex });
      globalThis.document.dispatchEvent(new CustomEvent(type, { detail }));
    },
    settled: async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve)); }
  };
}

test("the season of the file being played is asked for", async () => {
  const page = await twoSeasons([]);
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1 });
  assert.deepEqual(page.asked, [2]);
});

test("when another work is chosen for the release, the seasons asked before are asked again", async () => {
  const page = await twoSeasons([]);
  // Asked for the file being played, which is not kept among the files whose names are wanted.
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1 });
  page.chooseAnotherWork();
  page.send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds: 1200 });
  await page.settled();
  assert.deepEqual(page.asked, [2, 2]);
});

test("a work confirmed by a file's hash has the season of every file asked for", async () => {
  const page = await twoSeasons([]);
  page.chooseAnotherWork();
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { tmdbId: 8, kind: "series" } });
  await page.settled();
  assert.deepEqual(page.asked, [1, 2]);
});
