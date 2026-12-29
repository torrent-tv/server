# Proposal: The page writes its intents (page)

Issue: torrent-tv/meta#574, stage 3 "The viewer's intents". The facts, their bounds, what the proxy does with them and the order of release are in the change
`viewer-intents` of the proxy repository (`openspec/changes/viewer-intents/design.md`), which is released first.

## Why

The page sends a seek to each session it holds, raises a number of its own with it, and stamps that number on every request, so that the proxy can
tell old from new. A seek made while the connection is down fails, and the page has to restate file, place, soundtrack and subtitle after each
reconnect, in an order of its own. A connection that is silent from its opening is never judged, because the check needs a waiting request.

## What changes

1. The page writes file, seek, pause, picture, subtitle choice and report into one store for each opened file, `viewer.sync`, connected or not. The proxy reads them there.
2. A seek is answered when the proxy's store `viewing.sync` has its id with `adopted: true`. Before that the page sends no media request and no session start,
   whoever started the loading. Every wait ends, with a log line.
3. A connection is judged by its silence from its opening, with nothing waiting too. The control connection is built again beside the media connection until
   it works; while a seek waits, once, and then the reconnects take over. A connection that does not answer the seek within 60 s is given up whole.
4. `generation`, `viewGeneration`, the capture and sample revisions, POST `/seek`, `/net-report`, `sources/viewer`, `/api/subtitles` and the message
   `viewer` go. Link samples are sent once each, as `link.sample`.

## Impact

`package.json` (`@torrent-tv/contract`), `public/domain/viewing-store.js` (new), `seek-position.js`, `torrent-session.js`, `webrtc-hls-loader.js`, `proxy-outcome.js`,
`net-report.js`, `request-demand.js`, `subtitle-start.js`, `readiness-gate.js`, `readiness-observation.js`, `hls-player.js`, `webrtc-proxy.js`, `transport/control-connection.js`, `transport/delivery-deadline.js`,
`public/components/loading/loading.js`, `SubtitlePlayback.js`, `public/components/proxy-selector/proxy-selector.js`, `docs/layout.md`. No new dependency.
