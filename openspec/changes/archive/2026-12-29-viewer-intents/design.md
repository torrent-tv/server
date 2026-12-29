# Design: The page writes its intents (page)

The common source is the change `viewer-intents` of the proxy repository, `design.md` ("the proxy's design"), and
`meta/research/event-system-design-2026-12-24-ttv574.md` ("the design"). This file holds the page's state machine and what the code
contradicts. Code anchors: server `034271b9`, proxy `5f226b13`.

## `public/domain/viewing-store.js`

```js
createViewingStore({ createWriter, createReader, log, now, randomUUID, setTimer, clearTimer })
  openFile({ sourceKey, fileIndex, positionSeconds, paused })  // new store and first seek
  seek(positionSeconds)            // → { id, ended }: "adopted", "superseded" or "connection-lost"; rejects with SeekRefusedError
  set(fact, value)                 // picture, subtitles, paused, report; false when it was left out
  present                          // { id, positionSeconds, state } or null
  place(fileIndex)                 // the last report's position if it names the present seek, else that seek's; null for another file
  whenAnswered(signal, { connection, onWait })   // for a start or an attempt of a reconnect
  untilAnswered(signal)            // for the hls.js loader
  connected(connection, { mediaReplaced })   disconnected(connection, { whole })   receive(connection, event)
  adopted(connection)              // the page has moved to this second connection
  giveUp()                         // the reconnects have given up
  closeFile()
  onConnectionFailed = (connection, reason) => {}   // the `WebRtcProxy` of that connection reports the loss of the whole
```

The two ways to ask, for the present seek; a later seek is waited for in its place:

| | answered | refused | the whole connection is lost (`whole`), or none is open | its own `signal` |
|---|---|---|---|---|
| `whenAnswered` | resolves | rejects with `SeekRefusedError` (`canRetry: true`) | rejects with an `Error` of `code` `TRANSPORT_LOST`, never an `AbortError` | `AbortError` |
| `untilAnswered` | resolves | goes on waiting: Retry writes a new seek | goes on waiting: the next connection answers | `AbortError` |

Who gets the store, each under the name `viewing`; without it there is nothing to wait for and nothing is written:

| Call | What it uses |
|---|---|
| `new TorrentSession(onLog, { viewing })` | `whenAnswered` before the session start; `present.id` for the progress answers; hands `viewing` on to the reporter |
| `createWebRtcHlsLoader(transport, consumerId, viewing)`, in place of `generationOf` | `untilAnswered`; `present.id`, remembered with the request |
| `startNetReporter({ viewing, … })`, in place of `reportPath` and `getGeneration`; `transport` stays, for the probe of the link and the ledger of requests | `present.id` as `seekId`; `set("report")`, `set("picture")` |
| `new SubtitlePlayback({ viewing, … })` | `set("subtitles")` |
| `new ProxySelector({ viewing, insideAttempt })` | "When a connection is lost", item 2 |

`outcomeBelongsTo(outcome, { sessionId, seekId })` takes the present ones; `outcome.seekId` is the id the loader remembered.

`ended` of a seek goes on over the reconnects, as `untilAnswered` does, and ends as the table below says.

1. `connection` is `{ send({ type, subject, data }), close(), messagesWaiting() }`, made once for each control channel in `webrtc-proxy.js` and given with every event of it.
   Every event has gone through `read` before. `messagesWaiting()` returns a `Promise<boolean>`: the comparison of `getStats` with the messages handled that the silence check makes; false when
   `getStats` fails or has no counter. How the store gets to a connection: "When a connection is lost", item 2.
2. `openFile` for the file already open, whose seek was not refused, keeps store and seek. So Retry on the connection-lost screen goes on with the same seek
   and the last report, and a new process places the viewer where the report says. After a refusal it writes a new seek; after a seek that was left out, into a new store.
3. A file played without a proxy has no store; its seeks wait for nothing.
4. `closeFile` is called by the way back to the choice of a source (`#onAppReset`), by the end of the page (`#onPageHide`, `#onBeforeUnload`), and by `openFile` for another file. `#onCancelClick`
   (`loading.js:2792`) is dead code: nothing calls it since `c65465ed` removed its button. This change leaves it as it is. `#stopPlayback` does not call it, so an error screen (`#onErrorShow`) closes nothing: store, seek
   and `report` stay for Retry, and the reporter goes on ("What `report` says of the place").
