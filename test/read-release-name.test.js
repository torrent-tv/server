/**
 * @file Release names are read one per turn of the event loop, over all
 * requests, so other work runs between any two of them.
 *
 * The turns are counted by a `setImmediate` that arms itself again: while names
 * are read the count is at least the number of names. One timer alone would
 * pass with a single pause at the start. No request leaves this machine: every
 * provider here is a function.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { parseReleaseName } from "../services/metadata/release-name.js";
import { AniListProvider } from "../services/metadata/AniListProvider.js";
import { ContainerMetadata, readContainerFacts } from "../services/metadata/ContainerMetadata.js";
import { MetadataCache } from "../services/metadata/MetadataCache.js";
import { MetadataRegistry } from "../services/metadata/MetadataRegistry.js";
import { MetadataService } from "../services/metadata/MetadataService.js";
import { SharedFetches } from "../services/metadata/SharedFetches.js";
import { StashDbProvider } from "../services/metadata/StashDbProvider.js";
import { ThePornDbProvider } from "../services/metadata/ThePornDbProvider.js";
import { TmdbProvider } from "../services/metadata/TmdbProvider.js";
import { handleApiMetadataIdentifyPost } from "../routes/api/metadata/identify/post.js";

/** The limits of one identify request (`routes/api/metadata/identify/post.js`). */
const NAMES = Array.from({ length: 24 }, (_, index) => `Nothing.Film.${index}.2001.1080p.mkv`);
const TITLES = Array.from({ length: 50 }, (_, index) => `Chapter ${index} Beginning`);

/** The turns of the event loop while `work` runs, and what it answered. */
async function turnsDuring(work) {
  let turns = 0;
  let next;
  const count = () => {
    turns += 1;
    next = setImmediate(count);
  };
  next = setImmediate(count);
  try {
    const answer = await work(() => turns);
    return { turns, answer };
  } finally {
    clearImmediate(next);
  }
}

function assertTurnPerName(turns, names) {
  assert.ok(turns >= names, `${turns} turns of the event loop while ${names} names were read`);
}

const nothingFound = () => new MetadataService({
  source: {
    search: async () => ({ results: [], totalPages: 1 }),
    work: async () => { throw new Error("nothing was found"); }
  },
  cache: new MetadataCache({ budgetBytes: 1 << 20, maxEntryBytes: 1 << 16 }),
  fetches: new SharedFetches({ waiterLimit: 64 })
});

const gate = { run: (task) => task(), pause() {} };

const anime = (media, hasNextPage = false) => new AniListProvider({
  gate,
  fetch: async () => Response.json({ data: { Page: { pageInfo: { hasNextPage }, media } } })
});

async function ask(metadata, body) {
  const reply = { raw: { once() {} }, code(status) { reply.status = status; return reply; }, send(payload) { reply.body = payload; return reply; } };
  await handleApiMetadataIdentifyPost({ body: { kindHint: null, language: "en-US", ...body }, id: "r" }, reply, { metadata });
  return reply;
}

const atLimits = (metadata) => ask(metadata, { names: NAMES, episodeEvidence: { season: 1, titles: TITLES } });
const wholeServer = () => new MetadataRegistry({ providers: [new TmdbProvider(nothingFound()), anime([])] });
const unanswering = { identify: async () => ({ status: "not-found" }) };

/**
 * One request at its limits that finds nothing reads the evidence titles once
 * and the names four times: TMDB, AniList, the last resort and the reply.
 */
const READINGS_AT_LIMITS = TITLES.length + 4 * NAMES.length;

test("other work runs between any two names of the reply", async () => {
  const { turns, answer } = await turnsDuring(() => ask(unanswering, { names: NAMES }));
  assert.equal(answer.body.releaseEvidence.length, NAMES.length);
  assertTurnPerName(turns, NAMES.length);
});

test("the reply reads ordinary names as before", async () => {
  const reply = await ask(unanswering, { names: NAMES });
  assert.deepEqual(reply.body.releaseEvidence, NAMES.map((name) => parseReleaseName(name)));
});

test("a hash identity is checked against the names one per turn", async () => {
  const tmdb = { tmdbId: 1, kind: "movie", year: 2001, identification: "external-id" };
  const work = { sources: { tmdb }, normalized: { kind: "movie", year: 2001 } };
  const diagnostics = { selection: { status: "identified", providers: ["tmdb"], tmdbId: 1, kind: "movie", identification: "external-id" } };
  const metadata = { identify: async () => ({ status: "identified", work, diagnostics }) };
  const { turns, answer } = await turnsDuring(() =>
    ask(metadata, { names: NAMES, record: { type: "tmdb", id: "1", kind: "movie" }, hashIdentity: true }));
  assert.equal(answer.body.status, "identified");
  assertTurnPerName(turns, 2 * NAMES.length);
});

