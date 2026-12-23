---
"@torrent-tv/server": patch
---

After you move to another place in the film before playback has started, or after the player has reconnected or moved to another proxy, the film no longer waits for ever: the page tells the proxy which viewing a new session belongs to, and its log says when a proxy refuses the current viewing and how many proxies each move reached.
