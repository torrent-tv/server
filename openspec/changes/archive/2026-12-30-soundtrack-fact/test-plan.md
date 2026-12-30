# Test plan: the soundtrack is a fact of the page's store (AC 3.6)

## Scope and risk

- In scope: `public/domain/viewing-store.js`, `public/domain/torrent-session.js`, `public/components/loading/loading.js`.
- Highest risk: a wait before the loading that never ends. In every run of `loading-waits-for-no-segment` the proxy never answers `/warm` and never makes the segment at the playhead: the failure in the field on 2026-12-29.
- High risk: media asked for before the answer to the present seek; a fact that names a track the viewer does not listen to.
- Out of scope: what the proxy does with the fact, and the contract's check of it (the proxy repository). The field check is AC 3.3, after the release.

## Levels and commands

- Unit: `viewing-store` (the store over the contract's own `createWriter` and `createReader`) and `torrent-session-start-again` (`TorrentSession` over that store and a fake transport).
- The whole page over fakes of the browser, the channels, the clock and the proxy (`test/fixtures/viewing-*.js`): `soundtrack-fact`, `loading-waits-for-no-segment` and the changed files below.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`. The tests need a `@torrent-tv/contract` that has `soundtrack`; 0.3.0 leaves the fact out.
- Fixtures: `ViewingProcess` keeps each soundtrack that reached it and the facts at each of its answers; `ProxyProcess.neverAnswers` leaves requests unanswered for ever; a progress answer names the seek the process had when the request came; the codec of the plan is that of the film's first track;
  `ViewingPage.settlesOnTrack` makes the player settle on another track.

## Cases

File names are without `.test.js`. "waits:" stands for `loading-waits-for-no-segment`, "fact:" for `soundtrack-fact`. The four ways are a reconnect that finds its session, a session made again, the same at the rebuild step, and a second connection.

| Requirement or row of the acceptance | Test |
|---|---|
| The segment at the playhead is never made | waits: "… loads on although the segment at the playhead is never made …", the four ways; the film plays on past what was held at the loss |
| The proxy has the soundtrack when it answers the seek; the soundtrack after a reconnect at 600 s | waits: "the proxy of … has the soundtrack when it answers the seek, and gets no other", the four ways; the start says the same |
| A seek during a wait | waits: "a seek while … starts the loading once …": the answer to the seek, the progress, the source, the session start; on a second connection the answer |
| A reconnect whose progress answer names an earlier seek; the same on a second connection | waits: "a reconnect whose progress was asked for before a seek …", "a second connection whose progress was asked for before a seek …"; each also with an answer that names the present seek, for a request made before it |
| No figure of such an answer is used | waits: "the forecast of a progress answer that names the seek before releases no picture …"; progress-readiness-timing "a progress answer that names another seek is dropped …", what the other readers get |
| The page does not move to a connection on which the present seek is unanswered | waits: "a seek answered on the first connection alone …" |
| The viewer leaves during a wait | waits: "leaving while …", the five waits, and the connection and the answer at the rebuild step; "delivery that resumes while a second connection is being made …" and "… waits for …", its four waits; each ends at once |
| A wait that does not end | waits: "a progress request that is never answered …", 30 s held |
| A wait that ends | waits: "… writes the beginning and the end of each of its waits …", three ways; "… at the rebuild step writes the two attempts …"; "the end of a wait has its length …"; `failed`: "a wait of … ends as failed when …", five; `cancelled`: the tests of leaving; the progress: "the progress of … answered with … ends its wait as …", six answers on a reconnect and on a second connection, and "a second connection whose proxy has no session …" |
| Delivery resumes during the pause between two attempts | waits: "delivery that resumes during the pause before the next second connection …" |
| The line of the move to a second connection | waits: "the move to a second connection names the attempt that made it" |
| A restarted proxy that refuses for want of capacity | waits: "the connection wait after a restarted proxy refuses the …", the source and the start; another proxy connects, none can be, and the connection that does not come until the viewer leaves |
| The paths of a restarted proxy | waits: the two tests of the beginning and the end of each wait, of a session made again and at the rebuild step |
| The soundtrack of an opening | fact: "an opening writes its track …", played and not played as it is, before the wait for the answer |
| Written before each other session start | fact: "a soundtrack that needs a session of its own …"; torrent-session-start-again "a later start that has the sound re-encoded …" |
| A start that names no track, or an impossible one | torrent-session-start-again "a start that names no soundtrack …": each after a start that names track 3; the first track is asked for by naming none |
| Either signal ends the progress read on a second connection | torrent-session-start-again "a progress read over a second connection ends at the signal given to it …" |
| A change of soundtrack in place | fact: "a soundtrack chosen in place …"; the codec is unknown, two runs; the player settles on another track |
| A choice that fails, is given up or replaced | fact: "… refuses to prepare …", "… takes back …", "… replaced by a later one …" |
| A connection lost while a soundtrack is prepared (no scenario; from the design's "until then the viewer listens to the old track") | fact: "a connection lost while a soundtrack is prepared …" |
| One owner; `startAgain` reads the fact | torrent-session-start-again "… has the soundtrack of the viewer's store …"; without a store (not marked); viewing-store, the three tests of the soundtrack; the search of task 5 |

## Existing tests

- Removed: `soundtrack-restated`; `loading-reconnect-kept-player` "a session made again states its soundtrack …", "… cannot be restated gets a rebuild …", the runs of leaving at the soundtrack and of the line break in its log line;
  `viewer-intents-loading`, the five tests of a seek or a resumed delivery during the statement and the six of "a soundtrack stated again …". What stands of them is in "waits:".
- Changed: `loading-reconnect-kept-player` "the rebuild step connects anew …", where the player cannot load once; `loading-transport-lost-resume`, the last test, marked; `viewer-intents-connection` "the connection lost while an attempt starts the session again …";
  `torrent-session-start-again`, over a store.
- Fakes only: `first-advancing-frame-page`, where the question of a reconnect goes through the production `TorrentSession`; `progress-no-capacity`, which now runs the helpers that `#rotateTransport` calls and whose progress read answers as the real one does; `progress-readiness-timing`, whose store takes facts.

## Not covered

- On the whole page, an opening that starts again with the sound re-encoded: that code runs only when `transport.isHttp`, and nothing builds such a transport. The write at a later start is tested on `TorrentSession`.
- That the pause between two attempts and the wait for the network write no line has no test of its own: the tests of the order of the lines list every line, over the pause before attempt 2.

## Rules

- Every marked test fails before the change for the reason of its row: no fact in the store, a wait for `/warm`, or no line in the log.
- The clock and the order of events are the test's own; no port is opened and nothing can reach a torrent.
