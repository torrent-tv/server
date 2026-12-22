# Design: one-progress-reader-per-wait (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Code anchors are server `origin/main` 189ded6; re-locate by name.

## 1. Facts

1. `#holdSeekUntilReady(seq, epoch, reportedAt)` (`loading.js:1394-1474`): `while (current())`, with `current = epoch ===
   this.#playbackEpoch && this.#holds.holdsSeek(seq)`. Each pass: `requestedAt = performance.now()`, then
   `waitTrace.run("S2.1.read-proxy-readiness", () => this.#session.fetchActiveTranscodeProgress())` (`:1403-1405`); a failed
   read is `unread` and retried after 1500 ms (`:1429-1432`), `no-capacity` moves the viewer (`:1410-1416`); `readinessVerdict`
   at S2.2 (`:1435-1437`), `stale` loops at once (`:1438`); S2.3 reads the buffer; S2.4 `#waitingModel.update` (`:1443`); S2.5
   `#publishTranscodeMeasurements(progress)` (`:1447`); `release` and `fail` break; a wait logs `seek hold: waiting ...` on a
   change of reason (`:1459-1463`) and sleeps `#untilMediaArrivesOr(nextSeekHoldAsk(readiness, 1500))` (`:1469-1470`), at most
   1500 ms, shorter when the forecast says it may be ready sooner or the element reports `seeked` or `canplay`. S2.7 releases
   the seek owner (`:1472-1473`). No stats read.
2. The loop is started at `:641` after `#seekPosition.move(...)` returns, with `reportedAt` set at the `/seek` answer (`:625`);
   `#holds.beginSeek()` (`:614-616`) takes the hold before that, and a later seek's `beginSeek` takes the earlier one over
   (`public/domain/picture-holds.js:46-54`), so the earlier loop ends at its next `current()` check, possibly with a read in
   flight.
3. `#showBuffering()` (`:1148-1233`): `poll` (`:1169-1225`) returns when `moving || moved`; otherwise reads
   `#session.fetchActiveTranscodeProgress()` and `#fetchBufferingStats(this.#activeFileIndex, ...operations)` (`:1176-1177`),
   handles `AbortError` and `no-capacity` (`:1179-1208`), sets `#lastDownloadStats` (`:1214-1216`), calls
   `#noteEffectiveQuality(transcodeProgress)` (`:1217`) and dispatches `PROXY_EVENTS.MEASURED` with `{ downloadStats,
   transcodeProgress }`, no `playbackReadiness` key (`:1222-1224`). The first call is awaited (`:1227`); the timer runs it
   every 1500 ms (`:1229`).
4. `#fetchBufferingStats(fileIndex, operations)` (`:1550-`) answers `null` and makes no request for an invalid index, and
   catches its own failures, so it never throws (`:1598-1610`).
5. `#noteEffectiveQuality(progress)` (`:6684`) reads `servingVerdict`, `minimumBufferSeconds`, `requestedHeight` and
   `requestedUrgent` of the answer.
6. Field, client log of field check 4 (`logs/meta239-ha-field-20261222T1436Z/`): the 29 progress and 13 stats lines of the
   proposal; 7 of the 28 pairs of neighbouring progress reads overlap (start = line time less `waitMs`, computed over the 29
   lines of the window); the pair of 14:40:06 is attributed by the proxy (a run begun by the poll's read, found by the hold's
   read 3 ms later, proxy 14:40:06.634 to 14:40:06.720). Two seeks were made 0.4 s apart (14:39:55.289 and 14:39:55.701, each
   with its `/seek` answer); that a later loop meets an earlier loop's read is code (fact 2), not a logged case.
7. Other callers of `fetchActiveTranscodeProgress` (`:5112`, `:5286` reconnect probes, `:5773` pre-buffer wait, `:5983` poll,
   the playlist wait in `torrent-session.js`) belong to the start and to a reconnect, not to a held seek (assumption A1).

## 2. Decisions

1. Principle: one owner per fact, and mutual exclusion where two readers meet. During a seek hold the owner of the progress
   read is the seek hold: it is the only reader whose answer ends the wait, it applies the rule for answers asked before
   the seek was reported (`reportedAt`), and it asks again at the time the forecast gives (`nextSeekHoldAsk`), where the poll's
   period is a fixed 1500 ms. The buffering poll is the other reader of the same answer; it takes nothing of its own to
   read.
