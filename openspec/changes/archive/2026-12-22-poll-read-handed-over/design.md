# Design: poll-read-handed-over (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Code anchors are server `origin/main` 5fb8a0d; re-locate by name.

## 1. Facts

1. `#waitForStart` (`loading.js:5645-5675`): `const stopProgressPoll = this.#startTranscodeProgressPoll(...)`; `await
   #ensureVideoReady(...)`; in `finally` `stopProgressPoll()`; then `await #waitForPrebuffer(this.#videoElement, playerEpoch,
   fileIndex)`.
2. `#startTranscodeProgressPoll(onFailure, fileIndex)` (`:5953-5990`): `tick` loops `while (!stopped)`:
   `const progress = await this.#session.fetchActiveTranscodeProgress(); if (!stopped && progress) await
   this.#showWaitProgress(progress, fileIndex, () => stopped);` (the stats read is inside `#showWaitProgress`), a 1 s sleep;
   it returns `() => { stopped = true; }`.
3. `#waitForPrebuffer` (`:5687-`): the loop reads progress at `lastProgressFetchAt = 0`, so its first iteration reads at once
   (`:5750-5756`), then `#fetchBufferingStats(fileIndex, ...)`.
4. Callers of the poll's return value in tests: `test/loading-attempt-failure.test.js:47` (`const stop = this.#startTranscodeProgressPoll(...)`),
   `test/progress-no-capacity.test.js:149`, `test/prebuffer-supply-line.test.js:69`, `:138`, `:182`, `:211` (a stub returning a
   function), `:280`.
5. Field: facts of the proposal (client log lines 119 to 122).

## 2. Decisions

1. The poll keeps `let reading = null`. In `tick`: `reading = this.#session.fetchActiveTranscodeProgress();
   const progress = await reading; reading = null;` (clear it in a `finally`, so a failed read is not handed over).
2. The returned function stays a function (the tests of fact 4 keep working): `() => { stopped = true; return reading; }`. It
   returns the in-flight read with the time the poll asked it, `{ read, requestedAt }` (`requestedAt` from
   `performance.now()` taken before `fetchActiveTranscodeProgress`), or null. (The diagnosis said `{ stop }`; a function returning the read gives the same handover
   without changing the callers.)
3. `#waitForStart`: `let handedOver = null;` in the `finally`: `handedOver = stopProgressPoll();`; then
   `#waitForPrebuffer(this.#videoElement, playerEpoch, fileIndex, handedOver)`.
4. `#waitForPrebuffer(videoElement, epoch = ..., fileIndex, handedOver = null)`: before the loop `let handed = handedOver;`. In
   the branch that reads progress (`:5750-5756`) the read is `handed !== null ? handed : this.#session.fetchActiveTranscodeProgress()`;
   set `handed = null` after the first use. `cachedProgressRequestedAt` is the time the read was asked: the poll's
   `requestedAt` for a handed-over read, the iteration's own time for a read the wait asks itself.
   `subtitleStartHold` (`public/domain/subtitle-start.js:124`) counts a subtitle as weighed when
   `readingRequestedAt >= reportedAt`, so a later time would count a subtitle answered between the poll's ask and the
   handover as weighed and end the subtitle hold early (review round 1 of server PR 68; the earlier text of this item
   called the later time the safe side, which was inverted).
   The `catch` of that block handles a rejected handed-over read as it handles its own (`no-capacity`, `progressPollFailing`).
   The poll's own `tick` also awaits the same promise and, finding `stopped`, shows nothing and breaks; a rejection reaches
   both handlers (the poll's `onFailure` aborts a `preparation` controller already finished), which is harmless.
5. After the answer, the existing line `#fetchBufferingStats(fileIndex, cachedProgress?.playbackReadiness?.operations)` runs
   as today, so that read is followed by exactly one stats read before the next progress read.
6. No handed-over read (the poll had none in flight when stopped): `handed` is null and the wait reads as today.

## 3. Order and pairing

Fourth server commit. Independent of the other changes of this branch and of the proxy.

## 4. Docs and log

1. `docs/layout.md`: no statement of the polls today; none added.
2. Log: the page's `[dc-load]` lines are the log: AC-9 (3) reads them. Field reading: no progress line is without its stats
   line before the next progress line between the opening and the start (the line the page stops on at the start excepted).
