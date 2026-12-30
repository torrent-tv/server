# Proposal: A message in very many pieces cannot take the server's memory (server)

Issue: torrent-tv/meta#574, stage 5. Found by the security review of stage 5; it is on `origin/main` as well.

## Why

`ws` 8.23.4 keeps one buffer for each fragment of a message and for each piece in which the bytes of a frame arrive, by default up to 16,384 and 262,144 of them.

Measured on loopback: an unfinished message of 16,000 fragments of one byte holds about 3.8 MB of heap, about 240 bytes a fragment, and under 100 such sockets end the process at a heap of 348 MB (the reviewer). One unfinished frame sent byte by
byte holds about 210 bytes of heap a piece: 261,876 pieces on one socket held 52 MiB, so 7 sockets pass 348 MB.

What the viewer gets: a client that sends its messages in crumbs cannot end the server that connects them to their proxy.

## What changes

- At most 256 fragments a message and 512 waiting pieces; a socket over either is closed with 1008. The 300 page sockets and 100 tunnels that one process registers then hold at most about 25 MB of fragments or 43 MB of pieces.

## Impact

- `server.js`, the options of the WebSocket plugin. No message changes.
