# The subtitles key returns the viewer's own track (torrent-tv/meta#261, AC7)

## Why

The subtitles key turns subtitles off and, pressed again, on. When the viewer has chosen nothing in the menu, the second press shows
the first menu entry instead of the track that was on: the one the file opened with, or the one picked in the browser's own controls.

## What

The key turns on the track chosen last in this file, by either way, else the one the file opened with.

## Not changed

What the key does while a subtitle is shown: it turns subtitles off.
