# Proposal: the playlist wait reads the supply line after each progress read, like the polls

Issue: torrent-tv/meta#239, item 3, field check of 2026-12-22 (AC-9 part 3, round 2). Independent of the proxy: this
change needs no new proxy answer. Diagnosis: meta `research/diagnosis-ttv239-ac9-round2-2026-12-22.md` (A6). Earlier
change of the same rule: server `openspec/specs/wait-supply-line` (archived 2026-12-21, AC-8, commit `0ff3eca`). Code
anchors are server `origin/main` 430e692 (0.69.5).

## Why

AC-9 part 3 requires that between the session opening and the start every `[dc-load] .../progress` line is followed,
before the next progress line, by exactly one `[dc-load] .../stats?fileIndex=0` line. In the field run of 2026-12-22 the
page log has, after `transcode-session create` (08:44:21.028), the first `[dc-load] .../progress` at 08:44:21.756, then
`[dc-load] /transcode/.../index.m3u8` at 08:44:22.673 and `master.m3u8` at 08:44:23.209 (the playlist wait), and only then
the next progress (08:44:23.792) and its stats (08:44:23.895). The first progress read has no stats read after it.

The start wait has three readers of `/progress`. The first-segment poll (`#startTranscodeProgressPoll`,
`public/components/loading/loading.js:5951-5964`) and the prebuffer loop (`:5753-5764`) read the stats after the progress,
since `0ff3eca`. The third is the playlist wait `waitForHlsPlaylist` (`public/domain/torrent-session.js:1284-1290`, wired
at `:1144-1150` and `loading.js:5591`): it reads progress and calls `onProgress(progress)` without awaiting it, and the
callback is the render alone (`#renderTranscodeProgress`). No stats read follows. The change of `0ff3eca` covered two of the
three readers.

## What changes

1. `loading.js` gets one method, `#showWaitProgress(progress, fileIndex, isStopped = () => false)`: read the stats for
   `fileIndex` with `#fetchBufferingStats(fileIndex, progress.playbackReadiness?.operations)`, keep a non-null answer in
   `#lastDownloadStats`, then render (`#renderTranscodeProgress(progress)`), unless `isStopped()` is true after the read.
   It is the body of the poll's `try`, moved.
2. `#startTranscodeProgressPoll` calls it, and so does the `onTranscodeProgress` callback at `:5591`:
   `progress => this.#showWaitProgress(progress, fileIndex, () => playerEpoch !== this.#playbackEpoch)`.
3. `waitForHlsPlaylist` awaits `onProgress(progress)`; the JSDoc of its `onProgress` and of the two `onTranscodeProgress`
   options (`torrent-session.js:588`, `:878`) says it may return a promise.
4. The changeset and a delta to `wait-supply-line`.

## Out of scope

- The prebuffer loop's own read (it already reads stats after its progress read) and the poll's cadence.

## Can it be undone

Yes: one server commit; no proxy change.
