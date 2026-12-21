# Design: wait-supply-line (torrent-tv/meta#239, item 3)

Code anchors are server `origin/main` a94f74b. Field facts: `/Users/silentimp/Work/torrent-tv/logs/session-logs-2026-11-12-ttv239/`
(page session `dc89d964`, transcode session `11b9c9f6a1a1b178`), as read in meta
`research/plan-ttv239-slow-source-wait-2026-11-12.md`, "Second, independent defect".

## 1. Facts

1. Field: 8 `GET /api/sources/torrent%3A8f19…/stats` requests reached the proxy, two seconds apart, from
   14:04:10.594 to 14:04:24.853; none after the transcode session opened (first progress request 14:04:26.030).
   Progress requests continued until 14:14:34.519.
2. Those 8 come from `#startTorrentStatsPoll` (started at `loading.js:3503`), which runs during the metadata wait
   only; `#updateMetadataStatus` keeps its last answer as `#lastDownloadStats`.
3. The start wait has two phases inside `#playWithProxyTranscode(fileIndex, options)` (`:5456`): the first-segment
   poll `#startTranscodeProgressPoll` (`:5652`, body `:5939-5973`; one progress read per second, published by
   `#renderTranscodeProgress` → `#publishTranscodeMeasurements`, `:6001`, `:6012-6019`, with
   `downloadStats: { ...this.#lastDownloadStats }`), then `#waitForPrebuffer(videoElement, epoch)` (`:5668`,
   `:5678`).
4. `#waitForPrebuffer` reads the forecast every 1500 ms or as soon as the page's buffer grew (`:5739-5741`) and then
   calls `#fetchBufferingStats(operations)` (`:5754`); it publishes `#lastDownloadStats` in `PROXY_EVENTS.MEASURED`
   every 250 ms pass (`:5876-5883`).
5. `#fetchBufferingStats` returns `null` while `#activeFileIndex < 0` (`:1542`) and reads `#activeFileIndex` again in
   the set of files it asks for (`:1557`) and in the entry it answers from (`:1565`).
6. `#activeFileIndex` is set only by `#setActiveMediaFile` (`:4599-4600`). Every path through the proxy's transcode
   calls it after `await this.#playWithProxyTranscode(...)` (`:3447-3448`, `:3455-3456`, `:3757-3768`,
   `:3786-3816`, `:3825-3835`); `#resetSourceState` sets `-1` (`:1847`).
7. `#showBuffering` (a stall after playback started, `:1141`) calls `#fetchBufferingStats` on its 1.5 s poll
   (`:1170`); the file then plays and the index is set.
8. The test "the supply row is read again with each answer the start waits on"
   (`test/prebuffer-asks-on-arrival.test.js`) runs the production `#waitForPrebuffer` with a stubbed
   `#fetchBufferingStats` (`:93`), so the guard of fact 5 was never exercised.

## 2. What changed since the plan of 2026-11-12

Facts:

1. Line numbers moved: guard `:1542` (plan `:1471`), stats read in the loop `:5754` (plan `:5563`), wait
   `:5678` (plan `:5487`), set after the open `:3825-3835` (plan `:3653-3664`), reset `:1847` (plan `:1776`).
2. torrent-tv/meta#539 (server `c775a54`, v0.69.2) removed the page's 30 s progress request of a playing or paused
   viewer (`SESSION_KEEPALIVE_MS`, `public/domain/torrent-session.js`) and follows the proxy's `viewing-advice` and
   `session-gone` messages (`public/domain/webrtc-proxy.js:1011-1016`). That request ran outside the start wait.
   The start wait's reads are driven by `#waitForPrebuffer`'s own cadence (fact 4) and the first-segment poll
   (fact 3), both unchanged by #539.
3. The first-segment poll (fact 3) publishes the supply line without reading it. The plan did not name it.

Analysis:

1. AC-8 still holds: what drives the stats reads during the prebuffer phase is the loop's forecast read, not a
   keepalive.
2. The plan covered only the prebuffer phase. The start wait also includes the first-segment phase, whose
   published supply line is equally frozen (fact 3). The same rule covers it: the call that opens the file passes
   its index to both phases.

## 3. The rule

One owner for "which file this wait is for": the open call that holds `fileIndex`. The stats reader takes the index
from its caller; `#activeFileIndex` keeps its meaning, "the file now playing", and is read only where that is meant
(`#showBuffering`).

## 4. Changes

1. `public/components/loading/loading.js`:
   1. `#fetchBufferingStats(fileIndex, operations = [])`: return `null` without a request unless
      `Number.isInteger(fileIndex) && fileIndex >= 0`; use `fileIndex` in place of `this.#activeFileIndex` at
      `:1557` and `:1565`.
   2. `#waitForPrebuffer(videoElement, epoch = this.#playbackEpoch, fileIndex)`: `#playWithProxyTranscode` passes
      its `fileIndex` (`:5668`); the loop calls `this.#fetchBufferingStats(fileIndex, …)` (`:5754`). The comment at
      `:5748-5753` adds that the reading stood still because `#activeFileIndex` is set only after this wait.
   3. `#startTranscodeProgressPoll(onFailure, fileIndex)`: `#playWithProxyTranscode` passes its `fileIndex`
      (`:5652`); after each progress read, `#fetchBufferingStats(fileIndex,
      progress.playbackReadiness?.operations)`, and a non-null answer is kept as `#lastDownloadStats` before
      `#renderTranscodeProgress(progress)`.
   4. `#showBuffering` (`:1170`): `this.#fetchBufferingStats(this.#activeFileIndex, …)`.
2. Changeset `.changeset/fix-ttv-239-wait-supply-line.md` (`"@torrent-tv/server": patch`), one plain paragraph:
   "While a film waits to start, the supply line (peers, download rate, bytes) now updates with each forecast
   instead of keeping the reading taken when the file opened."
3. `docs/layout.md` or the component README only if one of them states which call reads the supply line (the
   implementer checks with `grep -n "fetchBufferingStats\|supply" docs public/components/README.md`).

## 5. Log evidence in the field

The proxy logs every `GET /api/sources/…/stats` (field fact 1). After this change the proxy log shows one per
forecast read of the start wait, with `fileIndex` of the file being opened.

## 6. Alternatives

1. Set `#activeFileIndex` before the wait: it would make "the file now playing" true of a file that does not play
   yet; the address bar, retry and resume code read it with that meaning (`:2424-2432`, `:646-648`, `:5520`).
2. A separate stats poll during the wait: a second timer for a value the wait already reads with every forecast.
