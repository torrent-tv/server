# Test plan: a connection is made through the stores (page and server)

Issue torrent-tv/meta#574, stage 5, the second of the five changes. AC numbers are those of the issue.

## Scope and risk

In scope: `services/page-stores.js`, `services/proxy-stores.js`, `services/proxy-tunnel-server.js`, `routes/ws/browser-signal/get.js`, `server.js`; on the page `signalling-session.js`, `webrtc-proxy.js`, `control-connection.js`, `proxy-selector.js`.
Out of scope: how the stores merge (the contract's own tests), what a proxy does with an offer (the proxy repository), questions and the bound of the whole server (later changes).

| Risk | Depth |
|---|---|
| a connection is lost in a release | highest: each way a socket ends, before and after the answer; two real servers |
| a hostile page or proxy: an answer to another's offer, many offers, a large one, one that never ends | highest, through a real server: each bound at the bound and one over |
| two answers or two peers for one attempt | every repeat of an answer, a candidate and a socket |
| the viewer reads the wrong text when a proxy is full | the selector and the whole page, on the viewer's network and on another |

## Types and levels

Runner: `node --test test/<name>.test.js`; each test has a `timeout`.

| Level | Files | AC |
|---|---|---|
| unit, the page's session, connections and selector over a fake peer; the server's end of the socket is the contract's stores (`fixtures/page-socket.js`) | `signalling-session`, `webrtc-signalling-handshake`, `webrtc-connect-cancellation`, `proxy-selector` | 5.1, 5.4 |
| unit, the whole page over fakes of the browser | `proxy-full` | 5.1 |
| unit, the tunnel server over a fake socket | `proxy-tunnel-contract`, `proxy-tunnel-replaced`, `proxy-tunnel-identity`, `websocket-messages`, `log-line-values` | 5.3 |
| integration, `server.js` as a child process, `ws` clients on 127.0.0.1 with the contract's stores (`fixtures/signalling-wire.js`) | `page-stores`, `opening-relay-observation`, `contract-served`, `websocket-messages`, `proxy-tunnel-replaced` | 5.1, 5.3, 5.4 |
| integration, two servers behind one port, one of which hands over or is killed, and the page's own session | `signalling-over-release` | 5.4 |
| search, by the implementer (`tasks.md` 3.1) | none | 5.5 |
| field (`design.md`, "The field check of AC 5.4") | none | 5.4 |

`createPageStores` has no test of its own: each of its duties is seen through `server.js`. The tests of the page enter by the options that `design.md` names. The 30 s of an offer pass at a signal to the child process (`fixtures/attempt-timers.js`), without waiting.

Added after the review of the change:

| Case | File | AC |
|---|---|---|
| a further `connecting.sync` of the same store; then one with another `subject`, another `source`, both | `page-stores` | 5.1 |
| a dropped message of the server is written with `warn`, which is `console.warn` by default | `signalling-session` | 5.5 |

Added after the second review of the change:

| Case | File | AC |
|---|---|---|
| the queue of a page socket at the bound and one byte above it; a real `ws` client that does not read | `page-stores` | 5.1 |
| an answer of a proxy that left, asked for on another socket, and the answer of the restarted proxy, also between its registration and its first words | `page-stores` | 5.1 |
| the same proxy back with the same store: no answer before its first `proxy.sync`, the unchanged answer after it | `page-stores` | 5.1 |
| each close of a page socket a test reaches, with 0 and with 1 byte queued | `page-stores` | 5.1 |
| a page that `ws` is closing, ended in three ways, over a fake socket; a real one for each of the three causes | `library-closing-pages` | 5.1 |

## Case coverage

- Positive: an offer before and after the proxy's registration, candidates of both sides, an answer over each way a socket can be replaced, the end by `{}`.
- Negative: an answer with the id of another proxy's offer, an answer to an offer that is gone, a proxy that began again, an offer the contract refuses in each of its members, the messages of an older page and an older proxy, texts that are no message.
- Boundary: 32 and 33 offers; 32 and 33 pages that wait for a proxy; an offer of 4 000 bytes and one over; 64 candidates; the 30 s of an offer; 2 000 ms between two sockets.
- Sequence: 1 000 changes of an offer; 1 000 ids on one socket; several sockets in one turn; a candidate that comes twice; an answer written during a renewal; a cancellation before the offer, with it and after it.

Deliberate gaps:

- A page does not get 1012 from a hand-over within its attempt, because the old slot waits until its newest socket is 30 s old. So 1012 is tested with the page alone, and the two servers with an answer over the old slot and with a kill.
- The value of `heap=` in the line of the stores is not compared, only that it is a number.
- The order in which a page leaves candidates out is the contract's `fitSignal`; here only what is left and the line.

### Existing tests

| File | What happens |
|---|---|
| `hold-offer-until-proxy-connects`, `signalling-session-hold-offer`, `signalling-session-paths` | removed with their requirements; what stays of them is in `page-stores` and `signalling-session` |
| `webrtc-signalling-handshake`, `opening-relay-observation` | written anew over the stores |
| `signalling-single-source` | unchanged: it passes before and after |
| `webrtc-connect-cancellation` | the fake has a peer, which the page now makes at once |
| `webrtc-control-connection`, `webrtc-proxy-contract`, `webrtc-proxy-tunnel-unseen`, `webrtc-proxy-request-demand`, `control-end-during-loading`, `opening-trace-observation`, `opening-wire-dispatch`, `fixtures/viewing-network.js` | the fake server's end is `fixtures/page-socket.js` |
| `proxy-tunnel-contract`, `proxy-tunnel-replaced`, `proxy-tunnel-identity` | `signal` is one more old form that is dropped; that a message goes to the right tunnel is seen by the events of the stores |
| `websocket-messages` | the rows and the socket of the page are removed: what a page may send is the contract's; the cases of a wrong field use `can-serve-response` |
| `contract-served`, `log-line-values` | the messages of the new form |

`first-advancing-frame-page`, `instance-role`, `server-handover`, `proxy-tunnel-departures` and `fixtures/viewing-proxy.js` need no change: none of them carries a signal.
`fixtures/viewing-network.js` serves some 150 tests of the page that this change does not touch. Until the change is made it understands the old messages too; the patch that removes the `todo` marks removes that part.

## Rules and exit

- Every test with a mark was seen red on the commit before for the missing behaviour: no offer in a store, no line, no close, the old text.
- No test waits a chosen time: messages of fakes arrive in turns of the event loop, timers are fakes, a wait for a process ends with what it waits for, and a limit only turns a hang into a failure.
- Exit: `npm test` passes without a `todo` of this change, and the search of `tasks.md` 3.1 finds nothing.
