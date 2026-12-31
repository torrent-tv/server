/** The identify request and provider episode runtimes share this duration bound. */
export const MAX_METADATA_DURATION_SECONDS = 86_400;

export function isMetadataDuration(seconds) {
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_METADATA_DURATION_SECONDS;
}

/** One ordinary numbered episode, not specials or seasonless releases. */
export function isMeasuredEpisode(scope) {
  return scope !== null && typeof scope === "object" && !Array.isArray(scope) && Object.keys(scope).length === 2 &&
    Number.isInteger(scope.season) && scope.season >= 1 && scope.season <= 999 &&
    Number.isInteger(scope.episode) && scope.episode >= 1 && scope.episode <= 9999;
}
