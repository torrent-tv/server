# Proposal: the page logs every stats request it makes over the data channel

Issue: torrent-tv/meta#239, item 3 (a slow source keeps one session open, reports progress and starts when
playable), field check AC-9 part 3. Paired proxy change: `proxy/openspec/changes/unmapped-tail-delay` (AC-9 reads
this change's log line; either merges alone). Code anchors are server `origin/main` 0ff3eca.

## Why

AC-9 part 3 asks whether the page reads the supply line once for each progress request of the start wait. The first
field run could not answer it. The proxy log is the only place that listed stats requests, and it cannot count them:
the proxy logger folds repeated lines into `[said N more time(s) ...]` and drops the held-back count of a key
evicted from its 512-entry map (`utils/logger.js:193-282`, `:258-263`, proxy). With the folded counts added the
window of 2026-12-21 has 659 progress and 659 stats requests, a lower bound against the 1 050 progress loads the
page logged in the same window (page log, `[dc-load] /api/transcode-sessions/.../progress`, 0 duplicate
`requestId`). The page logs no stats request at all: `#logDataChannelLoad` writes `[dc-load]` only for held answers
(`/api/transcode-sessions/<id>/progress` and `/seek`), media (`/transcode/`) and bodies over 65 536 bytes
(`public/domain/webrtc-proxy.js:1155-1166`, patterns `:108-109`), and a stats answer is small. In the page log of that
window there are 0 stats lines.

## What changes

1. `#logDataChannelLoad` also writes the `[dc-load]` line, in the same form as for a held answer, for every
   completed request whose path is `/api/sources/<key>/stats`, with or without a query, whatever the body size.
2. Nothing else: no new request, no other path logged, no change to the held-answer, media or large-body lines.

## Out of scope

- The proxy logger's lost counts (a separate fault in the proxy).
- Logging every small request: only the stats path is named by the field check.

## Can it be undone

Yes: one page commit; one console line; no stored data and no contract.
