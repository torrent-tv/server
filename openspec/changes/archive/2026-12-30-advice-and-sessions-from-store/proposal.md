# Proposal: The page reads the quality advice and the live sessions from the proxy's store (server)

Issue: torrent-tv/meta#574, stage 4, AC 4.1 and 4.2. The proxy is its change `advice-and-sessions-facts`.

## Why

The page got the advice and the end of a session as messages, once, on the channel that was open. What was sent while it had none is lost.

What the viewer gets: after a short loss of the control connection the picture goes to the quality the proxy last asked for, and a session that ended meanwhile is rebuilt at once.

## What changes

1. `viewing-store.js` hands on `advice` and the sessions that have ended, from the replica of the connection in use.
2. `loading.js` acts on them as it did on the messages.
3. The handlers `onViewingAdvice` and `onSessionGone` of `webrtc-proxy.js` go.
4. `package.json` and `package-lock.json` pin the published contract with the facts of the proxy changes `advice-and-sessions-facts`, `framed-store-events`, `chapters-store` and `cues-stores`. A page refuses a store with a fact its contract does not have
   (`replica.js`, `refusedChange`, reason `foreign`).

## Impact

`package.json`, `package-lock.json`, `public/domain/{viewing-store,webrtc-proxy,torrent-session}.js`, `public/components/loading/loading.js`, `README.md`, `docs/layout.md`, `public/components/loading/README.md`. No new dependency, request or timer. It is one pull request with `framed-store-events`, `chapters-from-store` and `cues-from-stores`, merged after the add-on's release with the new
proxy and within a day of it, before the host's supervisor installs that add-on (design, "Order of releases").
