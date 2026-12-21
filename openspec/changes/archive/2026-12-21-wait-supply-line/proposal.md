# Proposal: the supply line is read for the file being opened during the whole start wait

Issue: torrent-tv/meta#239, item 3 (a slow source keeps one session open, reports progress and starts when
playable). Paired proxy change: `proxy/openspec/changes/unmapped-tail-delay` (independent: either merges alone;
this change needs no new proxy answer). Plan: meta `research/plan-ttv239-slow-source-wait-2026-11-12.md`,
re-checked against `origin/main` a94f74b on 2026-12-21. Code anchors are `origin/main` a94f74b.

## Why

On the Home Assistant host, during an 11-minute start wait on 2026-11-12, the page's supply line stood at
"433.0 KB/s • 0 B of 128.0 KB needed". The proxy received 8 `GET /api/sources/…/stats` requests, two seconds
apart, from 14:04:10.594 to 14:04:24.853, all before the transcode session opened, and none after, while progress
requests went on until 14:14:34.519 (`logs/session-logs-2026-11-12-ttv239/`). The same frozen line was recorded on
2026-10-27 as "0 B of 2 B needed".

The stats reader `#fetchBufferingStats` returns `null` at once while `#activeFileIndex < 0`
(`public/components/loading/loading.js:1542`). `#activeFileIndex` means "the file now playing": it is set only by
`#setActiveMediaFile` (`:4599-4600`), which every path through the proxy's transcode calls after
`await this.#playWithProxyTranscode(...)` returns (`:3447-3448`, `:3825-3835`), and the start wait runs inside that call (`:5668`). During a cold open the
index is `-1` (`#resetSourceState`, `:1845-1847`); after a switch it is the previous file's. So the prebuffer loop
asks for stats on every forecast read (`:5754`) and gets nothing, and the first-segment poll
(`#startTranscodeProgressPoll`, `:5939-5973`) does not ask at all: both publish the last reading of the metadata
phase (`#publishTranscodeMeasurements`, `:6012-6019`; `PROXY_EVENTS.MEASURED` at `:5876-5883`).

## What changes

1. `#fetchBufferingStats(fileIndex, operations)` takes the file index from its caller and returns `null` without a
   request when it is not a non-negative integer. It no longer reads `#activeFileIndex`.
2. `#playWithProxyTranscode(fileIndex, …)`, which holds the file being opened, passes `fileIndex` to
   `#waitForPrebuffer` and to `#startTranscodeProgressPoll`; each reads the stats for that file after each
   forecast read and keeps the answer as `#lastDownloadStats` before publishing.
3. `#showBuffering` (a stall after playback started) passes `#activeFileIndex`, which is then the playing file.
4. The comment above the prebuffer loop's stats read says why the reading was frozen.

## Out of scope

- What "needed" counts in the supply line (urgent windows only); the time to start comes from `delaySeconds`.
- The seek hold (`#holdSeekUntilReady`, `:1387`): it publishes `#lastDownloadStats` (`:1440`) and never reads
  stats; a seek is not the start wait of item 3.
- Page texts for readiness reasons.

## Can it be undone

Yes: one page commit; no stored data and no contract change.
