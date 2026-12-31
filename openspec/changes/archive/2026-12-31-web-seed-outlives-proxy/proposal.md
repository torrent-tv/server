# Proposal: A film from its web seed plays on when the proxy connection is lost

Issue torrent-tv/meta#574, found by the tests of stage 7 "Inside the programs", the server repository's part.

## Why

A film whose torrent names a web seed plays from that address, with no proxy. The page still holds a connection to a proxy, for what else needs one. When that connection was lost, the page stopped the film and began a reconnect. With no proxy there, the loading screen stood for 362 s and the connection-lost screen came after it (measured over the fakes of the tests).

## What Changes

- The loss of the proxy connection does not touch a film that plays from its web seed: it plays on, and no loading or error screen comes.
- The lost connection is let go, and the page connects again in the background.
- A film that comes over the proxy keeps the reconnect as it is.

## Impact

`public/components/loading/loading.js`. No event, state or message is new.
