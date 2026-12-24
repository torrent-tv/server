# Restate the file and the subtitle choice after a reconnect (torrent-tv/meta#261, AC5)

## Why

The proxy forgets a viewer when the viewer's last connection closes (proxy `services/viewer/Viewers.js`, `hasGone`): the selected
file and the subtitle choice go with them. A reconnect that keeps the player restates the soundtrack (`restateSoundtrack`) and asks
for the missed cues, and says neither. The page's state stays `reported`, the proxy holds no choice, and a later seek starts
before the chosen embedded subtitles at the new position are read.

## What

On each path that keeps the player on a new connection, the page names the file again and then the current subtitle choice.

## Not changed

The proxy and its contract. The reconnect itself: neither statement can fail it.
