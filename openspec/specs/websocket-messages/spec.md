# websocket-messages Specification

## Purpose

TBD - created by archiving change proxy-endpoint-check. Update Purpose after archive.

## Requirements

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

### Requirement: No message ends another connection

Whatever a proxy or a page sends on its WebSocket, the server SHALL go on serving every other connection. A handler that fails SHALL be logged and the message dropped.

#### Scenario: Other proxies and pages (AC-2.5)
- **GIVEN** a well-behaved proxy and page
- **WHEN** another proxy, or another page, sends broken texts, old messages and events with every wrong type
- **THEN** `/healthz` answers, the page is sent to the well-behaved proxy for the film it holds, and the two exchange an offer and an answer

#### Scenario: A text that is no event (AC 5.5)
- **WHEN** a proxy or a page sends `null`, a number, an array, an object without `specversion`, or a text that is no JSON
- **THEN** it is dropped with one `[contract] dropped` line and the connection stays open
