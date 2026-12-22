# wait-supply-line Specification

## Purpose

TBD - created by archiving change wait-supply-line. Update Purpose after archive.

## Requirements

### Requirement: The supply line is read for the file being opened during the start wait

While a file waits to start, in the first-segment phase and in the prebuffer phase, the page SHALL read the
source's stats for the file being opened after each forecast read, by the file index of the call that opens it,
and SHALL publish the newest answer in the next `PROXY_EVENTS.MEASURED`. The read SHALL NOT depend on the index of
the file now playing. With no valid file index the stats reader SHALL make no request and answer `null`.

#### Scenario: Prebuffer phase of a cold open (AC-8)
- **GIVEN** the production `#waitForPrebuffer` and `#fetchBufferingStats`, `#activeFileIndex` -1, file index 3
  being opened, a fake transport whose stats answers differ in rate and bytes between the first and second request,
  and forecasts that hold the start for two reads
- **WHEN** the wait runs
- **THEN** each forecast read is followed by one request `/api/sources/<key>/stats?fileIndex=3`, and the
  `MEASURED` event published after the second read carries the second answer's rate and bytes

#### Scenario: First-segment phase of a cold open (AC-8)
- **GIVEN** the production `#startTranscodeProgressPoll` and `#fetchBufferingStats`, `#activeFileIndex` -1, file
  index 3 being opened
- **WHEN** two progress reads are made
- **THEN** each is followed by one request `/api/sources/<key>/stats?fileIndex=3`, and `#lastDownloadStats` holds
  the newest answer when the progress is rendered

#### Scenario: No valid file index (AC-8)
- **GIVEN** `#fetchBufferingStats` called with -1, `undefined` or 1.5
- **THEN** it answers `null` and the transport receives no request

### Requirement: The playlist wait reads the supply line after each progress read

While the page waits for the session's HLS playlist, each progress read of that wait SHALL be followed by one read of the
source's stats for the file being opened (`/api/sources/<key>/stats?fileIndex=<opening file>`), before the next progress
read or the playlist fetch that ends the wait. The newest answer SHALL be what the progress is rendered with, as in the
first-segment poll, and a failed read SHALL leave the previous answer.

#### Scenario: Each progress read of the playlist wait has its stats read (AC-34)
- **GIVEN** `waitForHlsPlaylist` with a fake transport whose playlist answers 202 twice and then a playlist with a segment,
  whose progress answers are distinct, wired to the production progress handler with `#activeFileIndex` -1 and file
  index 3 being opened, and a clock that lets two progress reads happen
- **WHEN** the wait runs
- **THEN** each progress request is followed by exactly one request `/api/sources/<key>/stats?fileIndex=3` before the next
  progress request or the playlist request that returns the segment, and the render of each progress follows its stats
  read

#### Scenario: The poll and the playlist wait share one handler (AC-34)
- **GIVEN** the production `#showWaitProgress`
- **WHEN** it is called by the first-segment poll and by the playlist wait's callback
- **THEN** both calls make the same request sequence for the same progress answer (one stats read for the opening file,
  then one render)

#### Scenario: A failed stats read does not stop the wait (AC-34)
- **GIVEN** the playlist wait of the first scenario with a transport whose stats request fails
- **WHEN** the wait runs
- **THEN** the progress is still rendered, the previous stats answer stays, and the wait ends when the playlist has a
  segment

#### Scenario: No valid file index (AC-34)
- **GIVEN** the handler called with the file index -1 or `undefined`
- **WHEN** a progress is shown
- **THEN** no stats request is made and the progress is rendered

### Requirement: The first-segment poll's progress read in flight is the pre-buffer wait's first read

When the first-segment poll is stopped while a progress read of its own is in flight, that read SHALL be handed to the
pre-buffer wait, whose first progress read SHALL be that read, not a new request. The supply-line read that follows every
progress read of the pre-buffer wait SHALL follow it. With no read in flight the pre-buffer wait SHALL read as before.

