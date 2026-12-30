# Proposal: The server asks a proxy in the store (server)

Issue: torrent-tv/meta#574, stage 5, acceptance criteria 5.1 and 5.5. The proxy is the change `questions-in-stores` in the proxy repository.

## Why

`requestCanServe` sends a message and waits for an answer on the same socket (`services/proxy-tunnel-server.js:664-688`); the close of that socket ends the question, also when the proxy has just renewed its tunnel (l.500-505).

What the viewer gets: a proxy that could play the film is not passed over for that.

## What changes

- A question is an entry of `questions`; its answer an entry of the proxy's `verdicts`.
- The last kind of the old form goes, and with it the option `legacy` of `read` and the checks of tunnel messages in `services/websocket-messages.js`.

## Impact

- Code: `services/`, `routes/api/proxy-clients/can-serve/post.js`, `package.json` (contract). The answer of the route does not change.
