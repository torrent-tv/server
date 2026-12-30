# Proposal: The page reads a file's chapters from the proxy's store (server)

Issue: torrent-tv/meta#574, stage 4, AC 4.1 and 4.2. The proxy is its change `chapters-store`.

## Why

The page asked for the chapters over HTTP once the picture played, and again after each `chapters-changed`. That message goes to the channel that had asked; a page whose channel was replaced is told nothing.

What the viewer gets: the chapters appear without a request as soon as the proxy has read them, also when the connection was lost meanwhile, and stay on screen while it is.

## What changes

1. The page reads the stores that `material` of `viewing.sync` names, one replica for each (`public/domain/material-replicas.js`).
2. The chapters on the timeline and in the panel come from the replica.
3. `ChapterMetadata`, its request and its `generation` go, with `onChaptersChanged`.

## Impact

New `public/domain/material-replicas.js`; `public/domain/{viewing-store,webrtc-proxy,chapter-navigation}.js`, `public/components/{loading/loading,chapters/chapters,player/chapter-timeline}.js`; `public/domain/chapter-metadata.js` removed; the documents. No new dependency, request or
timer. It needs `framed-store-events` and a proxy with the stores.