5. Retry takes its position from the store. `#livePlayhead` gives `place(fileIndex)` wherever it gives `resume.positionSeconds` today, and that one only for a file without a store. The position captured
   at the loss is too old: lost at 9 s and played on to 43 s, the proxy would prepare 43 s while the player loads 9 s, and the opening would pin the report to 9 s.
6. A refused seek arms Retry in the form of `#armRetryableStall`, with the store's file and `place`. At a first opening nothing else does: `#resumeState` is null, and
   `#onRetryPlayback` returns without it (`loading.js:6388`). `#activeFileIndex` cannot serve there, it is still -1.
7. In stage 3 the page has one writer and one reader for each control connection, four open questions at most. The bound of 1 000 matters first with
   `material.sync` (stage 4).

## The wait of a seek

*Answered*: the replica of `viewing.sync` is synchronized on the present control connection, its `viewing` is the page's store, and `seekAnswer` has the present
seek's id with `adopted: true`. It stays so until the media connection is replaced. An answer with another id says nothing about the
present seek. `adopted: false` belongs to its id and opens nothing.

| State | Event | Next state | The page sends | The viewer sees | Log line |
|---|---|---|---|---|---|
| answered, waiting, refused, or a file just opened | a seek (time bar, media keys, Retry after a refusal, `#recoverLostAssignment`) | waiting; the wait of the seek before it has ended | `stopLoad` with its `http.cancel`s, `seek`, then `report` naming it with the seek's position | the target position, the picture held as today; the notice says that the page waits for the proxy's answer | for the wait before it `[seek] wait id= ended=superseded ms=`; then `[seek] waits id= position= for=answer` |
| any but closed | a seek that `set` leaves out (rule 7 of the design, "Package") | refused | nothing | the message of a failed seek, with Retry | `[sync] left out …`, `[seek] wait id= ended=failed ms= reason=left-out` |
| waiting | `seekAnswer` of this id, `adopted: true` | answered | `report`, then what `startLoad` asks for; or the session start | the picture, once the readiness gate lets it go | `[seek] wait id= ended=adopted ms=` |
| waiting | the same during a reconnect | answered | the reconnect goes on: progress, session start, soundtrack; the seek's own `startLoad` runs after it, and not at all if the player was rebuilt meanwhile | as above | as above |
| waiting | `seekAnswer` of this id, `adopted: false` | refused; an opening or a reconnect under way ends with it | nothing | the message of a failed seek, with Retry | `[seek] wait id= ended=failed ms= reason=` |
| waiting | `seekAnswer` of another id | waiting | nothing | no change | none |
| waiting | the control connection is lost for the first time in this wait, the media connection is open, no file is being opened, no reconnect runs | waiting, rebuilt once | a new control connection; on it the questions of both stores | no change; the buffer plays if the seek is inside it | `[dc] control association ended: …` |
| waiting | the rebuilt control connection does not open, or is lost before the answer | reconnecting | the reconnects of today (`#autoReconnect`), both connections new | the notice "Reconnecting...", as below | `[dc] connection lost: control association ended while a seek waits` |
| waiting | the control connection is lost during an opening; or the media connection is lost | reconnecting | the same | the same | as today |
| waiting | no answer 60 s after the seek, or after the whole connection opened if that was later; the control connection open, silent or being built again | reconnecting, at once | the same | the same | `[seek] unanswered id= ms=`, `[dc] connection lost: the seek was not answered` |
| waiting | those 60 s are over and the transport holds messages the page has not handled (a page that slept) | waiting, judged again once they are handled | nothing | no change | none |
| waiting, answered | the page refuses the proxy's store (`onRefused`, rule 8 of the design) | waiting, reconnecting | the whole connection is given up, never the control connection alone; then the reconnects | the same | `[sync] refused …`, `[dc] connection lost: the proxy's store was refused` |
| reconnecting | a seek | reconnecting; the attempt under way goes on with the new seek | on an open connection `seek` and `report`, otherwise nothing | the target position, "Reconnecting..." | `[seek] wait id= ended=superseded ms=`, `[seek] waits id= position= for=connection` |
| reconnecting | a connection opens | waiting on it, inside the attempt | `viewer.sync` whole: the present seek, the last report | the notice says that the page waits for the proxy's answer | none |
| reconnecting | that connection is lost, its control connection too, or has not answered for 60 s | the attempt has failed; the next follows, as today | the next attempt | "Reconnecting..." | the line of the loss, `[torrent-tv] reconnect attempt …` |
| reconnecting | the reconnects give up (`RECONNECT_TOTAL_ATTEMPTS` 3, `RECONNECT_MAX_CYCLES` 3) | given up | nothing; the store stays | the connection-lost screen with Retry | `[seek] wait id= ended=connection-lost ms=` |
| given up | a seek | given up; it is the present seek, and its `ended` is `connection-lost` at once | nothing; it is in the store | the screen stays | `[seek] waits id= position= for=connection`, `[seek] wait id= ended=connection-lost ms=0` |
| given up | Retry | waiting, the present seek | a new connection, `viewer.sync` whole | overlay | `[seek] waits id= position= for=connection` |
| answered | the control connection is lost, no reconnect runs | answered | media requests go on; the control connection is built again, every `RECONNECT_BACKOFF_MS` (2 s), as long as the media connection is open | nothing; advice and subtitles of the time away come with the next connection | `[dc] control association ended: …`, `[dc-control] rebuild failed: …` |
| answered | the media connection is lost | waiting, reconnecting | the reconnects of today | the buffer plays on; then "Reconnecting..." | as today, and `[seek] waits id= position= for=connection` |
| answered | the page moves to a second connection beside a silent one | answered; the answer is awaited on the second one before the move | `viewer.sync` on it; a request the old one leaves is asked again after the move | the buffer plays on | as today |
| refused | Retry | waiting, a new seek | the file is opened again | overlay | as for a seek |
| any | the file is closed or another one is opened | closed; with another file, waiting for its first seek | the release of today | as today | `[seek] wait id= ended=superseded ms=` if one was waiting |

Each state in which the viewer waits has an exit by a timer the page owns or by an event of a connection the page judges: the answer, 60 s without it, or the end of the reconnects.
Each `[seek] waits` line is followed by one `[seek] wait … ended=` line of its id. One id can have several such pairs: after Retry, and when the media connection of an answered seek is replaced.

**The row "no answer 60 s after the seek"** is not in the design, which has no timeout of its own: "a message is answered or its connection is lost". A connection that
delivers probes and answers other requests but never the seek is neither. `SEEK_ANSWER_WINDOW_MS` is `TRANSPORT_SILENCE_WINDOW_MS` (60 000,
`webrtc-proxy.js:90`), chosen equal: the page gives a connection the same time for everything it owes. A control connection built again beside the same media connection does
not renew it, so a wait on one connection is never longer. **Assumption**: no working proxy takes that long. The field's `ms=` of `[viewing] seek adopted` and
`[seek] wait` settle it (AC 3.3).

**What the viewer is told.** Today attempts 1 and 2 show nothing while the player is kept. While the buffer plays, that stays. As soon as the picture stands, the buffering notice
(`#showBuffering`) says what is waited for: "Reconnecting..." until a connection is open, then "Waiting for the video source to answer..." until the seek is answered. Its poll writes that
text before anything else and asks for no progress while the present seek is unanswered.

