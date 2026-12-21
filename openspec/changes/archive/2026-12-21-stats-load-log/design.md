# Design: stats-load-log (torrent-tv/meta#239, item 3, AC-9 part 3)

Code anchors are server `origin/main` 0ff3eca. Field facts: proxy and page logs of 2026-12-21 under
`/Users/silentimp/Work/torrent-tv/logs/meta239-ha-field-20261221T2039Z/`, read in meta
`research/diagnosis-ttv239-ac9-run-open-2026-12-21.md`, "Question 3".

## 1. Facts

1. Every progress read of the start wait is followed by one stats read: the prebuffer loop reads
   `fetchActiveTranscodeProgress()` and then `#fetchBufferingStats(fileIndex, operations)`
   (`public/components/loading/loading.js:5753`, `:5764`); the first-segment poll does the same
   (`:5956`, `:5960`); `#showBuffering` too (`:1169-1170`). `#fetchBufferingStats` (`:1543`) sends one
   `/api/sources/<encoded key>/stats?fileIndex=<n>` per file of the forecast's operations (`:1559-1566`). The server
   change `wait-supply-line` (archived 2026-12-21) tests this pairing (its AC-8).
2. During the metadata wait only, `#startTorrentStatsPoll` polls the same path every 2 s with the query
   `fileIndex=<n>&consumer=<id>&generation=<n>` (`:6176-6215`); it stops before the start wait.
3. A completed data-channel request calls `#logDataChannelLoad(entry, requestId, totalBytes, waitMs, transferMs)`
   (`public/domain/webrtc-proxy.js:1095` and `:1150`). It returns without a line when `waitMs` or `transferMs` is
   null (`:1156`); it writes `[dc-load] <path> requestId=<id> bytes=<n> waitMs=<n> transferMs=<n>` for a path matching
   `HELD_ANSWER_PATH` (`/api/transcode-sessions/<id>/progress|seek`) or `MEDIA_TRANSFER_PATH` (`/transcode/`)
   (`:108-109`, `:1157-1159`), and a longer line for a body over 65 536 bytes (`:1160-1165`). `entry.path` is the
   path given to `fetch`, query included (`:1213`, `fetch(path, ...)`).
4. In the page log of the field window the progress lines were 1 050 and the stats lines 0 (diagnosis F3.3).
5. No code or doc reads `[dc-load]` lines: `git grep dc-load -- public routes docs` finds the writers only
   (`webrtc-proxy.js`, and the separate `[net-debug] dc-load` object line of `webrtc-hls-loader.js:254`).

## 2. Root cause

1. Why can AC-9 part 3 not be checked? The only log that lists stats requests is the proxy's, and its counts are a
   lower bound (proxy logger folding and eviction).
2. Why not the page's log? The page writes no line for a stats request (fact 4).
3. Why not? `#logDataChannelLoad` selects what it logs by path and size; a stats answer is small and its path is
   in neither pattern (fact 3).

Root cause: the page's request log names the paths of held answers and media, not the stats path, which the field
check counts.

## 3. Changes, in order

1. `public/domain/webrtc-proxy.js`: a constant `STATS_PATH = /\/api\/sources\/[^/?]+\/stats(?:\?|$)/u` beside
   `HELD_ANSWER_PATH`; `#logDataChannelLoad` writes the held-answer line also when `STATS_PATH.test(entry.path ?? "")`.
2. Changeset `.changeset/fix-ttv-239-stats-load-log.md` (`"@torrent-tv/server": patch`), one plain paragraph: "The page
   log now shows one line for every source stats request the page sends to the proxy, so the time the viewer waits on
   each request can be read from the log."
3. No doc names the line (fact 5).

## 4. The log line that shows whether it worked

`[dc-load] /api/sources/<key>/stats?fileIndex=0 requestId=<id> bytes=<n> waitMs=<n> transferMs=<n>`, one per stats
request, in the order of completion with the progress lines. The field check (proxy AC-9 part 3) reads them.

## 5. Alternatives, by numbers

1. Count in the proxy log: lower bound only (659 against 1 050 in the window) and the loss at eviction is not
   countable; fixing the proxy logger is a separate fault.
2. Log every control request: the page logs a line for each of the many small control requests; the field check
   needs one path. More noise, same answer.

## 6. Risk

None to the viewer: one `console.debug` line for a request that is made anyway; the lines of other paths are
unchanged.
