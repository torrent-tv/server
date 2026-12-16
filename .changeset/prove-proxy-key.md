---
"@torrent-tv/server": minor
---

A proxy with a `k1-` id is registered only after it proves its Ed25519 key over the tunnel, signed for the host in `SERVER_PUBLIC_HOST` (a `k1-` proxy is refused while it is unset), and the register route writes nothing.
