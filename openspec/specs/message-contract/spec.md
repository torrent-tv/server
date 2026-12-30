# message-contract Specification

## Purpose

What the server and the page send and accept. Types, data and reasons: the proxy's `openspec/specs/message-contract`.

## Requirements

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

### Requirement: A page is one sender

Every event of one page load SHALL have the same `source`, `/viewers/<id>`, where `<id>` is the viewer's id that the page also
gives in its requests. That `source` names the viewer to the proxy; the page SHALL send no message `viewer`.

#### Scenario: A reconnect
- **WHEN** the page makes a second `WebRtcProxy`, to the same proxy or another
- **THEN** the events of both, on media and control channels, have the same `source`, and its id is `TorrentSession.consumerId`

### Requirement: A probe counts once for each connection

The page SHALL take the `seq` of a `link.probe` only from an accepted event, for its report and for the silence watch of the
control connection.

#### Scenario: A probe of the control channel
- **WHEN** a valid `link.probe` arrives on `proxy-control`
- **THEN** the next `link.report` names its `seq`, and the control connection's watch has it as its newest probe

### Requirement: A request's end reaches its caller

A request of the page SHALL be one `http.request` followed by its body frames on the same channel, and SHALL end by the last
frame of its answer, by `http.cancel` of the proxy, by the caller's abort, or with its connection.

#### Scenario: A refusal of the proxy
- **WHEN** the proxy answers with status 400 and a problem body
- **THEN** `fetch` resolves with `ok` false, `status` 400 and that body

#### Scenario: An answer that breaks off
- **WHEN** an `http.cancel` with `reason` `"boom"` arrives after the status and some frames
- **THEN** `fetch` rejects with the message `boom`, and later frames of the request are ignored

#### Scenario: A message of a request that names a ping
- **WHEN** an `http.response`, an `http.cancel` or a frame carries the id of a waiting `link.ping`
- **THEN** it is ignored without a line, and the `link.echo` still ends the ping

#### Scenario: A long body on the control channel
- **WHEN** a body of more than one frame waits for the control channel's buffer
- **THEN** it goes on once the buffer has fallen to the low-water mark of the media channel

#### Scenario: A small body
- **WHEN** a POST with a body of 10 bytes is sent
- **THEN** one `http.request` with `bodyBytes` 10 and one last frame go out on the control channel, with no wait between them

#### Scenario: The caller aborts
- **WHEN** the caller aborts while the body is being sent
- **THEN** one `http.cancel` with the request's id goes out, no further frame, and `fetch` rejects with `AbortError`

### Requirement: A WebSocket message is bounded

The server SHALL accept at most 262 144 bytes in one WebSocket message on every route.

#### Scenario: One byte too many
- **WHEN** a message of 262 145 bytes arrives
- **THEN** the connection closes with 1009, and one of 262 144 bytes is read

### Requirement: The page loads the contract as plain modules

The server SHALL serve the contract at `/vendor/contract/` and TinyBase at `/vendor/tinybase/`, and `index.html` SHALL map the
package names to them before its first module script.

#### Scenario: Every mapped module is served
- **WHEN** each address of the import map is requested, with `envelope.js`, `validators.js` and `replica.js` for the contract
- **THEN** each is answered 200 with a JavaScript content type, and every import inside them resolves through the map or beside the file

### Requirement: The page knows every fact its proxy writes

The pinned contract SHALL have every fact that a proxy in use writes: a server with the contract of a new fact SHALL be served before a proxy that writes it is installed. A fact the proxy does not write SHALL cost only what it says: no connection is closed for its absence.

#### Scenario: A proxy with the new facts (AC 4.1)
- **WHEN** the proxy writes `advice`, `sessions` and `material` beside `seekAnswer`
- **THEN** the seek is answered, and no connection is closed for them

#### Scenario: A proxy without them (AC 4.1)
- **WHEN** the proxy writes `viewing` and `seekAnswer` alone and sends `viewing-advice` and `session-gone` as messages
- **THEN** the seek is answered, each message is dropped with a log line, and no connection is closed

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
