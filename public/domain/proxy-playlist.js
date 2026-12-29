/**
 * @file The check every playlist text of a proxy passes before hls.js reads it (torrent-tv/meta#588): only the tags the
 * proxy writes, only durations a browser timer holds, and only lines of the forms the proxy and its ffmpeg write.
 */

/**
 * The tags of the proxy's own playlists and of those ffmpeg writes for it. hls.js acts on more, with loops and
 * allocations as long as the numbers of the tag say.
 */
const TAGS_OF_THE_PROXY = new Set([
  "#EXTM3U", "#EXTINF", "#EXT-X-VERSION", "#EXT-X-TARGETDURATION", "#EXT-X-MEDIA-SEQUENCE", "#EXT-X-PLAYLIST-TYPE",
  "#EXT-X-INDEPENDENT-SEGMENTS", "#EXT-X-MAP", "#EXT-X-ENDLIST", "#EXT-X-MEDIA", "#EXT-X-STREAM-INF"
]);

/** The tags whose number hls.js waits for before it asks for the playlist again. */
const DURATION_TAGS = new Set(["#EXTINF", "#EXT-X-TARGETDURATION"]);

/** `setTimeout` takes its delay as a signed 32-bit number of milliseconds and runs a longer one at once. */
const LONGEST_TIMER_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

/** The most characters of a playlist that a reason repeats. */
const LONGEST_QUOTE = 32;

/** A number as hls.js reads that of `EXTINF`. */
const NUMBER = String.raw`(?:\d+(?:\.\d*)?|\.\d+)`;

/**
 * A tag anywhere in the text, as hls.js finds it, with its number. In the middle of a line hls.js would take the rest of
 * the line as the tag's own, which the form of the line does not check.
 */
const TAG = new RegExp(String.raw`(#EXT(?:M3U|INF|-X-[A-Z0-9-]*))(?::\s*(${NUMBER}))?`, "g");

/** An address: one to three names, none of which begins with a point. */
const ADDRESS_NAME = String.raw`[\w-][\w.-]*`;
const ADDRESS = `${ADDRESS_NAME}(?:/${ADDRESS_NAME}){0,2}`;

/**
 * The lines the proxy and its ffmpeg write, those with a list of attributes whole, in the proxy's order. hls.js tries a
 * line of another form again from each of its characters, takes the names before each `..` of an address out one by one,
 * compares the address of an `EXT-X-MAP` once for each new piece of a growing playlist, and goes over every variant for a
 * soundtrack whose group none of them names, so its work grows with the square of the length.
 */
const LINE = new RegExp(`^(?:${[
  // Empty, or an address.
  `(?:${ADDRESS})?$`,
  String.raw`#EXTINF:${NUMBER}(?:,.*)?$`,
  String.raw`#EXT-X-MAP:URI="init\.mp4"$`,
  `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="[^"]*"(?:,LANGUAGE="[^"]*")?,AUTOSELECT=YES,DEFAULT=(?:YES|NO),URI="${ADDRESS}"$`,
  String.raw`#EXT-X-STREAM-INF:BANDWIDTH=\d+,AVERAGE-BANDWIDTH=\d+(?:,RESOLUTION=\d+x\d+)?(?:,AUDIO="aud")?$`,
  // Any other line that begins with "#": the check of the tags is enough for it.
  String.raw`#(?!EXT(?:INF|-X-(?:MAP|MEDIA|STREAM-INF))(?![A-Z0-9-]))`
].join("|")})`);

/** Where hls.js ends a line and `\n` or `\r\n` does not. */
const OTHER_LINE_END = /\r(?!\n)|[\u2028\u2029]/;

const SOUNDTRACK = /^#EXT-X-MEDIA:/m;
const VARIANT_WITHOUT_GROUP = /^#EXT-X-STREAM-INF:(?!.*,AUDIO="aud")/m;

/**
 * Why a playlist is not given to hls.js.
 *
 * @param {string} text
 * @returns {string | null} The reason, with the tag and what it states or with the line where one of them is at fault;
 *   null for a playlist that is accepted.
 */
export function playlistRefusal(text) {
  for (const { 1: tag, 2: number, index } of text.matchAll(TAG)) {
    if (!TAGS_OF_THE_PROXY.has(tag)) {
      return `the playlist has ${tag.slice(0, LONGEST_QUOTE)}, which the proxy does not write`;
    }
    if (index > 0 && text[index - 1] !== "\n") {
      return `the playlist has ${tag} in the middle of a line`;
    }
    if (DURATION_TAGS.has(tag) && Number(number) > LONGEST_TIMER_SECONDS) {
      return `${tag} states ${number.slice(0, LONGEST_QUOTE)} s; a timer holds ${LONGEST_TIMER_SECONDS}`;
    }
  }
  if (OTHER_LINE_END.test(text)) {
    return "the playlist has a carriage return alone, U+2028 or U+2029, where hls.js ends a line";
  }
  const line = text.split(/\r?\n/).find((each) => !LINE.test(each));
  if (line === undefined) {
    return SOUNDTRACK.test(text) && VARIANT_WITHOUT_GROUP.test(text)
      ? "the playlist has a soundtrack and a variant that names no group"
      : null;
  }
  // The reason goes into a log line: no control character of the answer but the tab goes with it.
  const quote = line.slice(0, LONGEST_QUOTE).replace(/[^\P{Cc}\t]/gu, "?");
  return `the playlist has a line of a form that the proxy does not write: ${quote}`;
}
