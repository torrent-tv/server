/**
 * @file Reading release names, and deciding which work they identify.
 *
 * The names are from the survey collection (`Dropbox/trn`); the search answers
 * are built by hand to reach each rule.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { parseReleaseName } from "../services/metadata/release-name.js";
import { decideIdentity } from "../services/metadata/identification.js";
import { rankCandidates } from "../services/metadata/candidate-score.js";
import { normalizeTitle } from "../services/metadata/title.js";
import { assertLinearTime, seededRandom } from "./fixtures/linear-time.js";

test("two spellings of one title compare equal", () => {
  assert.equal(normalizeTitle("Agatha Christie`s Poirot"), normalizeTitle("Agatha Christie's Poirot"));
  assert.equal(normalizeTitle("Nausicaa of the Valley of the Wind"), normalizeTitle("Nausicaä of the Valley of the Wind"));
  assert.equal(normalizeTitle("One,Two,Buckle.My.Shoe"), normalizeTitle("One, Two, Buckle My Shoe"));
  assert.equal(normalizeTitle("Curtain.Poirot's.Last.Case"), normalizeTitle("Curtain: Poirot's Last Case"));
});

test("a Cyrillic and a Latin title with nothing between them are two titles", () => {
  const name = parseReleaseName("Пуаро_Агаты_Кристи_Agatha_Christie`s_Poirot_Сезон_1_13_из_13_Серии.torrent");
  assert.deepEqual(name.titles, ["Пуаро Агаты Кристи", "Agatha Christie`s Poirot"]);
  assert.equal(name.seriesEvidence, true);
});

test("a span of years is a series and its first year is the one compared", () => {
  const name = parseReleaseName("Poirot.1989-2013.hdrip_[teko]");
  assert.deepEqual(name.titles, ["Poirot"]);
  assert.deepEqual(name.years, { from: 1989, to: 2013 });
  assert.equal(name.seriesEvidence, true);
});

test("titles, the year and TV are read from a tracker's bracketed name", () => {
  const name = parseReleaseName(
    "Скитальцы (ТВ-1) Drifters Заблудшие [TV] [12 из 12] [RUS(ext), JAP+Sub] [2016, приключения, комедия, фэнтези, WEBRip] [1080p] [rutracker-5323242].torrent"
  );
  assert.deepEqual(name.titles, ["Скитальцы", "Drifters", "Заблудшие"]);
  assert.deepEqual(name.years, { from: 2016, to: 2016 });
  assert.equal(name.seriesEvidence, true);
});

test("digits stay with the title they follow", () => {
  const name = parseReleaseName("Микки 17 Mickey 17 (Пон Джун-хо Bong Joon-ho) [2025, США, фантастика] Dub (Профессиона [rutracker-6712626].torrent");
  assert.deepEqual(name.titles, ["Микки 17", "Mickey 17"]);
  assert.equal(name.years.from, 2025);
});

test("the title ends at the year, and a sequel's number is part of it", () => {
  assert.deepEqual(parseReleaseName("Despicable.Me.4.2024.1080p.BluRay.x264-EniaHD").titles, ["Despicable Me 4"]);
  assert.deepEqual(parseReleaseName("Moana.2.2024.720p.BluRay.DD.5.1.x264-MegaPeer").titles, ["Moana 2"]);
  assert.deepEqual(parseReleaseName("A.Nightmare.on.Elm.Street.1080p.rus.LostFilm.TV.mkv").titles, ["A Nightmare on Elm Street"]);
  assert.equal(parseReleaseName("A.Nightmare.on.Elm.Street.1080p.rus.LostFilm.TV.mkv").years, null);
});

test("parenthesized original-language titles survive while numeric filenames do not", () => {
  const rosebud = parseReleaseName("Бутон розы (Rosebud).BDRip1080p.by ExKinoRay & Shkiper.mkv");
  assert.ok(rosebud.titles.includes("Бутон розы"));
  assert.ok(rosebud.titles.includes("Rosebud"));
  assert.deepEqual(parseReleaseName("00000.torrent").titles, []);
  assert.deepEqual(parseReleaseName("VIDEO_TS").titles, []);
  assert.deepEqual(parseReleaseName("VTS_01_1.VOB").titles, []);
});

test("a same-script parenthesized cast credit is not added as a title", () => {
  const name = parseReleaseName("Стрелок (Джон Форд).1950.BDRip.mkv");
  assert.deepEqual(name.titles.slice(0, 1), ["Стрелок"]);
  assert.ok(!name.titles.includes("Джон Форд"));
});

/**
 * @param {"tv" | "movie"} kind
 * @param {string} query
 * @param {Array<[number, string, number | null]>} results
 * @param {"complete" | "capped" | "failed"} [status]
 */
