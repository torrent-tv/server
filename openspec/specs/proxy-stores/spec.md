# proxy-stores Specification

## Purpose

What the server and each connected proxy say to each other in stores: one store of the server and one of the proxy, carried by every tunnel of that proxy, from its first registered tunnel to its last.

## Requirements

### Requirement: The server has one pair of stores for each connected proxy

The server SHALL make one `server.sync` store and one replica of `proxy.sync` for a proxy when its tunnel is registered, and for no other id. Every registered tunnel of the proxy SHALL carry both. The server
SHALL drop them when the proxy has no open tunnel and no offer and no question for it is open, with one line `[sync] store dropped proxy=<id8> bytes=<n>`.

#### Scenario: After the proof (AC 5.3)
- **WHEN** a proxy with a key has sent its proof
- **THEN** the server's store is attached, and the proxy's `state` is on the server
- **AND** before the proof the server sent no event of a store

#### Scenario: Nothing is left (AC 5.1)
- **WHEN** the last tunnel closes with no offer and no question open
- **THEN** the pair is gone and the line is written

### Requirement: A proxy is connected while one of its tunnels is open

A proxy SHALL count as connected while a registered tunnel of it is open. A tunnel that is closing SHALL count as closed; the older of two is closing from the registration of the newer. The close of the older one SHALL change nothing.

#### Scenario: The older of two closes (AC 5.2)
- **WHEN** a proxy has two tunnels and the older one closes
- **THEN** it is connected and `POST /api/proxy-clients/choose` can choose it

### Requirement: A bad store closes the proxy's connections

When a proxy writes a fact that its store may not have, the server SHALL drop the replica and close every connection of that proxy with 1008. What had already been sent SHALL have no effect.

#### Scenario: A flood of foreign facts (AC 5.1)
- **WHEN** a proxy sends 10 000 messages with foreign facts as fast as the socket takes them
- **THEN** the server holds no replica of it, and the socket is closed with 1008

#### Scenario: A large state (AC 5.1)
- **WHEN** a proxy's films were cut to its bound of 65 536 bytes
- **THEN** it is connected and listed

### Requirement: A tunnel that does not take what is sent in time is ended

Before the server sends an event on a registered tunnel it SHALL read the socket's `bufferedAmount`. Above 524 288 bytes (chosen: two messages of the largest size) it SHALL send nothing, end the socket at once, without a close frame, and write one line `[tunnel] Proxy <id>: not reading, queued=<n> limit=524288`. At the bound it SHALL send. The stores of the tunnel SHALL end as at any close.

#### Scenario: A change or a probe above the bound (AC 5.1)
- **WHEN** a tunnel has 524 289 bytes queued and the server has a change of a store or a `link.probe` for it
- **THEN** nothing is sent, the socket is terminated, one line is written and the proxy is not connected

#### Scenario: At the bound (AC 5.1)
- **WHEN** a tunnel has 524 288 bytes queued
- **THEN** the event is sent

#### Scenario: A client that stops reading (AC 5.1)
- **WHEN** a proxy's client reads nothing while its store changes again and again
- **THEN** the queue never exceeds the bound and one message, and the tunnel ends with one line

### Requirement: A close leaves nothing queued

When the server closes a registered tunnel and bytes are still queued on it (`bufferedAmount` above 0, read before the close), it SHALL terminate it at once, without a close frame and without a further line: a close frame waits behind the queue, and the queue would stay until the client answered it or the close timed out. With nothing queued it SHALL close with the code and the reason. This holds for `replaced`, `bad store`, `another store` and the close of all tunnels. The stores SHALL end as after a close.

#### Scenario: A byte is queued (AC 5.1)
- **WHEN** the server closes a tunnel that has 1 byte queued
- **THEN** the socket is terminated and no close frame is sent

#### Scenario: Nothing is queued (AC 5.1)
- **WHEN** the server closes a tunnel that has nothing queued
- **THEN** the client gets the code and the reason