**The longest wait**, from a proxy that answers all but the seek, on the viewer's own network, the only proxy of the pool:

| Step | Seconds | Source |
|---|---|---|
| the connection in use | 60 | `SEEK_ANSWER_WINDOW_MS` |
| attempt 1 | 10 + 60 | `RECONNECT_CONNECT_TIMEOUT_MS`, the window |
| attempt 2 | 2 + 10 + 60 | `RECONNECT_BACKOFF_MS`, as attempt 1 |
| attempt 3 | 12 + 30 + 60 | public addresses only (`loading.js:4866`), all addresses (`CONNECT_TIMEOUT_MS`, `connect-deadline.js:11`), the window |
| together | 304 | to the connection-lost screen, with a line for each step |

That is with the player kept. In an opening no player is kept, so attempts 1 and 2 choose a proxy again as attempt 3 does: 60 + (12 + 30 + 60) + (2 + 12 + 30 + 60) + (12 + 30 + 60) = **368 s**.

A question to the viewer for the local-network permission comes on top; it ends by their answer.

## Who asks

1. `SeekPosition.move`: `stopLoad`, seek, `announced`, `ended`, `restated`, `startLoad`. The present move is known by its seek's id, so `#revision` goes.
   `restated` and `startLoad` run only after `adopted`; after `superseded` and `connection-lost` neither runs and nothing is thrown.
   `reset(position)` (`loading.js:2531`, `:2691`, `:6476`, `:7655`) sets the value and forgets the present move: `restating` is false, and a later answer runs neither
   `restated` nor `startLoad`. The seek itself stays in the store, and whatever starts the loading then waits for it by item 3.
   One of the four has an exception: a reconnect that keeps the player does not reset in `#beginPlaybackAttempt` (`:2691`). There the reset would forget a seek whose picture has not come yet, and item 4 would find no open move and
   run `startLoad(-1)` in place of the seek's own start. `#onTransportLost` knows it before the attempt begins (`opening` is false, `:5702`) and says it by an option of `#runPlaybackTask`; `#reconnectKeepsPlayerIn` is set only after
   that call. If an attempt then rebuilds the player, the reset at `:6476` forgets the move.