const search = (kind, query, results, status = "complete") => ({
  kind,
  query: normalizeTitle(query),
  status,
  results: results.map(([id, name, year]) => ({ id, name, originalName: name, year }))
});

test("one exact title in a complete search is identified", () => {
  const identity = decideIdentity({
    searches: [
      search("tv", "Agatha Christie's Poirot", [[790, "Agatha Christie's Poirot", 1989], [47134, "Agatha Christie's Great Detectives Poirot and Marple", 2004]]),
      search("tv", "Poirot", [[1, "Loriot", 1976]])
    ],
    statedYears: [1989]
  });
  assert.equal(identity.status, "identified");
  assert.equal(identity.candidates[0].tmdbId, 790);
});

test("a title that begins with the searched one by a whole word is a candidate, another word is not", () => {
  const identity = decideIdentity({ searches: [search("movie", "Superman", [[9, "Superman Returns", 2006], [10, "Supermanic", 2010]])] });
  assert.equal(identity.status, "identified");
  assert.equal(identity.candidates[0].tmdbId, 9);
  assert.equal(identity.candidates[0].titleMatch, "prefix");
  assert.equal(decideIdentity({ searches: [search("movie", "Wall", [[1, "Wallace", 1990]])] }).status, "not-found");
});

test("an exact title outscores a title that only begins with the searched one", () => {
  const { candidates } = decideIdentity({ searches: [search("movie", "Alien", [[2, "Alien Resurrection", 1997], [1, "Alien", 1979]])] });
  assert.equal(rankCandidates(candidates, new Map(), {})[0].tmdbId, 1);
});

test("a remake is two candidates, and the stated year scores the right one first", () => {
  const results = [[1, "A Nightmare on Elm Street", 1984], [2, "A Nightmare on Elm Street", 2010]];
  const identity = decideIdentity({ searches: [search("movie", "A Nightmare on Elm Street", results)] });
  assert.equal(identity.status, "ambiguous");
  assert.equal(rankCandidates(identity.candidates, new Map(), { statedYears: [2010] })[0].tmdbId, 2);
  // Nothing tells them apart: the provider's order stands.
  assert.equal(rankCandidates(identity.candidates, new Map(), {})[0].tmdbId, 1);
});

test("the stated year ranks candidates without excluding a different year", () => {
  const candidates = [
    { kind: "movie", tmdbId: 1, title: "Title", year: 1984, titleMatch: "exact", order: 0 },
    { kind: "movie", tmdbId: 2, title: "Title: Recut", year: 2025, titleMatch: "prefix", order: 1 }
  ];
  const ranked = rankCandidates(candidates, new Map(), { statedYears: [2025] });
  assert.equal(ranked[0].tmdbId, 2);
  assert.equal(ranked[1].contradiction, null);
  assert.equal(rankCandidates(candidates, new Map(), { statedYears: [2024] })[0].tmdbId, 2, "a one-year catalogue difference remains eligible");
});

test("a series filename year is not compared with the series premiere year", () => {
  const candidate = { kind: "tv", tmdbId: 1, title: "Series", year: 2015, titleMatch: "exact", order: 0 };
  const [ranked] = rankCandidates([candidate], new Map(), { statedYears: [2018], series: true });
  assert.equal(ranked.shares.year, 0);
  assert.equal(ranked.contradiction, null);
});

test("a runtime far below the measured file duration is a contradiction", () => {
  const candidates = [
    { kind: "movie", tmdbId: 1, title: "Title", year: 2025, titleMatch: "exact", order: 0 },
    { kind: "movie", tmdbId: 2, title: "Title", year: 2025, titleMatch: "exact", order: 1 }
  ];
  const records = new Map([["movie:1", { runtimeSeconds: 3600 }], ["movie:2", { runtimeSeconds: 7200 }]]);
  const ranked = rankCandidates(candidates, records, { durationSeconds: 7200 });
  assert.equal(ranked[0].tmdbId, 2);
  assert.equal(ranked[1].contradiction, "runtime-mismatch");
});

