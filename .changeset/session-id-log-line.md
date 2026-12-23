---
"@torrent-tv/server": patch
---

The page's log now writes the video session name it gets from the proxy on a single line, so a malformed name can no longer add lines to the log that look like the page's own.
