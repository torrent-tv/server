# Proposal: a replaced tunnel still answers, and says nothing of its proxy

Issue: torrent-tv/meta#574, criterion 2.6, part 2. Specs: `proxy-pool`, `proxy-reachability`. Code: `f7ac197`.

## Why

When a proxy connects again, the server closes its earlier connection. A WebSocket goes on delivering what was already under way
until the other side has answered the close, so messages of the earlier connection can come after the newer one registered.
Two kinds are told apart. What the server knows of a proxy has one source, its current tunnel. An answer belongs to its request:
the proxy sends it on the connection the request came in on (proxy `services/transport/tunnel-client.js`, `send`), so it is as
valid after the replacement as before.

## What changes

- `services/proxy-tunnel-server.js` takes what a proxy says of itself only from its current connection, and a `signal` or a
  `can-serve-response` from an earlier one too, until that one has closed.
- A can-serve question ends when the connection it was asked on closes, not when its time runs out.
- `services/reachability-prober.js` stores the result of a check only while its connection is the current one and its address
  the last one reported, in the periodic round too.

## Out of scope

- Which of two connections becomes the current one (`registerConnection` as it is).
- An offer the proxy had not received when its connection closed. The proxy sends the answer to one it did receive over its newer connection when
  the earlier one has closed (`sendSignal`).
