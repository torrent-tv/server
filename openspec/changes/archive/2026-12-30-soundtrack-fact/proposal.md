# Proposal: The soundtrack is a fact of the page's store (page)

Issue: torrent-tv/meta#574, stage 3, acceptance criterion 3.6. The proxy is the change of the same name in the proxy repository.

## Why

After a reconnect the page states its soundtrack again by a request, `restateSoundtrack`
(`public/domain/torrent-session.js:135`), and lets the player load only after the answer. The proxy answers when the segment at the named place exists. In the logs of 2026-12-29 the picture had gone past
that place, the segment was never made, the answer never came, and the picture stopped when the buffer ran out.

Every other choice of the viewer is a fact of `viewer.sync`, which the proxy has before it answers the seek the loading waits for. The soundtrack was left out.

## What changes

1. The page writes `soundtrack` into `viewer.sync`: the track the viewer listens to and whether this browser plays it as it is.
2. `restateSoundtrack`, its reading of a 503 the proxy no longer sends, and the place it named go. After a reconnect the loading waits for no segment.
3. After a loss, each wait for the proxy and for the connection to it is written to the log at its start and at its end. The pause between two attempts and the wait for the network
   are none of these.

`/warm` stays for a viewer's change of soundtrack and for a step of quality. That it can no longer wait for a place the viewer has left is the proxy's change.

## Impact

`package.json` and lock (`@torrent-tv/contract`), `public/domain/viewing-store.js`, `public/domain/torrent-session.js`,
`public/components/loading/loading.js`, `docs/layout.md`. Merged after the add-on release with the new proxy: an older proxy refuses the fact and closes the connection.
