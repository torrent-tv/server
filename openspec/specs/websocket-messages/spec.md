# websocket-messages Specification

## Purpose

TBD - created by archiving change proxy-endpoint-check. Update Purpose after archive.

## Requirements

### Requirement: Every message received on a WebSocket is checked before its use

Whatever message a WebSocket of the server receives (the proxy tunnel and the page's signalling socket), the server SHALL go
on serving every other connection, and no message SHALL act on another connection's state by a wrong type. A text that is no
JSON object with a text `type` SHALL be dropped. On the tunnel `message-contract` states how a text is read, how an event (`link.*`,
`identity.*`) is checked, and the lines about a text that is unreadable, of an unknown type or an event that is not accepted; what
follows about lines holds there only for the kinds without `specversion`. Each field a handler uses SHALL be checked for its type before its use; a message with a wrong one SHALL be dropped whole. If a
handler fails for any other reason, the failure SHALL be logged and the message dropped. The first dropped message of a
connection SHALL write one line, with the id through `JSON.stringify`, the type cut to 64 characters, and without the received
values; later ones SHALL write nothing. The connection SHALL stay open.

The fields, by the type of the message. "Object" is never an array, "number" is a finite one, and a field that may be absent
is accepted absent but not null, unless null is named:

| socket | type | field | accepted |
|---|---|---|---|
| tunnel | `link.ping` | none | `message-contract`, with its own lines and their own count |
| tunnel | `link.echo` | `sentAt` | number, or absent, by `message-contract`, with its own lines and their own count; one in the future or absent is ignored without a line |
| tunnel | `proxy-state` | `metrics` | object |
| tunnel | `proxy-state` | `metrics.cpuLoad`, `metrics.memFree`, `metrics.encodeOccupiedCostSec` | number, or absent |
| tunnel | `proxy-state` | `metrics.encodeSpeedX` | number, null, or absent |
| tunnel | `proxy-state` | `holds` | array of objects |
| tunnel | `proxy-state` | `holds.infoHash`, of each entry | text |
| tunnel | `can-serve-response` | `requestId` | text; one nobody waits for is ignored without a line |
| tunnel | `can-serve-response` | `offer` | object, null, or absent |
| tunnel | `can-serve-response` | `offer.copy`, `offer.transcode` | array of numbers |
| tunnel | `signal` | `sessionId` | text |
| tunnel | `signal` | `signal` | object |
| tunnel | `signal` | `signal.type` | text |
| tunnel | `signal` | `signal.sdp` | text; absent only when `signal.type` is not `answer` |
| tunnel | `signal` | `signal.candidate` | text; absent only when `signal.type` is not `candidate` |
| tunnel | `signal` | `signal.mid`, `signal.connectionId` | text, or absent |
| tunnel | `proxy-endpoint` | `endpoint` | `proxy-reachability`, with its own line and its own count |
| page | `offer`, `candidate` | `proxyId` | text that is not empty |
| page | `offer` | `sdp` | text |
| page | `candidate` | `candidate` | text |
| page | `candidate` | `mid` | text, or absent |
| page | `offer`, `candidate` | `connectionId` | text, or absent |

A message of any other type SHALL be dropped. Of `metrics` only the four fields above and the two of "The largest
torrent a proxy takes is checked and kept" SHALL be kept, and of `offer` only `copy`
and `transcode`, so that nothing else a proxy sends is in an answer to a page.

The line is `[tunnel] <proxy id>: message dropped (<reason>)` or `[signal] session <id8>: message dropped (<reason>)`, `<id8>`
the first 8 characters of the session id. `<reason>` is `no type`, `<type>: unknown type` or `<type>: <field>`, `<type>`
through `JSON.stringify` and `<field>` as the table names it; on the tunnel only the last of the three occurs. A failure of a handler writes
`<the same beginning>: message failed (<type>: <error message>)`, the error message through `JSON.stringify` too, once for each
connection and counted apart from the dropped messages.

Before a proxy with a `k1-` id has proved its key, its messages of the kinds without `specversion` SHALL be discarded unchecked and
without a line; every other text but its proof is dropped as `message-contract` states.

#### Scenario: A text that is no JSON object with a text type (AC-2.5)
- **WHEN** a proxy or a page sends `null`, a number, an array, an object without a `type` or with one that is no text, or a text
  that is no JSON
- **THEN** the message is dropped, the connection stays open and its next valid message is taken

#### Scenario: A field of a wrong type (AC-2.5)
- **WHEN** a message has null, a boolean, a number, an object, an array, a text or nothing in a field that does not accept it
- **THEN** nothing is stored, no other connection receives anything, no waiting question is answered, and the line names the
  type and the field

#### Scenario: A number that is not finite (AC-2.5)
- **WHEN** a number in a tunnel message is too large for a finite one (`1e999`)
- **THEN** the message is dropped as one of a wrong type

#### Scenario: What a proxy says about itself (AC-2.5)
- **WHEN** a proxy sends a valid `proxy-state` with other metrics beside the six, or a valid `can-serve-response` with other
  fields in its `offer`
- **THEN** the six metrics, or `copy` and `transcode`, are kept and the others are not

#### Scenario: A type the socket does not know (AC-2.5)
- **WHEN** a proxy or a page sends a text `type` that is in no row of its socket, `constructor` or a very long one included
- **THEN** the message is dropped and the line holds at most 64 characters of the type, escaped

#### Scenario: Several dropped on one connection (AC-2.5)
- **WHEN** several messages of a page, or several of a proxy in the kinds without `specversion`, are dropped on one connection, a valid
  one between them
- **THEN** only the first writes a line, and the first one of another connection writes its own; the `[contract]` lines of a tunnel are
  counted apart

#### Scenario: A handler that fails (AC-2.5)
- **GIVEN** a handler that throws for a valid message
- **WHEN** a proxy or a page sends that message twice
- **THEN** one line holds the type and the error message, the connection stays open and its next message is taken

#### Scenario: A field nested very deep (AC-2.5)
- **WHEN** a valid message has another field beside the ones above, nested too deep for `JSON.stringify`
- **THEN** the server answers `/healthz`, the proxy list and a proxy choice, and the connection stays open

#### Scenario: Other proxies and pages (AC-2.5)
- **GIVEN** a well-behaved proxy and page
- **WHEN** another proxy, or another page, sends every message with every wrong type
- **THEN** `/healthz` answers, the page is sent to the well-behaved proxy for the film it holds, and the two exchange an offer and
  an answer

### Requirement: A message above 262,144 bytes closes its socket

On every WebSocket route of the server (`/ws/proxy-tunnel`, before the proof of a key too, `/ws/browser-signal` and
`/internal/hand-over`) a message of more than 262,144 bytes SHALL close its socket with the code 1009 and SHALL NOT be parsed.
The limit is the largest message of the proxy's data channel (`MAX_DC_MESSAGE_BYTES`, proxy
`services/transport/webrtc-manager.js`), so that one bound holds for every text message of the product.
The size is that of the whole message in bytes: the sum of its fragments, and after decompression where compression is agreed. The server SHALL go on serving every other connection and SHALL accept a new connection of the same
sender.

