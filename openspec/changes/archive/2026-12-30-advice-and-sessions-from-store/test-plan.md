# Test plan: the page reads the quality advice and the live sessions from the proxy's store (AC 4.1)

## Scope and risk

- In scope: `public/domain/viewing-store.js`, `public/domain/torrent-session.js`, `public/domain/webrtc-proxy.js`, `public/components/loading/loading.js`.
- Highest risk: a session that lives taken for ended (the page's own release, a restarted proxy, another file, a second connection), which stops the film; and an end that is not told, which leaves the page with a dead session.
- High risk: advice of another store, of another file or of a connection the page does not play over; advice lost because the page had no session or no connection.
- Out of scope: what the proxy writes and when (its change `advice-and-sessions-facts`), the contract's check of the facts, chapters and cues. The field check is AC 4.2, in `cues-from-stores`.

## Levels and commands

- Unit: `viewing-store`, the store over the contract's own `createWriter` and `createReader`, fake connections and a fake clock; `webrtc-proxy-contract`, the connection over fake channels.
- The whole page over fakes of the browser, the channels, the clock and the proxy (`test/fixtures/viewing-*.js`): `proxy-viewing-advice`, `session-id-log-line`, `viewer-intents-loading`, `viewer-intents-connection`.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`. The tests need a `@torrent-tv/contract` with `advice` and `sessions`; 0.5.0 leaves both out.
- Fixtures: `ViewingProcess.write` writes facts of the proxy as one change. `ProxyProcess` writes the sessions it has at each start, release and end (`tellSessions`; `tellsSessions` false leaves that to the test), and its advice into the store (`asksForHeight`).

## Cases

File names are without `.test.js`. "store:" stands for `viewing-store`, "page:" for `proxy-viewing-advice`.

| Requirement or row of the acceptance | Test |
|---|---|
| Advice changed while the page is away | store: "advice that changed while … was away …" and "advice that has not changed …", the control connection alone and the whole one; page: "advice that changed while the control connection was away …" |
| A session ended while the page is away | store: "the sessions that ended while … was away …"; page: "a session that ended while … was away …"; both ways each |
| A session that ends under the page; `GONE` once | store: "a session that leaves the store …", "a session that takes the place of another one …"; page: "a held session that leaves …", "another session that leaves …" |
| A restarted proxy whose clock is 10 minutes behind | store: "a restarted proxy whose clock …", over both connections: its advice is told though it is the same, no session ends, and one of its own ends later as any other; page: "a restarted proxy whose store has not the held session …" |
| The page's own release | store: "a session the page released and started again …", "a released session is not told as ended when …" (another fact changes, the control connection comes back), "a session released before … was lost …"; page: "a session the page released and started again …" |
| A second connection | store: "the facts of a second connection …", "after the move to a second connection …", "the move to a second connection of the same proxy …", "the present advice is that of the connection in use …" |
| Only a store that names the open file's | store: "advice is told only once the proxy's store names …" |
| Another file | store: "another file ends no session …", "another file is told the advice …" |
| Advice before the page holds its session | page: "advice given before the page has its session …", "advice given while an ended session is started again …"; store: "the present advice can be asked for …" |
| The proxy asks for a lower height, and takes it back | page: the first three tests and "the page takes the proxy's judgement …"; `viewer-intents-loading`, the five tests of a quality |
| Another session's advice | page: "advice for a session the page does not hold …" |
| The log line of the advice | page: "each change of the advice is logged once …" |
| An id with a line break | `session-id-log-line`, the last test |
| All facts of the new contract | store: "a proxy that writes every fact …" |
| The proxy 2.114.0 | store: "a proxy that writes only its answers …"; `webrtc-proxy-contract`, "the old … leaves one line …", both messages on both channels |

## Existing tests

- Removed from `proxy-viewing-advice`, by "The page follows the proxy's advice from its messages" and "The page rebuilds a session the proxy says is gone" (REMOVED): the four tests of a message that reaches a handler and "a repeated session-gone …": a store has no message to repeat. The others of the two messages are now
  tests of the whole page. The one of a handler that throws is in `webrtc-proxy-contract`, over a message that stays.
- Removed from `progress-no-capacity`, by "The second connection's replica is read once the page moves to it" (design): the two tests of a push that reaches the page before the second connection is adopted.
- Changed: `session-id-log-line`, the last test; `webrtc-proxy-contract`, the kinds a proxy still pushes; `viewer-intents-loading`, the quality's rows, and `viewer-intents-connection`, "a seek with the session lost …", whose proxy now writes its facts.
- Fakes only: `first-advancing-frame-page`, `opening-player-failure`, `progress-no-capacity`: their session has the map of held sessions.

## Not covered

- A session that was released and started again under the same id without a value of `sessions` between them, and then ends: the store's next value without the id cannot be told from the late one of the release. The page finds that end by the 404 of its next request.
- Two connections of two proxies between which the page moves forth and back: the page moves only forwards.

## Rules

- Every marked test fails before the change for the reason of its row: the page is told nothing of the facts, or takes the old message.
- The clock and the order of events are the test's own; no port is opened and nothing can reach a torrent.
- The two old kinds are named in parts in `webrtc-proxy-contract`, so that the search of task 1.5 finds none in the tests.
