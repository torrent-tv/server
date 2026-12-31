/**
 * @file Which of several candidate works a release most likely is.
 *
 * Identification is a progressive enhancement: it never blocks playback and it
 * always chooses (decided with the user, torrent-tv/meta#172). The choice is
 * made in two steps.
 *
 * 1. **A candidate that contradicts validated release evidence is set aside**:
 *    a film offered for a release of numbered episodes, or a runtime far below
 *    the measured duration. Filename years, descriptor dates and episode
 *    numbers are ranking evidence only because they may describe a season,
 *    extras or incorrect metadata.
 * 2. **The rest are ranked by a score**: each feature gives a share from 0 to 1,
 *    an unknown feature gives 0 and takes nothing away, and the shares are
 *    weighted and added. A sum, not an order of features: an order lets a small
 *    advantage in the title outweigh a matching runtime and a matching episode
 *    count together. Equal scores keep the order the provider returned the
 *    candidates in (as Jellyfin's `TmdbUtils.FindBestMatch` does), except
 *    when a known premiere is too late for the descriptor's creation date.
 *
 * Pure: the records are fetched by the caller.
 */

import { normalizeTitle } from "./title.js";

/**
 * Year and runtime dominate the score when the release states them. A runtime
 * below 70% of the measured duration is a contradiction. A 300-release
 * IMDb-labelled survey retained these weights after a train/holdout fit;
 * feature coverage and the measured result are recorded in torrent-tv/meta#172.
 */
const WEIGHTS = Object.freeze({ title: 8, year: 32, runtime: 24, episodes: 2, russianTitle: 1, releaseCount: 1, episodeTitles: 1, language: 1 });

export const MIN_RUNTIME_SHARE = 0.7;

/** The share a title match gives, by how the candidate was found. */
const TITLE_SHARE = Object.freeze({ exact: 1, prefix: 0.5, alternative: 0.5, episodes: 0 });

/**
 * ISO 639-2 codes, as containers write a track's language, to the ISO 639-1
 * codes TMDB states a work's original language in. Both bibliographic and
 * terminological forms where they differ.
 */
const LANGUAGE_639_1 = Object.freeze({
  eng: "en", jpn: "ja", rus: "ru", ukr: "uk", kor: "ko", chi: "zh", zho: "zh", fre: "fr", fra: "fr",
  ger: "de", deu: "de", spa: "es", ita: "it", por: "pt", hin: "hi", tha: "th", tur: "tr", pol: "pl",
  swe: "sv", dan: "da", nor: "no", fin: "fi", dut: "nl", nld: "nl", cze: "cs", ces: "cs", hun: "hu",
  ara: "ar", heb: "he", per: "fa", fas: "fa", gre: "el", ell: "el", ind: "id", vie: "vi", tam: "ta", tel: "te"
});

/**
 * @typedef {object} ScoredCandidate
 * @property {"tv" | "movie"} kind
 * @property {number} tmdbId
 * @property {string} title
 * @property {number | null} year
 * @property {"exact" | "prefix" | "alternative" | "episodes"} titleMatch
 * @property {number} order - Position among the provider's answers; lower came first.
 */

/**
 * @typedef {object} ReleaseEvidence
 * @property {number[]} [statedYears] - Years usable for the work outside numbered releases.
 * @property {number[]} [workYears] - Explicit work years, separate from item years and descriptor dates.
 * @property {number | null} [createdYear] - The year the torrent was created.
 * @property {boolean} [series] - The release is numbered episodes.
 * @property {Map<number | null, number>} [highestEpisode] - Season → its highest episode number in the
 *   release; `null` for numbers that name no season (`Drifters - 01`), counted across every season.
 * @property {number | null} [durationSeconds] - One picture's measured duration.
 * @property {string[]} [audioLanguages] - ISO 639-2 or 639-1 codes of the audio tracks.
 * @property {number} [releaseEpisodeCount] - Distinct numbered episodes in the release.
 * @property {string[]} [episodeTitles] - Titles stated by episode files.
 * @property {string[]} [russianTitles] - Russian title spellings stated by release names.
 */

/**
 * @param {string} code
 * @returns {string}
 */
function language639_1(code) {
  const lower = String(code ?? "").trim().toLowerCase();
  return LANGUAGE_639_1[lower] ?? lower;
}

/**
 * How many episodes a record states for one season, or for the whole series
 * when `season` is `null` (specials, season 0, left out). `null` when the
 * record states none.
 *
 * @param {{ seasons?: Array<{ number: number, episodeCount: number }> } | null} record
 * @param {number | null} season
 * @returns {number | null}
 */
function episodeCountOf(record, season) {
  const seasons = record?.seasons ?? [];
  if (season === null) {
    const total = seasons.filter((one) => one.number > 0).reduce((sum, one) => sum + (one.episodeCount > 0 ? one.episodeCount : 0), 0);
    return total > 0 ? total : null;
  }
  const stated = seasons.find((one) => one.number === season);
  return stated && stated.episodeCount > 0 ? stated.episodeCount : null;
}

