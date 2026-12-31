# Proposal: A seek in a film from its web seed ends

Issue torrent-tv/meta#574, found by the tests of stage 7 "Inside the programs", the server repository's part.

## Why

A seek holds the picture until the proxy forecasts that it can play on from the new place. A film from its web seed is read by the browser itself, so no proxy forecasts it, and the hold never ended: the film stood paused at the new place in the state `SWITCHING`, with a connection to a proxy and without one. The `main` of ea306b23 does the same.

## What Changes

- A seek in a film that plays from its web seed takes no hold. The film plays on as soon as the element has the picture of the new place, and stays paused if the viewer has paused it.
- A film that comes over the proxy keeps the hold.

## Impact

`public/components/loading/loading.js`. No event, state or message is new.
