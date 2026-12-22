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
