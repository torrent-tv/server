/**
 * @file Numbered-file evidence at the application boundary: the real page
 * controller, identify/episodes routes and TMDB adapter. No browser or socket.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import Fastify from "fastify";
import { addressRecord, artFor, pageTitle, playerArt, workFor, workIdentityFor } from "../public/domain/media-info.js";
import { buildUrlSearch, readUrlState } from "../public/domain/url-state.js";
import { LOADING_EVENTS, MEDIA_INFO_EVENTS } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { handleApiMetadataEpisodesPost } from "../routes/api/metadata/episodes/post.js";
import { handleApiMetadataIdentifyPost } from "../routes/api/metadata/identify/post.js";
import { ContainerMetadata } from "../services/metadata/ContainerMetadata.js";
import { MetadataCache } from "../services/metadata/MetadataCache.js";
import { MetadataRegistry } from "../services/metadata/MetadataRegistry.js";
import { MetadataService } from "../services/metadata/MetadataService.js";
import { RequestGate } from "../services/metadata/RequestGate.js";
import { SharedFetches } from "../services/metadata/SharedFetches.js";
import { TmdbProvider } from "../services/metadata/TmdbProvider.js";
import { TmdbSource } from "../services/metadata/TmdbSource.js";
import { senderTo, setFacts } from "./fixtures/page-facts.js";

const IDENTIFY = "/api/metadata/identify";
const EPISODES = "/api/metadata/episodes";
const descriptor = "Harry.Potter.S01E01.1080p.rus.LostFilm.TV.mkv.torrent";
const file = descriptor.slice(0, -".torrent".length);
const filePath = `privateFixtureFolder/${file}`;
const infoHash = "ab".repeat(20);
const fingerprint = { hash: "13579bdf2468ace0", size: 2_500_000_000 };
const token = "fixtureMetadataReadToken";
const scope = { season: 1, episode: 1 };
const marker = { season: 1, episodes: [1], part: null, special: false, showHint: "Harry Potter", titleHint: "" };
const durationSeconds = 3698.720;
const bodyFor = (extra = {}) => ({ names: [descriptor], kindHint: "tv", language: "en-US", ...extra });

function series(id, name, firstAir, episodeTitle, runtime, aggregate, extraEpisodes = []) {
  const overview = `FixtureProviderOverview${id}`;
  const poster = `/poster${id}.jpg`;
  const work = { id, name, original_name: name, first_air_date: firstAir, original_language: "en",
    episode_run_time: aggregate, overview, poster_path: poster,
    images: { posters: [{ file_path: poster, width: 1000, height: 1500 }] },
    seasons: [{ season_number: 1, name: "Season 1", episode_count: 3 }] };
  const season = { name: `Season 1 of ${name}`, season_number: 1, episodes: [
    { episode_number: 1, name: episodeTitle, air_date: firstAir, runtime, still_path: `/still${id}.jpg` },
    ...extraEpisodes
  ] };
  return { work, season };
}

// Provider episode metadata is fixed at 62 and 44 minutes. The show-level
// arrays and images are synthetic: the historical show aggregate is unknown.
const hbo = series(224377, "Harry Potter", "2026-12-25", "The Boy Who Lived", 62, []);
const quiz = series(133723, "Harry Potter: Hogwarts Tournament of Houses", "2021-11-28", "Gryffindor v Hufflepuff", 44, [44]);

function routes(t, entries = [hbo, quiz]) {
  const records = new Map(entries.map(({ work, season }) => [String(work.id), { work, season }]));
  const seasonReads = [];
  const finds = [];
  const unexpected = [];
  const source = new TmdbSource({
    token,
    gate: new RequestGate({ concurrency: 4, perSecond: Infinity, queueLimit: 32 }),
    fetch: async (target) => {
      const url = new URL(target);
      const path = url.pathname;
      const isProvider = url.origin === "https://api.themoviedb.org";
      if (isProvider && (path === "/3/search/tv" || path === "/3/search/movie")) {
        const title = url.searchParams.get("query") ?? "";
        const matches = entries.some(({ work }) => work.name.toLowerCase().startsWith(title.toLowerCase()));
        const results = path.endsWith("/tv") && matches && url.searchParams.get("page") === "1"
          ? entries.map(({ work: { id, name, original_name, first_air_date } }) => ({ id, name, original_name, first_air_date }))
          : [];
        return Response.json({ results, total_pages: 1 });
      }
      const [, id, rest] = /^\/3\/tv\/(\d+)(.*)$/u.exec(path) ?? [];
      if (isProvider && records.has(id)) {
        const { work, season } = records.get(id);
        if (!rest) return Response.json(work);
        if (rest === "/alternative_titles") return Response.json({ results: [] });
        if (rest === "/season/1") {
          seasonReads.push([Number(id), 1, url.searchParams.get("language")]);
          return Response.json(season);
        }
      }
      const addressed = entries.find(({ imdbId }) => imdbId && path === `/3/find/${imdbId}`);
      if (isProvider && addressed && url.searchParams.get("external_source") === "imdb_id") {
        return Response.json({ tv_results: [{ id: addressed.work.id }], movie_results: [] });
      }
      if (isProvider && path === "/3/find/tt9638527410" && url.searchParams.get("external_source") === "imdb_id") {
        finds.push(path);
        return Response.json({ tv_results: [], movie_results: [] });
      }
      unexpected.push(target);
      throw new Error(`unhandled provider request: ${target}`);
    }
  });
  const service = new MetadataService({
    source,
    cache: new MetadataCache({ budgetBytes: 1 << 20, maxEntryBytes: 1 << 16 }),
    fetches: new SharedFetches({ waiterLimit: 64 })
  });
  const metadata = new MetadataRegistry({ providers: [new TmdbProvider(service), new ContainerMetadata()] });
  const app = Fastify();
  app.post(IDENTIFY, (req, reply) => handleApiMetadataIdentifyPost(req, reply, { metadata }));
  app.post(EPISODES, (req, reply) => handleApiMetadataEpisodesPost(req, reply, { metadata }));
  t.after(async () => {
    await app.close();
    assert.deepEqual(unexpected, [], "the test must answer every provider URL from its fixture");
  });
  return { seasonReads, finds, post: (url, payload) => app.inject({ method: "POST", url, payload }) };
}

async function browser(t, server, { hold = () => false } = {}) {
  const target = Object.assign(new EventTarget(), { readyState: "loading" });
  const priorDocument = globalThis.document;
  globalThis.document = target;
  t.after(() => {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  });
  const { MediaInfoController } = await import("../public/components/media-info/media-info.js");
  const calls = [];
  t.mock.method(globalThis, "fetch", (path, init) => {
    const body = JSON.parse(init.body);
    const call = { path, body };
    calls.push(call);
    const deliver = new Promise((resolve) => { call.deliver = resolve; });
    call.pending = server.post(path, body).then((response) => {
      call.status = response.statusCode;
      call.answer = response.json();
      if (!hold(call)) call.deliver();
      return response;
    });
    return call.pending.then(async (response) => {
      await deliver;
      return Response.json(call.answer, { status: response.statusCode });
    });
  });
  new MediaInfoController();
  const dispatch = senderTo(target);
  const send = (type, detail) => {
    if (type === LOADING_EVENTS.FILE_CHOSEN) setFacts({ chosenFile: detail.fileIndex }, target);
    dispatch(type, detail);
  };
  const state = () => pageFacts(target).get("mediaInfo");
  async function settled() {
    // Completion of the injected response is observable even when delivery to
    // the controller is held. A turn lets its promise continuations publish.
    for (let seen = 0; seen < calls.length;) {
      const pending = calls.slice(seen);
      seen += pending.length;
      await Promise.all(pending.map((call) => call.pending));
      await setImmediate();
    }
    await setImmediate();
    assert.ok(calls.every(({ status }) => status === 200), JSON.stringify(calls.map(({ path, status, answer }) =>
      ({ path, status, problem: status !== 200 ? answer : undefined }))));
  }
  function select(selection = 1, episode = marker) {
    send(MEDIA_INFO_EVENTS.SELECTED, { selection, names: [descriptor] });
    send(MEDIA_INFO_EVENTS.CONTENTS, { selection,
      contents: { name: file, shape: "single", infoHash, items: [{ fileIndex: 0, episode }] },
      files: [{ index: 0, relativePath: filePath }] });
  }
  return { calls, select, send, settled, state };
}

function checkPresentation(state, record) {
  const { id, name } = record.work;
  const [episode] = record.season.episodes;
  assert.equal(pageTitle(state, 0), `Torrent TV | ${name} | Season 1 | Episode 1: ${episode.name}`);
  assert.equal(artFor(state, 0), `/api/metadata/image/w780/still${id}.jpg`);
  assert.match(playerArt(state, 0, 100, 160, 1, () => 0).url, new RegExp(`/poster${id}\\.jpg$`, "u"));
  assert.equal(state.work.normalized.images[0].source, "tmdb");
  const url = buildUrlSearch({ magnet: "fixture-address", fileIndex: 0, currentTime: 0, record: addressRecord(state, 0) });
  assert.deepEqual(readUrlState(url).record, { type: "tmdb", id: String(id), kind: "tv", category: null, season: 1, episode: 1 });
  assert.deepEqual(state.episodes[0].episodes[0], { number: 1, name: episode.name, still: `still${id}.jpg` });
}

const bounded = 5_000;
const picked = (answer) => answer?.work?.sources?.tmdb?.tmdbId;
const rank = (answer, id) => answer.ranked.find(({ tmdbId }) => tmdbId === id);

test("a measured single-file LostFilm episode retains the correct work before any fingerprint", { timeout: bounded }, async (t) => {
  const server = routes(t);
  const page = await browser(t, server);
  page.select();
  await page.settled();
  assert.equal(picked(page.state()), hbo.work.id, "the ambiguous descriptor initially picks the HBO series");
  assert.deepEqual(server.seasonReads, [], "bootstrapping a descriptor does not expand episode reads");
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0 });
  page.send(MEDIA_INFO_EVENTS.CONTAINER, { selection: 1, fileIndex: 0, container: { description: "YearlessFixtureContainer" } });
  await page.settled();
  assert.equal(picked(page.state()), hbo.work.id, "yearless container alone does not switch the work");
  page.send(MEDIA_INFO_EVENTS.PROBED, { selection: 1, fileIndex: 0, durationSeconds });
  await page.settled();

  const measured = page.calls.find(({ path, body }) => path === IDENTIFY && body.durationSeconds === durationSeconds);
  assert.ok(measured, "the actual PROBED event reaches the identify handler");
  assert.deepEqual(measured.body.container, { description: "YearlessFixtureContainer" });
  assert.equal(measured.body.fingerprint, undefined);
  assert.equal(measured.body.episodeNumbers, undefined, "a single file is not sent as a season pack");
  const observed = JSON.stringify(measured.answer.ranked?.map(({ tmdbId, shares, score, contradiction }) =>
    ({ tmdbId, runtimeShare: shares?.runtime, score, contradiction })));
  assert.equal(picked(page.state()), hbo.work.id, `3698.720 s switched the card before any fingerprint: ${observed}`);
  assert.equal(picked(measured.answer), hbo.work.id, "the service, not a browser suppression rule, makes the correct choice");
  assert.deepEqual(measured.body.measuredEpisode, scope);
  assert.equal(rank(measured.answer, hbo.work.id).shares.runtime, durationSeconds / 3720);
  assert.equal(rank(measured.answer, quiz.work.id).shares.runtime, 2640 / durationSeconds);
  checkPresentation(page.state(), hbo);

  page.send(MEDIA_INFO_EVENTS.FINGERPRINT, { selection: 1, fileIndex: 0, fingerprint });
  await page.settled();
  const raw = page.calls.find(({ body }) => body.fingerprint?.hash === fingerprint.hash);
  assert.equal(raw?.body.hashIdentity, undefined);
  assert.equal(raw?.body.record, undefined);
  assert.deepEqual(raw?.body.measuredEpisode, scope);
  assert.equal(picked(page.state()), hbo.work.id);

  // The parsed filename still looks numbered, but a multipart proxy marker
  // is not one complete episode and must not lend its runtime to S1 E1.
  page.select(2, { ...marker, part: 1 });
  await page.settled();
  page.send(MEDIA_INFO_EVENTS.PROBED, { selection: 2, fileIndex: 0, durationSeconds: 700 });
  await page.settled();
  const multipart = page.calls.find(({ body }) => body.durationSeconds === 700);
  assert.ok(multipart);
  assert.equal(multipart.body.measuredEpisode, undefined);
});

test("a 44-minute quiz episode wins on its numbered runtime despite misleading show aggregates", { timeout: bounded }, async (t) => {
  const entries = [{ ...quiz, work: { ...quiz.work, episode_run_time: [62] } }, { ...hbo, work: { ...hbo.work, episode_run_time: [44] } }];
  const server = routes(t, entries);
  const answer = (await server.post(IDENTIFY, bodyFor({ durationSeconds: 2640, measuredEpisode: scope }))).json();
  assert.equal(picked(answer), quiz.work.id, "the real quiz cannot be blacklisted or scored using its aggregate");
  assert.equal(rank(answer, quiz.work.id).shares.runtime, 1);
  assert.equal(rank(answer, hbo.work.id).shares.runtime, 2640 / 3720);
});

test("a stated TV work year wins without promoting filename, item or descriptor year to premiere", { timeout: bounded }, async (t) => {
  const older = series(81001, "North Point", "2021-11-28", "One", 62, []);
  const newer = series(81002, "North Point", "2026-12-25", "Another", 62, []);
  const server = routes(t, [older, newer]);
  const ask = async (extra) => (await server.post(IDENTIFY, bodyFor({
    names: ["North.Point.S01E01.1080p.mkv"], episodeNumbers: [scope],
    ...extra
  }))).json();
  const unstated = await ask({});
  const unscoped = await ask({
    names: ["North.Point.S01E01.2026.1080p.mkv"],
    container: { seriesTitle: "North Point", season: 1, episode: 1, itemYear: 2026 },
    torrentCreatedAt: Date.UTC(2026, 11, 28) / 1000
  });
  const stated = await ask({
    names: ["North.Point.S01E01.2021.1080p.mkv"],
    container: { seriesTitle: "North Point", season: 1, episode: 1, year: 2026, itemYear: 2021 },
    torrentCreatedAt: Date.UTC(2024, 11, 28) / 1000
  });
  const timestampOnly = await ask({ torrentCreatedAt: Date.UTC(2024, 11, 28) / 1000 });
  assert.equal(picked(unstated), older.work.id);
  assert.equal(picked(unscoped), older.work.id);
  assert.equal(rank(unscoped, newer.work.id).shares.year, 0);
  assert.equal(rank(timestampOnly, older.work.id).shares.year, 0);
  assert.equal(rank(timestampOnly, newer.work.id).contradiction, null, "descriptor feasibility is not a hard filter");
  assert.equal(picked(stated), newer.work.id, "validated container work year must rank even for TV episodes");
  assert.equal(rank(stated, newer.work.id).shares.year, 1);
  assert.equal(rank(stated, older.work.id).shares.year, 0);

  const reversed = routes(t, [newer, older]);
  const reversedRequest = bodyFor({ names: ["North.Point.S01E01.1080p.mkv"], episodeNumbers: [scope] });
  const tie = (await reversed.post(IDENTIFY, reversedRequest)).json();
  const feasible = (await reversed.post(IDENTIFY, { ...reversedRequest, torrentCreatedAt: Date.UTC(2024, 11, 28) / 1000 })).json();
  assert.equal(picked(tie), newer.work.id, "both exact titles tie without a date");
  assert.equal(picked(feasible), older.work.id, "descriptor feasibility can break a tie");
  assert.equal(rank(feasible, newer.work.id).contradiction, null);
  const bothFeasible = (await reversed.post(IDENTIFY, { ...reversedRequest, torrentCreatedAt: Date.UTC(2026, 11, 28) / 1000 })).json();
  assert.equal(rank(bothFeasible, newer.work.id).score, rank(bothFeasible, older.work.id).score,
    "a premiere closer to the descriptor date does not earn an exact-year bonus");
});

test("the identify handler rejects ill-formed measured scope rather than accepting an unscoped request", { timeout: bounded }, async (t) => {
  const server = routes(t);
  for (const extra of [
    { measuredEpisode: scope },
    ...[{ season: 0, episode: 1 }, { season: 1000, episode: 1 }, { season: 1, episode: 0 },
      { season: 1, episode: 9999.5 }, { season: 1, episode: 10000 }, [1, 1]]
      .map((measuredEpisode) => ({ durationSeconds, measuredEpisode }))
  ]) {
    const response = await server.post(IDENTIFY, bodyFor(extra));
    assert.equal(response.statusCode, 400, JSON.stringify(extra));
    assert.match(response.headers["content-type"], /^application\/problem\+json/u);
    assert.match(response.json().detail, /measuredEpisode/u);
  }
  assert.deepEqual(server.seasonReads, []);
});

test("episode runtime lookups are bounded and cached without stealing runtime from another episode", { timeout: bounded }, async (t) => {
  const otherEpisode = [{ episode_number: 2, name: "Another episode", runtime: 62 }];
  const malformed = series(83001, "North Point", "2021-11-28", "First", "62", [44], otherEpisode);
  const missing = series(83002, "North Point", "2021-11-28", "First", undefined, [], otherEpisode);
  const tail = Array.from({ length: 5 }, (_, i) => series(83003 + i, "North Point", "2021-11-28", "First", 1, []));
  const server = routes(t, [malformed, missing, ...tail]);
  const ask = (extra) => server.post(IDENTIFY, bodyFor({ names: ["North.Point.S01E01.mkv"], ...extra }));
  const bootstrap = (await ask({})).json();
  assert.equal(picked(bootstrap), malformed.work.id);
  assert.deepEqual(server.seasonReads, []);
  const measured = { durationSeconds, measuredEpisode: scope };
  const answer = (await ask(measured)).json();
  assert.equal(picked(answer), malformed.work.id);
  assert.equal(rank(answer, malformed.work.id).shares.runtime, 2640 / durationSeconds, "malformed exact runtime leaves the aggregate");
  assert.equal(rank(answer, missing.work.id).shares.runtime, 0, "missing exact runtime stays unknown");
  assert.equal(rank(answer, missing.work.id).contradiction, null);
  const firstReads = server.seasonReads.map(([id]) => id);
  assert.ok(firstReads.includes(malformed.work.id) && firstReads.includes(missing.work.id), "the leading candidates had their exact scope checked");
  assert.ok(firstReads.length <= 5, "a measured request cannot expand beyond the existing episode-candidate budget");
  const second = (await ask(measured)).json();
  assert.equal(picked(second), picked(answer));
  assert.deepEqual(server.seasonReads.map(([id]) => id), firstReads, "repeated evidence reads the same cached season");
  const episodes = (await server.post(EPISODES, { tmdbId: malformed.work.id, season: 1, language: "en-US", files: [
    { key: "0", episodes: [1], titleHint: "First" }
  ] })).json();
  assert.deepEqual(episodes.files[0].episodes[0], { number: 1, name: "First", still: "still83001.jpg" });
  assert.deepEqual(server.seasonReads.map(([id]) => id), firstReads, "matching and scoring share the exact cached season");
});

test("an accepted exact correction keeps its episode and logs only safe provenance when the old season arrives", { timeout: bounded }, async (t) => {
  const logs = [];
  for (const method of ["log", "info", "debug", "warn"]) t.mock.method(console, method, (...args) => logs.push(args.map(arg =>
    typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ")));
  const server = routes(t);
  const page = await browser(t, server, { hold: ({ path, body }) =>
    (path === EPISODES && body.tmdbId === hbo.work.id) || (path === IDENTIFY && body.fingerprint && !body.hashIdentity) });
  page.select();
  await page.settled();
  assert.equal(picked(page.state()), hbo.work.id);
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0 });
  await page.settled();
  const old = page.calls.find(({ path, body }) => path === EPISODES && body.tmdbId === hbo.work.id);
  assert.equal(old?.answer.files[0].episodes[0].name, "The Boy Who Lived");

  page.send(MEDIA_INFO_EVENTS.FINGERPRINT, { selection: 1, fileIndex: 0, fingerprint });
  await page.settled();
  const oldRanking = page.calls.find(({ path, body }) => path === IDENTIFY && body.fingerprint && !body.hashIdentity);
  assert.equal(picked(oldRanking?.answer), hbo.work.id, "a weaker name answer is already in flight");
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { tmdbId: quiz.work.id, kind: "series" } });
  await page.settled();
  const acceptance = page.calls.find(({ path, body }) => path === IDENTIFY && body.hashIdentity);
  assert.equal(acceptance?.answer.diagnostics.selection.identification, "external-id");
  assert.equal(picked(page.state()), quiz.work.id, "an independently confirmed identity may correct an initially wrong card");
  checkPresentation(page.state(), quiz);
  const current = page.state();
  old.deliver();
  oldRanking.deliver();
  await page.settled();

  const switchLines = logs.filter(line => line.includes("224377") && line.includes("133723"));
  assert.deepEqual({
    title: pageTitle(page.state(), 0),
    still: artFor(page.state(), 0),
    season: page.state().seasons[1],
    address: addressRecord(page.state(), 0),
    switches: switchLines.length
  }, {
    title: pageTitle(current, 0),
    still: artFor(current, 0),
    season: current.seasons[1],
    address: addressRecord(current, 0),
    switches: 1
  }, "the old season cannot overwrite a committed correction or log a second switch");
  const [line] = switchLines;
  assert.ok(line.length <= 512, line);
  assert.match(line, /hash[-_ ]?identity/iu);
  assert.match(line, /tmdb/iu);
  assert.match(line, /\btv\b|\bseries\b/iu);
  assert.match(line, /external[-_ ]?id/iu);
  assert.match(line, /fingerprint|evidence/iu);
  for (const secret of [descriptor, filePath, "privateFixtureFolder", infoHash, fingerprint.hash, token, quiz.work.name,
    quiz.work.overview, hbo.season.episodes[0].name]) assert.ok(!line.includes(secret), `switch diagnostics leaked ${secret}`);
});

test("art identity follows the raw catalogue ID rather than identical display labels or same-ID enrichment", () => {
  const stateFor = (id, fields = {}) => ({ work: {
    sources: { tmdb: { kind: "tv", tmdbId: id } },
    normalized: { kind: "series", title: "Same Display Title", year: 2026, ...fields }
  } });
  const first = stateFor(hbo.work.id);
  const other = stateFor(quiz.work.id);
  const enriched = stateFor(hbo.work.id, { title: "Display title updated", poster: "newposter.jpg" });
  assert.notEqual(addressRecord(first, 0).id, addressRecord(other, 0).id);
  assert.deepEqual([
    workIdentityFor(first, 0) !== workIdentityFor(other, 0),
    workIdentityFor(first, 0) === workIdentityFor(enriched, 0)
  ], [true, true], "raw record identity distinguishes artwork keys and survives display-only enrichment");
});

test("name fallback after an unmatched hash cannot pin or block a later exact correction", { timeout: bounded }, async (t) => {
  const server = routes(t);
  const page = await browser(t, server);
  page.select();
  await page.settled();
  assert.equal(picked(page.state()), hbo.work.id);
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { imdbId: "tt9638527410", kind: "series" } });
  await page.settled();
  assert.deepEqual(server.finds, ["/3/find/tt9638527410"]);
  const missed = page.calls.find(({ body }) => body.hashIdentity && body.record.type === "imdb");
  assert.notEqual(missed.answer.diagnostics?.selection?.identification, "external-id");
  assert.equal(picked(page.state()), hbo.work.id);
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { tmdbId: quiz.work.id, kind: "series" } });
  await page.settled();
  assert.equal(picked(page.state()), quiz.work.id, "only a resolved exact lookup pins the work");
});

test("exact TMDB and IMDb addresses apply the selected episode runtime in both directions", { timeout: bounded }, async (t) => {
  const compatible = {
    ...series(84001, "Long Opening", "2026-12-25", "Opening", 62, [40]),
    imdbId: "tt8400001"
  };
  const incompatible = {
    ...series(84002, "Short Opening", "2026-12-25", "Opening", 40, [62]),
    imdbId: "tt8400002"
  };
  const server = routes(t, [compatible, incompatible]);
  const ask = async (record, extra) => {
    const response = await server.post(IDENTIFY, { record, language: "en-US", ...extra });
    assert.equal(response.statusCode, 200);
    const answer = response.json();
    return [answer.status, picked(answer) ?? null, answer.diagnostics?.selection?.identification ?? null];
  };
  const records = ({ work, imdbId }) => [{ type: "tmdb", id: String(work.id), kind: "tv" }, { type: "imdb", id: imdbId }];
  const accepted = ({ work }) => ["identified", work.id, "external-id"];
  for (const entry of [compatible, incompatible]) {
    for (const record of records(entry)) assert.deepEqual(await ask(record), accepted(entry));
  }
  assert.deepEqual(server.seasonReads, [], "unmeasured exact IDs do not trigger episode reads");

  const measured = { durationSeconds, measuredEpisode: scope };
  const outcomes = [];
  for (const entry of [compatible, incompatible]) {
    for (const record of records(entry)) outcomes.push(await ask(record, measured));
  }
  assert.deepEqual(outcomes, [
    accepted(compatible), accepted(compatible),
    ["not-found", null, null], ["not-found", null, null]
  ], "both direct IDs must accept the compatible 62-minute episode and reject the incompatible 40-minute episode, not their aggregates");
  assert.deepEqual(server.seasonReads.map(([id, season]) => [id, season]), [[84001, 1], [84002, 1]],
    "TMDB and IMDb addressing reuse one exact season read per record");
});

test("a pending exact hash cannot preempt a newer explicit container identity", { timeout: bounded }, async (t) => {
  const switches = [];
  t.mock.method(console, "info", (line) => { if (line.includes("work-switch")) switches.push(line); });
  const stated = series(84003, "Fixture Explicit Series", "2025-01-01", "Container work episode", 62, []);
  const container = { externalIds: { tmdb: { kind: "tv", id: stated.work.id } } };
  const server = routes(t, [hbo, quiz, stated]);
  const page = await browser(t, server, { hold: ({ path, body }) =>
    path === IDENTIFY && (body.hashIdentity || body.container?.externalIds?.tmdb?.id === stated.work.id) });
  page.select();
  await page.settled();
  assert.equal(picked(page.state()), hbo.work.id);
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0 });
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { tmdbId: quiz.work.id, kind: "series" } });
  await page.settled();
  const old = page.calls.find(({ body }) => body.hashIdentity);
  assert.equal(picked(old?.answer), quiz.work.id);
  assert.equal(old.answer.diagnostics.selection.identification, "external-id");

  page.send(MEDIA_INFO_EVENTS.CONTAINER, { selection: 1, fileIndex: 0, container });
  await page.settled();
  const current = page.calls.find(({ body }) => body.container?.externalIds?.tmdb?.id === stated.work.id);
  assert.equal(picked(current?.answer), stated.work.id, "the newer exact route response is ready but has not reached the controller");
  assert.equal(current.answer.diagnostics.selection.identification, "external-id");
  assert.equal(picked(page.state()), hbo.work.id);

  old.deliver();
  await page.settled();
  const whileContainerPending = picked(page.state());
  const switchesWhilePending = switches.length;
  current.deliver();
  await page.settled();
  assert.deepEqual([whileContainerPending, switchesWhilePending, picked(page.state()), switches.length],
    [hbo.work.id, 0, stated.work.id, 1],
    "old hash must not switch or pin the card while the current explicit container response is pending");
});

test("a pending exact hash for the previous file cannot change the active file's catalogue address", {
  timeout: bounded
}, async (t) => {
  const switches = [];
  t.mock.method(console, "info", (line) => { if (line.includes("work-switch")) switches.push(line); });
  const server = routes(t);
  const page = await browser(t, server, { hold: ({ path, body }) => path === IDENTIFY && body.hashIdentity });
  page.send(MEDIA_INFO_EVENTS.SELECTED, { selection: 1, names: [descriptor] });
  page.send(MEDIA_INFO_EVENTS.CONTENTS, { selection: 1,
    contents: { name: "Harry Potter", shape: "series", infoHash, items: [
      { fileIndex: 0, episode: marker }, { fileIndex: 1, episode: { ...marker, episodes: [2] } }
    ] },
    files: [{ index: 0, relativePath: filePath }, { index: 1, relativePath: filePath.replace("E01", "E02") }] });
  await page.settled();
  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 0 });
  page.send(MEDIA_INFO_EVENTS.HASH_IDENTITY, { selection: 1, fileIndex: 0, identity: { tmdbId: quiz.work.id, kind: "series" } });
  await page.settled();
  const old = page.calls.find(({ body }) => body.hashIdentity);
  assert.deepEqual(old?.body.source, { infoHash, fileIndex: 0 });
  assert.equal(picked(old.answer), quiz.work.id);
  assert.equal(old.answer.diagnostics.selection.identification, "external-id");

  page.send(LOADING_EVENTS.FILE_CHOSEN, { fileIndex: 1 });
  await page.settled();
  const before = addressRecord(page.state(), 1);
  assert.equal(before?.id, String(hbo.work.id));
  old.deliver();
  await page.settled();
  assert.deepEqual([addressRecord(page.state(), 1), switches.length], [before, 0],
    "an exact result for file 0 is stale once file 1 of the same selected source is active");
});

test("a bare container date cannot rank a premiere just because the filename is numbered", { timeout: bounded }, async (t) => {
  const older = series(84004, "North Point", "2021-11-28", "One", 62, []);
  const newer = series(84005, "North Point", "2026-12-25", "Another", 62, []);
  const server = routes(t, [older, newer]);
  const ask = async (container) => {
    const response = await server.post(IDENTIFY, bodyFor({ names: ["North.Point.S01E01.mkv"], container }));
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  const bare = await ask({ year: 2026 });
  const typed = await ask({ seriesTitle: "North Point", season: 1, episode: 1, year: 2026, itemYear: 2021 });
  assert.deepEqual([picked(typed), rank(typed, newer.work.id).shares.year], [newer.work.id, 1],
    "the container's own series and numbered episode can scope distinct work and item dates");
  assert.deepEqual([picked(bare), rank(bare, newer.work.id).shares.year], [older.work.id, 0],
    "S01E01 from filename cannot make a bare container date a series premiere year");
});

test("a bare container date cannot become a premiere when the catalogue has no year", { timeout: bounded }, async (t) => {
  const unknown = series(84006, "North Point", "", "One", 62, []);
  const server = routes(t, [unknown]);
  const ask = async (container) => {
    const response = await server.post(IDENTIFY, bodyFor({ names: ["North.Point.S01E01.mkv"], container }));
    assert.equal(response.statusCode, 200);
    const answer = response.json();
    assert.equal(picked(answer), unknown.work.id);
    return answer;
  };
  const bare = { year: 2022 };
  const typed = { ...bare, seriesTitle: "North Point", season: 1, episode: 1, itemYear: 2026 };
  const catalogue = await ask();
  const bareAnswer = await ask(bare);
  const typedAnswer = await ask(typed);
  assert.equal(catalogue.work.normalized.year, null);
  assert.equal(bareAnswer.container.year, bare.year);
  assert.equal(bareAnswer.work.sources.container.year, bare.year);
  assert.deepEqual([typedAnswer.container.year, typedAnswer.container.itemYear], [typed.year, typed.itemYear]);
  assert.deepEqual([typedAnswer.work.normalized.year, typedAnswer.work.normalized.provenance.year], [typed.year, "container"]);
  const shownYear = (container) => workFor({ work: catalogue.work, containers: { 0: container } }, 0).year;
  assert.equal(shownYear(typed), typed.year);

  const warnings = [];
  t.mock.method(console, "info", (line) => { if (/states the year.*the work shown/u.test(line)) warnings.push(line); });
  const page = await browser(t, routes(t, [hbo]));
  page.select();
  await page.settled();
  assert.equal(page.state().work.normalized.year, 2026);
  page.send(MEDIA_INFO_EVENTS.CONTAINER, { selection: 1, fileIndex: 0, container: bare });
  await page.settled();

  assert.deepEqual({
    normalized: bareAnswer.work.normalized.year,
    provenance: bareAnswer.work.normalized.provenance.year,
    shown: shownYear(bare),
    warnings
  }, { normalized: null, provenance: null, shown: null, warnings: [] });
});
