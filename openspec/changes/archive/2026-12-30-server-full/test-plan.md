# Test plan: the server says when it is full (page and server)

Issue torrent-tv/meta#574, stage 5, the fourth of the five changes. The AC is 5.1 of the issue.

## Scope and risk

In scope: `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`, `services/page-stores.js`, `routes/ws/browser-signal/get.js`; on the page `signalling-session.js`, `webrtc-proxy.js`, `control-connection.js`, `proxy-selector.js`, `loading.js`.
Out of scope: the memory that 100 proxies and 300 pages take (the design's measurement), a limit for one address (accepted there as a risk).

| Risk | Depth |
|---|---|
| a proxy that the viewer watches over is refused when it renews its tunnel | highest: a full server and a second tunnel, with a key and without |
| two proofs under way take one place | both orders are one case: the second proof finds no place |
| the page asks another proxy, or asks for a permission, for nothing | every step between the socket and the error screen, on the viewer's network and on another, in the first attempt and in the second |
| a film that plays ends because the server is full | the control connection built again while the server is full |

## Types and levels

Runner: `node --test test/<name>.test.js`; each test has a `timeout`.

| Level | Files | AC |
|---|---|---|
| unit, the tunnel route, the tunnel server and the client store over fake sockets | `server-limits` | 5.1 |
| integration, `server.js` as a child process with 301 `ws` clients on 127.0.0.1 | `server-limits` | 5.1 |
| unit, the page's session, connections and selector over a fake peer | `signalling-session`, `webrtc-signalling-handshake`, `webrtc-control-connection`, `webrtc-connect-cancellation`, `proxy-selector` | 5.1 |
| unit, the page's way from a failed connection to the error | `registration-moves-on` | 5.1 |
| unit, the whole page over fakes of the browser | `server-full-page` | 5.1 |

The proxies' limit is tested without a process, because it is reached there with fake sockets; the pages' limit is seen only where `server.js` has put its parts together.

Added after the review of the change:

| Level | Files | AC |
|---|---|---|
| integration, two `server.js` processes, the old one with 100 `ws` proxies; the last mover refused before the challenge and after its proof | `server-handover-full` | 5.1 |
| unit, the instance role over fake sockets of the peer: a `full` that counts and one that does not | `instance-role` | 5.1 |
| unit, the tunnel route and the page stores over fake sockets: refused sockets take places among the closing ones and are ended at once above the bound | `server-limits` | 5.1 |
| unit, the tunnel route over fake sockets: 100 closing tunnels keep their places, a renewal is taken, a closed one frees its place | `server-limits` | 5.1 |
| unit, the page stores and the tunnel server over fake sockets: the close of all with 300 pages and 100 tunnels gives each 1012 | `server-limits` | 5.1 |
| integration, raw clients that answer nothing on 127.0.0.1: `MAX_CLOSING` waiting, one more, a place that is freed; unit: a tunnel refused for its identity proof | `closing-bound` | 5.1 |
| unit, fake sockets: the waiting sockets of pages and tunnels counted together, in a file of its own because the count is one for the process | `closing-bound-pages` | 5.1 |

## Case coverage

- Positive: the 100th proxy, the 300th page, a second tunnel of each kind of proxy, Retry when there is a place.
- Negative: the 101st proxy with a key and without, the 301st page, a page refused before its offer and after it.
- Boundary: 99, 100 and 101 proxies; 300 and 301 pages; 99 proxies of which each has two tunnels, and five more without a proof.
- Sequence: a place that becomes free; two proofs for one place; the server full in the first attempt, only in the second, and after the connection was made.

Deliberate gaps:

- A film that plays and loses its whole connection while the server is full: the ladder of the reconnect does not change, and its tests are there.
- `log-line-values` has no new case, though `tasks.md` names it: the two new lines hold numbers only. Their text is compared in `server-limits`.

### Existing tests

Only new cases in the files above; no existing test changes. `fixtures/viewing-network.js` and `fixtures/viewing-page.js` can have a server that is full, and `namedAway` of `registration-moves-on` takes the errors of its connections.

## Rules and exit

- Every test with a mark was seen red on the commit before: no close, no line, another text, another proxy asked. Those of `registration-moves-on` that go through a file's name need the question of `questions-in-stores`; they were seen red for their own reason with the old name of that call.
- No test waits a chosen time.
- Exit: `npm test` passes without a `todo` of this change.
