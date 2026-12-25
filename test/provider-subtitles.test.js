import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { SubtitleService, validateSubtitleQuery } from "../services/subtitles/SubtitleService.js";
import { OpenSubtitles } from "../services/subtitles/OpenSubtitles.js";
import { Jimaku } from "../services/subtitles/Jimaku.js";
import { SubtitleProvider } from "../services/subtitles/SubtitleProvider.js";
import { MetadataCache } from "../services/metadata/MetadataCache.js";
import { ProviderHttp, retryAt } from "../services/subtitles/ProviderHttp.js";
import { subtitleVtt } from "../services/subtitles/convert.js";
import { assertLinearTime, seededRandom } from "./fixtures/linear-time.js";
import { filterSubtitleOffers, providerSubtitleLabel, providerSubtitleQuery } from "../public/domain/provider-subtitles.js";
import { ProviderSubtitles } from "../public/components/loading/ProviderSubtitles.js";
import { RequestGate } from "../services/metadata/RequestGate.js";
import * as before from "./fixtures/page-before-linear.js";
import { seeded } from "./fixtures/seeded-input.js";

const query = { kind: "movie", tmdbId: 4935, anilistId: null };
const item = { provider: "fake", id: "1", language: "en", filename: "film.srt" };
const cache = () => new MetadataCache({ budgetBytes: 1024 * 1024, maxEntryBytes: 128 * 1024 });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

