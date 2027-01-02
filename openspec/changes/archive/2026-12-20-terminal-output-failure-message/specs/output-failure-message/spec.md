# output-failure-message — delta spec

## ADDED Requirements

### Requirement: A terminal output failure while preparing is told to the viewer at that answer
When the page is preparing playback (opening a file) and the proxy answers that
an output cannot be made, the loading flow SHALL end at that answer and show a
message that names the file being opened and that offers no Retry. The proxy
answers so by a response with `canRetry:false` (the player's fatal error with
`outputTerminal`) or by a progress answer with `state: "failed"`. The page MUST
NOT wait for another poll or the viewer's action. This holds in every phase of
the preparation: the gap between the manifest reaching the player and the wait
for the output's start, the wait for the first segment, and the pre-buffer. The
viewer is told once; a report from the player of a replaced attempt changes
nothing. The waits that end at that answer are the gap (the start's wait refuses
to begin), the pre-buffer loop (at its next turn) and the first segment's wait
(aborted at once); a wait that reads the viewer's cancel directly (the wait for
the viewer's click, the reconnect loop) does not end. While the viewer is being
moved to another proxy (`#moveToAnotherProxy`, after a refusal with no capacity,
`#leavingProxy`), a terminal answer for an output of the proxy being left does
not end the move and shows nothing at that time, so a viewer that another proxy
can serve is not told the file cannot be prepared; the answer is held, not
dropped, because the player reports it once. If the move ends with the viewer
still on that proxy (no other proxy, or moved on to the same one) the held answer
tells the viewer then, naming the file; if the viewer moved, it is discarded. A
proxy failure is recorded in the wait trace as outcome `output-failed`, not
`cancelled`, on every span it ends, the pre-buffer span included.

#### Scenario: The terminal fatal comes in the gap or in the pre-buffer
- **WHEN** the player reports a fatal error whose output is terminal while the
  page is in the gap before the start's wait, or in the pre-buffer
- **THEN** the failure view is shown at once with the same message, once, and
  the loading flow ends at that answer (the gap's flow when it reaches the
  start's wait, the pre-buffer loop at its next turn) instead of waiting

#### Scenario: A replaced attempt's player reports a terminal fatal
- **WHEN** the player of an attempt that was replaced reports a terminal fatal
- **THEN** nothing is shown and the live attempt goes on

#### Scenario: The proxy being left reports a terminal fatal during the move and the viewer is moved
- **WHEN** a proxy refused the opening or the wait for the start with no
  capacity, the page is moving the viewer to another proxy, the player of the
  proxy being left reports one fatal error whose output is terminal before the
  move has ended, and the move ends with the viewer moved
- **THEN** nothing is shown, at that time or later, and the viewer is on the
  other proxy

#### Scenario: The proxy being left reports a terminal fatal during the move and no other proxy can serve
- **WHEN** a proxy refused the opening or the wait for the start with no
  capacity, the page is moving the viewer to another proxy, the player reports
  one fatal error whose output is terminal before the move has ended, and the
  move ends with no other proxy (the attempt stays on that proxy)
- **THEN** nothing is shown during the move; when it ends the failure view is
  shown once with the same message, naming the file, and the attempt's waits end
  at that answer

#### Scenario: A move is replaced by a new attempt
- **WHEN** the player reported one terminal fatal during a move, and a new
  attempt replaced the attempt before the move ended
- **THEN** that answer is not told in the new attempt, neither when the new
  attempt's own move finds no other proxy nor by holding back the new attempt's
  own terminal fatal

#### Scenario: The proxy the attempt stays on reports a terminal fatal after the move found no other proxy
- **WHEN** the move found no other proxy, the wait for the start goes on, and the
  player reports a fatal error whose output is terminal
- **THEN** the failure view is shown at that answer with the same message

#### Scenario: A terminal fatal arrives while a failed progress answer is being reported
- **WHEN** a terminal fatal arrives while a progress answer with
  `state: "failed"` is already ending the first segment's wait
- **THEN** the failure view is not shown again

#### Scenario: The player reports a terminal fatal while preparing
- **WHEN** the player reports a fatal error whose output is terminal and the
  page is preparing the file "Your A Mother Fuck3r.mov"
- **THEN** the failure view is shown with a message containing
  "Your A Mother Fuck3r.mov", without Retry, before any further wait

#### Scenario: The progress answer is failed
- **WHEN** a progress poll answers `state: "failed"` while the page prepares
  that file
- **THEN** the failure view is shown at that answer with the same message, and
  no earlier answer (`state: "preparing"`) showed a failure

#### Scenario: The proxy's reason is not shown
- **WHEN** the proxy's answer carries a reason (for example ffmpeg's text)
- **THEN** the message to the viewer does not contain it, and the log line
  keeps it

