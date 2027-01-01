---
"@torrent-tv/server": patch
---

Allow explicitly authorized browser trace capture to use native checkpoint receipts and observe an accepted final log batch while the page remains alive. Pin the released native trace checkpoint contract used by browser capture controls. Bound native checkpoint replies in the WebRTC receiver before buffering them and decode the actual response-like byte body without changing ordinary HTTP responses.