test("two requests answered at once never read two names in one turn", async () => {
  const { turns } = await turnsDuring(() => Promise.all([ask(unanswering, { names: NAMES }), ask(unanswering, { names: NAMES })]));
  assertTurnPerName(turns, 2 * NAMES.length);
});

test("a request at its limits lets other work run between any two names", async () => {
  const { turns, answer } = await turnsDuring(() => atLimits(wholeServer()));
  assert.equal(answer.body.status, "not-found");
  assertTurnPerName(turns, READINGS_AT_LIMITS);
});

test("two requests at their limits take turns name by name", async () => {
  const server = wholeServer();
  const { turns } = await turnsDuring(() => Promise.all([atLimits(server), atLimits(server)]));
  assertTurnPerName(turns, 2 * READINGS_AT_LIMITS);
});

const titlesAndNames = { names: NAMES, kindHint: null, episodeEvidence: { season: 1, titles: TITLES }, language: "en-US" };

test("the episode titles and names of a TMDB search are read one per turn", async () => {
  const service = nothingFound();
  const { turns, answer } = await turnsDuring(() => service.identify(titlesAndNames));
  assert.equal(answer.status, "not-found");
  assertTurnPerName(turns, TITLES.length + NAMES.length);
});

test("an evidence title that names nothing is dropped and the others are kept", async () => {
  const works = [{ id: 1, name: "Inside Men", year: 2012 }, { id: 2, name: "Inside Men", year: 2007 }];
  const service = new MetadataService({
    source: {
      search: async (kind) => ({ results: kind === "tv" ? works.map((work) => ({ ...work, originalName: work.name })) : [], totalPages: 1 }),
      work: async (kind, id) => ({ kind, tmdbId: id, title: "Inside Men", originalTitle: "Inside Men", year: 2000, seasons: [] }),
      alternativeTitles: async () => [],
      season: async (id, number) => ({ number, name: "", episodes: (id === 2 ? ["First encounter", "Second encounter"] : ["Other", "Another"])
        .map((name, index) => ({ number: index + 1, name, still: null })) })
    },
    cache: new MetadataCache({ budgetBytes: 1 << 20, maxEntryBytes: 1 << 16 }),
    fetches: new SharedFetches({ waiterLimit: 64 })
  });
  const titles = ["1080p.rus.LostFilm.TV", "First encounter", "Second encounter"];
  const answer = await service.identify({ names: ["Inside Men"], kindHint: "tv", episodeEvidence: { season: 1, titles }, language: "en-US" });
  assert.equal(answer.status, "identified");
  assert.equal(answer.work.tmdbId, 2);
});

test("the provider's time starts after the names are read", async () => {
  let turnsAtStart;
  await turnsDuring((turns) => new MetadataService({
    source: { search: async () => ({ results: [], totalPages: 1 }) },
    cache: new MetadataCache({ budgetBytes: 1 << 20, maxEntryBytes: 1 << 16 }),
    fetches: new SharedFetches({ waiterLimit: 64 }),
    now: () => {
      turnsAtStart ??= turns();
      return Date.now();
    }
  }).identify(titlesAndNames));
  assertTurnPerName(turnsAtStart, TITLES.length + NAMES.length);
});

test("the names of the last resort are read one per turn", async () => {
  const service = nothingFound();
  const { turns, answer } = await turnsDuring(() => service.identifyTransliterated({ names: NAMES, kindHint: null, language: "en-US" }));
  assert.equal(answer.status, "not-found");
  assertTurnPerName(turns, NAMES.length);
});

const media = (id, titles, synonyms = []) => ({ id, title: titles, synonyms, format: "TV", episodes: 12, startDate: { year: 2016 } });

/** What AniList alone answers for one name, when TMDB found nothing. */
const askAnime = (provider, name) => provider.identify(
  { names: [name], kindHint: null, language: "en-US" },
  { prior: { status: "not-found" }, again: async () => ({ status: "not-found" }) }
);

test("the names of a large AniList answer are read one per turn", async () => {
  const synonyms = Array.from({ length: 40 }, (_, index) => `Other Name ${index}`);
  const provider = anime([media(1, { romaji: "Alpha One", english: "Beta Two", native: "Gamma Three" }, synonyms)]);
  const { turns, answer } = await turnsDuring(() => askAnime(provider, "Drifters"));
  assert.equal(answer.status, "not-found");
  // The request's name, then every name of the result: none is the title searched for.
  assertTurnPerName(turns, 1 + 3 + synonyms.length);
});

