## REMOVED Requirements

### Requirement: Every message received on a WebSocket is checked before its use

**Reason**: Every message of a tunnel and of a page's socket is an event of the contract, checked by `read` and by the stores. `/internal/hand-over` states its own checks (`server-handover`).
**Migration**: The lines `[tunnel] <id>: message dropped` and `[signal] session <id8>: message dropped` are now `[contract] dropped` and `[sync] refused`.

## ADDED Requirements

### Requirement: No message ends another connection

Whatever a proxy or a page sends on its WebSocket, the server SHALL go on serving every other connection. A handler that fails SHALL be logged and the message dropped.

#### Scenario: Other proxies and pages (AC-2.5)
- **GIVEN** a well-behaved proxy and page
- **WHEN** another proxy, or another page, sends broken texts, old messages and events with every wrong type
- **THEN** `/healthz` answers, the page is sent to the well-behaved proxy for the film it holds, and the two exchange an offer and an answer

#### Scenario: A text that is no event (AC 5.5)
- **WHEN** a proxy or a page sends `null`, a number, an array, an object without `specversion`, or a text that is no JSON
- **THEN** it is dropped with one `[contract] dropped` line and the connection stays open