2. `tryCreateTranscodeSession`, `whenAnswered` before the start is sent. The loop after the allocation (`torrent-session.js:782-801`) goes: the proxy places the viewer when it claims the output.
   The read of the media playlist after the start (`waitForHlsPlaylist`) goes on when the seek is replaced, and does not wait for the new answer. It asks whether the session has its list, which is the same for
   every place of the film; the session stays the viewer's over the seek, and the player's own loads wait by item 3. The start position is read after it. Its progress answers are dropped by `seekId` like any other.
   It ends by the list, by a refusal of the proxy, by its `signal`, and, new, by the loss of the connection: today its `catch` takes every failure of the transport for a list that is not ready yet and asks again
   (`torrent-session.js:1541-1546`), and inside a reconnect nobody aborts it (`#onTransportLost` returns while `#isProcessing`), so that attempt would never end. The `fetchFn` that `tryCreateTranscodeSession` gives it
   turns a failure with `transport.isOpen === false` into `TRANSPORT_LOST`, and `waitForHlsPlaylist` throws an error of that `code` on.
3. The hls.js loader, `untilAnswered` before `transport.fetch` (`webrtc-hls-loader.js:114`). It covers every start of the loading: `#recreateSessionUnderPlayer` (`loading.js:6277`), the seamless resume (`:5897`),
   a change of soundtrack (`hls-player.js:1020`, `:1069`), the recovery from an error (`:1406`), the start (`:1657`, `:1688`). The loader remembers the id under which it sent the request, for `proxy-outcome.js`. A load that hls.js
   aborts while it waits is never sent. `stats.loading.start` is the moment it is sent, so the wait is not counted as the link's time. After a refusal
   the load stays waiting until the player is destroyed or a new seek is answered.
