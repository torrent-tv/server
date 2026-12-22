# wait-supply-line — delta spec (server), the playlist wait

## ADDED Requirements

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
