# Proposal: The page reads subtitle lines from the proxy's stores (server)

Issue: torrent-tv/meta#574, stage 4, AC 4.1 and 4.2. The proxy is its change `cues-stores`.

## Why

The lines of an embedded track came as messages, each once. The page kept a number of the proxy (`#subtitleCursors`) and asked for the rest with it after a reconnect. A restarted proxy counts anew, so the number was wrong then, and a line could be missed or shown twice.

What the viewer gets: with subtitles on, no line is missed or doubled after a lost connection or a restarted proxy, and the lines already here stay on screen meanwhile. A track that is too long for the proxy is marked "incomplete" in the menu.

## What changes

1. The lines of each embedded track are those of its replica; the page changes the `TextTrack` by the difference.
2. The cursor, the request for an embedded track, `onCues`, `onTransportReconnected` and `onSubtitleCues` go, and with them the last message without `specversion` on a data channel.
3. The menu marks a cut track.

## Impact

New `public/domain/track-cues.js`; `public/domain/{material-replicas,vtt-cues,subtitle-menu,webrtc-proxy}.js`, `public/components/loading/{SubtitlePlayback,loading}.js`; the documents. No new dependency or timer.
