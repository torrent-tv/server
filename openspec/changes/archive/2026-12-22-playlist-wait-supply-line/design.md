# Design: playlist-wait-supply-line (torrent-tv/meta#239, AC-34)

Code anchors are server `origin/main` 430e692.

## 1. Facts

1. `public/domain/torrent-session.js:1271-1290` (`waitForHlsPlaylist`): when `progressUrl` and `onProgress` are set and a
   second has passed since the last poll, it fetches the progress and calls `onProgress(progress)` with no `await`, then
   fetches the playlist. `:1144-1150` passes `onProgress: onTranscodeProgress`; `loading.js:5591` passes
   `onTranscodeProgress: progress => this.#renderTranscodeProgress(progress)`.
2. `loading.js:5951-5964` (`#startTranscodeProgressPoll`): after each progress read, `#fetchBufferingStats(fileIndex,
   progress.playbackReadiness?.operations)`, `if (stopped) break`, `if (stats) this.#lastDownloadStats = stats`, then
   `#renderTranscodeProgress(progress)`. `#fetchBufferingStats` (`:1543`) catches every failure and returns null; it makes no
   request for an index that is not a non-negative integer.
3. `waitForHlsPlaylist` runs inside `streamFileToVideoWithAudioTranscode(fileIndex, ...)`, which
   `#playWithProxyTranscode(fileIndex, ...)` calls at `loading.js:5553` before it starts the first-segment poll
   (`:5656`); the options object holding `onTranscodeProgress` (`:5591`) is built in that function, where `fileIndex` is
   in scope.

## 2. Decisions

1. `#showWaitProgress(progress, fileIndex, isStopped = () => false)` holds the poll's body: the stats read for
   `fileIndex` with the progress's `operations`, the `isStopped()` check after the read, `#lastDownloadStats`, then the
   render. The poll passes `() => stopped`. The playlist wait's callback passes `() => playerEpoch !== this.#playbackEpoch`, the
   stop check bound to its attempt, so a cancelled wait neither stores stats nor renders.
2. `waitForHlsPlaylist` does `await onProgress(progress)`. The stats read never throws (fact 2), so a failed read cannot
   fail the wait; the playlist fetch that follows a progress read waits for that read to answer. An abort does not reach the stats read (the signal is
   not passed to `#fetchBufferingStats`); that read is cut off by the stop check above.
3. One method for both readers means the rule "each progress read is followed by one stats read of the file being
   opened" has one place to change; the prebuffer loop keeps its own cadence logic and calls `#fetchBufferingStats`
   directly, unchanged.

Principle: one owner for one rule (the two copies of the poll body are the cause of the third reader's gap).

## 3. Cost

Cost to build: one moved block and two call sites. To maintain: lower (one body instead of two). Undo: one commit.
`docs/layout.md` needs no change (no file or owner moves).
