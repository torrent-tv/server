# Proposal: a Retry gives the playback reconnect ladder its full allowance again

Issue: torrent-tv/meta#247, "How it is solved" item 7 step 3.5 and AC-17, found in review round 2 of server#73. It is a defect of
`b4f57c9`. Code anchor: `#onRetryPlayback` in `public/components/loading/loading.js`.

## Why

The playback reconnect ladder counts its cycles in `#reconnectCycles` and, past `RECONNECT_MAX_CYCLES`, dispatches
`PLAYBACK_FAILED` with the connection-lost screen. The counter is reset only by the ladder itself and by the stability timer.
`#onRetryPlayback` leaves it as it was, so after the ladder gave up and the viewer pressed Retry, the next playback loss gave up
again at once, with no reconnect.

## What changes

- `public/components/loading/loading.js`: `#onRetryPlayback` sets `#reconnectCycles = 0` before it acts.
- Spec `transport-recovery`: the requirement of a transport lost while a file is opening says that a Retry gives the ladder its
  full allowance again; one scenario.
- A changeset (`fix`).

## Out of scope

- The counter of source-flow restarts (`#sourceFlowCycles`), which a Retry already resets.
- The number of reconnect attempts.