#### Scenario: The largest message (AC-2.5)
- **WHEN** a client sends a message of exactly 262,144 bytes, whole or in fragments
- **THEN** the message is taken

#### Scenario: One byte more (AC-2.5)
- **WHEN** a client sends a message of 262,145 bytes
- **THEN** its socket is closed with the code 1009 and the message has no effect; `/healthz` answers, a well-behaved proxy and
  page work, and a new connection of the same client is served

#### Scenario: Fragments (AC-2.5)
- **WHEN** a client sends fragments of 1,024 bytes whose sum is 262,145 bytes, and the last fragment has not come
- **THEN** its socket is closed with the code 1009

#### Scenario: Compression (AC-2.5)
- **WHEN** a client that offers compression sends a message of 262,145 bytes
- **THEN** its socket is closed with the code 1009, whether or not the server agreed to compression

### Requirement: The largest torrent a proxy takes is checked and kept

Beside the metrics of `proxy-state` named in "Every message received on a WebSocket is checked before its use", the server
SHALL keep `metrics.takesBodyBytes` and `metrics.takesValues`, each a number or absent. A message with another type in
one of them SHALL be dropped whole, with the line that requirement states. A metric named in neither requirement SHALL
still not be kept.

#### Scenario: Both numbers, one or none
- **WHEN** a proxy sends a valid `proxy-state` with both numbers, with one of them or with neither
- **THEN** the message is taken, and what was sent of the two is kept beside the other metrics

#### Scenario: A wrong type
- **WHEN** one of the two is null, a text, an array, an object, a boolean or a number that is not finite
- **THEN** nothing of the message is stored, the line names the field, and the connection stays open

### Requirement: Optional opening diagnostics do not change signalling routing

The relay MAY assign an opaque opening nonce on a forwarded offer whose browser sets `openingTrace: true`. The relay SHALL strip malformed or browser-assigned diagnostics and SHALL send the nonce in the answer only after matching the exact browser socket, current tunnel and connection role. The old offer SHALL NOT be queued when a proxy is offline. The diagnostic match SHALL NOT decide whether to route the ordinary offer or answer.

#### Scenario: A browser resends after proxy recovery

- **WHEN** the browser sends a new offer after the existing reconnection notification
- **THEN** the actual forward gets a new nonce and the preceding offline attempt is not a forward

#### Scenario: An answer carries a crossed, stale or already consumed nonce

- **WHEN** the sender does not own that nonce's current browser, tunnel and connection role
- **THEN** the ordinary answer follows the existing route without the nonce or a diagnostic match

#### Scenario: An untraced offer replaces the current traced offer

- **WHEN** the relay accepts a replacement offer for the same browser session and role, even if its target is offline
- **THEN** the old diagnostic association SHALL be retired without changing the ordinary routing, and invalid messages SHALL NOT retire an association.
