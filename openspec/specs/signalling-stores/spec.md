# signalling-stores Specification

## Purpose

How a page and a proxy make a connection through the stores: the page states its offer, the server gives it to the proxy the page named, and the answer comes back to that page only.

## Requirements

### Requirement: The page states its offer in a store

The page SHALL write the offer of each connection it makes, with its candidates, as the fact `offer` of a store `connecting.sync`, and `{}` when the connection's data channel is open. The offer SHALL have a random id, the proxy's id and the role
`media` or `control`. The `source` SHALL be made for the session and kept over its sockets, and SHALL NOT hold the viewer's id.

#### Scenario: Candidates (AC 5.1)
- **WHEN** a page's offer changes 1 000 times
- **THEN** `offers` of its proxy has one entry for it

#### Scenario: Connected (AC 5.1)
- **WHEN** the data channel opens
- **THEN** the offer leaves `offers`, and the socket stays open

#### Scenario: The offer cannot be written (AC 5.1)
- **WHEN** the store refuses the first offer
- **THEN** the attempt fails at once

### Requirement: An attempt survives its socket

When the page's socket closes before the connection is made, with another code than 1008 and 1013, the page SHALL open another with the same store and the same peer, until the attempt's deadline: at once after 1012, otherwise after `RECONNECT_BACKOFF_MS` (chosen). It SHALL log the close and the return.

#### Scenario: The server is released (AC 5.4)
- **WHEN** the server that holds the socket goes away before the answer, and another serves
- **THEN** the page connects within the same attempt, and the viewer does nothing

#### Scenario: The old server of a release (AC 5.4)
- **WHEN** the socket closes with 1012
- **THEN** another one is opened without a wait

#### Scenario: The deadline (AC 5.4)
- **WHEN** no server accepts the socket within the attempt's deadline
- **THEN** the attempt fails as a connection that timed out

### Requirement: An answer reaches only the page that asked that proxy

The server SHALL write a proxy's answer into the store of a page only when an open socket of that page has an offer with that id made to that proxy.

#### Scenario: Another proxy answers (AC 5.3)
- **WHEN** a proxy writes an answer with the id of an offer that was made to another proxy
- **THEN** no page's store changes

### Requirement: The page takes one answer

The page SHALL set the remote description once and add each candidate of the answer once. An answer with another description for the same offer SHALL end the attempt.

#### Scenario: The same answer from another server (AC 5.4)
- **WHEN** the answer that was applied arrives again with one candidate more
- **THEN** only that candidate is added

#### Scenario: The proxy restarted (AC 5.4)
- **WHEN** an answer with another description arrives
- **THEN** the attempt fails at once

### Requirement: A page that does not take what is sent in time is ended

Before the server sends an event on a page socket it SHALL read the socket's `bufferedAmount`. Above 65 536 bytes (chosen) it SHALL send nothing, end the socket at once, without a close frame, and write one line `[signal] page-<id8>: not reading, queued=<n> limit=65536`. At the bound it SHALL send. The socket's offer SHALL leave as at any close.

#### Scenario: Above the bound (AC 5.1)
- **WHEN** a page socket has 65 537 bytes queued and the server has an event for it
- **THEN** nothing is sent, the socket is terminated, one line is written and its offer leaves `offers`

#### Scenario: A client that stops reading (AC 5.1)
- **WHEN** a page's client reads nothing while its answer changes again and again
- **THEN** the queue never exceeds the bound and one answer, and the socket ends with one line

### Requirement: A page socket's close leaves nothing queued

When the server closes a page socket and bytes are still queued on it (`bufferedAmount` above 0, read before the close), it SHALL terminate it at once, without a close frame and without a further line. With nothing queued it SHALL close with the code and the reason. This holds for every such close of a registered page socket, whatever code another requirement names. The offer SHALL end as after a close.

#### Scenario: A byte is queued (AC 5.1)
- **WHEN** the server closes a page socket that has 1 byte queued
- **THEN** the socket is terminated, no close frame is sent and its offer leaves `offers`

#### Scenario: Nothing is queued (AC 5.1)
- **WHEN** the server closes a page socket that has nothing queued
- **THEN** the page gets the code and the reason

### Requirement: The socket of an ended page that `ws` is closing is terminated

When the server ends a page whose socket is closing and was not closed by the server, it SHALL terminate it at once: the page's place is free then, and `ws` would keep the socket for up to 30 s. A socket that the server closed itself SHALL be left to finish.

#### Scenario: Ended while `ws` closes it (AC 5.1)
- **WHEN** `ws` is closing a page socket and the page's attempt is over, its proxy is full or the server ends all pages
- **THEN** the socket is terminated and the server holds it no longer

