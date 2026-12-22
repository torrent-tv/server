# Proposal: the page states the demand of a new viewing in the step that announces it

Issue: torrent-tv/meta#239, field check of 2026-12-22 (round 5, field check 5). Diagnosis: meta
`research/diagnosis-ttv239-field5-2026-12-22.md`, "Question 2", "Fix B" and open assumptions 2 and 3. Code anchors are
server `origin/main` a35b42c (0.69.15) and proxy `origin/main` ec269797 (2.108.58). No proxy change.

## Why

Field check 5 had one `playback readiness` line with `delaySeconds: null`, reason `request-demand-unavailable`, at
16:29:34.601 (proxy log), inside the second seek. It answers a progress read of `generation=2` that the proxy received at
34.456; the page's first net report of generation 2 was received at 34.614. Between the page's second `/seek` (sent
34.136) and its answer (34.424) the page sent no net report (client log lines 412 to 418).

The proxy takes a net report into the forecast only when its capture is of the viewer's current generation
(`services/server/ViewerRequests.js`, `bufferCaptureValid`: `capture.generation === generation`); otherwise the demand is
`{ available: false, reason: "no-report" }`, and the demand reading in `services/viewer/request-demand.js` answers
`unavailable("request-demand-unavailable")` for a report that is not available. The proxy raises the viewer's generation
in `requestSeek` (`viewer.assignments.statedGeneration(generation)`), when it handles the `/seek`. The page raises its generation earlier, in
`TorrentSession.reportSeek` (`#viewGeneration += 1`), and stamps every request it builds afterwards with it. The page
states the demand of the new viewing only at the `/seek` answer (`restated`, round 3, `demand-reported-at-seek-answer`), so a
progress read built between the `/seek` and its answer carries generation N with no report of N before it. Here it was the
earlier seek hold's read, queued since 33.824 behind the poll's read, which got its turn at 34.423.

Seek 1 of the same run did not fail: its pause sent a net report 3 ms after the `/seek` (client line 404). Field check 4
passed because the report preceded the read by 2 ms.

## What changes

- `public/domain/seek-position.js`: `move` takes an optional callback `announced(position)`. `move` starts `reportSeek`
  without awaiting it, calls `announced(position)` in the same synchronous step, then awaits the answer. `restated` stays.
- `public/components/loading/loading.js` (`#seekPosition.move` call in `#moveToPosition`): passes `announced`, which calls
  `reportNow()` inside a `try`, logs a throw once, and logs one line that says the report went with the `/seek`.
- The control channel then carries `/seek(N)`, `net-report(N)`, then any request of N.
- `docs/layout.md`: the sentence on the report at the seek answer says the page also reports with the `/seek`.
- A changeset (`fix`).

## Out of scope

- The proxy: a progress read of the old generation that the proxy received before the `/seek`, but whose forecast starts after
  the `/seek` is handled and before the report is handled, would still read an old capture (diagnosis, assumption 3). The next
  field check counts it; a proxy change would be a separate issue if the count is not zero.
- The seek hold's and the poll's reads (`replaced-hold-reads-nothing` removes one read that makes the window long).
- Any other `reportNow()` trigger.
