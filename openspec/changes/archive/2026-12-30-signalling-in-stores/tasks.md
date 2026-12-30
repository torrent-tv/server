# Tasks: A connection is made through the stores (page and server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `minor`) after `proxy-facts-from-store`; it builds, runs and passes the repository's full command.
This commit can be dropped only newest first: `questions-in-stores`, then `signalling-in-stores`, then `proxy-facts-from-store`, each with its counterpart in the proxy repository; `server-full` goes before `signalling-in-stores`.

## 1. The server

- [x] 1.1 `services/page-stores.js`, tests first; `services/signal-hub.js` goes. AC 5.1, 5.3.
- [x] 1.2 `services/proxy-stores.js`: `offers`, `answers`, the bounds. AC 5.1, 5.3.
- [x] 1.3 `services/proxy-tunnel-server.js`, `routes/ws/browser-signal/get.js`, `server.js:81, 110, 130-133, 220-222`, `services/instance-role.js` (the port `signalHub` is the page stores). AC 5.4.

## 2. The page

- [x] 2.1 `public/domain/transport/signalling-session.js`. AC 5.4.
- [x] 2.2 `public/domain/webrtc-proxy.js:422-430, 510, 565-692, 797, 2068`, `public/domain/transport/control-connection.js:20, 82-99, 111, 153-156`. AC 5.4.
- [x] 2.3 `public/shared/client-logger.js:44-51`, `public/components/loading/loading.js:6142-6185`: comments say the offer's id. `public/index.html:244` already maps the contract.
- [x] 2.4 `public/components/proxy-selector/proxy-selector.js:174-188` and its `README.md`: `PROXY_FULL`. AC 5.1.

## 3. What goes, and the documents

- [x] 3.1 `git grep -nE "proxy-offline|proxy-connected|signal-hub|registerBrowser|forwardToBrowser|whenConnected|sendSignal|connectionId|openingTraceId|onProxyTunnel|onAnswered" -- public services routes server.js README.md docs` finds nothing. AC 5.5.
- [x] 3.2 `README.md`, "WebRTC Signalling Flow" with its diagram and "A proxy without a tunnel" (l.123, 165-170); `docs/layout.md:136`; `docs/actual-action-evidence.md:36`; `AGENTS.md:77` stays.
- [x] 3.3 `openspec/changes/signalling-session-paths` is removed (`design.md`, "Decisions"); `proxy-identity`, `one-way-per-task`, `client-log-collection` and `auto-reconnect` where they name the old messages.
- [x] 3.4 Archive this change in the same commit.

## 4. After the release

- [ ] 4.1 The field check of AC 5.4: `design.md`, "The field check of AC 5.4".

## Tests that change

- Go: `hold-offer-until-proxy-connects`, `signalling-session-hold-offer`, `signalling-session-paths`. Written anew: `webrtc-signalling-handshake`, `opening-relay-observation`. New: `page-stores`, `proxy-full`, `signalling-over-release`, `signalling-session`, and the
  fixtures `attempt-timers`, `connecting-page`, `page-socket`, `signalling-wire`.
- New cases: `proxy-selector`.
- Change their fake signalling or a message of the old form: `contract-served`, `control-end-during-loading`, `log-line-values`, `opening-trace-observation`, `opening-wire-dispatch`, `proxy-tunnel-contract`, `proxy-tunnel-identity`, `proxy-tunnel-replaced`,
  `webrtc-connect-cancellation`, `webrtc-control-connection`, `webrtc-proxy-contract`, `webrtc-proxy-request-demand`, `webrtc-proxy-tunnel-unseen`, `websocket-messages`, and the fixtures `turns`, `viewing-network`, `viewing-page`.

## Acceptance

| AC | Check |
|---|---|
| 5.1, one place | a page that changes its offer 1 000 times: one entry in `offers` |
| 5.1, the bound | the 33rd offer: 1013 `proxy full`, one line; the 32 others stay |
| 5.1, other ids | 1 000 offers with different ids on one socket: at most the first is ever in `offers`, 1008 |
| 5.1, idle pages | 32 sockets with an offer, 30 s on a fake clock: closed with 1008, one line each; the next offer is taken. An offer taken back with `{}` in time: the socket stays |
| 5.1, one turn | the changes of several sockets in one turn: one write of `offers` |
| A full proxy | through `chooseBestProxy` and the loading component, on the viewer's network and on another: the other proxy is asked, no permission; without another one the text with Retry |
| The first offer is refused | the attempt fails at once; a later refused candidate is left out and the offer stands |
| 1012 and 1006 | another socket at once; after 2 000 ms on a fake clock |
| 5.1, the end | no tunnel, no question, no offer: the pair is gone; with an offer it stays |
| 5.3 | proxy B writes an answer with the id of an offer made to A: the page's store does not change |
| 5.4, locally | two instances, a page and a proxy as fakes; the serving one hands over, and in a second case is killed, before the answer: the page connects within its attempt, with one peer |
| 5.4, the proxy without a tunnel | the offer before the registration: the answer comes after it, and the page sent its offer once |
| 5.4, the proxy restarts after its answer | another `sdp` for the same offer: the attempt fails at once |
| A candidate that comes twice | added once |
| Connected | `offer` is `{}`; the socket's close starts nothing |
| 5.4, field | `design.md`, "The field check of AC 5.4" |
