# Retire playback presentation when a torrent closes

## Why

When a viewer closes a playing torrent and opens another in the same page, the
previous time and subtitles can remain visible after the next video starts.
The captured transition (torrent-tv/meta#627) is ADVANCING → IDLE → OPENING,
with different source and seek identities. The replacement media clock starts
near zero. The visible stale text and cues were reported by the viewer.

## What changes

At source retirement, clear the outgoing time and subtitle presentation.
The replacement shows its own time and available subtitles. Work started by a
retired source cannot restore its presentation. The change is in the browser
player and subtitle lifecycle and preserves the existing playback contracts.
