# Design: signalling in the stores (page and server)

Lines are those of server `4d77ce02`. Forms and bounds: the proxy's `offers-in-stores/design.md`, "The facts".

## Who writes and who reads

| Fact | The one writer | Reader |
|---|---|---|
| `offer` in `connecting.sync` | the page: one store for each `SignallingSession` | the server |
| `offers` in `server.sync` | the server, calculated from the open page sockets and kept nowhere else | the proxy |
| `answers` in `proxy.sync` | the proxy | the server |
| `answer`, `proxyConnected` in `signalling.sync` | the server: one store for each page socket | the page |

## The page: `public/domain/transport/signalling-session.js`

The options lose `connectionId`, `createPeer(sessionId)` becomes `createPeer(offerId)`, and `role` (`media` or `control`), `createWriter`, `createReader`, `log`, `now`, `setTimer`, `clearTimer` come in. `now` measures the times in the lines (`performance.now`); the stores are made without it, because their stamps are compared with the wall clock of the server. `sessionId` becomes `offerId`,
a `crypto.randomUUID()` made in the constructor. The page's `source` on this socket is `/viewers/<another random UUID>`, one for each session: the server must not learn the viewer's id.

1. `open()` makes the writer of `connecting.sync`, the first socket and the peer at once: the page waits for no message of the server before its offer.
2. When the local description is set, `offer` is written, without `a=sctp-init` as today (l.207-213). Each local candidate is added to it and the fact is written again, through `fitSignal` of the contract. What is left out is said once, at the end of the
   gathering: `[signal] candidates left out host=<n> other=<n>`. When the writer refuses the first `offer` (`set` returns false, `contract/replica.js:269-272`), the attempt fails at once with `The offer could not be written.`: nothing would ever
   answer it. When it refuses a later one, the candidate just added is taken out again and the offer stands as it was.
3. Each socket that opens is a connection of the writer and of the reader of `signalling.sync`. Reading goes through `read` with the types `connecting.sync` and `signalling.sync` and the sender `/servers/`, with a drop log.
4. A change of `answer` with `offerId` of this session: the first one sets the remote description and then adds its candidates. A later one adds the candidates not added yet, each once. One whose `sdp` differs from the one that was
   applied is of a proxy that began again: the attempt fails at once with `The proxy restarted while connecting.`, because the peer cannot take a second answer. An answer to another offer is ignored.
5. `proxyConnected` is only logged: `[signal] proxy <id8> has no tunnel` when it is false, `[signal] proxy <id8> connected <ms> ms after it had no tunnel` when it becomes true. The page sends nothing again: its offer is in the store.
6. `connected()`, called by the owner when its data channel opens (`webrtc-proxy.js`, the `open` of `proxy`; `control-connection.js:111`), writes `{}`. The socket stays open as long as the peer, as today, and is not opened again after that.
7. A socket that closes before `connected()`:

| How | What the page does |
|---|---|
| code 1013 | the attempt fails; for the reason `proxy full` with `The proxy has no place for another connection.` and `code` `PROXY_FULL`; the reason `server full` is of the change `server-full` |
| code 1008, or a bad fact of the server | the attempt fails |
| code 1012 | another socket at once: the old slot closes with it only after the new one has said `serving` (`instance-role.js:230-241, 344-346`), so the code is the event that a server accepts sockets |
| anything else (1001, 1006, a refused upgrade) | another socket after `RECONNECT_BACKOFF_MS`, 2 000 ms (chosen, `public/domain/transport/delivery-deadline.js:54`; no measurement stands behind it), again and again until the owner ends the attempt |

   A timer in the last row, because the server is gone without a word: the page has no connection on which one could tell it that a server accepts sockets again. A socket opened after a 1012 that is refused goes on by the last row.
8. `close()` ends reader, writer, timer and socket.

`webrtc-proxy.js`: `#createSignalling` (l.565-673) without `onSocketClosed`, `onSocketError` and `onProxyTunnel`; `#logProxyTunnel` goes; `signalSessionId` is the offer's id, given to the log forwarder as today (l.586-596).
`control-connection.js`: `current.id` goes, `signalSessionId` is the offer's id; the two socket hooks (l.97-98) and the rejection of a candidate on a closed socket (l.153-156) go. The deadlines are unchanged and end the waits: 30 s (`CONNECT_TIMEOUT_MS`) for the control connection and for an attempt with every address; for the first attempt, by public addresses only, 12 s
(`public/components/loading/loading.js:5981`), and 5 s when page and proxy share an address (`proxy-selector.js:16, 221-224`). A first attempt that ends in a release goes on as today: on the proxy's own network to the
second attempt with a new offer (`proxy-selector.js:180-183`), on another network to the next proxy, and to the error screen when there is none. So a page elsewhere has 12 s to come through a release.

