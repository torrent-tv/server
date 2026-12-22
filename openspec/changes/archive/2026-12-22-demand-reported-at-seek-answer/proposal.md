# Proposal: the page states its demand at the proxy's seek answer, before loading resumes

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9, round 3). Diagnosis: meta
`research/diagnosis-ttv239-ac9-round3-2026-12-22.md` (facts F2.3 and F6, analysis A2.3 and A6). Code anchors are server
`origin/main` 5fb8a0d. No proxy change is needed (the proxy already reads `stoppedFor` and the seek answer's time).

## Why

Field check of 2026-12-22 (proxy 2.108.54, server 0.69.8): after each seek the forecast was null for about 0.5 s with
reason `request-demand-unavailable` (11:33:55.956 and 11:44:08.337), and no readiness line of the window carried a
`STOPPED` stream with `stoppedFor` (0 `STOPPED`, 0 `stoppedFor` in the proxy log and both client logs), so the rule the
previous round added (a stream the page stopped for a seek is released at the seek answer) was never exercised.

The proxy raises the viewer's generation when it answers `/seek` and takes a net report into the forecast only when its
capture is of the current generation (`services/server/ViewerRequests.js:1151-1152`, `:1381-1384`). The page reports every
1.5 s (`public/domain/net-report.js:31`). Run 2: `/seek` answered 11:44:08.185, the page's first progress read of the new
generation 11:44:08.518, its next net report sent 11:44:08.599 (received 11:44:08.743). The seek's restating window (from
`stopLoad()` to `startLoad()`, `public/domain/seek-position.js`) lasted 85 ms and 426 ms in run 2 and until
11:33:56.462 in run 1; the reports fell outside it (11:44:07.099, 11:44:07.370, 11:44:08.599). So after the answer the
proxy had no report of the new generation, and the one report that could have said `STOPPED` was never sent inside the
window.

The page states its demand on a timer, not at the edge that changes it.

## What changes

- `public/domain/seek-position.js`: `move` takes an optional callback `restated(position)`, called once, after
  `reportSeek` has resolved, only when the move is still the latest, before `startLoad`.
- `public/components/loading/loading.js` (`#seekPosition.move` call, `:619-632`): passes `restated: () => reportNow()`.
  The report goes out with the new generation (raised by `reportSeek`), with every stream still `STOPPED` carrying
  `stoppedFor: "seek-restatement"` (`SeekPosition.restating` is still true), and before `startLoad` and the seek hold's
  first progress read. The control channel is ordered, so the proxy reads the report before the first progress read of the
  generation.
- `docs/layout.md`: the line on `SeekPosition` and the net report.
- A changeset (`fix`).

## Out of scope

- Any other `reportNow()` trigger (video `seeking`/`waiting` listeners, `loading.js:842`). Assumption: none sends a report
  between `startLoad` and the seek hold's first progress read; if one does, the field shows `FRAG_LOADING` instead of
  `STOPPED`, also finite (AC-35 reading (4)).
- The proxy's handling of a late report: unchanged.
