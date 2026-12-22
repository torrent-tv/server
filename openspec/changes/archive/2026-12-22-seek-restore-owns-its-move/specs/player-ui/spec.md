# player-ui — delta spec (server), a seek made through the time bar is reported once

## ADDED Requirements

### Requirement: The position a seek's restart assigns is the player's own move

When `HlsPlayer.seekTo` assigns `currentTime` to restart loading at the seek target, it SHALL record that assignment as
its own move at the target, consumed by the first `seeking` it answers, just before it assigns, so that `wasOwnMove` excuses
that `seeking` and the page does not report it as a viewer's seek. It SHALL record nothing when nothing is assigned, and
its log line SHALL name a seek restart, not a recovery. A `seeking` that no record owns SHALL still be reported.

#### Scenario: One click on the time bar sends one `/seek` (AC-52)
- **GIVEN** the production `createHlsPlayer` with a fake hls.js instance and a fake `HTMLVideoElement` at `readyState` 4 whose
  `currentTime` setter rounds to whole microseconds and fires one `seeking` per assignment; the page's `#moveToPosition` and
  `#reportSeekIntent` cut out of `public/components/loading/loading.js` over a fake session that counts `reportSeek` calls, a
  fake clock and the production `SeekPosition`
- **WHEN** a control request at 3104.4592893 s is handled, the fake session answers, `seekTo` runs, the first `seeking`
  (the control's own assignment) and the second `seeking` (`seekTo`'s) fire, and 400 ms of the fake clock pass
- **THEN** `reportSeek` was called once, the second `seeking` was answered by `wasOwnMove` with `restarted loading at the seek
  target 3104.5s`, and the page logged `restarted loading at the seek target 3104.5s (3104.5s) — not reported as a seek`

#### Scenario: The restart's line names the cause (AC-52)
- **GIVEN** the same player and element, the element at 12.25 s
- **WHEN** `seekTo(3104.4592893, element)` assigns
- **THEN** the log has one line beginning `[torrent-tv][hls] seek restart: position set to 3104.4592893s, the element was at
  12.25s`, and no line `position restored ... after recovery`

#### Scenario: Nothing assigned, nothing recorded (AC-52)
- **GIVEN** the same player and an element whose `currentTime` already equals the target
- **WHEN** `seekTo` runs and a native `seeking` at the target then fires
- **THEN** `wasOwnMove` answers `null` for it and no `seek restart` line was logged

#### Scenario: A restart that waits for metadata records when it assigns (AC-52)
- **GIVEN** the same player and an element at `readyState` 0
- **WHEN** `seekTo` runs, then `loadedmetadata` fires
- **THEN** `wasOwnMove` answers `null` before `loadedmetadata`, the record exists when the assignment is made, and the
  `seeking` that assignment fires is answered once with the seek-restart reason

#### Scenario: A record excuses one `seeking` only (AC-52)
- **GIVEN** the same player after a restart's record was answered once
- **WHEN** a native `seeking` at the same position fires again
- **THEN** `wasOwnMove` answers `null` and the page reports it as a viewer's seek after its debounce

#### Scenario: A viewer's seek away from the target is reported (AC-52)
- **GIVEN** the same player holding the restart's record
- **WHEN** a native `seeking` fires at a position further than 0.01 s from the target
- **THEN** `wasOwnMove` answers `null` and the record is kept

#### Scenario: The rebuild path is unchanged (AC-52)
- **GIVEN** the production player after `recoverMediaError` has put the element back with the rebuild's own record
- **WHEN** the rebuild assigns `currentTime`
- **THEN** the log line is `[torrent-tv][hls] position restored to <s>s after recovery`, and the record is the rebuild's (`consume:
  false`, range up to the start tolerance), not a seek's