### Requirement: An answer comes from a proxy that has a tunnel

The server SHALL give a page an answer only while an open tunnel of the proxy carries the store the answer is in. A page that asks while such a tunnel is open SHALL get it at once.

#### Scenario: The proxy left and another process answers (AC 5.1)
- **WHEN** a proxy answers an offer, the page's socket breaks before it reads the answer, the proxy's last tunnel closes, the page opens another socket with the same offer and a restarted proxy registers and answers
- **THEN** the page gets the answer of the restarted proxy and never the other one

#### Scenario: The same proxy comes back (AC 5.1)
- **WHEN** a proxy answers an offer, the page's socket breaks before it reads the answer, the proxy's last tunnel closes, the page opens another socket with the same offer and the proxy opens a new tunnel whose first `proxy.sync` names the same store
- **THEN** the page gets nothing before that event and the answer from then on, although the proxy does not change it

### Requirement: An offer waits for its proxy

The server SHALL calculate `offers` of a proxy from the open page sockets, also when the proxy registers, and SHALL say in `proxyConnected` whether the proxy has an open tunnel. It SHALL keep no list of who waits.

#### Scenario: The proxy registers later (AC 5.4)
- **WHEN** a page has made an offer to a proxy without a tunnel and the proxy registers
- **THEN** the offer is in its `offers`, and the page writes nothing again

### Requirement: The open offers of a proxy are bounded

`offers` SHALL have at most 32 entries (chosen), each of at most 4 000 bytes of JSON text (chosen). The socket of an offer beyond the number SHALL be closed with 1013 and `proxy full`, one of a larger offer with 1008. At each change of the number of proxies or page
sockets the server SHALL write `[sync] stores proxies=<n> sockets=<n> questions=<n> offers=<n> heap=<bytes>`.

#### Scenario: One offer too many (AC 5.1)
- **WHEN** a proxy has 32 open offers and another page makes one to it
- **THEN** that page's socket is closed with 1013

### Requirement: A page socket has one offer for the time of an attempt

A socket of a page SHALL have one offer: another id or another proxy SHALL close it with 1008. A socket whose offer has not been taken back 30 s (`CONNECT_TIMEOUT_MS`) after it was first written SHALL be closed with 1008 and one line. The changes of one turn
of the event loop SHALL make one write of `offers`.

#### Scenario: Offers with other ids (AC 5.1)
- **WHEN** a page writes 1 000 offers with different ids on one socket
- **THEN** the proxy gets at most the first one, and the socket is closed with 1008

#### Scenario: Idle pages (AC 5.1)
- **WHEN** 32 sockets have an offer to one proxy and do nothing for 30 s
- **THEN** they are closed, and the next page's offer is taken

### Requirement: A full proxy is passed over

When the server closes the socket with 1013 and `proxy full`, the page SHALL name that proxy as tried and ask for another one, also when it is on the viewer's own network, and SHALL ask for no permission because of it. When none is left it SHALL show "Every video source is busy right now. Try again." with Retry.

#### Scenario: A full proxy on the viewer's own network (AC 5.1)
- **WHEN** the chosen proxy is on the viewer's network and is full, and another one is connected
- **THEN** the page connects to the other one, without the question for the local network

#### Scenario: No other proxy (AC 5.1)
- **WHEN** the full proxy is the only one
- **THEN** the viewer sees that text with Retry, and the full proxy was asked once

### Requirement: The span of the offer ends on every path

The function returned by `trace("offer")` SHALL be called exactly once, whether the offer is written, making it throws, or the session is closed meanwhile. `SignallingSession` SHALL have no option `onAnswered`.

#### Scenario: Closed while the offer is made
- **WHEN** the owner closes the session while `createOffer()` is pending
- **THEN** the span's end has been called once when it settles

### Requirement: A page socket has one store for its life

The first `connecting.sync` of a socket SHALL fix its `subject` and its `source`. A later one with another `subject` or another `source` SHALL close the socket with 1008 and `another store`, its offer SHALL leave `offers`, and no line SHALL hold the text of the refused `source`.

#### Scenario: Another event of the same store (AC 5.1)
- **WHEN** the socket sends a further `connecting.sync` with the `subject` and `source` of the first
- **THEN** it is accepted, and the socket stays open

#### Scenario: Another store on the same socket (AC 5.1)
- **WHEN** the socket sends a `connecting.sync` with another `subject` or another `source`
- **THEN** it is closed with 1008 and `another store`, the offer leaves `offers`, and the refused `source` is in no line
