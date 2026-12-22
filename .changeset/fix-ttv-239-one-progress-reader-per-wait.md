---
"@torrent-tv/server": patch
---

After a seek, the player now reads the download progress with one loop while it holds the picture, so the progress requests no longer overlap and the download speed and peers on the waiting screen update after every read.