test("discovery announces files without downloading and concurrent selections share one download", async () => {
  let searches = 0;
  let downloads = 0;
  const provider = { name: "fake", async search() { searches++; return { status: "complete", items: [item] }; }, async download() {
    downloads++; return { bytes: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nHello\n"), filename: "film.srt" };
  } };
  const service = new SubtitleService({ cache: cache(), providers: [provider] });
  const results = await Promise.all([service.search(query), service.search(query)]);
  assert.equal(searches, 1);
  assert.equal(downloads, 0);
  const token = results[0].providers[0].items[0].token;
  const files = await Promise.all([service.file(token), service.file(token)]);
  assert.equal(downloads, 1);
  assert.equal(files[0].vtt, files[1].vtt);
  assert.match(files[0].vtt, /Hello/u);
  await service.file(token);
  assert.equal(downloads, 1);
  assert.equal((await service.file(`${token}x`)).status, "expired");
});

test("failed discovery is not cached as an absent subtitle and one source cannot remove another", async () => {
  let failed = true;
  const service = new SubtitleService({ cache: cache(), providers: [
    { name: "bad", async search() { if (failed) throw new Error("refused"); return { status: "complete", items: [] }; } },
    { name: "fake", async search() { return { status: "complete", items: [item] }; } }
  ] });
  const first = await service.search(query);
  assert.equal(first.providers[0].status, "unavailable");
  assert.equal(first.providers[1].items.length, 1);
  failed = false;
  assert.equal((await service.search(query)).providers[0].status, "complete");
});

test("subtitle search cache keys include the file hash and fallback filename", async () => {
  const asked = [];
  const service = new SubtitleService({ cache: cache(), providers: [{ name: "fake", async search(query) {
    asked.push([query.fingerprint.hash, query.query]);
    return { status: "complete", items: [] };
  } }] });
  await service.search({ fingerprint: { hash: "0123456789abcdef", size: 200000 }, query: "first film" });
  await service.search({ fingerprint: { hash: "fedcba9876543210", size: 200000 }, query: "second film" });
  assert.deepEqual(asked, [["0123456789abcdef", "first film"], ["fedcba9876543210", "second film"]]);
});

test("movie IDs and episode coordinates are validated independently", () => {
  assert.deepEqual(validateSubtitleQuery(query), query);
  assert.deepEqual(validateSubtitleQuery({ fingerprint: { hash: "0123456789abcdef", size: 200000 } }), {
    tmdbId: null, anilistId: null, fingerprint: { hash: "0123456789abcdef", size: 200000 }
  });
  assert.equal(validateSubtitleQuery({ fingerprint: { hash: "0123456789ABCDEf", size: 200000 } }), null);
  assert.equal(validateSubtitleQuery({ fingerprint: { hash: "0123456789abcdef", size: 1 } }), null);
  assert.equal(validateSubtitleQuery({ tmdbId: 1 }), null);
  assert.equal(validateSubtitleQuery({ kind: "series", tmdbId: 1 }), null);
  assert.equal(validateSubtitleQuery({ kind: "movie", tmdbId: "1" }), null);
  assert.equal(validateSubtitleQuery({ kind: "series", anilistId: 1, anilistEpisode: -1 }), null);
});

test("provider queries use matched TMDB episodes and never transfer their numbers to AniList", () => {
  const fingerprint = { hash: "0123456789abcdef", size: 200000 };
  const state = { work: { normalized: { kind: "series" }, sources: { tmdb: { tmdbId: 1 }, anilist: { id: 2 } } }, episodes: { 0: { season: 2, episodes: [{ number: 4 }], part: null } }, markers: { 0: { episodes: [16] } }, fingerprints: { 0: fingerprint } };
  assert.deepEqual(providerSubtitleQuery(state, 0), { kind: "series", tmdbId: 1, anilistId: null, fingerprint, season: 2, episode: 4 });
  state.episodes[0].episodes.push({ number: 5 });
  assert.deepEqual(providerSubtitleQuery(state, 0), { fingerprint });
  delete state.work.sources.tmdb;
  assert.deepEqual(providerSubtitleQuery(state, 0), { kind: "series", tmdbId: null, anilistId: 2, fingerprint, anilistEpisode: 16 });
  state.markers[0].special = true;
  assert.deepEqual(providerSubtitleQuery(state, 0), { fingerprint });
});

test("a fingerprint alone searches providers before metadata has identified the work", () => {
  const fingerprint = { hash: "0123456789abcdef", size: 200000 };
  assert.deepEqual(providerSubtitleQuery({ fingerprints: { 2: fingerprint }, files: { 2: { relativePath: "Movies/Cowboy.Bebop.2021.mkv" } } }, 2), {
    fingerprint, query: "cowboy bebop 2021"
  });
  assert.equal(providerSubtitleQuery({ fingerprints: { 2: { hash: "bad", size: 200000 } } }, 2), null);
});

test("provider track labels keep language but omit release and verification metadata", () => {
  const label = providerSubtitleLabel({ provider: "opensubtitles", language: "en", release: "release", hashMatch: true,
    identity: { title: "Cowboy Bebop", year: 2021 } });
  assert.equal(label, "English");
  assert.equal(providerSubtitleLabel({ provider: "opensubtitles", language: "en", eligibility: "unknown", fps: 25 }), "English");
  assert.equal(providerSubtitleLabel({ provider: "opensubtitles", language: "ea" }), "Spanish (Latin America)");
  assert.equal(providerSubtitleLabel({ provider: "opensubtitles", language: "zh-ca" }), "Chinese (Cantonese)");
});

test("an exact hash identity is published after discovery returns without waiting in the caller", async () => {
  const target = new EventTarget();
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  globalThis.document = target;
  let resolveSearch;
  globalThis.fetch = () => new Promise(resolve => { resolveSearch = resolve; });
  try {
    const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
    const fingerprint = { hash: "0123456789abcdef", size: 200000 };
    const found = [];
    target.addEventListener(MEDIA_INFO_EVENTS.HASH_IDENTITY, event => found.push(event.detail));
    const subtitles = new ProviderSubtitles(() => {});
    target.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHANGED, { detail: {
      selection: 4, fingerprints: { 0: fingerprint }, files: { 0: { relativePath: "Film.2025.mkv" } }
    } }));
    assert.equal(subtitles.start(0), undefined);
    assert.deepEqual(found, [], "starting the subtitle query does not wait for OpenSubtitles");
    resolveSearch(Response.json({ providers: [{ provider: "opensubtitles", status: "complete", items: [
      { provider: "opensubtitles", language: "en", hashMatch: true, eligibility: "suitable",
        identity: { kind: "movie", tmdbId: 1062722, title: "Film", year: 2025 } }
    ] }] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(found, [{ selection: 4, fileIndex: 0, identity: { kind: "movie", tmdbId: 1062722, title: "Film", year: 2025 } }]);
  } finally {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  }
});

test("a known but potentially wrong metadata ID does not constrain the separate hash identity search", async () => {
  const target = new EventTarget();
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  globalThis.document = target;
  const searches = [];
  globalThis.fetch = (url, init) => new Promise(resolve => searches.push({ url, body: JSON.parse(init.body), resolve }));
  try {
    const { MEDIA_INFO_EVENTS } = await import("../public/shared/events.js");
    const fingerprint = { hash: "0123456789abcdef", size: 200000 };
    const found = [];
    target.addEventListener(MEDIA_INFO_EVENTS.HASH_IDENTITY, event => found.push(event.detail));
    const subtitles = new ProviderSubtitles(() => {});
    target.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHANGED, { detail: {
      selection: 5, work: { normalized: { kind: "movie" }, sources: { tmdb: { tmdbId: 377, identification: "scored" } } },
      fingerprints: { 0: fingerprint }, files: { 0: { relativePath: "Film.2025.mkv" } }
    } }));
    subtitles.start(0);
    assert.equal(searches.length, 2, "subtitle offers and identity evidence start independently");
    assert.ok(searches.some(search => JSON.stringify(search.body).includes('"tmdbId":377')));
    assert.ok(searches.some(search => JSON.stringify(search.body) === JSON.stringify({ fingerprint })));
    const subtitleSearch = searches.find(search => search.body.tmdbId === 377);
    subtitleSearch.resolve(Response.json({ providers: [{ provider: "opensubtitles", items: [
      { provider: "opensubtitles", language: "en", hashMatch: true, identity: { kind: "movie", tmdbId: 377 } }
    ] }] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(found, [], "a TMDB-constrained subtitle result is not used as independent identity evidence");
    const identitySearch = searches.find(search => search.body.tmdbId === undefined);
    identitySearch.resolve(Response.json({ providers: [{ provider: "opensubtitles", items: [
      { provider: "opensubtitles", language: "en", hashMatch: true, identity: { kind: "movie", tmdbId: 23437 } }
    ] }] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(found.map(answer => answer.identity.tmdbId), [23437]);
  } finally {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  }
});

test("subtitle eligibility filters incompatible offers per language and keeps unknown fallback", () => {
  const offers = [
    { id: "en-good", language: "en", eligibility: "suitable" },
    { id: "en-same-label", language: "en", release: "same release label", eligibility: "suitable" },
    { id: "en-same-label-again", language: "en", release: "same release label", eligibility: "suitable" },
    { id: "en-unknown", language: "en", eligibility: "unknown" },
    { id: "en-wrong", language: "en", eligibility: "incompatible" },
    { id: "ru-unknown", language: "ru", eligibility: "unknown" },
    { id: "ru-wrong", language: "ru", eligibility: "incompatible" },
    { id: "fr-wrong", language: "fr", eligibility: "incompatible" }
  ];
  assert.deepEqual(filterSubtitleOffers(offers), {
    items: [offers[0], offers[1], offers[2], offers[3], offers[5]], excludedLanguages: ["fr"]
  });
});

test("OpenSubtitles and Jimaku extend the shared provider contract", () => {
  assert.ok(new OpenSubtitles({ key: "fake" }) instanceof SubtitleProvider);
  assert.ok(new Jimaku({ key: "fake" }) instanceof SubtitleProvider);
});

test("OpenSubtitles episode lookup sends the parent ID and does not offer a multi-CD part", async () => {
  let address;
  const provider = new OpenSubtitles({ key: "fake", fetch: async url => {
    address = url;
    return json({ total_pages: 1, data: [{ attributes: { language: "en", files: [{ file_id: 7, file_name: "a.srt" }] } }, { attributes: { language: "ru", files: [{ file_id: 8 }, { file_id: 9 }] } }] });
  } });
  const result = await provider.search({ kind: "series", tmdbId: 99, season: 2, episode: 3 });
  assert.equal(address.searchParams.get("parent_tmdb_id"), "99");
  assert.equal(address.searchParams.get("season_number"), "2");
  assert.equal(address.searchParams.get("episode_number"), "3");
  assert.equal(address.searchParams.has("page"), false);
  assert.equal(address.search, "?episode_number=3&parent_tmdb_id=99&season_number=2&type=episode");
  assert.equal(result.items.length, 1);
});

test("OpenSubtitles searches by file hash and exposes exact-match identity evidence", async () => {
  let address;
  const provider = new OpenSubtitles({ key: "fake", fetch: async url => {
    address = url;
    return json({ total_pages: 1, data: [{ attributes: {
      language: "en", moviehash_match: true, release: "Cowboy Bebop 2021",
      feature_details: { feature_type: "Episode", parent_tmdb_id: 84469, parent_imdb_id: 1267295, parent_title: "Cowboy Bebop", season_number: 1, episode_number: 1, year: 2021 },
      files: [{ file_id: 7, file_name: "episode.srt" }]
    } }] });
  } });
  const result = await provider.search({ fingerprint: { hash: "0123456789abcdef", size: 200000 }, query: "cowboy bebop 2021" });
  assert.equal(address.searchParams.get("moviehash"), "0123456789abcdef");
  assert.equal(address.searchParams.get("query"), "cowboy bebop 2021");
  assert.equal(address.searchParams.has("type"), false);
  assert.equal(result.items[0].hashMatch, true);
  assert.equal(result.items[0].eligibility, "suitable");
  assert.deepEqual(result.items[0].identity, {
    kind: "series", tmdbId: 84469, imdbId: "tt1267295", title: "Cowboy Bebop", season: 1, episode: 1
  });
});

test("OpenSubtitles discovery keeps useful menu metadata without downloading subtitle files", async () => {
  let requests = 0;
  const provider = new OpenSubtitles({ key: "fake", fetch: async () => {
    requests++;
    return json({ total_pages: 1, data: [{ attributes: {
      language: "en", release: "Movie.2025.WEB-DL", hearing_impaired: true,
      foreign_parts_only: false, ai_translated: true, machine_translated: false,
      download_count: 12,
      upload_date: "2025-03-13T00:50:01Z", uploader: { name: "oakislandtk" },
      comments: "arbitrary comment must not become a subtitle label",
      files: [{ file_id: 7, file_name: "Movie.2025.eng.srt" }]
    } }] });
  } });
  const result = await provider.search({ kind: "movie", tmdbId: 123 });
  assert.equal(requests, 1);
  assert.deepEqual(result.items[0], {
    provider: "opensubtitles", id: "7", language: "en", filename: "Movie.2025.eng.srt",
    release: "Movie.2025.WEB-DL", hearingImpaired: true, forced: false, downloads: 12, rating: 0,
    aiTranslated: true, machineTranslated: false, uploaderName: "oakislandtk", uploadDate: "2025-03-13T00:50:01Z"
  });
});

test("an OpenSubtitles association without an exact hash match is not identity evidence", async () => {
  const provider = new OpenSubtitles({ key: "fake", fetch: async () => json({ total_pages: 1, data: [{ attributes: {
    language: "en", moviehash_match: false, feature_details: { feature_type: "Movie", tmdb_id: 377 }, files: [{ file_id: 7 }]
  } }] }) });
  const result = await provider.search({ fingerprint: { hash: "0123456789abcdef", size: 200000 } });
  assert.equal(result.items[0].hashMatch, undefined);
  assert.equal(result.items[0].eligibility, "unknown");
  assert.equal(result.items[0].identity, undefined);
});

test("429 pauses shared provider requests and Retry-After dates are respected", async () => {
  let calls = 0;
  const http = new ProviderHttp({ origin: "https://example.com", headers: {}, fetch: async () => { calls++; return json({}, 429, { "retry-after": "30" }); } });
  await assert.rejects(http.json("/search"));
  await assert.rejects(http.json("/download", {}));
  assert.equal(calls, 1);
  assert.ok(http.gate.pausedUntil > Date.now());
  assert.equal(retryAt(new Headers({ "retry-after": "Thu, 01 Jan 1970 00:02:00 GMT" }), 0), 120000);
  assert.equal(retryAt(new Headers({ "x-ratelimit-reset-after": "2.5" }), 1000), 3500);
});

test("selected downloads precede waiting searches without interrupting an active request", async () => {
  const gate = new RequestGate({ concurrency: 1, perSecond: Infinity, queueLimit: 4 });
  const order = [];
  let finish;
  const first = gate.run(() => new Promise(resolve => { finish = resolve; }), { deadlineAt: Date.now() + 1000 });
  await Promise.resolve();
  const search = gate.run(async () => { order.push("search"); }, { deadlineAt: Date.now() + 1000 });
  const download = gate.run(async () => { order.push("download"); }, { deadlineAt: Date.now() + 1000, priority: 1 });
  finish();
  await Promise.all([first, search, download]);
  assert.deepEqual(order, ["download", "search"]);
});

test("download redirects cannot send a request or API credentials to an unrelated host", async () => {
  const requests = [];
  const http = new ProviderHttp({ origin: "https://jimaku.cc", headers: { Authorization: "private" }, fetch: async (url, options) => {
    requests.push({ url, options }); return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
  } });
  await assert.rejects(http.file("https://jimaku.cc/file.srt", ["jimaku.cc"]));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.headers.Authorization, undefined);
});

test("SRT and declared ASS columns preserve timestamps, line breaks and literal text", () => {
  const srt = subtitleVtt(Buffer.from("1\n00:00:01,250 --> 00:00:02,500\n<hello> & bye\n"), "a.srt");
  assert.match(srt, /00:00:01\.250 --> 00:00:02\.500/u);
  assert.match(srt, /&lt;hello&gt; &amp; bye/u);
  const ass = subtitleVtt(Buffer.from("[Events]\nFormat: End, Start, Text\nDialogue: 0:00:02.50,0:00:01.25,{\\i1}Hello\\NWorld, yes\n"), "a.ass");
  assert.match(ass, /00:00:01\.250 --> 00:00:02\.500/u);
  assert.match(ass, /Hello\nWorld, yes/u);
  assert.throws(() => subtitleVtt(Buffer.from("not a subtitle"), "a.srt"));
});


test("confirmed movie IMDb identities reach OpenSubtitles without reusing empty TMDB results", async () => {
  const addresses = [];
  const provider = new OpenSubtitles({ key: "fake", fetch: async url => {
    addresses.push(url.search);
    return json({ total_pages: 1, data: url.searchParams.has("imdb_id") ? [{ attributes: {
      language: "en", feature_details: { imdb_id: 1312221, tmdb_id: null }, files: [{ file_id: 7, file_name: "film.srt" }]
    } }] : [] });
  } });
  const state = { work: { normalized: { kind: "movie" }, sources: { tmdb: { tmdbId: 1062722, imdbId: "tt1312221" } } } };
  const confirmed = providerSubtitleQuery(state, 0);
  assert.equal(confirmed.imdbId, "tt1312221");
  assert.deepEqual(validateSubtitleQuery(confirmed), confirmed);
  assert.equal(validateSubtitleQuery({ ...confirmed, imdbId: "https://example.com" }), null);
  const service = new SubtitleService({ cache: cache(), providers: [provider] });
  assert.equal((await service.search({ ...query, tmdbId: 1062722 })).providers[0].items.length, 0);
  assert.equal((await service.search(confirmed)).providers[0].items.length, 1);
  assert.equal((await service.search(confirmed)).providers[0].items.length, 1);
  assert.deepEqual(addresses, ["?tmdb_id=1062722&type=movie", "?imdb_id=1312221&type=movie"]);
});


test("OpenSubtitles receives numeric IMDb IDs without redirect-producing leading zeros", async () => {
  let address;
  const provider = new OpenSubtitles({ key: "fake", fetch: async url => {
    address = url;
    return json({ total_pages: 1, data: [] });
  } });
  await provider.search({ kind: "movie", tmdbId: 1368, imdbId: "tt0083944" });
  assert.equal(address.search, "?imdb_id=83944&type=movie");
});

const assFile = (body) => Buffer.from(`[Events]\n${body}\n`);
const assDialogue = (...lines) => assFile(`Format: Start, End, Text\n${lines.join("\n")}`);
const cueOf = (text, second = 1) => `Dialogue: 0:00:0${second}.00,0:00:0${second + 1}.00,${text}`;
const convertAss = (bytes) => subtitleVtt(bytes, "film.ass");

test("a drawing check over a long run of opening braces takes time in proportion to it", () => {
  assertLinearTime(convertAss, (n) => assDialogue(cueOf(`${"{".repeat(n)}}`), cueOf("plain", 3)), 2_000);
});

test("removing override blocks from a long unclosed run takes time in proportion to it", () => {
  assertLinearTime(convertAss, (n) => assDialogue(cueOf(`${"{".repeat(n)}a`)), 2_000);
});

test("a long Format line with many dialogue lines converts in time in proportion to them", () => {
  assertLinearTime(convertAss, (n) => assFile([
    `Format: ${"x,".repeat(n / 2)}start,end,text`,
    ...Array(n / 2).fill("Dialogue:"),
    `Dialogue: ${",".repeat(n / 2)}0:00:01.00,0:00:02.00,hello`
  ].join("\n")), 4_000);
});

test("override blocks, drawings and unclosed braces give the cues they gave", () => {
  const rows = [
    ["{\\an8}top {\\i1}words{\\i0}", "top words"],
    ["x{\\pos(1,2)}y", "xy"],
    ["{\\p0}kept", "kept"],
    ["open {never closed", "open {never closed"],
    ["a}b{c}d", "a}bd"],
    ["{a{b}c", "c"],
    ["{\\p1}m 0 0 l 10{\\p0}", null],
    ["{\\p1 never closed", null],
    ["{{\\p1}tail", null],
    ["}{\\p4", null]
  ];
  for (const [text, shown] of rows) {
    const vtt = convertAss(assDialogue(cueOf(text), cueOf("after", 3)));
    const first = shown === null ? "" : `00:00:01.000 --> 00:00:02.000\n${shown}\n\n`;
    assert.equal(vtt, `WEBVTT\n\n${first}00:00:03.000 --> 00:00:04.000\nafter\n`, text);
  }
});

test("columns are found by name at every Format line", () => {
  const vtt = convertAss(assFile([
    "Format: End, Start, start, Text",
    "Dialogue: 0:00:02.00,0:00:01.00,0:00:09.00,first",
    "Format: Start, End, Text",
    "Dialogue: 0:00:03.00,0:00:04.00,second"
  ].join("\n")));
  assert.equal(vtt, "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst\n\n00:00:03.000 --> 00:00:04.000\nsecond\n");
  assert.throws(() => convertAss(assFile("Format: End, Text\nDialogue: 0:00:02.00,x")), /no supported text cues/u);
});

/** The ASS conversion as it was before the change. */
function previousAss(text) {
  const cues = [];
  let columns = null;
  let events = false;
  for (const line of text.split("\n")) {
    if (/^\s*\[.*\]\s*$/u.test(line)) { events = /^\s*\[Events\]\s*$/iu.test(line); continue; }
    if (!events) continue;
    if (/^\s*Format:/iu.test(line)) { columns = line.split(":").slice(1).join(":").split(",").map(c => c.trim().toLowerCase()); continue; }
    if (!columns || !/^\s*Dialogue:/iu.test(line) || columns.at(-1) !== "text") continue;
    const fields = line.replace(/^\s*Dialogue:/iu, "").split(",");
    const start = fields[columns.indexOf("start")]?.trim();
    const end = fields[columns.indexOf("end")]?.trim();
    if (!/^\d+:\d{2}:\d{2}\.\d{1,2}$/u.test(start ?? "") || !/^\d+:\d{2}:\d{2}\.\d{1,2}$/u.test(end ?? "")) continue;
    const stamp = t => { const [h, m, s] = t.split(":"); return `${h.padStart(2, "0")}:${m}:${s.padEnd(6, "0")}`; };
    const raw = fields.slice(columns.length - 1).join(",");
    if (/\{[^}]*\\p[1-9]/u.test(raw)) continue;
    const clean = raw.replace(/\{[^}]*\}/gu, "").replace(/\\[Nn]/gu, "\n").replace(/\\h/gu, " ");
    const escaped = clean.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
    if (clean.trim()) cues.push(`${stamp(start)} --> ${stamp(end)}\n${escaped}`);
  }
  return cues.length ? `WEBVTT\n\n${cues.join("\n\n")}\n` : "no cues";
}

test("generated ASS files convert as they did before", () => {
  const { below, pick, text } = seededRandom(583);
  const parts = ["{", "{", "}", "}", "\\", "p", "P", "0", "1", "9", "\\p", "\\p1", "\\p0", "{\\p1}", "{\\an8}",
    "\\N", "\\n", "\\h", ",", ":", "a", " ", "&", "<", ">", "[", "]", "start", "end", "text", "Format:", "Dialogue:"];
  const names = ["Layer", "Start", " end ", "End", "start", "Style", "TEXT", "x", ""];
  const times = ["0:00:01.00", "0:00:02.5", "12:34:56.78", " 0:00:03.00 ", "1:2", ""];
  let converted = 0;
  let refused = 0;
  for (let file = 0; file < 3_000; file += 1) {
    const lines = ["[Events]"];
    let columns = [];
    for (let count = below(8) + 1; count > 0; count -= 1) {
      if (!columns.length || below(5) === 0) {
        columns = Array.from({ length: below(4) }, () => pick(names));
        if (below(5) > 0) columns.splice(below(columns.length + 1), 0, "Start");
        if (below(5) > 0) columns.splice(below(columns.length + 1), 0, "End");
        if (below(8) > 0) columns.push("Text");
        lines.push(`${pick(["Format:", "  format:", "FORMAT: "])}${columns.join(",")}`);
      }
      const fields = columns.slice(0, -1).map((name) => (/start|end/iu.test(name) ? pick(times) : pick(["", "0", "Default"])));
      if (below(10) === 0) fields.pop();
      lines.push(`${pick(["Dialogue:", " dialogue: ", "Comment:"])}${[...fields, text(parts, 10)].join(",")}`);
      if (below(20) === 0) lines.push(pick(["[V4+ Styles]", "[Events]", "junk"]));
    }
    const source = lines.join("\n");
    const expected = previousAss(source);
    let actual;
    try {
      actual = convertAss(Buffer.from(source));
      converted += 1;
    } catch (error) {
      assert.match(error.message, /no supported text cues/u);
      actual = "no cues";
      refused += 1;
    }
    assert.equal(actual, expected, source);
  }
  assert.ok(converted > 0 && refused > 0, `${converted} converted, ${refused} without cues`);
});

test("generated braces and line ends lose the override blocks the old expression removed", () => {
  const { text } = seededRandom(5831);
  // U+2028 and U+2029 end a line inside one Dialogue text; a line feed ends the text itself.
  const parts = ["{", "{", "}", "}", "a", "b", " ", "\u2028", "\u2029", "\n"];
  let openAfterLastClose = 0;
  for (let file = 0; file < 3_000; file += 1) {
    const body = text(parts, 30);
    const source = assDialogue(cueOf(body), cueOf("after", 3));
    if (body.lastIndexOf("{") > body.lastIndexOf("}")) openAfterLastClose += 1;
    assert.equal(convertAss(source), previousAss(source.toString("utf8")), JSON.stringify(body));
  }
  assert.ok(openAfterLastClose > 0);
});

/** The largest subtitle file the download route reads (`ProviderHttp.file`). */
const FILE_LIMIT = 4 * 1024 * 1024;

/**
 * Run in its own process, so that the peak of its memory is that of one conversion. The file is one ASS dialogue
 * text that repeats `unit` up to the route's limit.
 */
const CONVERT_AT_LIMIT = `
  import { existsSync, readFileSync } from "node:fs";
  const [moduleUrl, size, unit] = process.argv.slice(1);
  const { subtitleVtt } = await import(moduleUrl);
  const head = "[Events]\\nFormat: Start, End, Text\\nDialogue: 0:00:01.00,0:00:02.00,";
  const tail = "\\nDialogue: 0:00:03.00,0:00:04.00,plain\\n";
  const bytes = Buffer.alloc(Number(size));
  bytes.fill(unit);
  bytes.write(head, 0);
  bytes.write(tail, bytes.length - tail.length);
  subtitleVtt(bytes, "film.ass");
  // Linux carries maxRSS over exec, so there it starts at the resident memory of this test file's process, which
  // would hide a smaller peak of the child. VmHWM belongs to the child's own memory. Both are in KiB.
  const peak = existsSync("/proc/self/status")
    ? /^VmHWM:\\s*(\\d+) kB/mu.exec(readFileSync("/proc/self/status", "utf8"))[1]
    : process.resourceUsage().maxRSS;
  process.stdout.write(String(peak));
`;

function peakMib(unit) {
  const child = spawnSync(process.execPath, [
    "--input-type=module", "--eval", CONVERT_AT_LIMIT,
    new URL("../services/subtitles/convert.js", import.meta.url).href, String(FILE_LIMIT), unit
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(child.status, 0, `${child.signal ?? child.status}: ${child.stderr?.slice(-2000)}`);
  return Number(child.stdout) / 1024;
}

function assertPeakNearPlainText(unit, mostAddedMib) {
  const plain = peakMib("a");
  const peak = peakMib(unit);
  assert.ok(peak - plain < mostAddedMib,
    `${JSON.stringify(unit)} peaked at ${Math.round(peak)} MiB, a plain text of the same length at ${Math.round(plain)} MiB`);
}

// Measured 2026-12-25 on an Apple M5 Pro, 5 runs each, peak in MiB, on macOS with Node 24.23.0 and in Linux with Node
// 24.22.3 (design.md S2 has the table of the replacements). `{}` repeated: plain text 55 and 62, the code 57 and 68,
// with a replacement callback per match 344 to 345 and 338 to 339. The bound is the geometric mean of the most the code
// adds to the plain text, 6, and the least the callback adds, 276.
test("converting a file of empty override blocks takes memory near that of plain text", () => {
  assertPeakNearPlainText("{}", 40);
});

// `}` repeated, same measurement: plain text 55 and 62, the code 58 to 59 and 70, with a drawing check that splits the
// text at every `}` 118 to 119 and 114. The bound is half of the 63 the split adds to the plain text on macOS; in Linux
// the split adds 52 and the code 8.
test("converting a file of closing braces takes memory near that of plain text", () => {
  assertPeakNearPlainText("}", 32);
});

test("200,000 offers of one language are filtered without throwing (torrent-tv/meta#584)", () => {
  for (const eligibility of ["suitable", "unknown"]) {
    const offers = Array.from({ length: 200_000 }, (_value, id) => ({ id, language: "en", eligibility }));
    assert.equal(filterSubtitleOffers(offers).items.length, 200_000, eligibility);
  }
});

test("generated offers are filtered as before", () => {
  const random = seeded(584_017);
  for (let round = 0; round < 5_000; round += 1) {
    const offers = random.list(8, (id) => ({
      id,
      language: random.pick(["en", "ru", "de", undefined, 3]),
      eligibility: random.pick(["suitable", "incompatible", "unknown", undefined])
    }));
    assert.deepEqual(filterSubtitleOffers(offers), before.filterSubtitleOffers(offers), JSON.stringify(offers));
  }
});
