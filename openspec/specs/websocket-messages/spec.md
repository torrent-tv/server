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

### Requirement: A message in very many pieces closes its socket

`ws` keeps each piece of a message it has not read whole, so every WebSocket route of the server SHALL take at most 256 fragments for one message (the largest message, 262,144 bytes, in pieces of 1 KiB) and SHALL let the bytes of a frame wait in at most 512 pieces (the largest message in pieces of 512 bytes, under the 536 bytes that TCP assumes for a segment over IPv4 when the peer names no size, RFC 9293, 3.7.1). A socket over either bound SHALL be closed with 1008. Both bounds are the options `maxFragments` and `maxBufferedChunks` of the WebSocket plugin.

#### Scenario: A message of the largest size (AC 5.7)
- **WHEN** a client sends a message of 262,144 bytes in 256 fragments, or one frame of that size whose bytes arrive in up to 512 pieces
- **THEN** the message is taken

#### Scenario: One fragment too many (AC 5.7)
- **WHEN** a client sends a message in 257 fragments
- **THEN** its socket is closed with 1008

#### Scenario: A frame byte by byte (AC 5.7)
- **WHEN** the bytes of one unfinished frame arrive one at a time
- **THEN** its socket is closed with 1008 before the frame is whole

### Requirement: No message ends another connection

Whatever a proxy or a page sends on its WebSocket, the server SHALL go on serving every other connection. A handler that fails SHALL be logged and the message dropped.

#### Scenario: Other proxies and pages (AC-2.5)
- **GIVEN** a well-behaved proxy and page
- **WHEN** another proxy, or another page, sends broken texts, old messages and events with every wrong type
- **THEN** `/healthz` answers, the page is sent to the well-behaved proxy for the film it holds, and the two exchange an offer and an answer

#### Scenario: A text that is no event (AC 5.5)
- **WHEN** a proxy or a page sends `null`, a number, an array, an object without `specversion`, or a text that is no JSON
- **THEN** it is dropped with one `[contract] dropped` line and the connection stays open
