# Proposal: The server says when it is full (page and server)

Issue: torrent-tv/meta#574, stage 5, acceptance criterion 5.1.

## Why

Nothing limits the sockets. nginx has 1 024 worker connections and the host 1 024 open files (the design, "Limits"), so beyond that every page fails with an error that names nothing.

What the viewer gets: "The server is full, try again" with Retry, instead of an attempt that ends after 30 s without a reason; and the films that play go on.

## What changes

- At most 100 proxies and 300 page sockets (150 pages with two each). One more is closed with 1013.
- The page shows the text and Retry, and asks for no other proxy: they are all behind the same server.

## Impact

- Code: `services/{proxy-tunnel-server,page-stores}.js`, both `/ws` routes, `public/domain/transport/signalling-session.js`, `public/components/{proxy-selector/proxy-selector,loading/loading}.js`.
