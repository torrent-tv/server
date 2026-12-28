# Copy the current video link with one click (torrent-tv/meta#595)

## Why

The viewer has to open a menu and then choose a start or current-time link.
The share menu does not dismiss when the viewer clicks its button again, and
copying the link turns the button red. The viewer wants one action that copies
the link at the current playback position without this menu or red feedback.

## What changes

- The existing share button copies the current video's link at its position at
  activation, without presenting a choice or changing its appearance on success.
- Keep the existing shareable source, file and work identity, URL format,
  receiver behaviour and source reset; eliminate the obsolete menu and feedback.

## Capabilities

- Modified `player-ui`: one-action copy of the current playback link.

## Impact

`public/index.html`, `public/components/player/player.js`,
`public/components/player/player.css`, player tests and the `player-ui` spec.
No proxy, transport, playback state machine, receiver or dependency changes.
