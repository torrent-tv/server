# Trace opening work (torrent-tv/meta#597)

## Why

A viewer can be waiting before usable proxy progress exists. A browser action, preconnect, file request, retry and accepted plan must be distinguishable without guessing from close log timestamps.

## What changes

- Observe existing browser opening work and exact request admission under the shared actual-evidence contract, without changing when playback is allowed.
- Join accepted WebRTC signalling across clocks with an optional relay-owned nonce. Preserve the existing offer resend and routing.
- Export bounded logs to the existing sinks for causal prefix replay with the matching proxy and worker observations.