/** A synonym that only its reading as a release name matches, of `length` characters. */
const bracketed = (length) => `Drifters [${"x".repeat(length - "Drifters []".length)}]`;

test("an AniList synonym of 300 characters is read as a release name", async () => {
  const answer = await askAnime(anime([media(1, { romaji: "Alpha One" }, [bracketed(300)])]), "Drifters");
  assert.equal(answer.status, "identified");
  assert.equal(answer.records.anilist.id, 1);
});

test("an AniList synonym of 301 characters is not read as a release name", async () => {
  const answer = await askAnime(anime([media(1, { romaji: "Alpha One" }, [bracketed(301)])]), "Drifters");
  assert.equal(answer.status, "not-found");
});

test("an AniList synonym longer than 300 characters is still compared whole", async () => {
  const answer = await askAnime(anime([media(1, { romaji: "Alpha One" }, [`Drifters${"!".repeat(400)}`])]), "Drifters");
  assert.equal(answer.status, "identified");
});

test("a capped AniList answer is reported as capped and names no work", async () => {
  const answer = await askAnime(anime([media(1, { romaji: "Drifters" })], true), "Drifters");
  assert.equal(answer.status, "not-found");
  assert.equal(answer.searches[0].status, "capped");
});

test("a complete AniList answer is reported as complete", async () => {
  const answer = await askAnime(anime([media(1, { romaji: "Drifters" })]), "Drifters");
  assert.equal(answer.status, "identified");
  assert.equal(answer.searches[0].status, "complete");
});

test("an AniList error that is not a refusal is not swallowed", async () => {
  const broken = { run: async () => { throw new TypeError("gate broke"); }, pause() {} };
  await assert.rejects(askAnime(new AniListProvider({ gate: broken }), "Drifters"), /gate broke/u);
});

test("no AniList name is read when one of them is the title as a whole", async (t) => {
  let readings = 0;
  onReading(t, "Readzqx", () => { readings += 1; });
  const answer = await askAnime(anime([media(1, { romaji: "Readzqx One" }, ["Drifters"])]), "Drifters");
  assert.equal(answer.status, "identified");
  assert.equal(readings, 0);
});

const SCENES = Array.from({ length: 5 }, (_, index) => ({ id: `s${index}`, title: `Another Scene ${index}`, date: "2007-01-01", release_date: "2007-01-01" }));

for (const [database, Provider, body] of [
  ["ThePornDB", ThePornDbProvider, { data: SCENES }],
  ["StashDB", StashDbProvider, { data: { searchScene: SCENES } }]
]) {
  test(`the names compared with ${database}'s scenes are read one per turn`, async () => {
    const provider = new Provider({ key: "k", gate, fetch: async () => Response.json(body) });
    const names = NAMES.slice(0, 4);
    const { turns, answer } = await turnsDuring(() => provider.identify({ names, kindHint: null }));
    assert.equal(answer.status, "not-found");
    assertTurnPerName(turns, names.length * SCENES.length);
  });
}

/** Every title is a release name, so all six are read before none is chosen. */
const releaseTitles = Array.from({ length: 6 }, (_, index) => `Alpha.Movie.${index}.2001.1080p.BluRay.x264-GRP`);

test("the titles a container states are read one per turn", async () => {
  const tmdb = new TmdbProvider({ identify: async () => ({ status: "identified", work: { tmdbId: 7, kind: "movie", title: "Alpha" } }) });
  const registry = new MetadataRegistry({ providers: [new ContainerMetadata(), tmdb] });
  const [title, seriesTitle, ...otherTitles] = releaseTitles;
  const { turns, answer } = await turnsDuring(() =>
    registry.identify({ names: ["Alpha"], kindHint: null, language: "en-US", container: { title, seriesTitle, otherTitles } }));
  assert.equal(answer.status, "identified");
  assertTurnPerName(turns, releaseTitles.length);
});

test("a container's titles are read only in turns of their own", async (t) => {
  const readings = [];
  let turnNow;
  const split = String.prototype.split;
  t.mock.method(String.prototype, "split", function (...args) {
    const found = turnNow && /Alpha[ ._]Movie[ ._](\d)/u.exec(this);
    if (found) readings.push({ turn: turnNow(), title: found[1] });
    return split.apply(this, args);
  });
  const [title, seriesTitle, ...otherTitles] = releaseTitles;
  await turnsDuring((turns) => {
    turnNow = turns;
    return new ContainerMetadata().fieldsInTurns({ title, seriesTitle, otherTitles });
  });
  const inTurn = Map.groupBy(readings, (reading) => reading.turn);
  assert.equal(new Set(readings.map((reading) => reading.title)).size, releaseTitles.length);
  for (const read of inTurn.values()) {
    assert.equal(new Set(read.map((reading) => reading.title)).size, 1, "two titles were read in one turn");
  }
});