test("the score combines localized title, release count and exact episode-title evidence", () => {
  const candidates = [
    { kind: "tv", tmdbId: 1, title: "Drifters", year: 2016, titleMatch: "exact", order: 0 },
    { kind: "tv", tmdbId: 2, title: "Drifters", year: 2016, titleMatch: "exact", order: 1 }
  ];
  const records = new Map([
    ["tv:1", { seasons: [{ number: 1, episodeCount: 12 }], totalEpisodeCount: 12, russianTitle: "Скитальцы", episodeTitles: ["First encounter", "Second encounter"] }],
    ["tv:2", { seasons: [{ number: 1, episodeCount: 12 }], totalEpisodeCount: 24, russianTitle: "Дрифтеры", episodeTitles: ["Pilot"] }]
  ]);
  const [best, next] = rankCandidates(candidates, records, {
    russianTitles: ["Скитальцы"], releaseEpisodeCount: 12,
    highestEpisode: new Map([[1, 12]]), episodeTitles: ["First.encounter", "Second.encounter"]
  });
  assert.equal(best.tmdbId, 1);
  assert.deepEqual(best.shares, { title: 1, year: 0, runtime: 0, episodes: 1, russianTitle: 1, releaseCount: 1, episodeTitles: 1, language: 0 });
  assert.equal(next.shares.releaseCount, 0.5);
  assert.equal(next.shares.episodeTitles, 0);
});

test("contradictory candidates sort after every consistent candidate", () => {
  const candidates = [
    { kind: "movie", tmdbId: 1, title: "Title", year: 2000, titleMatch: "exact", order: 0 },
    { kind: "tv", tmdbId: 2, title: "Title", year: 2000, titleMatch: "exact", order: 1 }
  ];
  const ranked = rankCandidates(candidates, new Map(), { series: true });
  assert.equal(ranked[0].tmdbId, 2);
  assert.equal(ranked[1].contradiction, "film-for-episodes");
});

test("a missing catalogue date does not exclude an exact title", () => {
  const identity = decideIdentity({ searches: [search("tv", "The Continental", [[19069, "The Continental", null]])], statedYears: [] });
  assert.equal(identity.status, "identified");
});

test("a differing year does not exclude the only exact title", () => {
  const results = [[1, "Title", 2016]];
  assert.equal(decideIdentity({ searches: [search("movie", "Title", results)], statedYears: [2017] }).status, "identified");
  assert.equal(decideIdentity({ searches: [search("movie", "Title", results)], statedYears: [2018] }).status, "identified");
});

test("a film and a series of one title, with the kind unknown, are ambiguous", () => {
  const identity = decideIdentity({
    searches: [search("tv", "Frankenstein", [[5, "Frankenstein", 2004]]), search("movie", "Frankenstein", [[6, "Frankenstein", 1931]])],
    statedYears: []
  });
  assert.equal(identity.status, "ambiguous");
});

test("a candidate found while another search failed or was capped is still chosen", () => {
  for (const status of ["failed", "capped"]) {
    const identity = decideIdentity({ searches: [search("movie", "Title", [[1, "Title", 2020]]), search("tv", "Title", [], status)] });
    assert.equal(identity.status, "identified");
  }
  assert.equal(decideIdentity({ searches: [search("tv", "Title", [], "failed")] }).status, "unavailable");
  assert.equal(decideIdentity({ searches: [search("tv", "Title", [], "capped")] }).status, "undetermined");
});

test("two names pointing at two works are ambiguous even if one search failed", () => {
  const identity = decideIdentity({
    searches: [search("tv", "Alpha", [[1, "Alpha", 2000]]), search("tv", "Beta", [[2, "Beta", 2000]]), search("tv", "Gamma", [], "failed")],
    statedYears: []
  });
  assert.equal(identity.status, "ambiguous");
});