#### Scenario: Metadata resolves while a poll read is in flight (AC-44)
- **GIVEN** the production `#startTranscodeProgressPoll`, `#showWaitProgress`, `#waitForPrebuffer` and
  `#fetchBufferingStats` with a fake transport whose first progress answer is held, and file index 3 being opened
- **WHEN** the poll's stop function is called before that answer arrives, and the pre-buffer wait is started with what stop
  returned, and then the answer is released
- **THEN** exactly one progress request was sent for that read, and exactly one request
  `/api/sources/<key>/stats?fileIndex=3` follows it before the next progress request

#### Scenario: The handed-over read keeps the time the poll asked it (AC-44)
- **GIVEN** a poll read asked at time t1, a subtitle answered at t2 > t1, and the pre-buffer wait taking that read over at
  t3 > t2
- **WHEN** the wait stores the read's answer
- **THEN** its `cachedProgressRequestedAt` is t1, and the subtitle hold counts the subtitle as not weighed

#### Scenario: No read in flight (AC-44)
- **GIVEN** the same page and a poll that is between two reads when it is stopped
- **WHEN** the stop function is called
- **THEN** it returns null, and the pre-buffer wait sends its own first progress request as before

#### Scenario: The handed-over read fails (AC-44)
- **GIVEN** a held poll read that then fails with a `no-capacity` outcome while another proxy may serve
- **WHEN** the pre-buffer wait has taken it over
- **THEN** the wait handles the failure as it handles a failure of its own read, and no second progress request is sent for it

#### Scenario: The poll renders nothing after its stop (AC-44)
- **GIVEN** the first scenario
- **WHEN** the answer is released
- **THEN** the poll makes no stats request and renders no progress of its own: only the pre-buffer wait reads stats for it

### Requirement: During a seek hold one loop reads the progress and the supply line follows each read

While a seek hold loop runs, it SHALL be the only loop of the page that reads `/progress`: the buffering poll SHALL make no
progress and no stats request. Each progress read of the loop that keeps the wait SHALL be followed by one stats read for the
playing file before the next progress read, whose answer SHALL reach `#lastDownloadStats`, the effective-quality note and the
published measurements. Reads of the loop and of the poll SHALL be made in turn, never overlapping.

#### Scenario: The poll ticks during a seek hold (AC-51)
- **GIVEN** the production `#holdSeekUntilReady` and `#showBuffering` poll with a fake transport and session, `#activeFileIndex`
  3, and a seek hold whose forecasts are not ready for three passes
- **WHEN** the poll's tick runs between the passes
- **THEN** the tick sends no progress request and no stats request, and the loop's passes send one progress request each,
  each followed by one request `/api/sources/<key>/stats?fileIndex=3` before the next progress request

#### Scenario: The answer that releases has no stats read (AC-51)
- **GIVEN** the same page and a third forecast that is ready
- **WHEN** the loop reads it
- **THEN** the seek owner is released after that progress request, with no stats request after it

#### Scenario: A poll read in flight when the loop starts (AC-51)
- **GIVEN** the poll's progress read held in flight
- **WHEN** the seek hold loop starts and the poll's read is then answered
- **THEN** the loop's first progress request is sent only after that answer, and never are two progress requests in flight

#### Scenario: A poll tick while a read is queued or in flight sends nothing (AC-51)
- **GIVEN** a progress read in flight that takes longer than three poll periods (4500 ms), and no seek hold loop
- **WHEN** the poll's tick runs three times meanwhile
- **THEN** no further progress request is sent and none is queued; the first tick after the read is answered sends one

#### Scenario: A read that waits for the turn says so on its edges (AC-51)
- **GIVEN** the poll's progress read in flight, asked 300 ms earlier
- **WHEN** a seek hold loop's read asks for the turn and the poll's read is answered 200 ms later
- **THEN** one line `[progress] seek hold read waits for the read in flight, asked 300 ms ago by poll` is logged when it
  asks, one line `[progress] seek hold read got its turn after 200 ms` when it gets the turn, and no line for a read that
  found the turn free

