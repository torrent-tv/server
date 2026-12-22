# Proposal: during a seek hold one loop reads the progress, and its supply line follows each read

Issue: torrent-tv/meta#239, field check of 2026-12-22 (round 4, field check 4). Diagnosis: meta
`research/diagnosis-ttv239-ac35-5-2026-12-22.md`, "Found during the diagnosis, not the cause of the text" (case 2, fact 2).
Code anchors are server `origin/main` 189ded6 (0.69.12). No proxy change.

## Why

While the picture is held after a seek, two page loops read `/progress` for the same viewer and generation on their own
timers: the seek hold (`#holdSeekUntilReady`, `public/components/loading/loading.js:1394`) and the buffering poll
(`#showBuffering`, `:1148`, the `poll` of `:1169`, every 1500 ms from `:1229`). The poll reads the supply line after each of
its progress reads (`#fetchBufferingStats`, `:1177`); the seek hold reads none.

Field check 4, window from `seek intent` (14:39:55.289) to `seek hold released` (14:40:23.049) of the client log: 29
`[dc-load] .../progress` lines and 13 `[dc-load] .../stats?fileIndex=0` lines. The 13 stats lines each follow a progress read
of the poll; 16 progress reads (the seek hold's) have none, among them the last four (14:40:16.850 to 14:40:23.048, 2 s
apart), when the poll no longer ran.

Measured consequences in that window:

1. Overlapping reads. Taking a read's start as its line time less `waitMs`, 7 of the 28 pairs of neighbouring progress reads
   overlap in time (the first: asked about 14:39:55.401 and 14:39:55.551, answered 14:39:55.919 and 14:39:55.949; the one of
   the stub: asked about 14:40:06.539 and 14:40:06.551, answered 14:40:06.849 and 14:40:06.750). The page logs no loop name
   per read, so the other six are attributed by the two timers, not by a log line; the proxy attributes the pair of 14:40:06
   (diagnosis, case 2, fact 4: the poll's read began a forecast run and the hold's read, 3 ms later, found it). The proxy
   answers the later of two overlapping reads with the `forecast-running` stub by design (proxy
   `ViewerRequests.js:1083-1086`); it logged the one pair of the window, `forecast run ... running for 3ms` at 14:40:06.634
   and `ended after 88ms; 1 progress request(s) were told to wait` at 14:40:06.720.
2. A stub that arrives when the forecast turns ready delays the seek hold's release by up to its next ask: after a stub the
   hold asks again after 1500 ms (`nextSeekHoldAsk`, `public/domain/picture-holds.js:87-90`, `delaySeconds` not finite) while
   the forecast was ready 88 ms later. Not seen in this run: the stub came about 16 s before the release.
3. The supply line of the overlay is refreshed by whichever loop has read stats; a hold with no poll shows none.

## What changes

- `loading.js`: the seek hold is the one reader of progress while it runs. Its loop reads the supply line after each progress
  read that keeps the wait (`#fetchBufferingStats`, as `#showWaitProgress` does for the start), notes the effective quality
  from the answer (`#noteEffectiveQuality`) and keeps `#lastDownloadStats`, which are what the buffering poll did with each
  answer. The buffering poll reads nothing while a seek hold loop runs.
- Progress reads of the seek hold and the buffering poll are made in turn through one method, so two never overlap, also
  where two seek-hold loops or a poll read and a loop meet.
- A changeset (`fix`).

## Out of scope

- The first-segment poll, the pre-buffer wait and the playlist wait (start waits: `poll-read-handed-over` and
  `playlist-wait-supply-line` already own their reads) and the reconnect probes.
- The proxy's `forecast-running` answer: it stays by contract; the page's display of it is `answer-without-forecast-keeps-held`.
- The seek hold's cadence and the release rule.
