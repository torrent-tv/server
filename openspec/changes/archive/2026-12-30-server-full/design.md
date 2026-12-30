# Design: the limits (page and server)

Lines are those of server `4d77ce02`.

`MAX_TUNNELS = 100` and `MAX_PAGE_SOCKETS = 300` are named constants, both chosen by the design; the line `[sync] stores` of `signalling-in-stores` measures what they cost. There is no limit for one address: accepted there as a risk.

**Proxies.** What is counted is proxies with an open registered tunnel, not sockets, so a second tunnel of a registered proxy is never refused. `routes/ws/proxy-tunnel/get.js` asks `tunnelServer.hasRoom(proxyId)` before the challenge, so that a full server asks for
no proof, again after the proof and before the proxy is stored, because several proofs may be under way, and `registerConnection` asks for a caller that did not. Refused: close 1013 `server full` and `[tunnel] refused: full open=<n> limit=100`. The proxy tries again after 5 s
(`RECONNECT_DELAY_MS`) and logs the code.

**Pages.** `services/page-stores.js` counts the open sockets when one is accepted: close 1013 `server full`, `[signal] refused: full open=<n> limit=300`. The socket of the infra check counts as one.

**The page.** `SignallingSession` fails the attempt with `viewerError("The server is full, try again.", { canRetry: true })` and `code` `SERVER_FULL`. The owners pass it on:

- `webrtc-proxy.js` settles `connect()` with it. A control connection that fails so before the media one is connected ends the attempt with the same error (l.909-960); later it is one failed attempt of the control link, which has its own ladder.
- `proxy-selector.js:180-188`: `chooseBestProxy` throws it at once. It does not name the proxy as tried.
- `loading.js:5996-6006`: beside `NO_PROXY_AVAILABLE`, before the path of the local network, it is thrown on as it is; so no permission is asked for. The same in the second attempt (l.6037-6045).
- The reconnect of a film that plays (l.7182, 7470) keeps its ladder; its next attempt is the retry.

The error screen shows a `viewerError` with Retry as it is (`public/domain/viewer-failure.js`). Retry connects again (`#armRetryOfConnection`).
A server that is full while another proxy is looked for after a refusal (`no-capacity`) is what the viewer reads, not the refusal.

| Situation | What happens |
|---|---|
| A release | each slot counts its own sockets; for the time of the hand-over both together may have more |
| A page's socket closes | its place is free at once |
| 101 proxies | the last one tries every 5 s and gets the first place that is free |

Memory: the design states at most 94 MB of the 348 MiB available for both limits together.
