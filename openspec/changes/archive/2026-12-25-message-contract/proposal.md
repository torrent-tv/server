# Proposal: One contract for messages, checked where they enter (server and page)

Issue: torrent-tv/meta#574, stage 2 "Contract and checks at the entry". The contract itself, its events and the order of release are in
the change `message-contract` of the proxy repository (`openspec/changes/archive/2026-12-24-message-contract/design.md`), which merges first.

## Why

Server and page read each message with `JSON.parse` and look at the fields they need (`services/proxy-tunnel-server.js`,
`public/domain/webrtc-proxy.js`). A wrong field is used, or lost without a line. A tunnel message may have 100 MiB, the default
of `ws`. The proxy speaks the new form from its next release and no longer the old one.

## What changes

1. Server and page use `@torrent-tv/contract` 0.1.0: link, identity and HTTP messages are CloudEvents, checked by `read` before use.
2. The page gets the package and TinyBase from the server as plain modules through an import map; there is no build step.
3. A failed request of the page gets a status instead of a rejection. The unused reader of `response-chunk` goes.
4. A WebSocket message has at most 262 144 bytes.

## Impact

`package.json`, `server.js`, `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`, `public/index.html`,
`public/domain/webrtc-proxy.js`, `public/domain/transport/control-connection.js`, `public/domain/torrent-session.js`, `public/domain/viewer-id.js` (new), `.github/workflows/dependencies.yml`, `README.md`, `docs/layout.md`.
New dependency: `@torrent-tv/contract` 0.1.0 (`UNLICENSED`, ours), which brings `tinybase` 10.1.0 (MIT).
