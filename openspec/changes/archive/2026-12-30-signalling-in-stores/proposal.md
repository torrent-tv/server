# Proposal: A connection is made through the stores (page and server)

Issue: torrent-tv/meta#574, stage 5, acceptance criteria 5.1, 5.3 and 5.4. The proxy is the change `offers-in-stores` in the proxy repository.

## Why

The page sends its offer and its candidates as messages, and the server passes them on when the proxy has a tunnel (`services/signal-hub.js`, `routes/ws/browser-signal/get.js`). When the page's socket closes before the connection is made,
the attempt fails (`public/domain/webrtc-proxy.js:660`, `public/domain/transport/control-connection.js:97`). When the proxy has no tunnel, the server tells the page to send everything again later.
Any proxy can send a `signal` for any session it knows the id of (`services/proxy-tunnel-server.js:443-445`).

What the viewer gets: a page that is connecting while the server is released, or while its proxy restarts, connects by itself. The deadline of an attempt stays as it is.

## What changes

- The page writes its offer into its store `connecting.sync`, and takes it back when it is connected. The server writes the answer and whether the proxy is connected into `signalling.sync`.
- The page opens another socket when its own closes too early, in the same attempt.
- An answer reaches only a page that made that offer to that proxy.
- `session`, `offer`, `answer`, `candidate`, `proxy-offline`, `proxy-connected` and `signal` go, with `services/signal-hub.js`.

## Impact

- Code: `services/`, `routes/ws/browser-signal/get.js`, `server.js`, `public/domain/`, `public/shared/client-logger.js` (comments). Page and server change in one commit: the server serves the page.
- A tab opened before the release cannot connect again until it is loaded again.
- `scripts/verify-site.mjs` of infra only holds the socket open (l.91-110, 208): no change.