2. What the poll did with each answer is done by the owner from the same answer, so no consumer of the poll's answer loses it
   (fact 3): the supply line (stats read, `#lastDownloadStats`, published with the answer at S2.5), the effective quality
   (`#noteEffectiveQuality`), `no-capacity` handling (the loop has its own, `:1410-1416`), and the `MEASURED` event (the loop's
   S2.5 event carries `downloadStats` and `playbackReadiness`, which the poll's lacked). The poll is therefore not made to
   re-apply the owner's answer: that would dispatch the same `MEASURED` twice.
3. Fields and the poll's rule:
   1. `#seekHoldLoops = 0`: `#holdSeekUntilReady` adds 1 on entry and subtracts 1 in a `finally` around its loop and S2.7, so
      the count is exact for the loops of two seeks that overlap.
   2. `poll` begins `if (moving || moved || this.#seekHoldLoops > 0 || this.#waitProgressRead.ended === false) return;` (a counter of running loops, not
      `#holds.holdsSeek`: the hold is taken at `beginSeek` before the loop runs (fact 2), and between the two nobody would
      read). After the last loop ends the next tick reads as before.
   3. The latest read's promise in `#waitProgressRead` carries `reader`, `askedAt` and `ended`; `ended` is false from the
      moment a read takes or waits for the turn until that read's `finally` (review round 1 of server PR 69; no separate
      field, so the page's harness of private fields stays as it is): the poll never waits for the turn, it skips the tick. Without it the 1500 ms `setInterval`
      (`:1248`) queued one read per tick behind a read slower than 1.5 s, without limit, and a tick queued before a seek
      hold loop began read during that loop. With it at most one poll read exists at any time, and only a seek hold loop
      ever waits for the turn.
4. Reads in turn: a field `#waitProgressRead = Promise.resolve()` and a method
   `async #readProgressInTurn()`: `const previous = this.#waitProgressRead; let ended; this.#waitProgressRead = new
   Promise(resolve => { ended = resolve; }); try { await previous; const requestedAt = performance.now(); return { progress:
   await this.#session.fetchActiveTranscodeProgress(), requestedAt }; } finally { ended(); }`. `previous` never rejects (each
   promise resolves in a `finally`). The poll's read (`:1176`) and the seek hold's read (`:1404`) both call it, so two reads of
   the page's two loops never overlap, whether the poll's read is in flight when a loop starts or the earlier seek's loop has
   a read in flight when the later seek's loop starts (fact 6). `requestedAt` is taken when the request is sent, after the
   turn; the loop's `reportedAt` precedes the loop, so its reads are never earlier than it. The cost is that a loop's first
   read waits for the read in flight, which the field measured at 0.2 s to 0.9 s (`waitMs` of the window), against a stub
   that makes the hold ask again after 1500 ms. A read that does not return holds the turn
   for the other loop (assumption A3). A read that has to wait logs the edge (section 4, item 3).
5. The seek hold's pass, in order (changes in bold in the list):
   1. S2.1 `waitTrace.run(..., () => this.#readProgressInTurn())`; the trace stage now includes the turn.
   2. As today: `current()`, `unread`, S2.2 verdict, `stale` loops.
   3. **`this.#noteEffectiveQuality(progress)`** after the stale check (a stale answer is not read at all), for every answer
      that is read, as the poll did.
   4. S2.3 reads the buffer.
   5. **When the verdict is `wait`: `const stats = await this.#fetchBufferingStats(this.#activeFileIndex,
      readiness?.operations)`; then `if (!current()) break;` and `if (stats) this.#lastDownloadStats = stats;`.** A `release`
      or `fail` answer reads no stats: the wait ends, and its release is not delayed by a read.
   6. S2.4 and S2.5 as today (S2.5 now publishes the fresh stats; `test/seek-readiness.test.js` keeps matching it).
   7. **The sleep is counted from the answer**: `const answeredAt = performance.now()` right after S2.1, and S2.6 sleeps
      `Math.max(0, nextSeekHoldAsk(readiness, 1500) - (performance.now() - answeredAt))`, so the stats read adds no time to the
      moment the forecast gave. The retry sleep after an `unread` pass is unchanged.
   Each progress read that keeps the wait is followed by exactly one stats read before the next progress read; the
   pass that releases or fails has none.
6. No new trace stage: the stats read is not traced (as `#showWaitProgress`'s is not), so the stage table of the proxy's
   `docs/first-frame-wait-model.md` (S2 rows) needs no row. The row S2.1 ("each poll begins" to "progress response") still
   describes the stage; the turn is part of waiting for the response.
7. Contract and proxy: unchanged.

## 3. Order and pairing

Third server commit of round 4. Independent of the first two. With `answer-without-forecast-keeps-held` the stub no longer
erases the display; with this change the page no longer causes it.

## 4. Docs and log

1. `docs/layout.md:43` names the seek hold among the loops that may move the viewer (`#moveToAnotherProxy`): still true; no
   change. The wait-supply-line capability gains the requirement of the delta spec.
2. Log: the page's `[dc-load]` lines are the log. Field reading, window from the `[dc-load] .../seek` answer line of a seek
   to its `seek hold released` line: between two progress lines exactly one `[dc-load] .../stats?fileIndex=0` line, the
   progress line before `released` excepted; for each progress line the time it was asked (line time less `waitMs`) is after
   the time of the previous progress line of the window; 0 proxy lines `forecast run ... running for` and 0
   `were told to wait while it ran` in the window. Field check 4, same window: 29 progress, 13 stats, 7 overlapping pairs,
   1 pair of proxy lines (`running for` and `ended after`).
3. Edge lines of the turn (review round 1 of server PR 69): when a read finds the turn held, the page logs once
   `[progress] <reader> read waits for the read in flight, asked <n> ms ago by <holder>`, and when it gets the turn after
   waiting, `[progress] <reader> read got its turn after <n> ms`; `<reader>` and `<holder>` are `poll` or `seek hold`. A read
   that finds the turn free logs nothing. A connected proxy that never answers one read (assumption A3) therefore leaves a
   line that names what the seek hold waits for and since when.

## 5. Assumptions (each with the measurement that settles it)

- A1. No loop other than the seek hold and the buffering poll reads progress while a seek is held. Settled by the field
  reading (every progress line of the window is followed by its stats line) and by the unit check's count of reads per caller.
- A2. A stall's poll is started during a seek hold in the field because the held picture is a stall: the poll's lines are in
  the window (13 reads followed by stats). The unit check starts the production poll beside the production loop.
- A3. A progress read ends, so the turn is released. Read 2026-12-22 by the implementer: the read carries the session's abort
  signal (`fetchTranscodeProgress`, `public/domain/torrent-session.js:1381-1390`; `fetch` of `webrtc-proxy.js:1279`
  rejects with `AbortError` on it); a lost connection rejects every request outstanding on it with `TRANSPORT_LOST`
  (`#fireConnectionLost`, `webrtc-proxy.js:339-351`), the control channel's closing rejects those on that channel
  (`ControlConnection.#reject`, `control-connection.js:177-186` calling `onClosed`, then `#rejectChannel`,
  `webrtc-proxy.js:797-804`), and a deliberate close rejects all (`close`, `webrtc-proxy.js:1861-1872`); a connection silent
  for `TRANSPORT_SILENCE_WINDOW_MS` (60 s, `webrtc-proxy.js:93`) is declared lost (`:926-938`). Two cases end by no timer of
  the page: a control channel that has measured no gap between probes yet (`silenceVerdict` is `cannot-judge`,
  `delivery-deadline.js:147-149`, and `noteRequest` returns, `control-connection.js:138`) ends by the browser's `close` or
  `connectionstatechange` event (`:117-121`); and a connected proxy that does not answer is limited by no page timer
  (`webrtc-proxy.js:1213`, "may legitimately wait"). The second case is the wait the loop has on its own read today; with the
  turn, a later seek's loop waits for it too. The unit check gives a read that rejects and one that is aborted and expects the
  turn free for the next read in both.
