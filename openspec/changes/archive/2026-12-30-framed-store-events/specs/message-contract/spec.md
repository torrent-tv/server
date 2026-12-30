## MODIFIED Requirements

### Requirement: Each kind has one form

Server and page SHALL send and accept the link, identity and HTTP kinds only as events, and the kinds still in today's
form only in that form. Every text message of a tunnel and of a data channel SHALL go through `read` before any use. A dropped
message SHALL change nothing, close nothing and write a `[contract] dropped type= reason= path= from=` line with
`console.warn`. A message in today's form with a wrong field passes `read`: on a tunnel `websocket-messages` states its check and its
line. `from` SHALL be escaped, so that a line stays one line whatever the proxy's id holds. One tunnel WebSocket, before and after the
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

## ADDED Requirements

### Requirement: The page joins one framed event at a time

The page SHALL join the binary frames with bit 1 on the control channel into one `material.sync` event under their id, and read it with `framed` after the last. It SHALL hold one unfinished event for each channel and at most 4 194 304 bytes of it
(`MAX_FRAMED_EVENT_BYTES`). It SHALL let go of an unfinished event when the channel ends. A frame without bytes that is not the last of its event SHALL be dropped as a bad frame, and its event with it.

#### Scenario: A long store arrives (AC 4.1)
- **WHEN** an event of 531 313 bytes arrives in frames
- **THEN** it is read as if it had come as one message

#### Scenario: A second one begins before the first ended (AC 4.1)
- **WHEN** a frame of another event comes in between
- **THEN** that event is dropped with one line `reason=frame`, and the first is read whole

#### Scenario: A frame without bytes that is not the last (AC 4.1)
- **WHEN** such a frame arrives, first or in the middle of an event, once or many times
- **THEN** one line `reason=frame` is written, the event is not read, and the next one is

#### Scenario: One above the bound (AC 4.1)
- **WHEN** the frames of an event hold 4 194 305 bytes
- **THEN** it is dropped with one line `reason=size`, nothing of it is kept, and the next event is read

#### Scenario: A store of the file that nothing reads yet (AC 4.1)
- **WHEN** a `material.sync` event arrives, joined or in one message
- **THEN** it is not given to the reader of `viewing.sync`, no connection is closed and no line is written
