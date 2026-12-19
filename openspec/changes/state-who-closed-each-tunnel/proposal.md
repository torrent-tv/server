# Proposal: The server states who closed each proxy tunnel

Issue: torrent-tv/meta#522 (server part, Plan 3). It replaces the evidence of the
change `openspec/changes/archive/2026-12-19-state-how-each-tunnel-closed`: that
change stated, per proxy that left, whether the close was one of the two closes a
proxy sends for its own stop. The reader is the deploy checks of `torrent-tv/infra`;
their change is separate and merges after this one is live.

## Why

The earlier evidence covers a proxy that sent its close frame: 35 of the 42 proxy
restarts in 15.8 days. The other 7 sent no frame (a kernel out-of-memory kill, a
Docker health-check stall, unknown), so they look like any lost connection and
still fail a deployment that applied something. No proxy change can announce them.
What the checks need is who ended the tunnel, and that is known only to the server:
a close this server process started is the deployment's doing, a close of the proxy's
own sending is the proxy's, and anything else is a connection that was lost.

A second gap: the entry sits on the instance the proxy was connected to. At a
release the old instance holds the entry for the whole part of the watched window
before the new instance serves, and the new instance answers the pool with none.

## What changes

1. For the current tunnel of each proxy that left, the server records `cause`:
   `proxy` (the proxy sent 1000 `shutdown` or 1011 `torrent-worker-ended`),
   `server` (this server process started the close), `lost` (anything else). `left` is `[{ id, code, cause }]`; the old
   boolean field is removed (no compatibility with the earlier contract).
2. The log line of a close moves from the tunnel route into the tunnel server and
   gains the cause and the proxy's last stated `memFree`:
   `[tunnel] Proxy disconnected: "<id>" (code <n>, <reason>, cause <cause>[, memFree <x>])`,
   for every socket given to the tunnel server, a refused one included.
3. At a handover the old instance sends its entries (bounded by the same record
   test as the health route) in the `serve` message; the new instance adopts the
   valid ones before it serves, keeps them apart from its own (they are not pruned
   by the record test, end when the proxy registers there, and are not carried on).
4. `README.md` states `cause` on the health route; a changeset for
   `"@torrent-tv/server"`.

## Interface the tests rely on

Where the plan names no name, the tests use these (the implementer follows them):
`tunnelServer.adoptDeparted(entries)`;
`createInstanceRole({ ..., isKnownProxy })` with `isKnownProxy: (id) => boolean`, the
predicate the old instance passes to `tunnelServer.departed(isKnownProxy)` to build
the `serve` message `{ type: "serve", departed }`. `server.js` passes the health route's record test to the role.

## Out of scope

The proxy and the add-on (no change); the infra checks that read `cause` (separate
change); the field check with a killed container (coordinator); a proxy that does not
follow moves (its drop after `serve` is not carried); a restart inside a deployment
that acts on nginx (infra's rule, `lost` is not evidence there).
