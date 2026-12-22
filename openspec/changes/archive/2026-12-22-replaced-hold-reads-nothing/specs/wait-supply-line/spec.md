# wait-supply-line — delta spec (server), a replaced seek hold loop reads nothing at its turn

## ADDED Requirements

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
