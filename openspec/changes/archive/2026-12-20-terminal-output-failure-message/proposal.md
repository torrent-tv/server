# Proposal: Tell the viewer when an output cannot be made

## Why

On 2026-12-16 the viewer opened "Your A Mother Fuck3r.mov". The proxy's
encode run failed and `init.mp4` answered `500 {error, canRetry:false}`.
hls.js reported a fatal `fragLoadError` at 06:55:36.982; the page logged
`player cannot continue (fragLoadError) — the loading flow will report it`,
but nothing reported it: `#onPlayerUnrecoverable` returns while
`#isProcessing`, and no await of the loading flow was told. The screen stayed
on the loading view and no further progress poll ran until the viewer opened
another source ten seconds later (page log
`client-20261216-065447-ad0989c4-…409faa30.log`, lines 95-110; torrent-tv/meta#504).

The second path is the progress answer `state: "failed"`: the loading flow does
end, but with the proxy's own text turned into the general message, which does
not name the file.

## What Changes

1. A fatal player error whose output the proxy marked terminal (`canRetry:false`,
   `outputTerminal` in `public/domain/hls-load-control.js`), arriving while the
   page is preparing playback, ends the preparation at that answer with a message
   for the viewer that names the file. A fatal the proxy says can be retried is
   unchanged.
2. The progress answer `state: "failed"` ends the preparation with the same
   message.
3. The proxy's reason stays in the log only
   (`AGENTS.md`, "What the viewer is told").
4. A terminal answer that falls into a move to another proxy is held, and tells
   the viewer when the move ends without moving the viewer.
5. The wait trace records a proxy failure as `output-failed` on the wait and on
   every span it ends, not as `cancelled`.

## Capabilities

### New Capabilities

- `output-failure-message`: what the viewer is told, and when, if the proxy
  cannot make the output.

### Modified Capabilities

<!-- none -->

## Impact

- `public/domain/hls-player.js`: `onUnrecoverable` also hands over whether the
  output is terminal.
- `public/components/loading/loading.js`: `#onPlayerUnrecoverable`,
  `#assertTranscodeProgress`, `#outputFailedError`, `#waitForStart`, `#throwIfCancelled`,
  `#moveToAnotherProxy`.
- `public/domain/wait-trace.js`: `WaitTrace.run` records the outcome of a span.
- No proxy change: the proxy already answers `canRetry:false` and progress
  `state: "failed"`.
- Changeset for `@torrent-tv/server`.
