# Tasks: register-source-per-connection (torrent-tv/meta#247, server)

Branch `fix/ttv-247-register-source-per-connection`, worktree `server-ttv-247-src`, from `origin/main` 4759d10. No proxy change:
its 404 for an unknown key is correct, the proxy owns that fact.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-8 | One source registration per connection; a new connection after a swap registers again, also when the old connection's request finished late; `clear()` resets. | unit, `test/source-registration-contract.test.js`; `npm test` in server |
| AC-9 | With fakes for a proxy that forgets its registrations, the rebuild sends `POST /api/sources` before the plan request and gets no 404, for a loss while a file opens, both reconnect branches during playback, and the manual Retry. | page level, `test/source-registration-rebuild.test.js`; `npm test` in server |
| AC-10 | Home Assistant, after the server release: AC-6 rerun, and the proxy log shows `POST /api/sources` after `Tunnel connected` and no 404 on the plan or stats requests. | field run of 10 minutes (issue body) |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-8 and AC-9 cases marked `todo`, each
       shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `connection` getter in `public/domain/proxy-transport.js`; per-connection
       registrations in `public/domain/torrent-session.js`; check `#activeSourceKey` and the stats poll in
       `public/components/loading/loading.js` against reuse across connections; one atomic commit with the applied unmark
       patch, this change archived (`openspec archive register-source-per-connection`) and its changeset (`fix`).
3. [x] Mutation pass of the new and changed tests by a fresh test writer, after the implementer's commit.
4. [ ] Reviewer: one reviewer, every lens.
5. [ ] Coordinator: merge by rebase; the release App publishes; infra installs the release; AC-10 on the host.

## Test plan

Written by the test writer from the issue and the planner's plan comment (issue comment 7971638750) only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `public/domain/proxy-transport.js` (`connection` getter) and `public/domain/torrent-session.js` (`registerSourceOnProxy`,
     `clear`, the registration log line): `test/source-registration-contract.test.js` (AC-8), over the production
     `ProxyTransport` and `TorrentSession` with fake connections.
   - `public/components/loading/loading.js` (no flow change; the ladder `#onTransportLost`, `#autoReconnect`,
     `#resumePlayback` and `#onRetryPlayback` must end in a registration on the new connection):
     `test/source-registration-rebuild.test.js` (AC-9), the production methods cut out of the page, over the production
     `TorrentSession` and `ProxyTransport`.
