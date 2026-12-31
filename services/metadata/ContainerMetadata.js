/**
 * @file What the media container states about the film, as a metadata source.
 *
 * The proxy reads it from the file the viewer opened (Matroska `Tags`, the MP4
 * iTunes item list, AVI `LIST INFO`; proxy `work-tags.js`) and the page passes
 * it on. The proxy is trusted (user, 2026-10-06); what is checked here is the
 * SHAPE of each value, because the bytes of a file are not.
 *
 * The container is a source of its own: its title, year and description enter
 * normalization like those of the databases, ranked per field in
 * `FIELD_PRIORITY`, after them. It is also evidence for the databases:
 *
 *  1. every title it states is another name to search. A title that is a release
 *     name (`Mortal.Kombat.2021.BDRip-1080p`) is read like one, which is how it
 *     adds a year the file name lacks; a title that is not one is also shown;
 *  2. a stated season or episode says the work is a series, and a stated
 *     episode title is checked against the series' episodes like the titles of
 *     the release's files;
 *  3. an `IMDB`, `TMDB` or `TVDB` id replaces a search with a lookup.
 *
 * Genres are kept in the record and are not a field of the common format: the
 * probe of #136 found LostFilm stating `Drama` for nearly every work.
 */

import { containerExternalIds } from "../../public/domain/container-ids.js";
import { containerWorkYear } from "../../public/domain/container-work-year.js";
import { EVIDENCE, MetadataProvider, STAGE } from "./MetadataProvider.js";
import { parseReleaseName } from "./release-name.js";
import { readReleaseName } from "./read-release-name.js";
import { normalizeTitle } from "./title.js";

/** Longest title taken from a container, in characters. A stated limit. */
const MAX_TEXT = 300;

/** Longest description taken from a container, in characters. A stated limit. */
const MAX_DESCRIPTION = 2000;

/** Most genres kept from a container. A stated limit. */
const MAX_GENRES = 12;

/** Most further titles taken from a container. A stated limit. */
const MAX_OTHER_TITLES = 4;

/**
 * What a container states.
 *
 * @typedef {object} ContainerFacts
 * @property {string} [title] - The film, or for an episode the series.
 * @property {string[]} otherTitles
 * @property {string} [seriesTitle]
 * @property {string} [segmentTitle] - A title of the file that says nothing of what it names; often a release name.
 * @property {number} [year] - The stated year; its scope depends on the other fields.
 * @property {number} [itemYear] - The year of one episode.
 * @property {number} [season]
 * @property {number} [episode]
 * @property {string} [episodeTitle]
 * @property {string} [description]
 * @property {{ imdb?: string, tmdb?: { kind: "movie" | "tv", id: number }, tvdb?: number }} externalIds
 * @property {string[]} genres
 */

const textOf = (value, limit = MAX_TEXT) => (typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, limit) : undefined);
const integer = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : undefined);

/** Whether the reading of `title` as a release name left the whole of it. */
function isLeftWhole(title, reading) {
  const whole = normalizeTitle(title);
  return reading.titles.some((candidate) => normalizeTitle(candidate) === whole);
}

/**
 * Whether a title is a title and not a release name: reading it as a release
 * name leaves the whole of it.
 *
 * @param {string | undefined} title
 * @returns {boolean}
 */
export function isPlainTitle(title) {
  return Boolean(title) && isLeftWhole(title, parseReleaseName(title));
}

/**
 * The values of a container that are safe to use.
 *
 * @param {unknown} raw
 * @returns {ContainerFacts | null}
 */
export function readContainerFacts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const own = (key) => Object.hasOwn(raw, key) ? raw[key] : undefined;
  const list = (value, max) => (Array.isArray(value) ? value.map((one) => textOf(one)).filter(Boolean).slice(0, max) : []);
  return {
    title: textOf(raw.title),
    otherTitles: list(raw.otherTitles, MAX_OTHER_TITLES),
    seriesTitle: textOf(own("seriesTitle")),
    segmentTitle: textOf(raw.segmentTitle),
    year: integer(own("year"), 1888, 2100),
    itemYear: integer(own("itemYear"), 1888, 2100),
    season: integer(own("season"), 0, 999),
    episode: integer(own("episode"), 0, 9999),
    episodeTitle: textOf(raw.episodeTitle),
    description: textOf(raw.description, MAX_DESCRIPTION),
    externalIds: containerExternalIds(raw.externalIds),
    genres: list(raw.genres, MAX_GENRES)
  };
}

/** The titles of a record that may name the work, in the order they are tried. */
const statedTitles = (record) => [record.title, record.seriesTitle, ...(record.otherTitles ?? [])];

/** Whether the facts say the file is an episode of a series. */
const isEpisode = (facts) => {
  const selfTitledPlaceholder = !(facts.season > 0) && !(facts.episode > 0) && facts.episodeTitle &&
    normalizeTitle(facts.episodeTitle) === normalizeTitle(facts.seriesTitle ?? facts.title);
  return facts.season > 0 || facts.episode > 0 || Boolean(facts.episodeTitle && !selfTitledPlaceholder);
};

export class ContainerMetadata extends MetadataProvider {
  constructor() {
    super({ name: "container", stage: STAGE.evidence, takes: [EVIDENCE.container] });
  }

  evidenceFrom(request) {
    const facts = readContainerFacts(request.container);
    if (!facts) return null;
    const episode = isEpisode(facts) || request.kindHint === "tv" || Boolean(request.measuredEpisode || request.episodeNumbers?.length);
    const seriesWorkYear = containerWorkYear(facts, "tv");
    return {
      names: [...new Set([facts.title, facts.seriesTitle, ...facts.otherTitles, facts.segmentTitle].filter(Boolean))],
      externalIds: facts.externalIds,
      statedYears: [...new Set([facts.year, ...(!episode ? [facts.itemYear] : [])].filter(Number.isInteger))],
      workYears: seriesWorkYear === undefined ? [] : [seriesWorkYear],
      season: facts.season,
      episode: facts.episode,
      episodeTitle: facts.episodeTitle,
      kindHint: episode ? "tv" : undefined,
      episodeEvidence: facts.season !== undefined && facts.episodeTitle ? { season: facts.season, titles: [facts.episodeTitle] } : undefined
    };
  }

  contribute(request) {
    return readContainerFacts(request.container);
  }

  fields(record, isTitle = isPlainTitle, workKind) {
    const title = statedTitles(record).find(isTitle);
    const episode = isEpisode(record);
    return {
      kind: episode ? "series" : undefined,
      title,
      year: containerWorkYear(record, workKind ?? (episode ? "series" : undefined)) ??
        (!episode && workKind !== "tv" && workKind !== "series" ? record.itemYear : undefined),
      overview: record.description
    };
  }

  /** `fields`, with the titles read one per turn until one is stated whole. */
  async fieldsInTurns(record, workKind) {
    let plain;
    for (const title of statedTitles(record)) {
      if (title && isLeftWhole(title, await readReleaseName(title))) {
        plain = title;
        break;
      }
    }
    return this.fields(record, (title) => title === plain, workKind);
  }
}
