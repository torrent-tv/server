---
"@torrent-tv/server": patch
---

After a proxy connects again, the server takes what the proxy says of itself only from its new connection, and answers from the earlier one too until it closes. A question to a proxy ends when its connection closes. The result of an address check is kept only while the connection and the address are the proxy's current ones.
