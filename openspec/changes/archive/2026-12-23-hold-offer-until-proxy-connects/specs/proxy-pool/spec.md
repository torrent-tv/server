# proxy-pool — delta spec (server), an offer for a proxy without a tunnel waits for the tunnel

## ADDED Requirements

### Requirement: The server keeps no browser signal for a proxy without an open tunnel

When a browser's `offer` names a proxy that has no open tunnel, the server SHALL keep no part of the offer and answer the
browser `{ type: "proxy-offline", waiting }` with the offer's `connectionId` when it is a string. `waiting` SHALL be `true`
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
- **THEN** `proxy-offline` and `proxy-connected` carry `control-1` in the first case and no `connectionId` in the second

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

### Requirement: The page sends its offer and candidates again when the proxy connects

The page's signalling session SHALL keep the SDP it sent and every candidate message it sent, in order, until the answer is
applied, and clear them then. On `proxy-offline` it SHALL report `{ state: "offline", waiting }` to its owner. On
`proxy-connected`, when the session is open, no answer is applied and an offer was sent, it SHALL send on its socket the offer
as it was sent and then every kept candidate in order, within the same attempt (no new socket, no new peer connection), and
report `{ state: "connected", resent: 1 + k, waitedMs }`, `waitedMs` the time since `proxy-offline` read from
`performance.now()`, rounded to milliseconds, or `null` when none came; when the socket is not open it SHALL send nothing and
report `{ state: "socket-closed" }`. After the answer is
applied `proxy-connected` SHALL make the page send nothing. Both messages SHALL be read only after the peer exists and, when
the session has a `connectionId`, only with that `connectionId`. The media peer SHALL log
`[signal] proxy <id8> has no tunnel yet (waiting: <true|false>)` and
`[signal] proxy <id8> connected, offer and <k> candidate(s) sent again <ms> ms after it had no tunnel`, the proxy id written
by `JSON.stringify(id.slice(0, 8))`: an id holding a line break gives one line. When `waitedMs` is `null` the second line
ends `sent again (no report before that it had no tunnel)` in place of the milliseconds.

#### Scenario: The offer and the candidates are sent again (AC-55)
- **GIVEN** a session that sent its offer and two candidates and was told `proxy-offline`
- **WHEN** `proxy-connected` arrives
- **THEN** the socket receives the offer, as sent (no `a=sctp-init`), then the two candidates in their order; the session
  keeps its socket and peer connection, and reports `resent: 3` and the milliseconds since `proxy-offline`

#### Scenario: No earlier `proxy-offline`, or a socket that is not open (AC-55)
- **WHEN** `proxy-connected` arrives with no `proxy-offline` before it in the attempt
- **THEN** the page sends again as above and reports `waitedMs: null`
- **WHEN** `proxy-connected` arrives on a signalling socket that is not open
- **THEN** the page sends nothing and logs `[signal] proxy <id8> connected but the signalling socket is closed; the attempt
  ends when the socket closes`; the socket's close event settles the attempt, or its connect timeout when no close event
  comes

#### Scenario: After the answer nothing is sent (AC-55)
- **GIVEN** a session whose answer is applied
- **WHEN** `proxy-connected` arrives
- **THEN** the page sends nothing

#### Scenario: The page's lines are one line each (AC-55)
- **GIVEN** a media peer whose proxy id holds a line break
- **WHEN** it is told `proxy-offline` and then `proxy-connected`
- **THEN** each of the two lines is one line
