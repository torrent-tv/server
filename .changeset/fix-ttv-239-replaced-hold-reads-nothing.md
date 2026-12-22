---
"@torrent-tv/server": patch
---

When a second seek follows closely after the first, the waiting screen no longer sends the first seek's queued progress request, so the second seek gets its forecast without waiting for a request nobody uses.
