# Design for the browser's first-frame forecast

## Context

At bcafde13, `public/components/loading/loading.js` owns the action and lifecycle (883–972), joins browser facts (995–1040) and unconditionally supplies an unknown presentation service. It already observes the actual interval from `playing` to the canonical frame when applicable (1080–1095, 1154). `public/domain/first-advancing-frame.js` joins prerequisites, serial services and the observed frame. `WaitingModel.update` reads a fixed relative point (lines 43–48). `waiting.js` already refreshes the display.

## Goals / Non-Goals

Use the current browser endpoint through every phase. Retain the original action start, actual playback decisions and observation. No new polling loop, compatibility reader, estimates from completed total waits or change to the control state graph. Prediction accuracy analysis belongs to the follow-up work identified in torrent-tv/meta#263.

## Decisions

Use the existing consumer and generation plus query fields `frameAction` (the page's `frame-<sequence>`), `frameRevision` (attempt) and `frameRequest` (request order assigned before dispatch across all phases). Validate decimal non-negative safe integers and the owner's action format. The response key is `frameForecast` on each eligible video in `files[]`, at the top level of `stats` (including pending) and of `progress`. Its shape is

```js
{ endpoint: "first-advancing-audio-ready-frame",
  action: { id, revision }, requestRevision, sourceKey, fileIndex, generation,
  phase: "file" | "source" | "active",
  state: "unknown" | "available", reason, pointMs: null }
```

`available` means the proxy contribution is available. Only the browser can supply the full point. The reason is null for available evidence and names the missing fact otherwise. The timing references are the sibling `sourceSnapshotTransport` (file list and statistics) and `snapshotTransport` (progress). No file selection is inferred from a list. A discovery request before any action or an unscoped diagnostic request cannot update an action.

1. Loading supplies a narrow current-scope callback to `TorrentSession`. Capture scope, request order, transport, selected file, generation and playback epoch before each read including startup, polling and seek. Check them again after parsing and before applying an asynchronous result. Read the selected file entry in `#askWhatIsInTheTorrent`, source statistics in `#startTorrentStatsPoll` and active progress in `fetchTranscodeProgress`. Reject earlier phases once active. Retain which request and owner measurement has already been processed. Invalidate on a newer loss of required evidence. Preserve the distinct no-answer semantics of the playback gate. Do not let a late response undo an actual gate release.
2. Reuse `progress-snapshot-age.js`. For browser send and parse marks B0 and B1, proxy receipt and preparation P0 and P1 and capture interval [S,E], retain [P1−E, (B1−B0)−(S−P0)] at B1. For a duration D from that capture, browser completion bounds are [B1+D−maximumAge, B1+D−minimumAge]. Preserve both bounds through later render time. Check epochs, ordering and finiteness. Use `proxyInputAgeRange` for pre-request inputs and `readinessTiming.statedAgeRangeMs` for the separately stated delay. Keep the existing readiness observation as the single owner of when a gate sees release. An interval alone gives no point.
3. Keep `forecastFirstAdvancingFrame` as the only full join. Use actual video, audio, metadata, report, gate, holds and permission facts. Give it a real scoped presentation input. A narrow supported case is a matching uninterrupted final service from actual `playing` to the canonical frame, only when all other prerequisites have already finished. Measure this atom separately in the current playback configuration, scoped by media, selected tracks, action kind, playback rate and decoder continuity. Reject samples crossing holds, pauses, track or transport replacement, missing audio evidence, or discontinuities. Never learn from the seek envelope, confirmation callback, cold-start total or frame-to-frame cadence. Where there is no matching service, retain the named unknown. For matching empirical observations retain sample support and uncertainty and use the relative-loss rule of the audit §6 on the complete remaining outcomes. A mixture of immediate and future outcomes gives no point. Never label sampled work exact, add independent marginal points, or use an elapsed deadline as a new zero estimate. A fresh replay with only a partial result must stay nonnumeric.
4. Give each meaningful `FRAME_ENDPOINT` publication a monotonic forecast revision within the attempt. A newer unavailable, external, cancelled or observed state clears the point. Keep terminal revisions closed. A duplicate request, unchanged evidence, late callback or rendering tick cannot increase the forecast revision merely to refresh a deadline. Store the deadline from the original browser forecast mark plus its point. Derive remaining seconds from browser time on each existing overlay refresh. Preserve the canonical observation and diagnostic reasons. Log transitions, accepted revision, original deadline, age bounds and actual render time.

## Risks / Trade-offs

Real unsupported actions may show no number. A deterministic positive replay must exercise the production composer through the overlay, alongside negative cases. A finite partial point alone can never satisfy that replay. Deploy only after the paired add-on. Reverse the page before reverting the proxy.
