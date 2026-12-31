const isYear = year => Number.isInteger(year) && year >= 1888 && year <= 2100;
const SERIES_FIELDS = ["seriesTitle", "season", "episode", "year", "itemYear"];

/**
 * The year the container states for the work, not the file. A series requires
 * its own numbered episode and a separate item date; a filename cannot supply
 * any of those fields.
 */
export function containerWorkYear(container, kind) {
  if (!Number.isInteger(container?.year)) return undefined;
  if (kind !== "tv" && kind !== "series") return container.year;
  if (!SERIES_FIELDS.every(field => Object.hasOwn(container, field))) return undefined;

  const { seriesTitle, season, episode, year, itemYear } = container;
  return typeof seriesTitle === "string" && /\S/u.test(seriesTitle) &&
    Number.isInteger(season) && season >= 0 && season <= 999 &&
    Number.isInteger(episode) && episode >= 1 && episode <= 9999 &&
    isYear(year) && isYear(itemYear) ? year : undefined;
}
