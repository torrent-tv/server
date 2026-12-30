# Test plan: A message in very many pieces cannot take the server's memory (server)

Issue torrent-tv/meta#574, AC 5.7. New tests are marked `todo: "AC 5.7"`.

## Scope and risk

In scope: the options of the WebSocket plugin in `server.js`. Risk: high in both directions, a bound too low closes honest sockets and none lets a client end the process. Each bound is tested on the side that is taken and on the side that is refused.

## Cases

`test/receive-bound.test.js`, `server.js` as a child process and clients on 127.0.0.1, run with `node --test`.

| Case | Client |
|---|---|
| the largest message in 256 fragments is taken; in 257 the socket is closed | `ws` |
| the largest frame in 512 pieces is taken; one whose bytes come one at a time is closed | bytes over TCP (`fixtures/silent-client.js`) |

## Gaps

How many pieces the server reads is the kernel's: it may join writes. So 512 pieces are at most 512, and the refusal is tried with 1,024 writes, twice the bound, each after a pause. The boundary of the pieces is not tested to one; that of the
fragments is, because a fragment is a part of the protocol.
