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