**A proxy that is full.** `webrtc-proxy.js` settles `connect()` with the error, also when it is the control connection that is refused. `chooseBestProxy` (`proxy-selector.js:180-188`) throws an error of a proxy on the viewer's own network as it is, for the
permission of the local network. An error with `PROXY_FULL` is excepted: that proxy is named as tried and another is asked, on every network. When none is left and one of those tried was full, the error with
`NO_PROXY_AVAILABLE` (l.174-176) is `viewerError("Every video source is busy right now. Try again.", { canRetry: true })`. `loading.js:6004-6006` takes `NO_PROXY_AVAILABLE` before the path of the local network. So `PROXY_FULL` never leaves
`chooseBestProxy`, no permission is asked for because of it, one call asks the full proxy once, and `loading.js` needs no change for that.
Retry on that screen connects again: `loading.js` arms it with the file being opened or, before one is chosen, with the source (`#armRetryOfConnection`). Without that the screen offered a Retry that did nothing.

Whether one was full is read from `tried`: `chooseBestProxy` gives the entry of such a proxy the field `code`, `{ id, error, code: "PROXY_FULL" }` (l.184), and asks `tried.some((one) => one.code === "PROXY_FULL")` when none is chosen; the text of `error` is not
compared. `tried` begins with the entries handed in (l.167), and the entry itself goes to `onUnreachable` (l.185) and through `#connectBeyondName` into the next call (`loading.js:6087-6091`), which copies the list and not the entries. So the field is there in a
later call too. `POST /api/proxy-clients/choose` reads `id` and `error` only and takes the entry as it is (`routes/api/proxy-clients/choose/post.js:67-77`).

## The server

`services/page-stores.js`, new, replaces `services/signal-hub.js`: `createPageStores({ createReader, createWriter, log, now, isConnected, onOffersChanged, onSocketsChanged })`.

- `opened(socket)`: the reader of `connecting.sync`, the writer of `signalling.sync`, its store connection, when it was opened. `closed(socket)`: both stores end with it.
- `offersFor(proxyId)`: the offers with an id in the open sockets, by id; of two sockets with the same id, a page's old and new one, the newer.
- `answered(proxyId, answers)`: writes `answer` on each socket whose offer has that `proxyId` and an id in `answers`. So a proxy's answer to an offer that was made to another proxy goes nowhere.
- `proxyChanged(proxyId)`: writes `proxyConnected` on each socket whose offer names it.
- `offered(proxyId, offerIds)` writes the row of the opening trace, and `full(proxyId, offerId, open)` closes the socket of an offer that has no place, with its line.
- `latestOpenedAt()` and `closeAll(code, reason)` as in the hub, for `services/instance-role.js:233-238`; the port there keeps its name, `signalHub`.

`server.js` gives the page stores to the tunnel server (`setPageStores`), which hands them to the proxy stores as the port `pages`. `services/proxy-stores.js`:

- On a change of a socket's offer, on its close and on a registration, it writes `offers` of that proxy when they differ. For a proxy without a pair nothing is written: its offers are read when it registers. That replaces `whenConnected` and
  `connectWaiters` (`proxy-tunnel-server.js:281, 516-542`).
- A change of `answers` calls `answered`. When an offer comes and its answer is already in the replica, it is given at once.
- An open offer keeps the pair (`dropWhenOver`).

An answer stays in the page's store until the socket closes: at most 4 000 bytes for each socket.

