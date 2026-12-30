# Test plan: The tunnels in the identity challenge have a bound (server)

Issue torrent-tv/meta#574, AC 5.8.

## Scope and risk

In scope: the sockets of `/ws/proxy-tunnel` between the challenge and their end. Risk: high in both directions, a place that is not given back stops every proxy from registering until the server restarts, and a place given back twice lifts the bound. So each way out of the challenge is followed by "exactly one more".

## Cases

`test/server-limits.test.js`, run with `node --test`: the tunnel route and the tunnel server over fake sockets, sockets of a real `ws` server over bytes of TCP (`fixtures/library-closing.js`), and `server.js` as a child process with `ws` clients on 127.0.0.1.

| Case | AC |
|---|---|
| 100 wait, the next is refused with one line and told to the hand-over | 5.8 |
| a second tunnel of a registered proxy is refused while 100 wait | 5.8 |
| a place is free after a registration, a failed proof, a full server at the proof, 10 s (mocked timers) and a close by the client | 5.8 |
| 100 that come back at once are registered; a proxy without a key is not counted | 5.8 |
| a socket that `ws` itself is closing holds its place until its `close`, for each cause | 5.8 |
| running server: "on a running server 100 proxies that come back at once are asked, the next is closed with 1013, and all 100 are registered" | 5.8 |

## Gaps

The memory is not measured by a test: the bound is one number and its cost per socket is the reviewer's measurement.