4. `#autoReconnect`, `whenAnswered` once in each attempt, directly after `#adoptProxy` or `#acquireTransport` and before the progress request or the new session. It stands there and not in
   `#recreateSessionUnderPlayer`, which would wait a second time. That method turns every error but an abort into a rebuild today (`loading.js:6287-6295`), and `#resumePlayback` then clears a player that
   still plays from its buffer and connects anew inside the same attempt. So it rethrows `SeekRefusedError`, `TRANSPORT_LOST`, and any failure once the connection is no longer open (a request made after the
   loss rejects with "Data channel is not open.", and `restateSoundtrack` answers "failed"), that one as `TRANSPORT_LOST`. `TRANSPORT_LOST` fails the attempt, the next follows.
   `SeekRefusedError` ends the reconnect: it is thrown on, as an error with `canRetry: false` is today, and `#runPlaybackTask` shows it with Retry.

   The loading is started once at the end of the attempt (`loading.js:5897`, `:6277`), and `startLoad(-1)` never takes the place of a seek's own start. hls.js 1.7.5 reads -1 as its `lastCurrentTime`
   (`dist/hls.mjs:21326`, `:29876`). Measured with that version over a fake media source (`test-plan.md`): after a seek backwards with the loading stopped, `startLoad(-1)` loads the segment of the new place while media is held; with an empty
   buffer it loads the one of the place the viewer has left first, and then the new one. The seek's own start names its position and is right in both cases. So:

   | The move of `SeekPosition` | At that point of the attempt |
   |---|---|
   | none is open: no seek was made, or the last one has loaded | `startLoad(-1)`, as today |
   | its seek was answered during the attempt | its `restated` and `startLoad` (`seekTo` with the seek's position), held back until now, and no `startLoad(-1)` |
   | its seek is not answered yet (made after the wait of this attempt) | nothing; the move starts the loading at its answer |
   | the player was rebuilt | nothing: the new player starts at the seek's position by itself |
5. `#rotateTransport`, `whenAnswered(signal, { connection })` with the trial's own connection, before `fetchActiveTranscodeProgressVia`. The store is given to the trial when it opens
   (`mediaReplaced: false`); `identifyViewer` and `#restateFileAndSubtitles` go. Until `adopted(connection)` the answer on the old connection counts for the loader; from then on the trial's.
   Any rejection fails the trial, which `disconnected` takes back; the next follows after 2 s, as today.
   A trial does not reach its own 60 s: the first connection was silent before the trial opened, so its 60 s of silence end first and the reconnects take over, or its delivery resumes and the trial is given up.

`#moveToPosition` sets `reportedAt` only for the end `adopted`. After `superseded` and `connection-lost` it goes to the branch that exists for a move without a report,
`#holds.releaseSeek(hold)`, so no hold outlives its seek. A seek that fails releases it as today.

## Which move is a seek

The element fires the same `seeking` for the viewer and for the page, and `#reportSeekIntent` (`loading.js:1340`) makes a seek of it after 300 ms. It knows two marks of an own move, `ownMove` of `hls-player.js` (`wasOwnMove`)
and `#seekEventPosition`. Neither covers a start: hls.js moves the element to the start position once the first fragment is there (`seekToStartPos`). Today that costs one more `/seek`; now it would be a new seek after every
opening and Retry. The marks are extended, no third is made:

1. `hls-player.js`, `onManifestParsed`: for a start position above zero `ownMove` is recorded before `startLoad`, in the form `rebuildMediaAt` uses: from the position to the position plus the larger of `maxBufferHole` and
   `maxFragLookUpTolerance`, not consumed, ended by `playing`, with the reason `started at <s>s`. `seekTo` uses the same form when the element has no media yet, because hls.js may then step forward a second time.
2. `loading.js`, `#applyPendingResume` (`:2270`) and `#switchToVideoFile` (`:4035`), when the element has media (`readyState` above 0): `#seekEventPosition` is set to the position before the assignment. `seeking` consumes it;
   `seeked` and `playing` clear it.
3. The viewer's Back and Forward (`:3643`) set no mark: they are a seek.
4. `#moveToPosition` (`:701`) sets `#seekEventPosition` only for `player-seek-request`. There the time bar's own assignment follows, and its `seeking` consumes the mark. For `native-seeking-event` the element has moved
   already and no such event is to come, so today the mark stays until `seeked` or `playing`, and a second native seek before the answer is taken for the page's own move and never written. The assignment that `seekTo`
   makes after the answer has its own mark, `ownMove`.

A native seek to within that tolerance of the start before the picture plays is not told apart; it changes the place by less than the tolerance, and the next report has the place.

## What `report` says of the place

`net-report.js` writes `report` every `REPORT_INTERVAL_MS` (1 500) and at the edges of today (`reportNow`), from the opening of a file to its closing,
connected or not. `openFile` is followed by `startNetReporter`; `tryCreateTranscodeSession` starts it again with the session's id and readings, as today; `stopNetReporter` goes with `closeFile`.
Today `releaseActiveTranscodeSessions` stops it (`torrent-session.js:549`), and every error screen releases the session (`#stopPlayback`, `TorrentSession.clear`). That call goes: after a release the reporter
goes on, and its reports have no `sessionId` until the next session. A pinned position is reported in place of `currentTime`:

1. pinned: at the opening, at each seek (the seek's position), at a rebuild of the media source (`#onMediaRebuild`, its position);
2. released: when the present seek is answered, no position waits in `#pendingCurrentTime`, `startLoad` of the last pin has run, the element is not `seeking` and has `readyState` 2 or more
   (`HAVE_CURRENT_DATA`);
3. while the element has `readyState` 0 and nothing is pinned, the last reported position stays. An error screen (`#stopPlayback`: `removeAttribute("src")`, `load()`) and `#switchToVideoFile`
   (`loading.js:4035`) empty the element, which then reads 0 s; a report of that would place the viewer at the beginning of the film after Retry.

`paused` is written with `report` in one change at a pause and a resume.

A file is never played from an address of the proxy, so no report has to serve that: it needs `transport.isHttp`, which only `ProxyTransport.fromHttp` gives, and nothing but tests calls that. Dead for the same reason, and
left in place by this change: the `canProbeDirectUrl` branches and `#tryPlayDirectUrl` (`loading.js:4380-4480`, `:5251`), the `proxy-direct` end of `streamFileToVideo` (`torrent-session.js:690-694`), `playFromUrl` and
`#sourcePlayback` (`:921`, `:970-989`), whose own start of the reporter goes with `reportPath`, and the `isHttp` branches of the release. A file from a webseed is played without a proxy and has no store.

`set` returns false when a list is above its bound or the store is full (the proxy's design, "Size"). Lists of samples are cut to their newest
128 before. If `set` still says no, the report is written again without `appendService`, `fragmentService` and `requestDemand`, so the place never ages. `replica.js` has logged the first refusal.

## When a connection is lost

1. `ControlConnection` and `WebRtcProxy` judge their silence from `open`, with no request and no rhythm needed: after 60 s without a message, unless the transport holds
   messages not yet handled (`getStats`), the connection is lost. `silenceVerdict` says `lost` before it looks at `outstanding` or `stalledAlready`. The verdict `stalled` keeps its conditions: it only raises the
   second connection (`onDeliveryStalled`).
2. `WebRtcProxy` builds the control connection again itself. What it needs comes as the fourth argument:
   `new WebRtcProxy(proxyId, proxyLocalPort, allowPrivateCandidates, { viewing, insideAttempt, beside })`. `Loading` gives `new ProxySelector({ viewing, insideAttempt })` the first two, and the selector hands them to every
   connection it makes; `#rotateTransport` adds `beside: true` to the options of `reconnectTo`. Without the argument there is no store, no seek waits and no attempt runs.

   | Name | What it is |
   |---|---|
   | `viewing` | the one object of `createViewingStore`, made once for the page; a file is opened and closed in it. A seek waits when `viewing.present?.state` is `"waiting"` |
   | `insideAttempt(proxy)` | true while `#autoReconnect` runs, and for a connection the page has not adopted (`#proxy !== proxy`), so for a trial of `#rotateTransport` |
   | `beside` | the connection is raised beside another; its first control channel is given to the store with `mediaReplaced: false`. Otherwise the first is given with true and a rebuilt one with false |
   | `proxy.viewingConnection` | the connection object of the present control channel, or null; for `whenAnswered(signal, { connection })` and `viewing.adopted(connection)` |

   The first control channel is given to the store when the whole connection is open (`#settleConnected`), a rebuilt one at its opening. `Loading` sets `viewing.onConnectionFailed` once, to
   `(connection, reason) => connection.lose(reason)`; `lose` is a method the objects of `WebRtcProxy` have beside the three the store uses, and calls `#fireConnectionLost(reason)`.
   1. Inside an attempt nothing is built again: the end of the control connection is the loss of the whole connection, `#fireConnectionLost("control association ended inside a reconnect")`, answered seek or not.
      The request or the wait of the attempt rejects with `TRANSPORT_LOST`, and the attempt has failed.
   2. With no seek waiting: at once, then every `RECONNECT_BACKOFF_MS` until one opens and stays; today there is one attempt (`:842`).
   3. With a seek waiting: once. If that one fails, `#fireConnectionLost("control association ended while a seek waits")`, and today's reconnects run. A seek made between two attempts starts the next at once, and that is the one.
      A control request does so as well when no seek waits, as today (`ControlConnection.wait` calls `open`, `:1270`): its failure rejects the request and is no loss, and the 2 s count from there. `open` gives
      an attempt under way to whoever asks, so there are never two.
   4. `onConnectionFailed` of the store (the seek was not answered, the proxy's store was refused) is a loss of the whole connection at once. An unanswered seek names
      one connection. A refused store concerns all: `replica.js` closes each open one, so the store calls `onConnectionFailed` for each it has, a trial of `#rotateTransport` included, whose trial then has failed. `replica.js` calls `onRefused` before it closes the
      connections (`:346-361`), so no rebuild begins; without this the control connection would be built again and refused every 2 s.

   `RECONNECT_BACKOFF_MS` moves from `loading.js:89` to `transport/delivery-deadline.js`, so it has one definition.
3. The 30 s after which the count of reconnects returns to zero (`#armStabilityTimer`) start when the present seek is answered.

## What `/seek`, `/net-report` and the restatements did

| Today | Now |
|---|---|
| `reportSeek`, `#sendSeek`, `viewGeneration`, `getGeneration` (`torrent-session.js`) | `viewing.seek`; the line `/seek sent to …` becomes `[seek] wait …` |
| `restateFile`, `#restateFileAndSubtitles`, `restateChoice` | gone: the replica of a new connection has file, place and choice |
| `restateSoundtrack` | stays, after the answer and before `startLoad`: the soundtrack is no fact of this stage (the proxy's design) |
| `positionSeconds`, `wantsToPlay` of `playback-plan` | gone; `paused` says the second |
| `identifyViewer`, `#announceViewer` | gone: the `source` of the first event names the viewer |
| `generation` of progress, `files`, `stats`, media paths | gone. The page drops a progress answer whose `seekId` is not the present seek's |
| `outcomeBelongsTo` by generation | by the id the loader remembered |
| link sample in the start, in the queries of `GET files` and `GET stats` (`linkMbps`, `linkSampleAgeMs`), and in the report | `link.sample`, when the transfer ends. Without a control connection it is not sent and not kept |

`#recoverLostAssignment` writes a seek to where the player stands, waits, and reloads as today.
`#onSessionGone` stays until stage 4 brings the fact `sessions`.

## The subtitle choice

`SubtitlePlayback` writes `subtitles`; writing the same choice again changes nothing. There is no answer to that. The progress answer names the choice it was made
with (`subtitles: { fileIndex, trackIndex, … }`), also when the proxy refuses the track (`ready: true`). `startSelection()` returns `{ state: "none" }` or
`{ state: "chosen", fileIndex, trackIndex }`, and `subtitleStartHold(start, readiness)` holds while the answer does not name the choice. No clock is compared, and
the wait ends with the first answer made after the choice arrived.

## Where this meets torrent-tv/meta#262

Its code is on `main` (`de19bbad`); the issue waits for a field check only. Both touch:

1. `#beginFrameReport` / `#settleFrameReport` (`loading.js:937-965`): a submission keeps `generation` and compares it with `viewGeneration`. It keeps the seek's id; "accepted" is the end `adopted`.
2. `#resumeFrameUnderKeptPlayer` (`:968`) makes a second seek after a reconnect, `reconnect-seek-restatement`. It must not: the same seek goes on waiting. It only renews the observation.
3. The line `[first-frame-observation]` becomes `[first-frame-observation] consumer=<c> seek=<id> waitId=<source>:<file>:<seek id> wait=<n> audioReady=true elapsedMs=<ms>`, with the stage fields
   of today after it. The wait id is the string under which the proxy keeps the wait (`ViewerPlaybackState.js:367`). The pattern in the proxy changes with it (its commit 1).

## The trace of the first frame

torrent-tv/meta#596 (server commits `7fe50e4b`, `811273a6`; line numbers are those of `811273a6`) puts `viewGeneration` into the context of each traced request. The id of the present seek takes its place, as in the proxy's
design, "The trace of the first frame". Nothing of playback reads the trace.

1. **The source.** `loading.js:2743`: `setViewer(() => ({ consumer: this.#session.consumerId, seekId: this.#viewing.present?.id ?? null }))`. The default in `actual-action-trace.js:24` is `seekId: null`. The present seek is stated in
   every state, `waiting` and `refused` too; whether a request is work of it the proxy decides by its adopted seek.
2. **The context.** `capture()` stays: action and seek are read together. `request()` writes `seekId: scope.seekId`. The number read from the query (`:157-162`) goes and nothing replaces it: no address names a seek. The consumer
   of an address still stands before that of the scope. `seekId` is always a key of the context, null without a file: the contract refuses a context without it.
3. **The media loader** (`webrtc-hls-loader.js:116`) takes its scope as the default of a parameter, when `load` is called. `load` now waits in `untilAnswered` first, so a load made during a seek would state what stood before the
   wait. The parameter loses its default; after the wait, beside `const seekId = …`: `if (actualTraceScope === undefined) actualTraceScope = waitTrace.actual.capture();`. The comparison is with `undefined`, because null
   is a scope too: no action was observed. A load asked again on a replacement connection (`:331`) hands its scope on, with the seek it was sent under. A request of a left action so never states the present seek.
4. **The clock** (`:208`): `const matchesSeek = context.seekId === frameRequest?.seekId && context.seekId === forecast?.seekId`, in place of `matchedGeneration`, with the same reason `request-mismatch`. No `??` on either side: null is
   an answer (no seek), undefined a missing one. The record has `seekId: context.seekId`. The scopes have the field already: `FrameForecastEvidence.begin` keeps it, and the proxy's `frameForecast` answers it, null before the first seek.
5. **The callers of the clock.** `files` (`loading.js:3471`) and `stats` (`:7616`) hand on the request of `begin`; `current` compares the present seek's id with the one read before the request. `fetchTranscodeProgress`
   (`torrent-session.js:1628`) writes the clock before the answer to an earlier seek is dropped, or that answer leaves no record. `current` there is: the present seek is still `askedUnder`, the answer names it (or there
   is no store to ask), and the frame request is current. `snapshotTransport` has no number to compare.
6. **What stays.** `revision` counts the attempts of one action within one gesture and does not say which seek is present. `epoch` of a clock names a process's clock. `version` stays 2, and the replay is the contract's.
   `wait-trace.js`, `proxy-transport.js`, `webrtc-proxy.js`, `client-logger.js` and `routes/api/client-logs/post.js` name no number and do not change: the last two check by the contract's version this change pins (task 1).

## Release

The proxy's design, "Order of release". This change needs the contract's version of the proxy's second commit from npm and is merged once the add-on's release exists.

What the viewer sees when the proxy is away for minutes, as at each change of its version (3 min 34 s, measured 25 December 2026):

1. The film plays on from the buffer the page holds.
2. The page tries to reconnect: two attempts to the same proxy, 10 s each with 2 s between, then one by choosing a proxy again. If another proxy can serve, the film goes on there at the
   reported place.
3. If the proxy that is away is the only one, the server holds the page's question for a proxy until one connects (`choose/post.js:67`), and nginx ends that request after its documented default
   `proxy_read_timeout` of 60 s (infra, `nginx/webauth.courses.conf`, sets none for it); the page asks a second time, for all addresses. So a proxy whose tunnel opens again within about
   142 s of the loss (10 + 2 + 10 + 60 + 60, calculated, not measured) is taken by attempt 3, and the film goes on without Retry. After that the connection-lost screen comes: 3 min 34 s are longer.
4. Retry, once the proxy is back, opens the file at the last report's place with the same seek, and playback goes on.

**Assumption** for AC 3.3: a restart of the add-on without a change of version is shorter than those 142 s. If it is not, the check needs Retry; the seek is the same in both cases, so the
criterion holds. The field check's log of the proxy gives the time from the stop to the open tunnel.
