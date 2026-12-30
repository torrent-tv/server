# Design: The page reads the quality advice and the live sessions from the proxy's store (server)

Lines are those of `3ca15c60`. The facts and who writes them: the proxy's change `advice-and-sessions-facts`.

## `viewing-store.js`

A replica is trusted by the rule `answerOn` has (l.137): synchronized, and its `viewing` is the id of the open file's store. The rule becomes one function, `trusted(link)`, which returns the replica or null and which `answerOn` uses.

`look(link)` (l.144) gains, for the link in use only, `tellFacts(link)`; `useLink(link)` calls it as well. It calls two properties of the store, given by `loading.js` like `onConnectionFailed` (l.426):

- `onAdvice(advice)`: when the replica has `advice` and it differs from the one last told of the same store.
- `onSessionsEnded(ids)`: the ids that ended.

### When a session has ended

The store keeps `{ subject, ids }`: the sessions of the store last read. On each value of `sessions`:

1. The same `subject`: the ids in `ids` that the value has not are told as ended. Then `ids` becomes the value.
2. Another `subject` (the first store, another file, a proxy that was let go of or restarted): nothing is concluded. `ids` becomes the value.

A value that has not changed is not read again: the store keeps the value it last read beside `ids`. Without this, an id the page released would come back into `ids` when another fact changes or the control connection is made again.

`{ subject, ids }` outlives a lost connection, so an end during the loss is seen at the next synchronization. An id missing from a new store says nothing: the page's own request for progress in the reconnect (`loading.js:7201`, `#hasSession`) finds out, by 404, as today.

`sessionsReleased()` empties `ids`. `TorrentSession.releaseActiveTranscodeSessions` calls it where it empties `activeTranscodeSessions` (`torrent-session.js:320`): the id the page itself let go of then leaves the store, and the same id may already
be started anew (the proxy names an output by what it is). Without this the page would take its own release for the end of the new session.

**Limit.** The same id released and started again with no value of `sessions` between, then ended, is not told by `sessions`: the value without it cannot be told from the late one of the release. The page finds that end by the 404 of its next piece.

## `loading.js`

- `#onViewingAdvice` (l.9159) stays, called by `onAdvice`: it ignores a session the page does not hold and logs a changed advice. `minimumBufferSeconds` or `servingVerdict` may be absent; `#noteEffectiveQuality` (l.9193) reads both with that in mind already.
  `#loggedAdvice` goes: the store tells only what changed.
- `#onSessionGone` takes an id and is called for each of `onSessionsEnded`. It stays as it is: only a held session, one escaped line, `SESSION_EVENTS.GONE` once.
- The assignments at l.6153-6159 and on `trial` (l.7487-7488) go. The second connection's replica is read once the page moves to it (`adopted`, `useLink`).

An advice that arrives before the page holds its session (the start's answer is still on the way) is ignored, as today; `useLink` or the next change brings the next one. To lose none, `#onViewingAdvice` is also called with `viewing.advice` where the session
becomes held (`loading.js`, after `tryCreateTranscodeSession`, `torrent-session.js:809`, returned).

## Situations

| Situation | What happens |
|---|---|
| Control connection lost and back | the same store; what changed is told |
| Proxy restart | another store: its `advice` is told; its `sessions` conclude nothing; the reconnect's request for progress gets 404 and starts the session again (l.7201-7225) |
| Another file | `closeFile` empties what was kept; the new `viewing.sync` store begins without advice |
| A second connection raised beside | only the one in use is told of; at the move the other's present facts are |
| Two viewers | each page has its own store |

No wait is added. Log lines stay: `proxy advice: …`, `transcode-session gone id=…`.

## Order of releases

1. The contract and the proxy are published to npm.
2. The add-on is released with that proxy. On the Home Assistant host its `auto_update` is on, and the supervisor installs a version once it is a day old (`supervisor/misc/tasks.py`, `_update_apps`).
3. This change, `framed-store-events`, `chapters-from-store` and `cues-from-stores` are merged as one pull request and served, within that day.
4. The supervisor installs the add-on on the host.

### Between 3 and 4: the new page and the proxy 2.114.0

The proxy writes `viewing` and `seekAnswer` alone. Both are valid in the new contract and every new fact is optional, so the replica is not refused, and seeks are answered as before. A fact that is absent calls nothing.
Its messages `viewing-advice` and `session-gone` are not in `types` nor `legacy` of the page's `read` (`webrtc-proxy.js:1294`): each is dropped with a `[contract] dropped` line, at most 20 for a connection, and closes nothing. `subtitle-cues` and `chapters-changed` go only to
a page that has asked by GET, which the new one does not once `cues-from-stores` and `chapters-from-store` are in.

| The viewer misses | What still works |
|---|---|
| the change of quality at the proxy's request while playing | the progress answers of a start, a seek and a stall carry the same fields |
| chapters | |
| the lines of embedded subtitles; the track stands in the menu and shows none | subtitle files and the provider's. A chosen embedded track holds neither a start nor a seek: the proxy's packet read begins with the choice in `viewer.sync` (`SourcePreparation.js:377` of the proxy), not with the GET |
| the rebuild of a session the proxy ends under a viewer | a session found missing at a reconnect is started again |

**One case stops playback.** The proxy ends a watched session only when a hardware encoder fails (`EncodeRuns.js:1829-1851` of the proxy). The next piece then gets 404 without `canRetry` (`transcode-session-files.js:118`), which is final for the player
(`webrtc-hls-loader.js:223`, `hls-player.js:1650-1660`): the viewer sees "The video player stopped and can't continue" with Retry, and Retry opens the film again. The host has no hardware encoder that passes the test (`hwaccel: no working hardware encoder; using software libx264`, its log of 24 December
2026), so it cannot happen there. Nothing is built for it.

### A tab opened before 3, after 4

It has the contract 0.5.0. The installation ends its connections, and the new proxy's `viewing.sync` has `sessions` from its first message: the page logs `[sync] refused … reason=foreign` and gives the connection up (`viewing-store.js:352`). It plays what it has in its buffer
while it tries again, at most 3 times (`RECONNECT_TOTAL_ATTEMPTS`), each ending the same way; then it shows "Connection to the video source was lost" with Retry, which ends the same way too. Loading the page again brings the new one, and the film plays.
