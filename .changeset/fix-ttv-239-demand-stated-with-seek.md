---
"@torrent-tv/server": patch
---

After a seek the player now tells the proxy what it is waiting for in the same step that sends the seek, so the waiting screen no longer misses the download forecast when a progress request arrives before that report.
