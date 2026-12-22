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
