# Proposal: the first-segment poll hands its in-flight progress read to the pre-buffer wait

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9, round 3). Diagnosis: meta
`research/diagnosis-ttv239-ac9-round3-2026-12-22.md` (fact F3, analysis A3). Code anchors are server `origin/main` 5fb8a0d.
No proxy change.

## Why

AC-9 (3) of the issue says every `[dc-load] .../progress` line is followed, before the next progress line, by one
`.../stats?fileIndex=0` line (the progress line the page stops on at the start may have none). In run 1 of the field check
two progress lines were not: client log lines 119 and 120. Line 119: progress asked 11:32:06.535, answered 11:32:07.586
(`waitMs=1051`), no stats read; line 120: progress asked 11:32:06.822, answered 11:32:08.727 (`waitMs=1905`), stats read at
11:32:08.978 (line 122). The start was 11:32:47.253.

The cause is the handover between two loops that read `/progress` in sequence. `#waitForStart`
(`public/components/loading/loading.js:5645-5675`) runs the first-segment poll `#startTranscodeProgressPoll` until
`#ensureVideoReady` resolves, then calls the poll's stop function, which only sets `stopped` (`:5953-5990`), and starts
`#waitForPrebuffer`, whose first iteration sends its own progress read at once (`:5754`). The poll's read was in flight
(asked 11:32:06.535); the pre-buffer wait asked its own 287 ms later; the poll's answer arrived with `stopped` set and was
dropped: the poll reads stats only `if (!stopped && progress)` (`:5959`). Two readers of `/progress` overlapped and the older
read's stats were skipped.

## What changes

- `#startTranscodeProgressPoll` keeps the progress read it has in flight; its stop function returns that read (a promise) or
  null.
- `#waitForStart` gives what stop returned to `#waitForPrebuffer` (a fourth argument), whose first iteration awaits that read
  instead of sending a request; the stats read that follows every progress read of that wait then follows it.
- A changeset (`fix`).

## Out of scope

- The proxy's handling of the extra read: none needed.
- The forecast model and the page's wait texts.