#### Scenario: The file's name is not known
- **WHEN** the file being opened has no entry in the session's file list, or its
  name is empty
- **THEN** the message is the general final message of
  `public/domain/viewer-failure.js`, `canRetry` false

#### Scenario: The name is shown as text
- **WHEN** the file's name contains markup characters
- **THEN** the message contains the name unchanged, and the failure view writes
  it with `textContent` (no HTML)

#### Scenario: The wait trace records the proxy failure as output-failed
- **WHEN** a terminal fatal ends the attempt in the first segment's wait, the gap
  or the pre-buffer, or a progress answer with `state: "failed"` ends the first
  segment's wait
- **THEN** the wait's outcome (for the terminal fatal) and the span it ends (the
  first segment's wait, the pre-buffer) record `output-failed`, not `cancelled`

#### Scenario: The viewer's cancel is still recorded as cancelled
- **WHEN** the viewer cancels in the first segment's wait or in the pre-buffer
- **THEN** the span of that wait records `cancelled`

### Requirement: Other fatals keep their handling
A fatal the proxy says can be retried, while preparing, SHALL NOT end the
preparation by the player's report: the loading flow reports it as before. A
fatal after playback started SHALL keep offering a restart with the message
`Loading.MESSAGES.playerCannotContinue` and `canRetry` true.

#### Scenario: A retryable fatal while preparing
- **WHEN** the player reports a fatal error that is not terminal while preparing
- **THEN** no failure view is shown by that report and the log says
  "the loading flow will report it"

#### Scenario: A terminal fatal after playback started
- **WHEN** the player reports a terminal fatal after playback started
- **THEN** the restart offer is shown as before, with the retryable message

## Interface the tests rely on

1. `options.onUnrecoverable(details, { outputTerminal })` of `hls-player.js`
   passes `outputTerminal: data?.outputTerminal === true`;
   `#onPlayerUnrecoverable(details, epoch, { outputTerminal } = {})` receives it.
2. The file's name is the `name` of the entry of `#session.current.files` whose
   `index` is the file being opened (`#openingFileIndex`; `#activeFileIndex` once
   set).
3. The message is a `viewerError` (`public/domain/viewer-failure.js`) with
   `canRetry` false; its wording is the function `Loading.MESSAGES.outputCannotBeMade`
   of the name, and must contain the name. One method, `#outputFailedError`,
   makes it for both paths.
4. A terminal fatal tells the viewer itself (`#failWith`), then ends the
   attempt's waits silently: the first segment's wait through the abort of its
   signal, every other wait through `#throwIfCancelled`. The abort is
   `#outputCannotBeMadeAbort`, an `AbortError` whose `outcome` is `output-failed`
   (the wait trace and the subtitle hold record it so, not as a cancel). The
   handing of the failure has no throwing failure in production
   (`document.dispatchEvent` does not throw); the only silent drop is
   `torrent-tv.js` `#onPlaybackFailed`, where `#send` returns false for an
   abandoned attempt and nothing is to be shown. The progress path is
   `#assertTranscodeProgress` through the existing poll, reported by the loading
   flow.
5. `#leavingProxy` is set when `#moveToAnotherProxy` starts, and cleared when it
   ends without moving the viewer, when the next proxy's player is made
   (`playHls`) and when an attempt begins. A terminal answer that arrives while it
   is set is held. `#moveToAnotherProxy` itself, before it returns "no other
   proxy" (or "moved on" with the viewer still on that proxy), hands the held
   answer back to `#onPlayerUnrecoverable` with the flag cleared, so every
   caller sees the attempt ended at that answer; on "moved", and on the return
   for a changed epoch, the held answer is not replayed and the next attempt
   starts with none.
6. A span's outcome in the wait trace is `output-failed` when the error that
   ends it carries `outcome: "output-failed"` (`WaitTrace.run`); a viewer's
   cancel keeps `cancelled`.
