# proxy-pool — delta spec (server), an offer with a wrong `connectionId` is dropped

## MODIFIED Requirements

### Requirement: The server keeps no browser signal for a proxy without an open tunnel

When a browser's `offer` names a proxy that has no open tunnel, the server SHALL keep no part of the offer and answer the
browser `{ type: "proxy-offline", waiting }` with the offer's `connectionId` when it has one. `waiting` SHALL be `true`
when the server has a record of that proxy leaving (an entry of `departures`) and `false` otherwise. The server SHALL keep a
waiting record only for an id it has recorded as departed, one listener for each browser socket; a later offer on the socket
SHALL replace the socket's listener, and the socket's close SHALL remove it. A `candidate` for such a proxy SHALL be dropped
with no reply. When the proxy's tunnel registers with an open socket, the server SHALL send each waiting browser
`{ type: "proxy-connected" }` once, with the `connectionId` of the offer that waits, and send the proxy nothing the browser
had sent. A proxy not in `departures` SHALL get no waiting record, and its registration SHALL tell no browser anything.

#### Scenario: An offer for a proxy that left (AC-55)
- **GIVEN** a proxy whose tunnel closed
- **WHEN** a browser sends an offer for it, then two candidates
- **THEN** the browser gets `proxy-offline` with `waiting: true` and no reply to the candidates

#### Scenario: The proxy's tunnel registers (AC-55)
- **GIVEN** the scenario above
- **WHEN** the proxy registers its tunnel
- **THEN** the browser gets `proxy-connected` once, the proxy receives no message from the server, and no part of the offer
  or the candidates is in a log line

#### Scenario: A proxy the server never saw (AC-55)
- **WHEN** a browser sends an offer for an id that is not in `departures`
- **THEN** the browser gets `proxy-offline` with `waiting: false`; the server adds no record for the id; when a proxy later
  registers under that id the browser is told nothing

#### Scenario: The browser leaves first, or offers again (AC-55)
- **GIVEN** a browser waiting for a proxy that left
- **WHEN** its socket closes before the proxy registers, or it sends a second offer, or an offer for another proxy
- **THEN** no listener of the closed socket stays; after the second offer the socket has one listener, so one
  `proxy-connected` follows the registration, and an offer for another proxy moves the wait to that proxy

#### Scenario: The `connectionId` (AC-55)
- **WHEN** an offer carries `connectionId: "control-1"`, and in a second case `connectionId: 7`
- **THEN** `proxy-offline` and `proxy-connected` carry `control-1` in the first case; the second offer is dropped with no reply
  and no wait (`websocket-messages`)

#### Scenario: A listener that throws (AC-55)
- **GIVEN** two listeners of a departed proxy, the first throwing
- **WHEN** the proxy registers
- **THEN** the registration completes, the second listener is called, and the server logs one line
  `[signal] waiting listener for proxy <id8> failed: <message>`, the id written by `JSON.stringify(id.slice(0, 8))`

#### Scenario: The server's line is one line (AC-55)
- **GIVEN** a proxy id holding a line break, recorded as departed
- **WHEN** it registers after a browser's offer found no tunnel
- **THEN** the server logs one line `[signal] session <id8> told proxy <id8> connected <ms> ms after its offer found no
  tunnel` through `console.log`, `<ms>` read from `Date.now()`, each id written by `JSON.stringify(id.slice(0, 8))`
