# Proposal: a session the proxy lost is recreated under the kept player

Issue: torrent-tv/meta#247, "How it is solved" item 11 step 2, AC-41 to AC-43. Plan: issuecomment-7990037960. Code:
`origin/main` 70bd78e. Follows `resume-from-live-playhead` on the same branch.

## Why

AC-36 run 1 on the Home Assistant host: after an add-on restart the player held 89 s ahead of a playhead at 43 s, and the
reconnect ladder cleared it (`media-detached`, `transcode-session release ... reason=switch-file`, page log :355-356) and
waited 102 s for a new start, although the restarted proxy made the same output with the same id and URLs (`e79bbd3a`,
page log :59, :382; the id is a hash of the output key, proxy `services/encode/output/OutputSpec.js:393`). The ladder
treats "the proxy no longer holds the session" as "the player must be rebuilt":

- a same-proxy attempt that finds the session gone runs `#resumePlayback` (`public/components/loading/loading.js:5461-5467`);
- the rebuild step sets `this.#transport = null` before it connects (:5474-5476), so the HLS loader's transport object,
  which `#adoptProxy` would swap a new connection into (:4517-4526), is dropped.

Nothing in the ladder creates a session under the kept player.

## What changes

- `public/components/loading/loading.js`:
  - `#recreateSessionUnderPlayer(resume)`, for a playback (not an opening) whose player is active and whose element holds
    media: registers the source over the current transport and creates the session for the active file with the options
    of the running playback and `startPositionSeconds` at the live playhead (amended after review round 1 of server#76:
    A1 does not hold, see below). When the new session's id equals the player's, it restates the soundtrack, resumes the
    player's loading (`startLoad()`), lets the subtitles subscribe again, arms the stability timer and logs
    `reconnect: session <id> recreated under the kept player from <t>s, <ahead>s still buffered`. When the id differs,
    it releases the new session and logs `reconnect: new session <id2> differs from the player's <id1>; rebuilding from
    <t>s`, `<t>` the live playhead, and the ladder rebuilds. An abort propagates; any other failure is logged and the
    ladder rebuilds. The session ids in these lines are the proxy's answer and are written escaped for a log line.
  - The same-proxy attempt that finds the session gone, and the rebuild step when the player is kept, call it first; the
    overlay and the rebuild follow only when it does not keep the player. With the player kept, the rebuild step keeps the
    transport object and connects a new connection into it, closing first a connection a failed same-proxy attempt
    adopted. Whether the player is kept is read again at each attempt (`#keepsPlayer`), so a rebuild that cleared the
    player is followed by a rebuild over a new transport. Without a kept player the rebuild step is unchanged.
  - The ladder's docstring.
  - `#connectTransport` keeps the transport object when it closes a stale connection, and the ladder keeps a kept
    player's closed connection until a new one is adopted, so the rebuild step connects into the loader's object.
- `public/domain/torrent-session.js`: the session on screen remembers the start that made it, and `startAgain` repeats
  that start over a new connection from a given position, with the soundtrack the page stated last.
- Spec `transport-recovery`: one requirement added.
- A changeset (`fix`).

## Assumption

A1 (plan): the proxy accepts a session start at the buffered edge while the viewer's playhead is behind it and plans its
encoder from the edge. If it does not, the start is made at the playhead (still correct; the proxy then re-encodes held
segments first). The page tests fix the start body only.

Review round 1 of server#76: A1 does not hold. The proxy moves a viewer back to the playhead on its first net report and
plans its encoder from there (proxy `net-report/post.js:159`, `:186`, `EncodePlan.js:9-12`), so the start is made at the
live playhead.

## Out of scope

- The proxy keeping its stores over a restart and its start-up measurements (proxy changes).
- meta#410, a released consumer read as a gone session (another cause on the same branch of code).
