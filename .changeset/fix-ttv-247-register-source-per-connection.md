---
"@torrent-tv/server": patch
---

After the connection to the proxy is lost and comes back, possibly to another proxy, the page registers the film with that proxy again, so playback continues from where it was instead of failing with an unknown source.
