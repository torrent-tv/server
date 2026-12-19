# Proposal: The page tells a proxy that the server does not list it

Issue: torrent-tv/meta#541 (server and page part). The proxy part (the dead-tunnel
detection and the hint handler) is a separate change in the proxy repository. This one
merges after the add-on release that carries it (`../AGENTS.md`, "Process" 3).

## Why

A proxy can believe its tunnel is open while the server holds no tunnel for it. Nothing
in the page notices: a viewer who watches through that proxy keeps playing over the
peer-to-peer data channel, which does not use the tunnel, while every other viewer is told
there is no proxy. The proxy itself detects a dead tunnel after a deadline derived from
its own measurements (the proxy change); the viewer that still holds a connection to that
proxy can shorten the wait, because the server's registry is the one place that knows
whether the proxy is listed.

## What changes

1. `POST /api/proxy-clients/seen` with `{ id }` answers `{ seen }`: whether the server holds
   an open tunnel connection for that proxy id (`tunnelServer.isConnected`). It keeps no
   state, reads no store and reveals only what the page can already learn (see design).
2. The page asks it about the proxy it watches through: when a tab becomes visible, when the
   network comes back, and on one timer while a proxy is in hand. When the answer is that the
   server does not see the proxy, the page sends that proxy `{ type: "tunnel-unseen" }` over the
   data channel it already holds and expects no answer. The proxy verifies by itself.
3. The check lives in one new module of the page, `public/domain/tunnel-watch.js`. It never
   touches the player, the playback session or the transport that carries media and control
   requests: it asks the server with a plain `fetch` and calls one method of the connection.
4. The page logs each change of what the server says (seen, not seen, check failed), not each
   check, so the field shows whether the hint was sent and when the server saw the proxy again.
5. `README.md` lists the route and `docs/layout.md` the module; a changeset for
   `"@torrent-tv/server"`.

## Out of scope

The proxy (separate change); relaying the tunnel through the viewer; a Retry button; moving
the viewer to another proxy; the server detecting a dead proxy by itself (it has no heartbeat;
the reverse state, a listed proxy that is gone, is not changed); a push from the server to the
page (see design, alternatives); `ha-addon` and `infra`.
