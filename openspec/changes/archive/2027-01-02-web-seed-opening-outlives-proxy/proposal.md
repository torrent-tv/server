## Why

In the page fixture for torrent-tv/meta#622, losing a proxy while a web-seed file opened caused a 365 s wait and a connection-lost screen. The web seed made the file available 1 s after the loss. Retry played it without a proxy.

## What Changes

- Continue an attached web-seed opening through proxy loss and connect the proxy in the background.
- Restart an opening before the selected file's web-seed address attaches without waiting for a proxy.
- Use the existing proxy route when the web seed fails during that opening. If the page cannot connect, show the existing no-source text with Retry.

## Impact

Browser opening and transport recovery in `public/components/loading/loading.js`, web-seed selection in `public/domain/torrent-session.js`, and the page fixture in `test/web-seed-outlives-proxy.test.js`.
