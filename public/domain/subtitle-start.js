/**
 * @file Which subtitle a file opens with (torrent-tv/meta#8), and whether the
 * start of playback or a seek still has to wait for the current subtitle choice
 * to be weighed (torrent-tv/meta#261).
 *
 * The first half is the rule `SubtitlePlayback` has always applied, now in one
 * place so that the start wait asks the same question the track modes are set
 * by. The second half is the page's share of the wait: the proxy decides when
 * the chosen track has been read (`playbackReadiness.subtitles`); the page only
 * refuses to release the start or a seek on a forecast that does not name the
 * chosen embedded track, since that forecast has not weighed it.
 */

import { containerDefaultSubtitleIndex } from "./subtitle-utils.js";
import { sameTrackIdentity, trackIdentity } from "./track-memory.js";
import { trackLanguageCode, trackLanguageTag } from "./track-language.js";

/**
 * The text tracks of a file that are offered at all. `isEnabled` is
 * FlagEnabled: a track the file marks unusable keeps its number and is never
 * offered.
 *
 * @param {object[]} tracks
 * @returns {object[]}
 */
export function offeredSubtitleTracks(tracks) {
  return (Array.isArray(tracks) ? tracks : []).filter((t) => t?.textBased === true && t?.isEnabled !== false);
}

/**
 * What an embedded track IS, for carrying a choice of it to the next episode.
 *
 * @param {object} track
 * @returns {{ code: string, releaser: string | null } | null}
 */
export function embeddedSubtitleIdentity(track) {
  const title = typeof track?.title === "string" ? track.title.trim() : "";
  return trackIdentity({
    code: trackLanguageCode(trackLanguageTag(track) || ""),
    releaser: title.length > 0 ? title : null
  });
}

/**
 * What the file opens with, in order:
 *
 * 1. the viewer's own choice in the previous episode, where this file carries
 *    its exact counterpart — turning subtitles off is such a choice too. Several
 *    tracks may share a language and a title; the first embedded one is taken,
 *    or, without one, the first subtitle file that loads (torrent-tv/meta#261);
 * 2. the container's `FlagDefault`, where the viewer chose nothing or nothing
 *    here answers what they chose.
 *
 * @param {{ tracks?: object[], sidecars?: object[],
 *   remembered?: { code: string, releaser: string | null } | { off: true } | null }} file
 * @returns {{ off: true } | { planIndex: number } | { fileIndexes: number[] } | null}
 *   `planIndex` names an embedded track. `fileIndexes` are the subtitle files
 *   that answer the choice, in the plan's order, of which the first that loads
 *   is shown: the proxy also lists formats it cannot convert, and a fetch can
 *   fail. Null when nothing is to be shown.
 */
export function subtitleStartChoice({ tracks = [], sidecars = [], remembered = null } = {}) {
  if (remembered?.off === true) {
    return { off: true };
  }
  // Searched in what the file DECLARES, because the tracks are attached over
  // time — a subtitle file costs a fetch — and which is the first must not
  // depend on which has loaded.
  if (remembered) {
    const embedded = offeredSubtitleTracks(tracks)
      .find((track) => sameTrackIdentity(embeddedSubtitleIdentity(track), remembered));
    if (embedded) {
      return { planIndex: embedded.index };
    }
    const files = (Array.isArray(sidecars) ? sidecars : []).filter((sub) => sameTrackIdentity(trackIdentity({
      code: sub?.naming?.code ?? "und",
      releaser: sub?.naming?.releaser ?? null
    }), remembered));
    if (files.length > 0) {
      return { fileIndexes: files.map((sub) => sub.fileIndex) };
    }
  }
  const planIndex = containerDefaultSubtitleIndex(tracks);
  return planIndex === null ? null : { planIndex };
}

/**
 * The EMBEDDED track the file opens with, or null — none, a subtitle FILE, or
 * a default the file itself marks unusable.
 *
 * @param {Parameters<typeof subtitleStartChoice>[0]} file
 * @returns {number | null}
 */
export function embeddedStartTrackIndex(file) {
  const choice = subtitleStartChoice(file);
  if (choice === null || !("planIndex" in choice)) {
    return null;
  }
  return offeredSubtitleTracks(file?.tracks).some((track) => track.index === choice.planIndex) ? choice.planIndex : null;
}

/**
 * Whether two readings of the current choice (`SubtitlePlayback.startSelection`) are the same one.
 *
 * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} one
 * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} other
 * @returns {boolean}
 */
export function isSameChoice(one, other) {
  return one.state === other.state && one.fileIndex === other.fileIndex && one.trackIndex === other.trackIndex;
}

/**
 * Whether an answer was made with this choice of an embedded track. The proxy
 * names the choice it weighed also when it refuses the track.
 *
 * @param {{ fileIndex: number, trackIndex: number }} choice
 * @param {{ fileIndex?: number, trackIndex?: number | null } | null | undefined} subtitles - `playbackReadiness.subtitles`.
 * @returns {boolean}
 */
export function namesChoice({ fileIndex, trackIndex }, subtitles) {
  return subtitles?.fileIndex === fileIndex && subtitles.trackIndex === trackIndex;
}

/**
 * Whether a forecast the proxy calls ready may release the start or a seek, as
 * far as the current subtitle choice is concerned: the track the file opens
 * with, then whatever the viewer chooses.
 *
 * @param {{ state: "none" } | { state: "chosen", fileIndex: number, trackIndex: number }} start -
 *   The embedded track that has to be read (`SubtitlePlayback.startSelection`).
 * @param {object} readiness - The proxy's `playbackReadiness`, already ready.
 * @returns {"subtitles-pending" | "proxy-unaware" | null} null releases the
 *   gate; `proxy-unaware` releases it too, from a proxy that states no subtitle.
 */
export function subtitleStartHold(start, readiness) {
  if (start?.state !== "chosen") {
    return null;
  }
  if (!readiness || !Object.hasOwn(readiness, "subtitles")) {
    return "proxy-unaware";
  }
  return namesChoice(start, readiness.subtitles) ? null : "subtitles-pending";
}