/** Which runtimes actually compare with the measured file. */
export function runtimeEvidence(kind, record, duration, exact = record?.measuredEpisodeRuntimeSeconds) {
  if (!Number.isFinite(duration) || duration <= 0) return { share: 0 };
  if (!record) return { share: 0, scope: "unknown" };
  const runtimes = kind === "movie" ? [record.runtimeSeconds]
    : exact !== undefined ? [exact] : record.episodeRuntimeSeconds ?? [];
  const stated = runtimes.filter(runtime => Number.isFinite(runtime) && runtime > 0);
  if (!stated.length) return { share: 0, scope: "unknown" };
  return {
    share: Math.max(...stated.map(runtime => Math.min(duration / runtime, runtime / duration))),
    scope: kind === "movie" ? "film" : exact !== undefined ? "numbered-episode" : "series-aggregate"
  };
}

/**
 * Each feature's share for one candidate, from 0 to 1.
 *
 * @param {ScoredCandidate} candidate
 * @param {{ seasons?: Array<{ number: number, episodeCount: number }>, originalLanguage?: string | null, russianTitle?: string, episodeTitles?: string[], totalEpisodeCount?: number | null } | null} record
 * @param {ReleaseEvidence} evidence
 * @param {number} runtime
 * @returns {{ title: number, year: number, runtime: number, episodes: number, russianTitle: number, releaseCount: number, episodeTitles: number, language: number }}
 */
function shares(candidate, record, evidence, runtime) {
  // For a series release, a filename year can be a season or edition year.
  const years = candidate.kind === "tv" ? (evidence.workYears?.length === 1 ? evidence.workYears : [])
    : evidence.statedYears ?? [];
  const yearGap = Number.isInteger(candidate.year) && years.length > 0
    ? Math.min(...years.map((year) => Math.abs(year - candidate.year)))
    : null;
  const seasons = [...(evidence.highestEpisode ?? [])];
  const fits = seasons.length > 0 && seasons.every(([season, highest]) => {
    const count = episodeCountOf(record, season);
    return count !== null && count >= highest;
  });
  const original = record?.originalLanguage ? language639_1(record.originalLanguage) : "";
  const spoken = (evidence.audioLanguages ?? []).map(language639_1);
  const normalizedRussian = (evidence.russianTitles ?? []).map(normalizeTitle);
  const russianTitle = normalizeTitle(record?.russianTitle ?? "");
  const releaseCount = Number.isFinite(evidence.releaseEpisodeCount) && Number.isFinite(record?.totalEpisodeCount) && evidence.releaseEpisodeCount > 0 && record.totalEpisodeCount > 0
    ? Math.min(evidence.releaseEpisodeCount / record.totalEpisodeCount, record.totalEpisodeCount / evidence.releaseEpisodeCount)
    : 0;
  const episodeNames = (record?.episodeTitles ?? []).map(normalizeTitle);
  const wantedEpisodeNames = (evidence.episodeTitles ?? []).map(normalizeTitle);
  const episodeTitles = wantedEpisodeNames.length > 0
    ? wantedEpisodeNames.filter((title) => episodeNames.includes(title)).length / wantedEpisodeNames.length
    : 0;
  return {
    title: TITLE_SHARE[candidate.titleMatch] ?? 0,
    year: yearGap === 0 ? 1 : yearGap === 1 ? 0.5 : 0,
    runtime,
    episodes: fits ? 1 : 0,
    russianTitle: russianTitle && normalizedRussian.includes(russianTitle) ? 1 : 0,
    releaseCount,
    episodeTitles,
    language: original && spoken.includes(original) ? 1 : 0
  };
}

/**
 * Every candidate with its shares, score and contradiction, best first.
 *
 * @param {ScoredCandidate[]} candidates
 * @param {Map<string, object>} records - `kind:tmdbId` → the work's record, where read.
 * @param {ReleaseEvidence} evidence
 * @returns {Array<ScoredCandidate & { shares: ReturnType<typeof shares>, score: number, contradiction: string | null, runtimeScope?: string }>}
 */
export function rankCandidates(candidates, records, evidence) {
  const scored = candidates.map((candidate) => {
    const record = records.get(`${candidate.kind}:${candidate.tmdbId}`) ?? null;
    const runtime = runtimeEvidence(candidate.kind, record, evidence.durationSeconds);
    const parts = shares(candidate, record, evidence, runtime.share);
    const score = Object.entries(WEIGHTS).reduce((sum, [feature, weight]) => sum + weight * parts[feature], 0);
    const contradiction = evidence.series && candidate.kind === "movie" ? "film-for-episodes"
      : runtime.scope && runtime.scope !== "unknown" && runtime.share < MIN_RUNTIME_SHARE ? "runtime-mismatch" : null;
    return { ...candidate, shares: parts, score, contradiction, ...(runtime.scope ? { runtimeScope: runtime.scope } : {}) };
  });
  const byScore = (left, right) => (right.contradiction === null) - (left.contradiction === null) || right.score - left.score;
  scored.sort((left, right) => byScore(left, right) || left.order - right.order);
  // Only reorder known years in each tie. Unknown years keep their slots.
  if (Number.isInteger(evidence.createdYear)) {
    for (let first = 0; first < scored.length;) {
      let end = first + 1;
      while (end < scored.length && byScore(scored[first], scored[end]) === 0) end += 1;
      const slots = [];
      for (let i = first; i < end; i += 1) if (Number.isInteger(scored[i].year)) slots.push(i);
      const known = slots.map(i => scored[i]);
      known.sort((left, right) => (left.year > evidence.createdYear) - (right.year > evidence.createdYear));
      slots.forEach((slot, index) => { scored[slot] = known[index]; });
      first = end;
    }
  }
  return scored;
}
