# Tasks: The page reads the quality advice and the live sessions from the proxy's store (server)

Issue torrent-tv/meta#574, stage 4. One commit (changeset `patch`), the first of the four of one pull request; it builds, runs and passes `bash scripts/check.sh all`. No test starts a torrent. "Design" is `design.md` of this change.

- [x] 1.0 `package.json:27`: the exact published version of `@torrent-tv/contract`; `package-lock.json` by `npm install --package-lock-only --ignore-scripts`. (`dependencies.yml` leaves this package to the task.) AC 4.1.
- [x] 1.1 `public/domain/viewing-store.js`: `trusted`, `tellFacts`, `onAdvice`, `onSessionsEnded`, `sessionsReleased`, the getter `advice`; `closeFile` empties what is kept. AC 4.1.
- [x] 1.2 `public/domain/torrent-session.js:316-320`: `sessionsReleased`. AC 4.1.
- [x] 1.3 `public/components/loading/loading.js`: as in Design. AC 4.1.
- [x] 1.4 `public/domain/webrtc-proxy.js`: `onViewingAdvice`, `onSessionGone`, their branches in `#dispatchLegacyMessage`; `LEGACY_KINDS` keeps `subtitle-cues` and `chapters-changed`. AC 4.1.
- [x] 1.5 `git grep -nE "viewing-advice\"|session-gone|onViewingAdvice|onSessionGone\b|loggedAdvice" -- public test README.md docs` finds only `#onViewingAdvice` and `#onSessionGone` of `loading.js`. AC 4.1.
- [x] 2.1 `README.md:71`: the two facts in the place of the two messages; `README.md:250-273`: the kinds left in their own form; "The viewer's intents" names the two facts; `docs/layout.md:109-111`; `public/components/loading/README.md:3,23`; `public/shared/events.js:162`; the open change `auto-reconnect/tasks.md:41`. AC 4.1.
- [x] 2.2 This change is archived in the same commit.

## Tests that change

`proxy-viewing-advice.test.js`, `session-id-log-line.test.js`, `webrtc-proxy-contract.test.js` (l.223-405), `webrtc-control-connection.test.js:432`, `progress-no-capacity.test.js` (l.337-408), `fixtures/viewing-proxy.js` and `viewing-network.js` (they write the facts), `viewing-store.test.js`.

## Acceptance

| AC 4.1 | Check |
|---|---|
| Advice changed while the page is away | `viewing-store.test.js`: the connection closes, the writer sets another advice, a new connection: `onAdvice` once with it |
| A session ended while the page is away | the same with `sessions`: `onSessionsEnded` once; in `proxy-viewing-advice.test.js` `SESSION_EVENTS.GONE` once |
| A restarted proxy whose clock is 10 minutes behind | another writer with `now` 600 000 ms less and `sessions` empty: its advice is told, no session is called ended |
| The page's own release | release, then the same id started anew, then the values without and with it: nothing is called ended |
| A second connection | its facts are told only after `adopted` |
| Another session's advice | ignored |
| An id with a line break | one line |
| All facts of the new contract | `viewing-store.test.js`: the writer sets `advice`, `sessions`, `material` and `seekAnswer`: the wait for the answer ends `adopted` and no connection is lost |
| The proxy 2.114.0 | `viewing-store.test.js`: a writer with `viewing` and `seekAnswer` alone: `adopted`, nothing is told, no connection is lost; `webrtc-proxy-contract.test.js`: `viewing-advice` and `session-gone` are dropped with a line and the channel stays open |

Field check AC 4.2: in `cues-from-stores`.