`offers` is one value and is written whole. All changes of one turn of the event loop make one write (`setImmediate`), so the messages that came together cost one. What remains does not matter in ordinary use: an offer or answer with 6 candidates
has about 1 254 bytes (the proxy's `design.md`), so a candidate of a page that connects alone sends that much. At the bound it is 32 times 4 000 bytes, 128 000, for each turn in which an offer changes.

One socket has one offer. Its first `offer` fixes `id` and `proxyId`; another id or another proxy closes the socket with 1008 `another offer`, because a `SignallingSession` has one for its life. So a page cannot make a peer connection for each message it sends.

An offer ends with its attempt. `CONNECT_TIMEOUT_MS`, 30 s (`public/domain/connect-deadline.js`), after the first `offer` of a socket that has not been taken back with `{}`, the socket is closed with 1008 `attempt over`, with the line
`[signal] attempt over proxy=<id8>`. The page's own deadline began before it wrote the offer, so no attempt that can still succeed is cut. A timer, because a page that does nothing sends no event. An offer again on a new socket of
the same attempt has its own 30 s.

The bounds, checked before an offer is taken: more than `MAX_SIGNAL_BYTES` of JSON text closes the socket with 1008 `offer too large`; an offer that would be the 33rd of its proxy (`MAX_OPEN`), or that the writer refuses for the size of the
store, closes it with 1013 `proxy full`, with the line `[signal] refused: proxy full proxy=<id8> open=<n> limit=32`. When a proxy registers and more than 32 pages wait for it, the 32 oldest sockets stay and the others are closed so.
The number and the size of the store are one check, made when `offers` is written: the offers that stand in the store unchanged come first, then the changed ones, then the new ones, the oldest first, and those at the end that have no place are refused. So an
offer that is made or grows never costs another page its place, and the refused one is never in the proxy's store.

`proxy-tunnel-server.js` loses `signal` of `TUNNEL_MESSAGES`, `setSignalHandler`, `sendSignal`, `whenConnected`, the opening signals (l.206-248, 701-748). `departures` stays: `GET /api/proxy-clients/health` reads it.

The opening trace: an offer with `openingTrace: true` makes the relay write `signal-forward` when it first puts the offer into `offers` and `signal-answer` when it first gives the answer, with the offer's id as the `link` and a random id of the socket as the
`resource`. The page takes its own offer's id as the link of `signal-accept`. The span `A2.2.websocket-session` of the wait trace goes: it measured the wait for the message `session`.

## Lines

`[signal] socket closed code=<n>; another in <0 or 2000> ms`, `[signal] socket open again <ms> ms after it closed` (page, `console.debug`). On the server, at each change of the number of proxies or page sockets:
`[sync] stores proxies=<n> sockets=<n> questions=<n> offers=<n> heap=<bytes>`; it is the measurement of the chosen bounds. A page's log batches carry `sig=<offer id>` as today.

## Situations

| Situation | What happens |
|---|---|
| A release while the page connects | the old slot keeps the page's socket until its newest one is 30 s old (`instance-role.js:230-242`), and the proxy keeps its tunnel to it, so the answer comes over the old slot. So within an attempt a page does not get the 1012 of a hand-over: it comes when the newest socket is as old as the deadline of an attempt. A page that gets 1012 on another way opens a socket at once. When the socket ends first, the page opens another; the new slot has the proxy's pair, gets the offer, and the proxy gives the answer it has |
| The server crashes | the same, with a new pair for the proxy as soon as it is connected |
| The proxy has no tunnel | the offer waits in the page's store. The registration puts it into `offers`, when that is within the attempt's deadline |
| The proxy restarts after its answer | point 4: the attempt ends at once instead of after 30 s, and the page's present ladder goes on |
| A second tunnel | nothing changes for the page |
| The page leaves | its socket closes and its offer leaves `offers` |
| The page keeps the socket and does nothing | after 30 s the server closes it, and the place at the proxy is free |
| The page is connected and its socket closes | nothing; the data channels carry the film |
| A page of an older contract | the server refuses its messages one by one with `[contract] dropped`; it ends by its deadline |

## The field check of AC 5.4

Needs: the proxy, the add-on and this server released and installed; one further release of the server (any merged change; its hand-over is what is checked); Chrome Canary through CDP, muted; the logs of both slots, of the proxy and of the page; `GET
/api/proxy-clients/health`. No film has to play: the page connects to a proxy when it opens.

1. Before the release is served, note the proxies in `health`.
2. From the start of the job `install` until the old slot writes `standing by`, load the page anew each time it has connected, one tab at a time. A connection takes a few seconds, so several fall into the hand-over.
3. Take each load whose offer is between `[instance <slot>] handing over` and `standing by`, by the times of the server's and the page's logs. At least one is needed; when there is none, the next release is used, or the slot that stands by is restarted, which
   takes over by the same code (`decideOnPeer`, l.110-131).

Met when each such load has its data channel open without a touch, no error screen, and `health` lists every proxy of step 1 after it. The lines `[sync] first store=`, `[signal] socket closed` and `Tunnel: the server is being replaced` are the evidence.

## Decisions

1. 33 offers close with 1013 and not with "503" of the design: a WebSocket has no such answer. The page names the proxy as tried and asks for another, on every network.
2. The page's attempt survives its socket. Before, only a page whose socket survived was helped.
3. The open change `signalling-session-paths` ends here. Its S1 and S2 are about the message `session` and an unsent offer, which are gone; S3 (the span `offer` ends on every path) and S4 (no `onAnswered`) are kept as requirements here.

## Where the design is wrong or silent

1. "The server answers the page 503": decision 1.
2. It does not say what a page does with a second answer of a proxy that restarted: point 4.
3. It does not say that a page opens its socket again within an attempt; without that AC 5.4 holds only while the old slot lives.
