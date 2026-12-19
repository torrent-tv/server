# Proposal: The server states how each proxy tunnel closed

Issue: torrent-tv/meta#522 (server part). The deploy checks of `torrent-tv/infra`
are the reader; their change is separate and merges after this one is live.

## Why

A proxy that stops itself (Home Assistant updates or restarts its add-on) closes
its tunnel with a close frame of its own: `1000` `shutdown` on SIGINT and
SIGTERM, `1011` `torrent-worker-ended` when its torrent worker ends. The `ws`
close listeners of the server receive `(code, reason)` and discard both
(`services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`). From
outside, a proxy that stopped itself looks like a proxy the deployment dropped,
so a deployment that applied something fails its checks when a proxy happens to
stop in the same window, and the proxy stays away 202 s to 489 s. The server is
the only place that sees the close frame, and the pool answer
`GET /api/proxy-clients/health` is the one answer the checks already read.

## What changes

1. The server remembers, per proxy id, how the proxy's current tunnel closed: the
   close code and whether it was one of the two closes a proxy sends for its own
   stop (`ownStop`). The entry is removed when that proxy registers again and
   lasts otherwise until the process ends.
2. `GET /api/proxy-clients/health` answers `{ clients, left }`, where `left` is
   `[{ id, code, ownStop }]`. `clients` is unchanged. The close reason is not in
   the answer.
3. The log line `[tunnel] Proxy disconnected: "<id>"` states the code and the
   reason: `[tunnel] Proxy disconnected: "<id>" (code <n>, <reason>)`, the reason
   quoted with `JSON.stringify` like the id.
4. `left` is bounded by what the pool already knows: the health route lists only
   proxies the proxy store holds a record of, and frees the entry of any other id
   (no count limit, no timer, no new number; the store's own idle limit forgets
   records).
5. `README.md` states `left` on the health route; a changeset for
   `"@torrent-tv/server"`.

## Out of scope

The proxy and the add-on (no change: their closes are the evidence); the infra
checks that read `left` (separate change, merges after this one is live); closes
that carry no frame (a killed process looks like a lost connection and is
`ownStop: false`); a record of proxies that left a server instance other than the
one that answers.
