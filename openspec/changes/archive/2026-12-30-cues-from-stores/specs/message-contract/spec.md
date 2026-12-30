## MODIFIED Requirements

### Requirement: Each kind has one form

Server and page SHALL send and accept the link, identity, HTTP and store kinds only as events, and a tunnel's kinds of today's
form only in that form. Every text message of a tunnel and of a data channel SHALL go through `read` before any use. A dropped
message SHALL change nothing, close nothing and write a `[contract] dropped type= reason= path= from=` line with
`console.warn`. A message in today's form with a wrong field passes `read`: `websocket-messages` states its check and line. `from` SHALL be escaped, so that a line stays one line whatever the proxy's id holds. One tunnel WebSocket, before and after the
proof together, and one peer connection of the page SHALL write at most 20 such lines, and at their end
`[contract] dropped more=<n> from=<who>` when there were more.

#### Scenario: Each bad message on a tunnel (AC 2.2)
- **WHEN** broken JSON, an unknown type, a message whose `source` is another proxy, or an event with one wrong field arrives
- **THEN** one line is written, no round trip, state or answer changes, and the next valid message is handled

#### Scenario: Each bad message on a data channel (AC 2.2)
- **WHEN** the same arrive at the page on the media or the control channel
- **THEN** one line is written, no request is settled, no probe is counted on either connection, and the next valid message is handled

#### Scenario: A wrong field in today's form
- **WHEN** a registered proxy sends a `signal` without its `sessionId`, and broken JSON before and after it
- **THEN** the `signal` has the one line of `websocket-messages`, and each broken text a `[contract]` line

#### Scenario: Before the proof
- **WHEN** a `k1-` proxy sends `proxy-state` before its `identity.proof`
- **THEN** it is discarded without a line, whatever its fields hold, and the proof registers the proxy

#### Scenario: Dropped messages before and after the proof
- **WHEN** a `k1-` proxy sends 15 bad messages, its valid proof, 15 more bad messages, and closes
- **THEN** 20 lines and one line with `more=10` are written

#### Scenario: A proxy's id with control characters
- **WHEN** a message is dropped of a proxy whose id holds a line break or U+0085
- **THEN** the page and the server each write one line, with that character as an escape

#### Scenario: A replayed proof
- **WHEN** a proof signed for the nonce of another connection arrives with the `causationid` of this connection's challenge
- **THEN** the connection closes with 1008 and nothing is registered; a proof signed for this connection's nonce registers the proxy
  whatever UUID its `causationid` is

#### Scenario: A frame with a flag other than the last-frame bit
- **WHEN** the page gets a frame with a bit other than 0 and 1, with bit 1 on the media channel, or shorter than its header says
- **THEN** it is dropped with `type=- reason=frame path=-`

#### Scenario: A message without `specversion` on a data channel (AC 4.1)
- **WHEN** `{ "type": "subtitle-cues" }` or any other message of the old form arrives at the page
- **THEN** it is dropped with one line `[contract] dropped`
