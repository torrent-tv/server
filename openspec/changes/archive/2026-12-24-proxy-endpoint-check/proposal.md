# Proposal: the address a proxy reports, and every other WebSocket message, is checked before it is used

Issue: torrent-tv/meta#574, criterion 2.5. Specs: `proxy-reachability` and `websocket-messages` (new),
`proxy-pool` (one scenario). Code: `origin/main` 0350212.

## Why

A proxy reports the address its router opened for it in a `proxy-endpoint` message, and the server connects to that address to
see whether it is reachable from the internet. The message is external input, which is validated where it
enters, before any use (AGENTS.md "Security" rule 1).

A proxy sends `{ externalIp: <text or null>, externalPort: <number>, protocol: "TCP" | "UDP" }` (proxy
`services/transport/port-mapper.js`).

The other messages of the tunnel and of the page's signalling socket are external input too, and the same rule holds for each of
their fields and for their size.

## What changes

- A reported address is taken only in that form, and only its three fields are kept. Anything else is dropped whole, with one
  log line for each connection.
- The server connects only to a public address. Any other one is recorded as not reachable without a connection.
- A check that fails is logged and has no effect on anything else, for a single check and in the periodic round.
- Every message of the two sockets is checked field by field before its use, and dropped whole when a field is wrong. Of a
  `proxy-state` and a `can-serve-response` only the fields the server uses are kept.
- An offer whose `connectionId` is no text is dropped, as any other message with a wrong field.
- A message above 262,144 bytes closes its socket unread, on every WebSocket route (`maxPayload` where `server.js` registers
  the WebSocket plugin).
- An `externalIp` with an IPv6 zone is refused: a zone names an interface of one machine, never an address of the internet.

`setEndpointHandler` of the tunnel server and `probe`, `start` and `stop` of the prober stay as they are.

## Out of scope

- The proof of a proxy's key (`identity-proof`), and which signals a proxy may send to which page.
- The fields of the messages between the two server instances (`/internal/hand-over`); the size limit holds there too.
- What a proxy choice does with `reachable`.
