# Tasks: The server says when it is full (page and server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `minor`) after `signalling-in-stores`; it builds, runs and passes the repository's full command.

- [x] 1.1 `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`: `MAX_TUNNELS`, `hasRoom`. AC 5.1.
- [x] 1.2 `services/page-stores.js`, `routes/ws/browser-signal/get.js`: `MAX_PAGE_SOCKETS`. AC 5.1.
- [x] 1.3 `signalling-session.js`, `proxy-selector.js`, `loading.js`: `SERVER_FULL`; `webrtc-proxy.js` and `control-connection.js` pass an error of the session on as they are. AC 5.1.
- [x] 1.4 `README.md`: the two limits; `public/components/proxy-selector/README.md`. Archive this change in the same commit.

## Tests that change

- New: `server-limits`, `server-full-page`.
- `proxy-selector`, `registration-moves-on`, `signalling-session`, `webrtc-connect-cancellation`, `webrtc-control-connection`, `webrtc-signalling-handshake`: new cases only; the fixtures `viewing-network` and `viewing-page` can have a full server.

## Acceptance

| AC 5.1 | Check |
|---|---|
| The 101st proxy | 1013, one line, no challenge; the 100 stay |
| A second tunnel of a registered proxy, with 100 registered | registered |
| Two proofs under way for the last place | one is registered, the other closed with 1013 |
| The 301st page socket | 1013, one line; after another one closes the next is taken |
| The page | the text and Retry; no other proxy is asked, no permission is asked for |
