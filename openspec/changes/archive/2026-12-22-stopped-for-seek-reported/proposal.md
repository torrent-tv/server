# Proposal: the page says why a stream is stopped while it waits for the seek answer

Issue: torrent-tv/meta#239, item 3, field check of 2026-12-22 (AC-9, round 2). Paired proxy change:
`proxy/openspec/changes/forecast-inputs-known` (its commit 4 reads this field; the proxy accepts reports without it, so the
proxy releases first and this change merges after the add-on release carrying it). Diagnosis: meta
`research/diagnosis-ttv239-ac9-round2-2026-12-22.md` (A3). Code anchors are server `origin/main` 430e692 (0.69.5).

## Why

During the field check the viewer seeked at 08:49:08 (page `seek intent -> 3104.3s` 08:49:08.275, the `/seek` answer at the
page 08:49:08.899). One `playback readiness` line (08:49:09.068) had `delaySeconds: null`, reason
`request-release-unavailable`, `{state:"STOPPED",segment:776,sn:null}`.

A seek calls `stopLoad()`, awaits `reportSeek`, then `startLoad(target)` (`public/domain/seek-position.js:11-21`).
`reportSeek` raises the viewing generation before it sends `/seek` (`public/domain/torrent-session.js:323-331`). So while
the page waits for the answer its reports carry the new generation and the stream state `STOPPED`. Other callers of
`stopLoad()` (`public/domain/hls-load-control.js:8,15,22` on errors, `loading.js:5025` on a reconnect) leave the same
state for reasons after which no fragment is coming, and the report does not say which it is. The proxy cannot tell a seek
that is about to restart from an error freeze; the page can.

## What changes

1. `SeekPosition` exposes `restating`: true from the `stopLoad()` of its latest `move` until that move's `startLoad()`,
   its `reportSeek` throwing, a `reset()`, or a later `move` taking over (which has a window of its own).
2. The report's stream entries (`requestDemand.streams.video` and `.audio`) carry `stoppedFor: "seek-restatement"` while
   `restating` is true and the stream's state is `STOPPED`. In every other case the key is absent.
3. `docs/layout.md` row of `domain/seek-position.js` and `domain/request-demand.js`, and the changeset.

## Out of scope

- Any other reason for `STOPPED` (errors, reconnect): they stay unreported, so the proxy keeps answering
  `request-release-unavailable` for them.
- The proxy's reading of the field (proxy commit 4).

## Can it be undone

Yes: one server commit; the proxy ignores a missing field.
