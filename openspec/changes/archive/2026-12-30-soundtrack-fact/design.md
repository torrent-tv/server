# Design: The soundtrack is a fact of the page's store (page)

Lines are those of `1f73cf6f`. The value, and what the proxy does with it: the proxy's `design.md` of the same name.

## The fact and its one owner

`soundtrack: { trackIndex, browserPlays }`. The store of the open file holds it. `TorrentSession.statedSoundtrack` (`torrent-session.js:94`) was a second copy and goes, with
`noteSoundtrackStated` and `restateSoundtrack`. `viewing-store.js` gains the getter `soundtrack`, which reads the fact from the store as `place` reads the report.
`TorrentSession` alone writes it.

| When | What is written |
|---|---|
| The file is opened | Nothing. The store opens before the plan, so the tracks are not known |
| A session is started (`tryCreateTranscodeSession`), before the wait for the seek's answer | The track and mode of that start: `audioTrackIndex`, and `transcodeAudio` negated |
| The player has switched to another track in place (`loading.js:6145`) | The track the player settled on and what `#trackNeedsTranscode` found. When that is unknown, or the player settled on another track than the chosen one, `browserPlays` stays as it was |
| A choice is given up, replaced by a later one, or fails | Nothing: the viewer still listens to the track of the fact |
| The session is started again (`startAgain`, `:1105`) | The same value, which is no change |

Whether the browser plays the opening's track is decided from its codec before the first start (`loading.js:4798`, `:4866`), so the first value is already right. The opening's code that starts again
with the sound re-encoded (`:4857`) runs only when `transport.isHttp`, and `ProxyTransport.fromHttp` has no caller in `public/`. A later start that says another mode would write it by the second row.

It is written after the switch and not at the pick, because until then the viewer listens to the old track, and a proxy that lost them must send that one.

The start keeps `audioTrackIndex` and `transcodeAudio`; `startAgain` fills them from the fact. Why they stay is in the proxy's design, "What the session start still says".

## The three paths after a loss

None asks for `/warm`, and none names a place. `#restatementPlace` (`:5962`) goes.

1. **The same proxy, the session still there** (`#autoReconnect`, `:6455`). Connect; adopt the connection, whose stores synchronize; wait for the answer to the present seek; ask for the progress;
   `#loadUnderKeptPlayer`, also when the progress answer names an earlier seek (below): no source is registered and no session is started.
2. **The proxy restarted** (`#recreateSessionUnderPlayer`, `:6838`). As path 1 until the progress says there is no session, or connect anew at the rebuild step. Register the source; `startAgain`; with the same id, `#loadUnderKeptPlayer`. Another id or a failed
   start is handled as today. The branch "its soundtrack could not be restated; rebuilding" goes.
3. **A second connection beside a silent one** (`#rotateTransport`, `:6685`). Connect; wait for the answer on that connection; ask for the progress over it; wait for the answer there again, which is at
   once unless the viewer has moved; `viewing.adopted`; `#adoptProxy`. The second wait stays, because without it the page could move to a connection that has not answered the present seek.
   A progress answer that names an earlier seek (below) goes on to that second wait: the attempt does not fail and its connection is not closed.

**A seek meanwhile.** On paths 1 and 2 `#loadUnderKeptPlayer` starts nothing while a seek is open (`:6563`); the seek starts the loading at its own place after its answer. On every path the loader sends no
request before the answer (`webrtc-hls-loader.js:123`). A refused seek ends the wait as today.

**A progress answer to an earlier seek.** The proxy names the seek it had when the request came, so a seek made while the request is open gets such an answer. It proves that the session is there, which is all that paths 1 and 3 ask. Today it is
dropped as null (`torrent-session.js`, `fetchTranscodeProgress`), and so is an answer whose request was made before the present seek (`frameEvidence.current`). Path 1 then takes the session for lost and starts it again, and path 3 closes a good connection. From now on both go
on when the read of the progress ended `done`, whatever seek it names. The open seek starts the loading, as above. The figures of that answer belong to an earlier viewing: the page does not get them, and nothing is shown, forecast or recorded from them.

