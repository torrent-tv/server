# server-limits Specification

## Purpose

How many proxies and pages one server process takes, and what one too many is told.

## Requirements

### Requirement: The server takes a bounded number of proxies and pages

The server SHALL have at most 100 proxies with a registered tunnel and at most 300 page sockets (both chosen). It SHALL close one more with the code 1013 and the reason `server full`, and write `[tunnel] refused: full open=<n> limit=<n>` or
`[signal] refused: full open=<n> limit=<n>`. Another tunnel of a registered proxy SHALL NOT count. A registered tunnel SHALL hold its proxy's place until its `close` event, also while it is closing.

#### Scenario: One proxy too many (AC 5.1)
- **WHEN** 100 proxies are registered and another one connects
- **THEN** it is closed with 1013 before any challenge

#### Scenario: A renewal on a full server (AC 5.1)
- **WHEN** one of the 100 opens its second tunnel
- **THEN** it is registered

#### Scenario: Closing tunnels hold their places (AC 5.1)
- **WHEN** 100 proxies have a tunnel that is closing and another one connects
- **THEN** it is closed with 1013, while a new tunnel of one of the 100 is taken

#### Scenario: One page too many (AC 5.1)
- **WHEN** 300 page sockets are open and another one opens
- **THEN** it is closed with 1013, and the others stay

### Requirement: The closing sockets have a bound

At most `MAX_CLOSING` sockets of one server process, of tunnels and pages together, SHALL wait for their client's close frame. `MAX_CLOSING` is the sum of the two limits, 300 page sockets and 100 tunnels, because a server that hands over closes all of them in one turn, before any client can answer. It is bounded because `ws` keeps such a socket for up to 30 s, and it counts towards no other limit. With fewer waiting, a socket with nothing queued SHALL be closed with its code and reason; with that many, the next SHALL be ended at once, without a close frame. A socket that has closed SHALL free its place. A tunnel or a page refused with 1013 `server full`, and a tunnel refused with 1008 `identity proof failed` because a proved one stands, are counted and bounded in the same way.

#### Scenario: A release tells everyone (AC 5.1)
- **WHEN** a server with 300 page sockets and 100 tunnels closes all of them in one turn
- **THEN** each client gets 1012, and no connection ends without a close frame

#### Scenario: Clients that answer no close frame (AC 5.1)
- **WHEN** `MAX_CLOSING` sockets wait for a close frame and the server closes one more that has nothing queued
- **THEN** that one is ended at once and its client sees 1006

#### Scenario: A place is free again (AC 5.1)
- **WHEN** one of the waiting sockets has closed and the server closes another
- **THEN** its client gets the code and the reason

#### Scenario: Closing sockets of pages and tunnels (AC 5.1)
- **WHEN** page sockets and tunnels that wait for a close frame are `MAX_CLOSING` together and the server closes one more of either
- **THEN** that one is ended at once, without a close frame

#### Scenario: Refused sockets that answer no close frame (AC 5.1)
- **WHEN** `MAX_CLOSING` sockets wait for a close frame and another proxy or page is refused for want of a place
- **THEN** it is ended at once, without a close frame

### Requirement: The tunnels in the identity challenge have a bound

At most 100 tunnel sockets (`MAX_TUNNELS`: after a release all the proxies that the server takes can come back in the same moment, and no more than that) SHALL be in the identity challenge at once. The next one SHALL be closed with 1013 `server full` before any message, with one line `[tunnel] refused: full challenged=<n> limit=100`, and SHALL count as a refusal of a full server. A socket SHALL leave the count, once, when it is registered, refused or closed. A second tunnel of a registered proxy is counted like any other. A proxy without a key has no challenge and SHALL NOT be counted.

#### Scenario: One socket too many (AC 5.8)
- **WHEN** 100 sockets wait for their proof and another one of a proxy with a key connects
- **THEN** it is closed with 1013 `server full` with one line, and the 100 still wait

#### Scenario: A place is free again (AC 5.8)
- **WHEN** one of the 100 is registered, is refused, gives no proof for 10 s or is closed by its client, also when `ws` itself began the close: the place is free at the socket's `close`
- **THEN** one more socket is asked for its proof, and only one

#### Scenario: A renewal (AC 5.8)
- **WHEN** 100 sockets wait and a registered proxy opens its second tunnel
- **THEN** it is closed with 1013, and the first tunnel stays

#### Scenario: All come back at once (AC 5.8)
- **WHEN** 100 proxies connect in the same moment and then prove their keys
- **THEN** all are registered and none is refused

#### Scenario: On a running server (AC 5.8)
- **WHEN** 100 proxies with a key connect to a running server at once, another one connects while they wait, and the 100 then prove their keys
- **THEN** the other one is closed with 1013 `server full` with `[tunnel] refused: full challenged=100 limit=100`, and all 100 are registered

### Requirement: The viewer is told that the server is full

When its socket is closed with 1013 and `server full` before a connection is made, the page SHALL end the attempt at once and show "The server is full, try again." with Retry. It SHALL ask for no other proxy and for no permission.

#### Scenario: Retry (AC 5.1)
- **WHEN** the viewer presses Retry and a place is free
- **THEN** the page connects

### Requirement: A refusal during a release reaches the old instance

A server that refuses a tunnel with `server full` while it takes over SHALL say so to the instance it takes over from (`server-handover`).

#### Scenario: The release goes on (AC 5.1)
- **WHEN** the new instance of a release refuses a proxy that moves
- **THEN** the release ends with the new instance serving
