# Only the track in use is showing (torrent-tv/meta#261, AC9)

## Why

On Home Assistant on 2026-12-24 a file opened with its English track, and three tracks offered by OpenSubtitles were `showing` with it:
the menu had four checked entries. A subtitle file of the torrent is turned on in the same way, and its text is drawn over the other.

## What

Whatever tracks are added after a track is shown, no other track is turned on by the browser.

## Not changed

Which track a file opens with, and what a choice in the menu, by the key or in the browser's own controls does.
