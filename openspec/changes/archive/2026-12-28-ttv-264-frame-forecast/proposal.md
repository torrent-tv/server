# Proposal for one countdown to the first advancing frame (torrent-tv/meta#264)

## Why

The page knows when a frame actually advanced with its required audio, but it does not bind source and progress responses to a single forecast revision. The waiting overlay currently repeats a relative duration on every refresh.

## What Changes

- Carry the current action through the source and active phases and accept only evidence for that attempt. Keep the two bounds of the capture age.
- Let the existing first-frame calculation publish a complete supported result or the missing fact. Revoke a stale countdown on every superseding change.
- Show the remaining time against one browser deadline. Preserve the existing playback decisions and observation of actual completion.

## Capabilities

### New Capabilities

### Modified Capabilities

- `waiting-text` — define the lifetime and evidence of the displayed first-frame prediction.

## Impact

The browser's loading component, session requests, frame domain and waiting overlay share the paired proxy contract. Ship after the add-on with the new proxy. No server relay or application control-state change is required.