test("a series whose episodes carry the files' titles is identified by them", async () => {
  const { decideByEpisodeTitles } = await import("../services/metadata/identification.js");
  const candidate = (tmdbId) => ({ kind: "tv", tmdbId, title: "", year: 1989 });
  const titles = ["The.Adventure.of.the.Clapham.Cook", "Murder.in.the.Mews", "The.Dream"];
  const poirot = ["The Adventure of the Clapham Cook", "Murder in the Mews", "The Adventure of Johnnie Waverly", "The Dream"];
  assert.equal(
    decideByEpisodeTitles({ checked: [{ candidate: candidate(790), episodeNames: poirot }, { candidate: candidate(2), episodeNames: ["Pilot"] }], titles, uncheckedRemain: false }).candidates[0].tmdbId,
    790
  );
  // One shared title is not enough, and neither is a minority of the titles.
  assert.equal(decideByEpisodeTitles({ checked: [{ candidate: candidate(3), episodeNames: ["The Dream"] }], titles, uncheckedRemain: false }).status, "not-found");
  assert.equal(
    decideByEpisodeTitles({ checked: [{ candidate: candidate(4), episodeNames: ["Murder in the Mews", "The Dream"] }], titles: [...titles, "A", "B", "C"], uncheckedRemain: false }).status,
    "not-found"
  );
  assert.equal(decideByEpisodeTitles({ checked: [], titles, uncheckedRemain: true }).status, "undetermined");
  assert.equal(
    decideByEpisodeTitles({ checked: [{ candidate: candidate(5), episodeNames: poirot }, { candidate: candidate(6), episodeNames: poirot }], titles, uncheckedRemain: false }).status,
    "ambiguous"
  );
});

test("a work whose alternative titles hold the searched spelling is identified by them", async () => {
  const { decideByAlternativeTitles } = await import("../services/metadata/identification.js");
  const candidate = (tmdbId) => ({ kind: "movie", tmdbId, title: "", year: 2014 });
  const queries = [normalizeTitle("Trudno byt Bogom")];
  const found = decideByAlternativeTitles({
    checked: [
      { candidate: candidate(110402), titles: ["It's hard to be a God", "Trudno byt' bogom"] },
      { candidate: candidate(2), titles: ["Something else"] }
    ],
    queries,
    uncheckedRemain: false
  });
  assert.equal(found.status, "identified");
  assert.equal(found.candidates[0].tmdbId, 110402);
  assert.equal(
    decideByAlternativeTitles({ checked: [{ candidate: candidate(3), titles: ["Trudno byt bogom"] }, { candidate: candidate(4), titles: ["Trudno byt Bogom"] }], queries, uncheckedRemain: false }).status,
    "ambiguous"
  );
  assert.equal(decideByAlternativeTitles({ checked: [], queries, uncheckedRemain: true }).status, "undetermined");
  assert.equal(decideByAlternativeTitles({ checked: [{ candidate: candidate(5), titles: ["Other"] }], queries, uncheckedRemain: false }).status, "not-found");
});

test("a title with a long run of combining marks is normalized in time in proportion to it", () => {
  assertLinearTime(normalizeTitle, (n) => `а${"\u0301\u0316".repeat(n / 2)}`, 4_000);
});

test("generated titles with marks and compatibility characters are normalized as before", () => {
  const previous = (text) => String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['’‘`´ʼ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const parts = [
    "a", "A", "ä", "é", "й", "ё", "Й", "İ", "ί", "한", "ﬁ", "①", "½", "㎒", "Ａ", "_", "-", " ", "1", "&",
    "'", "’", "‘", "`", "´", "ʼ",
    "\u0301", "\u0316", "\u0308", "\u0306", "\u0345", "\u0903", "\u093e", "\u20dd", "\u0f73", "\u0f81",
    "\u037a", "\u309b", "\uff9e", "\u3099", "\u0e33"
  ];
  const { text } = seededRandom(583);
  for (const title of ["", "Nausicaä", "Nausicaa\u0308", "Кутузов й", "a\u0316\u0301b", null, undefined]) {
    assert.equal(normalizeTitle(title), previous(title), JSON.stringify(title));
  }
  for (let count = 0; count < 20_000; count += 1) {
    const title = text(parts, 12);
    assert.equal(normalizeTitle(title), previous(title), JSON.stringify(title));
  }
});
