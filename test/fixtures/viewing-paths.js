/**
 * @file A proxy with the film and the ways the page gets to another process of it with the player kept, for the tests of the
 * whole page (torrent-tv/meta#574).
 */

import { ProxyProcess } from "./viewing-network.js";

/**
 * A process of a proxy with the film. Its forecast names the subtitle choice it was made with, as a proxy's does. `now` is its
 * clock, and `prepare` gets it before anything connects to it.
 */
export function filmProxy({ subtitleTracks = [], hasSession = false, now, prepare = () => {} } = {}) {
  const process = new ProxyProcess({ now });
  process.film.subtitleTracks = subtitleTracks;
  if (hasSession) process.sessions.add(process.sessionId);
  const { playbackReadiness } = process.progress;
  process.progress = { get playbackReadiness() {
    const { subtitles } = process.viewing.facts;
    return { ...playbackReadiness, subtitles: subtitles && !subtitles.off ? { ...subtitles, ready: true } : null };
  } };
  prepare(process);
  return process;
}

/** The three ways the page keeps the player on a new connection. Each gives the process it got to. */
export const PATHS = [
  { path: "a reconnect that keeps the player", run: async (page, options) => {
    const next = filmProxy({ ...options, hasSession: true });
    await page.lose(next);
    await page.until(() => page.linesOf(/seamless resume/).length === 1, "the reconnect is done");
    return next;
  } },
  { path: "the move to a second connection", run: async (page, options) => {
    const next = filmProxy({ ...options, hasSession: true });
    page.network.process = next;
    // A connection counts as stalled only while a request waits on it, so the player has to ask for its next segment soon.
    await page.until(() => page.video.buffered.end(0) - page.video.currentTime < page.players.at(-1).aheadSeconds + 1,
      "the player's next request is due", 90_000);
    // Only the control connection still delivers: the page raises a second connection beside the first.
    for (const channel of page.network.peers.flatMap(({ channels }) => channels)) {
      if (channel.label !== "proxy-control") channel.isSilent = true;
    }
    await page.until(() => page.linesOf(/moved to a second connection/).length === 1, "the page moves to it", 60_000);
    return next;
  } },
  { path: "a session made again under the kept player", run: async (page, options) => {
    const next = filmProxy(options);
    await page.lose(next);
    await page.until(() => page.linesOf(/recreated under the kept player/).length === 1, "the session is made again");
    return next;
  } }
];
