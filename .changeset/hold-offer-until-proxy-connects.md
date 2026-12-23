---
"@torrent-tv/server": patch
---

When the proxy restarts and has not yet reconnected to the server, the page now sends its connection request again as soon as the proxy is back, instead of the request being lost and the attempt running until its time limit, so playback resumes sooner after a restart.