**A cancellation** aborts the wait it meets. On paths 1 and 2 that is so today, for the viewer and for a newer attempt. On path 3, delivery that resumes on the first connection SHALL end every wait of the second one. Today it ends only
the waits for the answer to the seek: `fetchActiveTranscodeProgressVia` (`torrent-session.js:179`) listens to the session's `abortController` alone, and `reconnectTo` is given no `signal` here. Both now get
`rotation.cancelled`, the progress request beside the session's signal. A loss of the connection fails the attempt with the player kept. The calls with nothing between them and the loading need no check of their own any more.

**Why no segment is asked for too early.** The proxy answers the seek after it has read `soundtrack` from the same synchronization. So the answer to the seek is also the
proof that the soundtrack was read, and no other is needed.

## The log of the wait before loading

One function in `loading.js` runs each wait of the three paths and writes two lines through `#logEvt`:

- `loading: waits for=<connection|seek-answer|progress|source|session-start> path=<reconnect|restart|second-connection> buffered=<s>s`
- `loading: wait for=<...> path=<...> ended=<done|no-session|failed|cancelled> ms=<n> buffered=<s>s`

`path` is known from what the page has learnt so far:

| Waits | `path` |
|---|---|
| Attempts at the same proxy, up to and with the progress, also the progress that finds no session: until its answer nobody knows that the proxy restarted | `reconnect` |
| The source and the session start after that progress | `restart` |
| The connection to another proxy, when the restarted one refuses the source or the start for want of capacity (`#acquireTransport({ tried })` in `#recreateSessionUnderPlayer`): `for=connection` | `restart` |
| Every wait of the rebuild step, the connection and the answer to the seek included | `restart` |
| Every wait of a second connection | `second-connection` |

`ended` of the progress:

| What came | `ended` |
|---|---|
| A progress answer, also one that names an earlier seek: the proxy has the session | `done` |
| `404` | `no-session` |
| Another error status, any `409` (no capacity included), an unreadable answer, a lost connection | `failed` |
| The wait was cancelled | `cancelled` |

`fetchTranscodeProgress` (`torrent-session.js:1358`) returns null for a `404`, for the other failures but a refusal for want of capacity, and for an answer to an earlier seek alike. So it also tells its caller which it was. What it returns stays as it is. Paths 1 and 3 go
on at `done`, and at a refusal for want of capacity, as today; at every other end the page does what it does today.
The other readers of the progress keep what they do: the poll of the buffering, the hold of a seek, the wait before the start, the poll of an opening and the wait for the playlist. For them null is "no reading", and they ask again. Every other wait ends `done`, `failed` or `cancelled`.

The lines are for waits for the proxy and for the connection to it. The pause between two attempts and the wait for the network get none.

`buffered` is `bufferedAheadSeconds` of the element. The line at the start is written also when the wait ends at once, so a wait that never ends is always the last line. `soundtrack: waits` goes. These are edges;
nothing samples.

## A change of soundtrack or quality while the film plays

Both ask `/warm` and wait for one segment (`loading.js:5890`, `prepareAudioTrack` in `#onSelectAudioTrack`). Both could wait without an end:

- the picture plays on while a step is prepared, so the playhead leaves the segment that was named; the wait ended only when the proxy withdrew its advice, at another pick or at the end of playback;
- the picture is held while a soundtrack is prepared, but a seek (`#moveToPosition`, `:843`) does not abort `#audioPreparation`, so it leaves the named place too.

The cause is in the proxy, which waits for a place the viewer has left, and it is removed there. The page changes nothing: it names the place, the proxy answers for the place the viewer is at then, and the page switches at the playhead, as today.

## Alternatives

- **Do not wait for the answer of `restateSoundtrack`.** Then nothing says that the proxy knew the soundtrack before the first segment: the fault of 2026-09-28.
- **Name a later place.** The film goes past that one too when the proxy is slow; how much later would be a chosen number.