2. Files out of scope: `public/domain/webrtc-proxy.js` (raises the loss and owns the real connection: the real swap and a real
   restarted proxy are AC-10 on the host); `#switchToVideoFile` itself (a faked edge in `test/source-registration-rebuild.test.js`,
   as in `test/loading-transport-lost-resume.test.js`: it asks the session for the registration and the plan, in that order, and
   ends with the file active; the page's own flow is far larger than this change); `#startTorrentStatsPoll` and
   `#activeSourceKey` (the page's flow gets the key from `registerSourceOnProxy` at each start, which AC-9 exercises through the
   session; a stats poll that outlives a connection is not run here); the proxy (unchanged).
3. Depth per risk area. The reconnect ladder and the connection swap: high, every case of part 3. The waiting model, HLS
   delivery, disk and retention, release scripts, the state machine: not touched. Torrent startup: not touched; no test starts
   a torrent, a browser or a connection (fakes at every boundary). Checked statically: the new page-level file imports only
   `node:` modules and `public/domain/` modules (`playback-tasks.js`, `proxy-transport.js`, `readiness-gate.js`,
   `seek-position.js`, `subtitle-start.js`, `torrent-session.js`) that open no network connection of their own; the fake
   connections answer from memory.

### 2. Types and levels

1. Unit, AC-8: `node --test test/source-registration-contract.test.js`. The production `TorrentSession` and `ProxyTransport`
   (`fromWebRtc`, `replaceWebRtcProxy`, the constructor for HTTP) over fake connections that record their `POST /api/sources`.
   The real `ProxyTransport` is used, not a fake with a `connection` field, so the test names no property of it but the getter
   the issue specifies.
2. Integration, AC-9: `node --test test/source-registration-rebuild.test.js`. The production `#onTransportLost`,
   `#autoReconnect`, `#resumePlayback`, `#onRetryPlayback`, `#waitForPrebuffer` and `#runPlaybackTask` (with the helpers they
   call) run together over the production session and transport and a fake proxy process: its registry is a `Set` in memory,
   it answers 404 `Source key was not found.` to a plan request for a key not in it, and every connection to it records its
   requests. Fakes: the proxy process and its connections, the pool (which process the next connection reaches), the clock,
   the video element, the player, the file-switch flow, the connection adoption and the error screen.
3. The real reconnect over a real transport against a really restarted proxy is AC-10 (Home Assistant, after the release).
4. Local pass/fail: the repository's command is `npm test` (`biome lint .` and `node --test`). Locally only the files of this
   change and the test files of the shared files it changes run (owner's rule: no whole-suite run without permission), under
   `timeout 120`:
   ```
   node_modules/.bin/biome lint . && node --test test/source-registration-contract.test.js \
     test/source-registration-rebuild.test.js test/torrent-session-report-seek.test.js \
     test/loading-transport-lost-resume.test.js test/progress-no-capacity.test.js test/proxy-viewing-advice.test.js \
     test/soundtrack-restated.test.js test/transcode-progress-stale-answer.test.js test/playlist-wait-state.test.js \
     test/direct-playback-intent.test.js
   ```
   The list is the new and changed files, plus the files that import `torrent-session.js` (`git grep -l torrent-session -- test/`
   of 2026-12-23) and the resume test of the ladder. CI runs the whole of `npm test`.

### 3. Case coverage

`todo` marks the cases that fail on 4759d10; the unmarked cases pass there and guard what the change must keep.

AC-8, `test/source-registration-contract.test.js` (unit):

| # | case | marker | fails on 4759d10 because |
|---|---|---|---|
| 1 | the source registered twice over one connection of a WebRTC transport: one `POST /api/sources` | none (guard) | |
| 2 | the source registered twice over an HTTP transport: one `POST` (an HTTP transport has no WebRTC connection to key on) | none (guard) | |
| 3 | `transport.connection` is the proxy the transport holds, and the one it was swapped to by `replaceWebRtcProxy` | `todo: AC-8` | the getter does not exist: `undefined` |
| 4 | after `replaceWebRtcProxy(second)` the next registration sends a `POST` over the second connection | `todo: AC-8` | the cache key is the constant base URL: posts `[1, 0]`, expected `[1, 1]` |
| 5 | a new transport over a second connection, with the same base URL, registers again over it (the rebuild after a reselect and after Retry) | `todo: AC-8` | posts `[1, 0]`, expected `[1, 1]` |
| 6 | a `POST` over the first connection still unanswered at the swap and finished after it: the next registration over the second connection still sends its own `POST` | `todo: AC-8` | the late answer is credited to the second connection: `0 !== 1` |
| 7 | `clear({ keepSource: true })` after registrations over two connections: each connection is registered on again | `todo: AC-8` | posts `[1, 1]`, expected `[2, 2]` (the swap's registration was skipped) |
| 8 | each registration logs one line `source <key> registered on connection <signalSessionId>` through the session's `onLog`; the repeated registration logs none | `todo: AC-8` | no such line: `[]` |
| 9 | an older proxy (no `playbackMapVersion`) is not remembered as registered (existing test, `connection` added to its fake transport) | none (existing) | |
| 10 | the session the page builds writes `source <key> registered on connection <id>` to `console.debug` with the `[evt]` prefix (`test/source-registration-page-log.test.js`; the page's session statement and `#logEvt` cut out of `loading.js`) | `todo: AC-8` | the page builds `new TorrentSession(() => undefined)`: no line, `0 !== 1` |
| 11 | a `sourceKey` with a line break and other control characters is written escaped as `\uXXXX`, on one line (same file) | `todo: AC-8` | no line is written: `0 !== 1` |
| 12 | a webseed URL with user, password, path and query reaches `Streaming from webseed` through `onLog`: the line carries `https://host.example` and none of `user`, `secret`, `/path`, `token` | `todo: AC-8` | the line carries the whole URL |

AC-9, `test/source-registration-rebuild.test.js` (page level). Four scenes, each with two tests (all `todo: AC-9`); in each the
first test checks the requests the proxy that was brought up received, the second the end state:

| scene | how the loss runs | the proxy brought up |
|---|---|---|
| a | file 3 opening from 754 s, parked at the pre-buffer wait; the connection is lost; the wait's gate passes | restarted process, empty registry; the opening's rebuild runs (level 2) |
| b | file 2 playing at 321.5 s; the connection is lost | restarted process; the same-proxy attempt connects, finds no transcode session, and rebuilds on the new connection |
| c | the same loss, the same proxy unreachable for both same-proxy attempts | another proxy of the pool, empty registry; the level-2 reselect rebuilds |
| d | the same loss, every attempt fails and the error screen comes up; then the proxy is back and the viewer presses Retry | restarted process; `#onRetryPlayback` rebuilds |

1. Test 1 of each scene: no plan request is answered 404 (`notFound === 0`), a `POST /api/sources` reached the proxy brought
   up, and it came before the `POST /api/playback-plan`. Fails on 4759d10 with `3 !== 0` (a, b: three attempts answered
   404) and `1 !== 0` (c, d).
2. Test 2 of each scene: the last file-switch start carries the file index and the position of the loss (file 3 from 754 s, or
   file 2 from 321.5 s), the file ends active, none is being opened, no playback task failed, and the connection-lost screen was
   not raised. Fails on 4759d10 with `-1 !== 3` (a: the opening never finishes), `1 !== 0` calls of the connection-lost screen
   (b, c) and the failed task's message `Proxy playback plan request failed (404): Source key was not found.` (d: the Retry's
   task); the messages name the number of 404 answers.

Positive cases: AC-8 cases 3 to 8; AC-9 test 1 and 2 of each scene. Negative cases: AC-8 case 6 (a late answer from a
replaced connection), case 1 and 2 (no repeated `POST`), case 9 (a refused registration is not remembered). Boundary values: the
first connection (nothing registered yet), the first registration after `clear()`, a swap back to the first connection (case 7),
an HTTP transport (case 2), a loss in each state the ladder branches on (opening, playing, error screen).

Not covered, with the reason: `#activeSourceKey` and the stats poll across connections (the flow replaces the key at each
start through `registerSourceOnProxy`; AC-10 shows the proxy log with no 404 on stats); a registration in flight at `clear()`
(the issue states no behaviour); a retry on 404 (the issue forbids it, and no test can show an absence of every possible retry
beyond `notFound === 0` and the order of the requests).

### 4. Rules and exit

1. Every `todo` case fails before the code exists, for the reason in part 3:
   `node --test test/source-registration-contract.test.js test/source-registration-rebuild.test.js` on 4759d10 lists the six
   AC-8 cases (round 2 of the review adds cases 10 and 11 of `test/source-registration-page-log.test.js`, run with `node --test test/source-registration-page-log.test.js`) and the eight AC-9 cases under "failing tests" with `# AC-8` and `# AC-9`, and the unmarked cases pass.
2. Fixtures changed by the test commit, because the specification gives a transport a `connection`: the fake transport of
   `test/torrent-session-report-seek.test.js` (it reaches the production `registerSourceOnProxy` through
   `prepareProxyPlaybackPlan`) and of `test/source-registration-contract.test.js` state `connection: { ... }`. The assertion on
   `session.proxySourceKeyCache.size` in the existing test is removed: it named the field this change replaces, and the
   registration count of the same test shows the same behaviour.
3. No real timers: the pre-buffer wait's gate is a timer the test fires; the ladder's sleep and the network wait are faked, so
   one `setImmediate` turn after each step lets the chained promises settle. No test waits for a fixed time.
4. No operation here can block: every wait is a promise chain that ends within the test's own steps, so no runner timeout is
   needed.
5. One test, one behaviour (parts 3.1 and 3.2).
6. Exit: `npm test` in server; locally the command of 2.4.