#### Scenario: A replaced tunnel that is not read (AC 5.1)
- **WHEN** a client stops reading, bytes within the bound are queued and another tunnel of the proxy replaces this one
- **THEN** the server holds the socket no longer, well before 30 s

### Requirement: An ended tunnel that `ws` is closing is terminated

When the server ends a tunnel whose socket is closing and was not closed by the server (a close frame of the client, a protocol error, a message over the limit), it SHALL terminate it at once: `ws` keeps such a socket for up to 30 s and no bound counts it. A socket that the server closed itself SHALL be left to finish.

#### Scenario: Replaced, or closed with all the others, while `ws` closes it (AC 5.1)
- **WHEN** `ws` is closing a tunnel and the server replaces it, closes all tunnels or closes it for a bad store
- **THEN** the socket is terminated and the server holds it no longer

#### Scenario: Closed by the server already (AC 5.1)
- **WHEN** the server ends a tunnel it has closed with a code before
- **THEN** the socket is not terminated

### Requirement: A tunnel has one proxy.sync for its life

The first `proxy.sync` of a tunnel SHALL fix its `subject` and its `source`. A later one with another SHALL end the tunnel with 1008 and `another store` before the replica takes it, and no line SHALL hold the sender's text. Two tunnels of one process carry the same store, and a restarted proxy on a new tunnel is accepted.

#### Scenario: Another store on the same tunnel (AC 5.1)
- **WHEN** a tunnel sends a `proxy.sync` with another `subject` than its first one
- **THEN** it is closed with 1008 and `another store`, and no `[sync] replaced` line is written

### Requirement: A server that leaves says so in the store

An instance that hands over SHALL write `leaving` `true` for every proxy, also for one whose tunnel is registered during the hand-over, and SHALL write `false` for every proxy when it serves again.

#### Scenario: A hand-over that fails (AC 5.4)
- **WHEN** the other instance goes away before it serves, and later another hand-over begins
- **THEN** `leaving` is `true`, `false` and `true`

#### Scenario: A tunnel registered during the hand-over (AC 5.4)
- **WHEN** a tunnel opened before the hand-over is proven after it began
- **THEN** its first `server.sync` content has `leaving` `true`, and the hand-over ends when the proxy has arrived at the other instance

### Requirement: A question is an entry that ends

The server SHALL ask a proxy whether it could serve a file by an entry in `questions`, with `width`, `height`, `fps`, `bitrateKbps`, `codec`, `bitDepth`, `sourceKey` and `fileIndex` and nothing else. The entry SHALL leave when its verdict has come, when the proxy's
last tunnel closes, or after 2 000 ms with one line.

#### Scenario: Many questions (AC 5.1)
- **WHEN** 10 000 questions have been answered
- **THEN** the merge content of each of the two stores is at most 1 byte longer than after one

#### Scenario: The tunnel is renewed (AC 5.1)
- **WHEN** the tunnel is replaced while a question is open
- **THEN** the question ends with the verdict that comes over the other tunnel

#### Scenario: The proxy leaves
- **WHEN** its last tunnel closes with a question open
- **THEN** the question ends at once without an answer

### Requirement: The open questions of a proxy are bounded

A proxy SHALL have at most 32 open questions (chosen), each of at most 4 000 bytes. One more SHALL be refused with a line, and that proxy SHALL count as one that did not answer. The route SHALL answer 503 when no proxy was asked and at least one of them was at that bound.

#### Scenario: Every proxy is at its bound (AC 5.1)
- **WHEN** the only proxy has 32 open questions and the page asks
- **THEN** the route answers 503

### Requirement: Nothing of the old form is read on the tunnel

Every message of a tunnel SHALL be an event of the contract. A text without `specversion` SHALL be dropped with one `[contract] dropped` line.

#### Scenario: An old message (AC 5.5)
- **WHEN** a proxy sends `{ "type": "proxy-state" }`
- **THEN** it is dropped with `reason=type`
