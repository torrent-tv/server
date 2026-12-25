# Join playback release and the first advancing audio-ready frame (torrent-tv/meta#262)

## Why

The proxy's continuity forecast ends at safe playback readiness. The page now forecasts when it learns that readiness (#261), but neither is the first moving frame with required audio. The player's first-frame event accepts any presented picture; a second, trace-only observer separately tries to identify advancing playback. A seek's C6 span can cover the entire seek, including its own children. Adding that enclosing span to readiness would count work twice.

## What

- One browser-owned, action-scoped observation identifies the canonical first advancing frame with required audio, irrespective of optional tracing. All consumers use its original media and monotonic timestamps.
- Join the current action's required media ranges, gate observation, hold release, play permission and decoder/presentation work on the page clock, preserving actual parallel and serial dependencies. A prepared native seek without a hold does not wait for an unrelated report debounce.
- Call that join from the production start/seek/presentation path with current owner facts. Publish its actual endpoint or its named missing prerequisite on the page; no end-to-end numeric point until all required work and scoped service uncertainty support it.
- Report autoplay/user interaction separately from estimated service; keep C6 and C6a observation boundaries distinct without counting an envelope as work.
- Preserve the proxy's continuity contract, the existing release verdict and hold/state machine semantics. In particular a stopped picture's seek may finish on the paused target without becoming an advancing-frame observation.

## Out of scope

A new proxy ETA, wire field, readiness rule, polling policy, invented decoding duration, historical total-wait estimate or alternative schedule by file type. #261's segment priority correction and its publication are prerequisites, not work of this change.
