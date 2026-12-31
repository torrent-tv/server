# Proposal: Playback that stops lets a lost connection's transport go

Issue torrent-tv/meta#574, found in the review of stage 7 "Inside the programs", the server repository's part.

## Why

After a connection was lost with no proxy reachable, "Back to episodes" and a click on a file failed with "Connection to the video source was lost", although a proxy was there again. Only Retry worked.

Each connect begins by closing the connection in hand (`#connectTransport`), and leaves its transport for a player that is kept. When the connect fails, the page holds a transport with no connection. `#stopPlayback` let the transport go only while a connection was in hand, so the error screen left it. `#acquireTransport` then gave it out as one to use.

An opening that finds no proxy at all ended in "This video couldn't be played", without Retry, though that says nothing of the film. With the local network denied in the browser it did not end at all.

## What Changes

- Playback that stops lets both go, whether or not a connection is in hand, unless the connection is open and kept for the next file.
- An opening that gets no connection says that no video source is available right now, and offers Retry. It waits for the local network to be allowed only when a proxy's local address was met.

## Impact

`public/components/loading/loading.js`, `public/components/proxy-selector/proxy-selector.js`, `public/domain/viewer-failure.js`. A reconnect that keeps the player keeps its transport as before.
