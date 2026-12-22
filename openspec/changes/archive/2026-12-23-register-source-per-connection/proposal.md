# Proposal: a source registration counts only for the connection it was made over

Issue: torrent-tv/meta#247, "How it is solved" item 5, found by AC-6 on the Home Assistant host. Code anchors are server
`origin/main` 4759d10.

## Why

The proxy keeps its registered sources in process memory (`store/source-registry.js` in the proxy). A key enters it only
through `POST /api/sources`; the plan and stats routes answer `404 Source key was not found.` for any other key. The page
keeps its own record of registrations: `registerSourceOnProxy` in `public/domain/torrent-session.js` caches the key in
`proxySourceKeyCache`, under `transport.baseUrl` plus the source, for the whole session, and sends `POST /api/sources` only
on a miss. Every WebRTC transport has the same `baseUrl`, `http://webrtc-proxy/` (`public/domain/proxy-transport.js`), so
the record names neither the proxy nor the connection. Only `TorrentSession.clear` drops it, and no reconnect path calls
`clear`.

A rebuild after a proxy restart, or on another proxy of the pool, therefore asks for a plan with a key the new proxy
process was never given, and gets 404. In the AC-6 run of 2026-12-22 the page sent no `POST /api/sources` after the
restarted proxy's `Tunnel connected`, and `POST /api/playback-plan` answered 404 on every attempt. The same holds for a loss
during playback (both reconnect branches that rebuild) and for the manual Retry, which takes the same path. The cause dates
from 2026-05-17 (`499eb7e`, which introduced the constant base URL).

## What changes

- `public/domain/proxy-transport.js`: a `connection` getter naming the connection requests currently go over.
- `public/domain/torrent-session.js`: registrations are kept per connection, not per session. A registration that finishes
  after a connection swap does not count for the new connection. `clear()` drops the registrations of every connection. Each
  registration logs one line.
- `public/components/loading/loading.js`: no flow change. `#activeSourceKey` and the stats poll are not reused across
  connections.
- No retry on 404: it would hide the cause. The proxy's answer is correct; the page's record was wrong.
- A changeset (`fix`).

## Out of scope

- Keeping registrations across a proxy restart (the proxy's registry is in memory by design).
- The number of reconnect attempts.
