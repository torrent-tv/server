# wait-supply-line — delta spec (server), one reader of progress during a seek hold

## ADDED Requirements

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
