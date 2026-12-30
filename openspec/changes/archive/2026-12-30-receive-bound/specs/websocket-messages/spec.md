## ADDED Requirements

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
