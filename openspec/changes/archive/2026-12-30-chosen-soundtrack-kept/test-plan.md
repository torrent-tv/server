# Test plan: the chosen soundtrack is kept among several of one language (AC 3.7)

## Scope and risk

- In scope: `#applyRememberedAudioTrack` in `public/components/loading/loading.js`.
- Risk: a session opened again plays another soundtrack than the chosen one; a remembered choice is no longer looked up in the next episode.

## Level and command

- The whole page over fakes of the browser, the channels and the proxy (`test/fixtures/viewing-*.js`).
- One file: `timeout 60 node --test test/soundtrack-fact.test.js`. Exit of the change: `bash scripts/check.sh all`. No port is opened and nothing can reach a torrent.

## Cases

| Requirement or row of the acceptance | Test |
|---|---|
| AC 3.7: of two soundtracks of one language the chosen one is kept, and the choice is looked up in the next episode | `soundtrack-fact`, "of two soundtracks of one language the chosen one stays in a session opened again, and the next episode looks the choice up" |
