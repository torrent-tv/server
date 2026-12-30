# Proxy Selector Component

This component connects the page to a proxy of the pool.

## Responsibilities

- Ask the server which proxy to connect to (`POST /api/proxy-clients/choose`), naming the film and the proxies already tried. The server chooses.
- Connect to that proxy and prove with a ping that the connection carries data.
- Ask for the next one when that fails, except on the viewer's own network, where the error is the cue for the local-network permission.
- Pass over a proxy that is full (`PROXY_FULL`) on every network. When no other is left the viewer reads "Every video source is busy right now. Try again." with Retry.
- Ask for no other proxy when the server itself is full (`SERVER_FULL`): the viewer reads "The server is full, try again." with Retry.
- Ask whether another proxy is better once the film is known, and connect again to the same proxy after a loss.
- Store the diagnostics of a choice in `window.__TORRENT_TV_DEBUG__.proxies`.

## Notes

- Proxies register with the server by their tunnel, not from the browser.
- This helper is consumed by `loading` only; cross-component coordination remains event-driven via `public/shared/events.js`.