test("a container's fields read in turns are the fields read at once", async () => {
  const provider = new ContainerMetadata();
  for (const raw of [
    { title: "Spirited.Away.2001.1080p.BluRay.x264-GRP", otherTitles: ["千と千尋の神隠し"], year: 2001, description: "A girl." },
    { title: releaseTitles[0], seriesTitle: "Spirited Away", season: 1, episode: 2 },
    { title: "Moana", itemYear: 2016 },
    { title: "Moana", seriesTitle: "Spirited Away" },
    { title: releaseTitles[0] },
    { season: 1 }
  ]) {
    const record = readContainerFacts(raw);
    assert.deepEqual(await provider.fieldsInTurns(record), provider.fields(record), JSON.stringify(raw));
  }
});

/** The module is loaded inside each test, so its absence fails only these. */
const reader = (query = "") => import(`../services/metadata/read-release-name.js${query}`);

/** Makes the reading of any name that holds `marker` run `act` first. */
function onReading(t, marker, act) {
  const split = String.prototype.split;
  t.mock.method(String.prototype, "split", function (...args) {
    if (this.includes(marker)) act();
    return split.apply(this, args);
  });
}

test("a name is read as the parser reads it", async () => {
  const { readReleaseName } = await reader();
  for (const name of ["Moana.2016.mkv", "Poirot.1989-2013.hdrip_[teko]", "", null, undefined]) {
    assert.deepEqual(await readReleaseName(name), parseReleaseName(name));
  }
});

test("a name of 300 characters is read and one of 301 is read as an empty one", async () => {
  const { readReleaseName } = await reader();
  const name = (length) => `Moana 2016 [${"x".repeat(length - "Moana 2016 []".length)}]`;
  assert.deepEqual((await readReleaseName(name(300))).titles, ["Moana"]);
  const longer = await readReleaseName(name(301));
  assert.deepEqual([longer.titles, longer.years], [[], null]);
});

test("names asked for at once are read one per turn", async () => {
  const { readReleaseName } = await reader();
  const { turns } = await turnsDuring(() => Promise.all(NAMES.map((name) => readReleaseName(name))));
  assertTurnPerName(turns, NAMES.length);
});

test("two lists of names asked for at once are read in turn, name by name", async (t) => {
  const { readReleaseNames } = await reader();
  const read = [];
  const markers = ["Onezqx", "Twozqx", "Threezqx", "Fourzqx"];
  for (const marker of markers) {
    onReading(t, marker, () => { if (read.at(-1) !== marker) read.push(marker); });
  }
  const [one, two, three, four] = markers.map((marker) => `${marker} Film 2001`);
  await Promise.all([readReleaseNames([one, two]), readReleaseNames([three, four])]);
  assert.deepEqual(read, ["Onezqx", "Threezqx", "Twozqx", "Fourzqx"]);
});

test("a reading that throws does not stop the next", async (t) => {
  const { readReleaseName } = await reader();
  onReading(t, "Boomzqx", () => { throw new Error("reading failed"); });
  const failing = readReleaseName("Boomzqx Film 2001");
  const next = readReleaseName("Moana.2016.mkv");
  await assert.rejects(failing, /reading failed/u);
  assert.deepEqual((await next).titles, ["Moana"]);
});

test("only a read longer than every one before it is logged, without the name", async (t) => {
  // An instance of its own: nothing has been read by it.
  const { readReleaseName } = await reader("?log");
  parseReleaseName("Slowzqx Film 2001");
  const lines = [];
  for (const method of ["log", "info", "warn"]) t.mock.method(console, method, (...args) => lines.push(args.join(" ")));
  // A clock that moves only during a reading, by exactly the delay.
  let now = 1_000;
  let delayMs = 0;
  t.mock.method(performance, "now", () => now);
  onReading(t, "Slowzqx", () => {
    now += delayMs;
    delayMs = 0;
  });
  // The second 100 and the second 300 equal the longest before them.
  for (const delay of [100, 100, 50, 300, 300]) {
    delayMs = delay;
    await readReleaseName("Slowzqx Film 2001");
  }
  const logged = lines.filter((line) => line.includes("release name read in"));
  assert.equal(logged.length, 2, logged.join("\n"));
  for (const line of logged) {
    assert.match(line, /^\[metadata\] release name read in \d+(?:\.\d+)? ms \(17 characters\), the longest since start$/u);
  }
});