#### Scenario: Two seeks (AC-51)
- **GIVEN** a seek hold loop with a progress read in flight and a later seek that takes its hold
- **WHEN** the later seek's loop starts
- **THEN** its first progress request is sent after the earlier loop's read is answered, the earlier loop ends without a stats
  read or a publication, and at most one progress request is in flight at any time

#### Scenario: The supply line reaches the display and the quality note (AC-51)
- **GIVEN** the same page and a `wait` answer carrying `servingVerdict`, `minimumBufferSeconds` and `requestedHeight`, and a stats
  answer of 4 peers
- **WHEN** the loop handles it
- **THEN** `#lastDownloadStats` is that stats answer, `#noteEffectiveQuality` was called once with the progress answer, and
  the `MEASURED` event the loop publishes carries both the stats and the progress

#### Scenario: The next ask is counted from the answer (AC-51)
- **GIVEN** a forecast whose delay is shorter than the cadence and a stats read that takes a measured time on a fake clock
- **WHEN** the loop sleeps before its next ask
- **THEN** the sleep is the forecast's ask time less the time since the answer, not the whole ask time

#### Scenario: The poll reads again when no loop runs (AC-51)
- **GIVEN** the same page after the last seek hold loop ended
- **WHEN** the poll's tick runs
- **THEN** it sends one progress request followed by one stats request, as before this change

#### Scenario: A loop's failed read (AC-51)
- **GIVEN** a seek hold loop whose progress read fails with a non-abort error
- **WHEN** the loop handles it
- **THEN** it asks again after 1500 ms, makes no stats request for that read, and the turn is released for the next read

### Requirement: A seek hold loop whose hold a later seek has taken sends no progress request after its turn

A progress read of a seek hold loop SHALL send no `/progress` request once it gets the turn if its loop no longer holds the
seek. It SHALL free the turn, log one `dropped` line and end its loop without a stats read. The buffering poll's read SHALL
never be dropped, and a read already sent when the hold is taken SHALL end with its answer.

#### Scenario: A queued read of a replaced loop sends nothing (AC-54)
- **GIVEN** the production `#holdSeekUntilReady` and `#showBuffering` poll with a fake transport and session; the poll's
  progress read in flight; seek 1's loop started and its read queued behind it; seek 2 then takes the hold
  (`#holds.beginSeek()`) and its loop starts
- **WHEN** the poll's read is answered
- **THEN** seek 1's loop sends no progress request and ends, one line `[progress] seek hold read dropped at its turn after <n>
  ms: its seek is no longer held` is logged, the next progress request is seek 2's loop's, sent without waiting for another
  answer, and at most one progress request was in flight at any time

#### Scenario: A read in flight at the takeover is not cancelled (AC-54)
- **GIVEN** seek 1's loop with a progress read already sent and not answered, and seek 2 taking the hold
- **WHEN** the read is answered
- **THEN** no `dropped` line is logged, seek 1's loop ends without a stats read or a publication, and seek 2's first request
  is sent after that answer

#### Scenario: A read whose loop still holds the seek is sent (AC-54)
- **GIVEN** the poll's read in flight and seek 1's loop queued behind it, no later seek
- **WHEN** the poll's read is answered
- **THEN** seek 1's loop gets its turn (`got its turn after <n> ms`) and sends its request, and no `dropped` line is logged

#### Scenario: A read whose playback ended is dropped (AC-54)
- **GIVEN** a seek hold loop's read queued behind a read in flight
- **WHEN** the playback epoch changes before the read in flight is answered
- **THEN** the loop sends no request at its turn, logs the `dropped` line, and ends

#### Scenario: The poll's read is never dropped (AC-54)
- **GIVEN** the poll's progress read, asked with no `stillWanted`, while a seek no longer holds the picture
- **WHEN** it gets its turn
- **THEN** it sends its request, and no `dropped` line names the poll

#### Scenario: A read that finds the turn free and a hold gone sends nothing (AC-54)
- **GIVEN** a seek hold loop that asks for the turn with no read ahead of it, and a later seek that takes the hold in the same
  step, before the read's first `await` returns
- **WHEN** the read gets its turn
- **THEN** it sends no request, and the only line it logs is the `dropped` line (no `waits for the read in flight` line)
