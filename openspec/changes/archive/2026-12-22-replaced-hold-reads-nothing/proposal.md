# Proposal: a seek hold loop that a later seek has replaced sends no progress request after it gets its turn

Issue: torrent-tv/meta#239, field check of 2026-12-22 (round 5, field check 5). Diagnosis: meta
`research/diagnosis-ttv239-field5-2026-12-22.md`, "Question 3" and "Fix C". Code anchors are server `origin/main` a35b42c
(0.69.15). No proxy change.

## Why

Round 4 (`one-progress-reader-per-wait`) made progress reads of the buffering poll and of the seek hold loops go through one
method, `#readProgressInTurn`, in turn. A read that finds the turn held waits for it. If the loop that asked is replaced
while it waits (a later seek takes the hold: `#holds.beginSeek()` in `#moveToPosition`), the read still gets its turn and
sends its request; the loop then sees `current()` false, ends, and ignores the answer.

Field check 5, client log (times UTC): seek 1's loop asked for its read at 16:29:33.824 behind the poll's read in flight
(`[progress] seek hold read waits for the read in flight, asked 68 ms ago by poll`, line 410). Seek 2 took the hold at
34.135 (`seek intent`, line 412). The poll's read was answered at 34.422; seek 1's loop got its turn at 34.423 (`got its turn
after 599 ms`, line 416) and sent progress `faa5a91d` of generation 2, 288 ms after its hold was taken. Seek 2's loop asked at
34.426 (line 419, `asked 602 ms ago by seek hold`) and waited 384 ms for that read (`got its turn after 384 ms`, line 424,
34.810). The answer at 34.810 was seek 1's loop's last read: its loop ended without a stats read. The read produced no use, held
the turn from the loop that held the seek for 384 ms, and, being built after the generation was raised and before any report
of it, was the read that met the missing demand report (`demand-stated-with-seek`).

## What changes

- `public/components/loading/loading.js` `#readProgressInTurn(reader, stillWanted = () => true)`: after it gets its turn it asks
  `stillWanted()`. A read no longer wanted sends no request, logs one line, frees the turn and returns `{ progress: null,
  requestedAt: -Infinity, superseded: true }`.
- `#holdSeekUntilReady` passes its `current` and ends its loop on `superseded`.
- The buffering poll's read passes nothing, so it is never dropped.
- A changeset (`fix`).

## Out of scope

- A read already in flight at the takeover: it ends with its answer and the later loop waits for it (the "Two seeks" scenario of
  `one-progress-reader-per-wait` holds as written).
- The turn itself, the stats read, the cadence and the release rule of the seek hold.
- The proxy's `forecast-running` answer.
