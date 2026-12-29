# Trace actual first-frame evidence across the page, proxy and worker (torrent-tv/meta#596)

## Why

A forecast can be compared with actual work only when all observations name the action and its request. A timestamp join can confuse two viewers, a replacement seek and an unrelated request from the same source.

## What Changes

- Reuse the existing frame endpoint, wait identity, overlay and request generation; add explicit relations and original browser-clock intent.
- Record a bounded version 2 stream using the browser/proxy contract, with request ownership, clock bounds, terminal outcomes and queue loss.
- Keep observations separate from forecast decisions and the continuity gate.

## Capabilities

- Modify `readiness-gate`: actual action identity and same-request clock evidence.
- Modify `log-lines`: bounded, validated actual stream and explicit losses.

## Impact

The server must pin the published matching contract before deployment with the new proxy. The player state graph and signalling protocol remain unchanged.
