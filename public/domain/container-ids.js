const validId = id => Number.isInteger(id) && id >= 1 && id <= 2147483647;

/**
 * The ids a container states, in the forms the Matroska tagging specification
 * gives them; anything else is dropped.
 *
 * @param {unknown} ids
 * @returns {{ imdb?: string, tmdb?: { kind: "movie" | "tv", id: number }, tvdb?: number }}
 */
export function containerExternalIds(ids) {
  const out = {};
  if (!ids || typeof ids !== "object") return out;
  if (typeof ids.imdb === "string" && /^tt\d{7,12}$/u.test(ids.imdb)) out.imdb = ids.imdb;
  const tmdb = ids.tmdb;
  if (tmdb && typeof tmdb === "object" && (tmdb.kind === "movie" || tmdb.kind === "tv") && validId(tmdb.id)) {
    out.tmdb = { kind: tmdb.kind, id: tmdb.id };
  }
  if (validId(ids.tvdb)) out.tvdb = ids.tvdb;
  return out;
}
