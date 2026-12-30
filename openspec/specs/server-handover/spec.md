# server-handover Specification

## Purpose

TBD - created by archiving change decide-on-the-matched-route. Update Purpose after archive.

## Requirements

### Requirement: A request is admitted by the route it matches

The server SHALL decide whether this instance takes a request on the route the router matched, never on the text of the request
target, so that every way to write a path the router accepts for a route has the answer of that route:

| route | taken |
|---|---|
| `/health`, `/healthz` | in every state |
| `/internal/hand-over` | only when the instance has a peer (`SERVER_PEER`) and the request holds neither `x-forwarded-for` nor `x-real-ip`; otherwise it is answered 404 |
| `/ws/proxy-tunnel` | while the instance takes tunnels (serving, taking over); otherwise it is answered 503 |
| every other one, and a path no route has | while the instance takes pages (serving, handing over); otherwise it is answered 503 |

The router accepts for a route: its path; the path with any character but `/` percent-encoded, in either case of the hex digits; both
followed by `?` or `#` and any text; each of these after `http://<host>` or `https://<host>` (the absolute form). It does not
accept another case of a letter, a second slash, a slash at the end, `.` and `..` segments, an encoded slash or a path encoded
twice: such a path is not that route and SHALL NOT reach its handler.

#### Scenario: A forwarded request for the handover (AC-2.6)
- **GIVEN** an instance with a peer
- **WHEN** a request for `/internal/hand-over` holds `x-forwarded-for` or `x-real-ip`, its path written in any way the router accepts
- **THEN** it is answered 404 and no message of it reaches the handover

#### Scenario: An instance without a peer (AC-2.6)
- **WHEN** a request for `/internal/hand-over`, written in any way the router accepts, reaches an instance without a peer
- **THEN** it is answered 404

#### Scenario: The peer (AC-2.6)
- **WHEN** the peer connects directly
- **THEN** its `hello` is answered with the state of the instance

#### Scenario: Health of an instance that stands by (AC-2.6)
- **WHEN** `/health` or `/healthz` is requested in any way the router accepts
- **THEN** it is answered 200

#### Scenario: A tunnel during a handover (AC-2.6)
- **WHEN** a proxy opens `/ws/proxy-tunnel`, written in any way the router accepts
- **THEN** the instance taking over accepts it and the instance handing over answers 503

#### Scenario: A path the router does not accept (AC-2.6)
- **WHEN** the path of the handover or of health has another case, a second slash, a slash at the end, an encoded slash or is encoded twice
- **THEN** the handler of the route is not reached

### Requirement: Every message of a handover is checked before its use

Each instance SHALL check a message of its peer before its use, as `websocket-messages` states for the other sockets: a text that
is no JSON object with a text `type`, a type the receiver does not know, and a message with a wrong field SHALL be dropped whole.
The connection SHALL stay open and the handover SHALL go on with the next message. The fields:

| receiver | type | field | accepted |
|---|---|---|---|
| the instance asked | `hello` | none | |
| the instance asked | `take-over` | `slot` | text, or absent |
| the instance asked | `arrived` | `proxyId` | text |
| the instance asked | `serving` | none | |
| the instance asked | `full` | none | |
| the starting instance | `state` | `state` | one of `starting`, `standby`, `taking-over`, `serving`, `handing-over`, `draining` |
| the starting instance | `state` | `slot`, `version` | text |
| the starting instance | `serve` | none | |
| the starting instance | `refused` | `state` | as in `state` |

The first dropped message of a connection SHALL write one line, `[instance <own slot>] peer: message dropped (<reason>)`,
`<reason>` as in `websocket-messages`; later ones SHALL write nothing. A `state` that is dropped is no answer: when the connection
then ends, the starting instance serves, as with a peer that did not answer.

A `slot` or `version` of the peer in a log line SHALL be cut to 64 characters and written through `JSON.stringify`.

#### Scenario: A message that is no object with a text type, or of an unknown type (AC-2.6)
- **WHEN** either instance receives one during a handover
- **THEN** it is dropped with one line, and the handover ends as without it

#### Scenario: A wrong field (AC-2.6)
- **WHEN** a field of the table holds what it does not accept
- **THEN** the message has no effect, the line names the type and the field, and the next valid message is taken

#### Scenario: Several dropped on one connection (AC-2.6)
- **WHEN** two messages of one connection are dropped
- **THEN** one line is written; the first one dropped on another connection writes its own

#### Scenario: The peer goes away after a dropped state (AC-2.6)
- **WHEN** the only `state` of the peer was dropped and the connection closes
- **THEN** the starting instance serves

#### Scenario: What the peer says of itself in the log (AC-2.6)
- **WHEN** the peer's `slot` or `version` holds a line break or is longer than 64 characters
- **THEN** each log line stays one line and holds at most 64 characters of it, escaped

### Requirement: A release ends when the new instance is full

While it takes over, the new instance SHALL send `{ "type": "full" }` to the old one each time it refuses a tunnel because it has no place (`server-limits`). On that message from the instance it hands over to, the old instance SHALL wait for no more proxies, tell the new one to serve and drain as usual. A `full` from another connection, or while the instance does not hand over, SHALL change nothing. An instance that takes over from nobody SHALL send none.

#### Scenario: A proxy takes a place at the new instance first (AC 5.1)
- **GIVEN** 100 proxies that follow moves at the old instance and one more that has connected to the new one
- **WHEN** the new instance refuses the last proxy that moves, before the challenge or after its proof
- **THEN** the new instance serves and the old one stands by

#### Scenario: Places are free, or nothing is refused (AC 5.1)
- **WHEN** a proxy still waits and the new instance has refused no tunnel
- **THEN** no `full` is sent, and the old instance waits

#### Scenario: A `full` that does not count (AC 5.1)
- **WHEN** `full` comes from a connection that is not the one taking over, or while the old instance does not hand over
- **THEN** nothing changes

#### Scenario: A full instance that serves (AC 5.1)
- **WHEN** it refuses a tunnel
- **THEN** it sends no `full`
