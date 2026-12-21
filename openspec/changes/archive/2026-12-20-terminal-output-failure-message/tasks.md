# Tasks: Tell the viewer when an output cannot be made

## 1. Implementation

- [x] 1.1 `hls-player.js`: `onUnrecoverable(details, { outputTerminal })`
- [x] 1.2 `loading.js`: `#onPlayerUnrecoverable(details, epoch, { outputTerminal })`
      acts on a terminal fatal only for the live attempt (the player's `epoch` is
      the current playback epoch) while the page is preparing, and only for the
      proxy the attempt is on: while `#leavingProxy` is set it shows nothing,
      ends nothing and holds the answer (1.8). `#leavingProxy` is set at the start
      of `#moveToAnotherProxy`; it is cleared when the move ends without moving
      the viewer ("no other proxy", "moved on"), in the `playHls` callback (the
      next proxy's player is made) and in `#beginPlaybackAttempt`. Otherwise the
      handler acts as before: a non-terminal fatal keeps returning early while
      preparing, a fatal after playback started offers the restart.
- [x] 1.3 `loading.js`: a terminal fatal of the live attempt tells the viewer
      once (`#failWith` with the error of `#outputFailedError`), records that the
      attempt's output cannot be made (`#outputCannotBeMade`) and ends the first
      segment's wait by aborting its signal with `#outputCannotBeMadeAbort`, the
      silent `AbortError` whose `outcome` is `output-failed`. The failure's
      hand-over has no throwing failure in production (`document.dispatchEvent`
      does not throw); the one silent drop is `torrent-tv.js` `#onPlaybackFailed`
      when `#send` returns false for an abandoned attempt, where nothing is to be
      shown. A terminal fatal while a failed progress answer is already ending the
      first segment's wait tells nothing more.
- [x] 1.4 `loading.js`: `#throwIfCancelled` also throws while
      `#outputCannotBeMade` is set (with the same silent abort, `output-failed`), so
      every wait that ends at it ends at the answer: the gap at the start of
      `#waitForStart`, the pre-buffer loop at its next turn. The waits that read
      `#cancelRequested` directly (`#waitForActionClick`, the reconnect loop) do
      not end. `#beginPlaybackAttempt` clears the flag.
- [x] 1.5 `loading.js`: `#outputFailedError(reason)` makes the error for both
      paths (the player's terminal fatal and `state: "failed"`): a `viewerError`
      naming the file being opened, no Retry, `outcome: "output-failed"`; without
      a name a plain error (the general final message); the reason goes to the
      log only. `Loading.MESSAGES.outputCannotBeMade(name)` is its wording.
- [x] 1.6 `loading.js`: `#assertTranscodeProgress` throws the error of
      `#outputFailedError` for `state: "failed"`
- [x] 1.7 Changeset for `@torrent-tv/server`
- [x] 1.8 `loading.js`: a terminal answer that arrives while `#leavingProxy` is
      set is held, not dropped (the player reports it once). When
      `#moveToAnotherProxy` ends with the viewer still on that proxy ("no other
      proxy", or "moved on" with the viewer still there) it hands the held answer
      back to `#onPlayerUnrecoverable` with the flag cleared, before it returns, and
      logs that edge; on "moved" it discards it. The return for a changed epoch
      does not replay it, and `#beginPlaybackAttempt` clears it.
- [x] 1.9 `wait-trace.js`: `WaitTrace.run` records `output-failed` for a span
      that an error with `outcome: "output-failed"` ends (the first segment's
      wait, the pre-buffer), in the one place that maps an error to an outcome.

## 2. Test plan (torrent-tv/meta#504, AC-4)

### 2.1 Scope and risk

1. Files in scope and their tests:
   1. `public/components/loading/loading.js` (`#onPlayerUnrecoverable`,
      `#assertTranscodeProgress`, `#waitForStart`, `#moveToAnotherProxy`):
      `test/loading-output-failure.test.js`, which runs the source's own methods
      as `test/loading-attempt-failure.test.js` does.
   2. `public/domain/hls-player.js` (`onUnrecoverable` argument): not unit
      tested, see 2.1.2.
   3. `test/loading-attempt-failure.test.js`: its harness adds the private
      methods that the listed ones call by name (as
      `test/loading-output-failure.test.js` does), so a private method the code
      adds does not need an entry in a fixed list.
2. Out of scope:
   1. `hls-player.js` `recoverFatal`: no existing test drives hls.js's fatal
      path without a browser; the argument is one expression
      (`data?.outputTerminal === true`) and `test/hls-load-control.test.js`
      already tests that `outputTerminal` is set. The end-to-end check
      (2.2.3) shows it in the field.
   2. `public/domain/viewer-failure.js`, `hls-load-control.js`: unchanged.
   3. The proxy's answers: unchanged; the proxy tests of its own change cover
      them.
   4. The pre-buffer loop `#waitForPrebuffer` itself: it reads the page's buffer
      and the proxy's readiness, so the harness replaces it with a loop that ends
      only at the cancel check (`#throwIfCancelled`: the epoch, the viewer's
      cancel and `#outputCannotBeMade`), which the real loop makes at each turn.
      The cases of 2.3 for the pre-buffer show that the viewer is told at the
      player's answer, that the stand-in ends at that check, and how the span
      `C1.prebuffer` is recorded; the loop's other ends (a media error, a progress
      read that fails or is refused when another proxy may serve, a readiness
      verdict "fail", the release) are its own and unchanged.
   5. The callers of `#moveToAnotherProxy` (`#playVideoFile`, `#rebuildAtPosition`
      paths): the harness's `moving` follows `#playVideoFile`'s two calls. A move
      that ends "moved on" with the viewer still on that proxy needs
      `#canRebuildAtPosition()` false, which no sequence of the harness reaches
      with a held answer: not covered.
3. Depth: the loading flow's failure path is high risk (the viewer sees a
   silent wait or a wrong message), so every case of 2.3 is written. The
   player's fatal path after playback started is low risk: one negative case.

### 2.2 Types and levels

1. Unit (the component's methods with fakes at the session and the player):
   `node --test test/loading-output-failure.test.js`
2. The existing neighbour stays green:
   `node --test test/loading-attempt-failure.test.js`
3. End to end: after the release, a `.mov` the proxy cannot copy is opened on the
   Home Assistant host (skill `ha-field-check`); the page log shows the failure
   view with the file's name at the proxy's answer. Not run by the test writer.
4. Exit: `npm test` (lint and every `node --test`).

### 2.3 Cases (`test/loading-output-failure.test.js`)

Positive (AC-4):

1. A terminal fatal while preparing: the failure view at that answer, naming
   the file, `canRetry` false.
2. The same fatal: the player's own text (`fragLoadError`) is not in the message,
   and the log keeps it (two tests).
3. `state: "failed"` after two `state: "preparing"` answers: no failure at
   the first two answers, the failure at the third, naming the file.
4. `state: "failed"`: ffmpeg's text is not in the message and is in the log.

Negative and boundary:

5. A terminal fatal for a file index with no entry, and for an entry with an
   empty name: the general final message, `canRetry` false.
6. A name with markup characters appears unchanged in the message.
7. A fatal that is not terminal while preparing (flag false, or no flag): no
   failure, the log line "the loading flow will report it" (today's behaviour,
   passes before the fix).
8. A terminal fatal after playback started: the restart offer with
   `Loading.MESSAGES.playerCannotContinue`, `canRetry` true (passes before the
   fix).
9. `state: "failed"` for a file with no known name: the general final message
   (passes before the fix).

The phases in which the player can report while the page prepares (the
"first segment" of `#waitForStart` phase 1, the "pre-buffer" of phase 2, and
the "gap" between the manifest being handed to the player and `#waitForStart`):
the page is preparing, so AC-4 holds in each (the harness reaches each one and
the test checks it was reached).

Positive (AC-4), phases after the first segment (reviewer finding 1):

10. A terminal fatal in the gap and in the pre-buffer: the failure view at that
    answer, naming the file, `canRetry` false, and exactly one failure when the
    flow has unwound.
11. The same fatal in each: the player's text is not in the message and the log
    keeps it.
12. A terminal fatal in the gap: when the flow reaches `#waitForStart` it ends
    without a cancel and the viewer is not told a second time.

Negative and boundary, phases and epoch:

13. A fatal that is not terminal in the gap and in the pre-buffer (flag false,
    or no flag): no failure, the log line "the loading flow will report it", the
    flow goes on (passes before the fix).
14. A terminal fatal whose `epoch` is not the current playback epoch, in the
    first segment, the gap and the pre-buffer: no failure, the flow goes on
    (reviewer finding 2; the epoch guard of `#failPlayback`). In the gap and the
    pre-buffer it passes before the fix and guards the new path.

The move to another proxy (the proxy refused with no capacity; the harness runs
the source's `#moveToAnotherProxy` and fakes the pool's answer, the connection
and the restriction of the next transport) and the wait trace:

15. A terminal fatal, reported for the output of the proxy being left while the
    page awaits the pool's answer, after a refusal at the opening and after a
    refusal at the wait for the start (two tests): nothing is shown, the move
    goes on, the pool's other proxy is used, and nothing is shown after the move
    ends either.
16. The same single fatal during the move, then the move ends with no other proxy,
    after a refusal at the opening and at the wait for the start (two tests): the
    viewer is told once when the move ends, naming the file, `canRetry` false,
    and the flow ends at that answer. The player reports a terminal fatal once,
    so this is the only report there is.
17. The move finds no other proxy and the wait for the start goes on, and the
    player then reports its one terminal fatal (it came after the move): the
    viewer is told, naming the file, `canRetry` false (passes before the fix and
    guards against a flag that outlives the move).
18. A move that a new attempt replaced ends "moved on" at the pool's answer
    (the return for a changed epoch), after one terminal fatal fell into its
    window (two tests): the held answer is not told when the new attempt's own
    move finds no other proxy, and it does not hold back the new attempt's own
    terminal fatal in its first segment.
19. A terminal fatal reported at the moment a failed progress answer aborts the
    first segment's wait: one failure, the loading flow's. Only this case shows
    the guard of the running wait.
20. The wait trace (a `WaitTrace` handed to the harness): a terminal fatal in the
    first segment, the gap and the pre-buffer ends the wait with `output-failed`
    (three tests); in the first segment it ends the span `B11.metadata`, and in
    the pre-buffer the span `C1.prebuffer`, with `output-failed` (two tests); a
    progress answer with `state: "failed"` ends `B11.metadata` with
    `output-failed` (one test); the viewer's cancel in the first segment and in
    the pre-buffer still ends the span as `cancelled` (two tests).

Not covered: a progress answer that arrives after the viewer cancelled (the
existing abort handling, `test/loading-attempt-failure.test.js` and
`#isAbortError`), and `state: "failed"` after playback started (the poll runs
only while preparing).

### 2.4 Rules and expected failure

1. A test that fails at a commit carries `todo: "AC-4"` in the test commit; the
   code commit removes the marks (the unmark patch), so the final head carries
   none. The failures below are those before the fix; a case that already
   passed is not marked.
2. Cases 1, 2, 3, 4, 5 and 6 (seven tests) failed before the fix: 1, 2 and 6, and
   the log test of 2, with "the viewer was shown nothing at the proxy's answer"
   (`0 !== 1`: `#onPlayerUnrecoverable` returns while `#isProcessing`), 5 with
   an empty failure list, 3 and 4 with the general message that does not
   contain the file's name. Cases 7, 8 and 9 passed before the fix and guard
   today's behaviour.
3. Cases 10, 11 and 12 (five tests) and case 14 in the first segment (one test)
   failed before the fix: cases 10, 11 and 12 with "the viewer was shown nothing
   at the proxy's answer" (`0 !== 1`: the handler returned when no
   `#preparationAbort` existed, which is outside phase 1), and case 14 in the
   first segment with "a replaced attempt's fatal ended the live preparation"
   (no epoch check). Case 13 and case 14 in the gap and the pre-buffer passed
   there too.
4. The harness of `test/loading-attempt-failure.test.js` is shown by a code that
   adds a private method used by `#assertTranscodeProgress`: the old list fails
   to build the class, the new harness builds it.
5. No real timer or sleep: the answers are driven by `mock.timers` and the
   event loop's turn; each test has the runner's `timeout` as a backstop only.
   Every event a test fires is one the producer sends: the player reports a
   terminal fatal once per player (`hls-player.js`, `unrecoverableAnnounced`).
6. The commit of round 4 marks `todo: "AC-4"` and shows failing, on the code of
   the head `f858d69d`, with `node --test test/loading-output-failure.test.js`:
   1. case 16 (two tests): "the proxy's one answer was dropped: the viewer was
      shown nothing" (`0 !== 1`): the head's handler returns while the move is
      open and keeps nothing.
   2. case 20, the span of the first segment's wait and the span `C1.prebuffer`
      (two tests): `'cancelled' !== 'output-failed'` (`WaitTrace.run` maps by the
      error's name only).
   3. case 20, the failed progress answer (one test): `'error' !== 'output-failed'`.
   Cases 15, 17, 18, 19 and the other tests of case 20 pass on the head: the
   wait's `output-failed` outcome is recorded by `#runPlaybackTask`, the viewer's
   cancel keeps `cancelled`, and the move's guards (case 15, 18) hold. Each guard
   they check is shown by a mutant that a test fails: the held answer not
   replayed (case 16), replayed on "moved" (case 15), kept across attempts and
   replayed with the current epoch (case 18, first test), `#leavingProxy` not
   cleared by a new attempt (case 18, second test), no span mapping, the wait's
   finish recorded as `cancelled`, every `AbortError` mapped to `output-failed`,
   the mapping limited to an `AbortError` by name, the abort without its
   outcome (case 20).
