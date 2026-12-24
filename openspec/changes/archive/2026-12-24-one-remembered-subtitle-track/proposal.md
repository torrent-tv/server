# The next file opens with one remembered subtitle track (torrent-tv/meta#261, AC6)

## Why

The page carries the viewer's subtitle choice to the next file as a language and a title. A file can hold several tracks that share
both, for example two tracks of one language without a title. The page then shows every one of them, drawn over each other, and tells
the proxy each in turn, while the start of playback waits for the first (`embeddedStartTrackIndex`).

## What

The rule that decides what a file opens with names one track. The page shows that track, reports it and waits for it.

## Not changed

How a choice is remembered, and which track is the first counterpart.
