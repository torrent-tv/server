# Proposal: The tunnels in the identity challenge have a bound (server)

Issue: torrent-tv/meta#574, stage 5. Found by the security review of stage 5.

## Why

A tunnel socket that waits for its proof counts towards no limit for up to 10 s. Measured on loopback by the reviewer: one costs 70 to 170 KB with unfinished messages, and fewer than 6,000 of them ended the process, at a heap of 348 MB, in 1.1 s.

What the viewer gets: sockets that never prove a key cannot end the server that connects them to their proxy.

## What changes

- At most 100 sockets are in the challenge at once; the next one is closed with 1013 `server full`. A proxy tries again after 5 s, as for any full server.

## Impact

- `services/proxy-tunnel-server.js` (the count and the refusal) and `routes/ws/proxy-tunnel/get.js` (when a socket enters and leaves it). No message changes.
