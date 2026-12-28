---
"@torrent-tv/server": patch
---

Make picker input tests wait for their actual completion events before restoring the fixture, avoiding unrelated failures when hashing takes longer under load. No application behavior changes.
