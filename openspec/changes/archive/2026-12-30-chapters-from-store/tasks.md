# Tasks: The page reads a file's chapters from the proxy's store (server)

Issue torrent-tv/meta#574, stage 4. One commit (changeset `patch`), after `framed-store-events`; it builds, runs and passes `bash scripts/check.sh all`. No test starts a torrent. "Design" is `design.md` of this change.

- [x] 1.1 `public/domain/material-replicas.js`. AC 4.1.
- [x] 1.2 `public/domain/viewing-store.js`: the calls of Design's table; `createMaterialReplicas` is handed in by `loading.js:735` like `createReader`. AC 4.1.
- [x] 1.3 `chapter-navigation.js`, `chapters.js`, `chapter-timeline.js`, `loading.js`. AC 4.1.
- [x] 1.4 `public/domain/chapter-metadata.js` and `test/chapter-metadata.test.js` removed; `webrtc-proxy.js`: `onChaptersChanged`, `chapters-changed`. AC 4.1.
- [x] 1.5 `git grep -nE "chapter-metadata|ChapterMetadata|chapters-changed|onChaptersChanged|/chapters\?" -- public test README.md docs` finds nothing. AC 4.1.
- [x] 2.1 `README.md:250-273` and "The viewer's intents" (the stores of a file); `docs/layout.md:19,157`; `public/components/loading/README.md`. AC 4.1.
- [x] 2.2 This change is archived in the same commit.

## Tests that change

`chapter-navigation.test.js` (l.222 and every `titles`), `player-reset.test.js`, `readiness-gate.test.js:167`, `readiness-observation-gates.test.js`, `webrtc-proxy-contract.test.js`, `fixtures/viewing-proxy.js` (writes `material` and its stores), `viewing-store.test.js`. New: `material-replicas.test.js`.

## Acceptance

| AC 4.1 | Check |
|---|---|
| A chapter changed while the page is away | `material-replicas.test.js`: the connection ends, the writer changes a title and adds one, a new connection: the snapshot has both; no request was made |
| A restarted proxy whose clock is 10 minutes behind | a second writer with `now` 600 000 ms less: the old chapters are shown while its `state` is `pending`, then only its own |
| Old names, `{ tracks: {} }`, new names | `material-replicas.test.js`: the chapters and the lines shown are the same after the second value; after the third the chapters change when the new `state` is `available`; the old reader is then closed |
| The new store is `error`, then `available` | the old chapters until `available`; with none shown before, `error` is shown |
| The shown store is `pending` or `error`, the new one `pending` or `error` | the new one is shown once it is synchronized |
| Another file | the first file's chapters are gone at `closeFile`; a late event of their store changes nothing |
| A refused chapters store | the panel says that chapters are not available; the connection stays open and the next seek is answered |
| A second connection | one replica; the timeline is not drawn anew when the page moves |
| No `generation` | `git grep -niE "generation|waitEpoch|seekEpoch|captureRevision|linkSampleRevision" -- server.js public` finds, comments apart, only lines of the opening trace (torrent-tv/meta#597): `loading.js:2921,7016`, `actual-action-trace.js`, `proxy-transport.js` |
