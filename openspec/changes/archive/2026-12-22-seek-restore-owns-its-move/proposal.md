# Proposal: the position a seek's restart assigns is the player's own move, so one click sends one `/seek`

Issue: torrent-tv/meta#239, field check of 2026-12-22 (round 5, field check 5). Diagnosis: meta
`research/diagnosis-ttv239-field5-2026-12-22.md`, "Question 1" and "Fix A". Code anchors are server `origin/main` a35b42c
(0.69.15). No proxy change.

## Why

One click on the time bar sent two `/seek` requests in every field check since 11:32 on 2026-12-22 (diagnosis, question 1,
fact 5: 11:33:55, 11:44:07, 14:39:55, 16:29:33). Field check 5, client log: `seek intent → 3104.5s` at 16:29:33.497 (11 ms
after the click), the `/seek` answer at 33.822, `[torrent-tv][hls] position restored to 3104.5s after recovery` at 33.822,
`seeking currentTime=3104.5` at 33.825, and a second `seek intent → 3104.5s` at 34.134, 309 ms later, with no `not reported
as a seek` line in the window. The second intent raised the viewing's generation, posted a second `/seek`, and made the
proxy cancel the page's generation-1 requests for segment 00776 (proxy log 16:29:34.232 and .234), which the page then asked
again.

The cause is in the page. After the `/seek` answer `SeekPosition.move` calls `startLoad`, which is `HlsPlayer.seekTo`
(`public/components/loading/loading.js`, the call of `#seekPosition.move` in `#moveToPosition`). `seekTo` calls
`restorePosition`, which assigns `currentTime` whenever the element's value differs from the requested position
(`public/domain/hls-player.js`, `restorePosition`). The element fires `seeking` for that assignment. The first `seeking`
(the time bar's own assignment) already consumed `#seekEventPosition`, and `seekTo` records no `ownMove`, so
`#reportSeekIntent` finds no owner for the second `seeking`, waits `SEEK_REPORT_DEBOUNCE_MS` (300 ms), and reports it as the
viewer's seek. The rebuild path (`rebuildMediaAt`) records an `ownMove` before the same call; `seekTo` does not.

## What changes

- `public/domain/hls-player.js`: `restorePosition` takes an optional third argument, a function called with the requested
  seconds just before it assigns `currentTime`. `seekTo` passes one that records `ownMove = { from: position, to: position,
  at: Date.now(), withinMs: null, consume: true, reason: "restarted loading at the seek target <s>s" }`. No record is made
  when nothing is assigned. The log line of such a restore names the cause: a seek restart, not "recovery", and carries both
  values (the requested seconds and the element's own `currentTime`, unrounded).
- The rebuild's call of `restorePosition` is unchanged.
- A changeset (`fix`).

## Out of scope

- The debounced `#reportSeekIntent` and `#seekEventPosition`: unchanged. A native `seeking` that nothing owns is still a
  viewer's seek.
- Why the element's `currentTime` differs from `event.detail` (assumption A1 of the diagnosis): the fix does not depend on
  it; the new log line measures it.
