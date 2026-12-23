# Tasks: resume-from-live-playhead (torrent-tv/meta#247, item 11 step 1, server)

Branch `fix/ttv-247-keep-buffer-through-reconnect`, worktree `server-ttv-247-keep`, from `origin/main` 70bd78e. The
change `keep-buffer-through-session-loss` (step 2) follows this one on the same branch.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-39 | A transport loss at 9 s with the element advancing to 43 s gives a rebuild with `startPositionSeconds` 43 and the lines `starting from 43s (field=43 url=43)` and `rebuild resumes at 43.0s (captured 9.0s at the loss, element live)`; an element at `readyState` 0 uses the 9 s saved at the loss and says `element holds nothing`; a loss during an opening is unchanged. | page level, `test/loading-reconnect-kept-player.test.js` |
| AC-40 | During a reconnect with the player kept, the address follows `timeupdate` to 43; during an opening or a rebuild it keeps its value. | page level, same file, fake `location` and `history` |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-39 and AC-40 cases marked `todo`,
       each shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `public/components/loading/loading.js` and the docstring of
       `playbackStateToRecord` as in the proposal; one atomic commit with the applied unmark patch, this change archived and
       its changeset (`fix`).
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

Written by the test writer from the issue (item 11, AC-39, AC-40) and the plan comment (issuecomment-7990037960) only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `public/components/loading/loading.js` (`#onTransportLost`, `#autoReconnect`, `#resumePlayback`, the new live
     playhead read, `#reflectStateInUrl`): `test/loading-reconnect-kept-player.test.js`, the methods cut out of the page
     with every page method they call, over the production `TorrentSession`, `ProxyTransport`, `SeekPosition` and the
     `url-state.js` functions.
   - `public/domain/url-state.js` (`playbackStateToRecord`, docstring only): the same file, through `#reflectStateInUrl`;
     its own cases stay in `test/url-state.test.js`.
2. Files out of scope: `#switchToVideoFile` and `#playVideoFile` (the harness's file-switch edge clears the player and
   releases the sessions as the page's does, then runs the production `#playWithProxyTranscode`); the proxy (its own
   changes); the element's `timeupdate` throttle (`URL_POSITION_INTERVAL_MS`, unchanged; the harness calls what the
   listener calls once the throttle lets it through).
3. Depth per risk area. The reconnect ladder's resume position and the address during a reconnect: high, every case of
   part 3. HLS delivery, WebRTC signalling, disk, the waiting model, release scripts: not touched. Torrent startup: not
   touched; checked statically, the file imports only `node:` modules and `public/domain/` modules (`buffer-metrics.js`,
   `net-report.js`, `playback-tasks.js`, `proxy-transport.js`, `readiness-gate.js`, `seek-position.js`,
   `subtitle-start.js`, `torrent-session.js`, `url-state.js`), and every connection is a fake answering from memory.

### 2. Types and levels

1. Page level, AC-39 and AC-40: `node --test test/loading-reconnect-kept-player.test.js`. Fakes: the proxy process behind
   each connection (records each request, each session start's body and each release), the pool's `reconnectTo` and the
   page's connect, the element (`currentTime`, `readyState`, `buffered`), the player, `location` and `history`, the clock
   of the pre-buffer gate, `document` events. The net reporter's `setInterval` is mocked.
2. Exit: `npm test` (lint and every test).
3. End to end: AC-47 on the Home Assistant host after the proxy changes and the add-on release (not in this change).

### 3. Case coverage

| # | case | kind | marker | fails on 70bd78e because |
|---|---|---|---|---|
| 1 | loss at 9 s, element to 43 s during two timed-out attempts, rebuild at attempt 3: the last session start carries `startPositionSeconds` 43 | positive | `todo: AC-39` | the rebuild reads the snapshot: `9 !== 43` |
| 2 | same: the page logs `starting from 43s (field=43 url=43)` | positive | `todo: AC-39` | it logs `starting from 9s (field=9 url=9)`: field from the snapshot, address frozen at the loss |
| 3 | same: the page logs `rebuild resumes at 43.0s (captured 9.0s at the loss, element live)` | positive | `todo: AC-39` | no such line: `0 !== 1` |
| 4 | the element torn down (`readyState` 0, `currentTime` 0) during the attempts: the session start carries 9 | negative, boundary | none | passes: the snapshot holds 9 today; it guards the fallback |
| 5 | same: the page logs `rebuild resumes at 9.0s (captured 9.0s at the loss, element holds nothing)` | negative | `todo: AC-39` | no such line: `0 !== 1` |
| 6 | loss while file 3 opens from 754 s, the element at 120 s of file 2: the rebuild's start carries file 3 at 754 | negative | none | passes: an opening resumes from its seek position today; it guards the opening against the live read |
| 7 | reconnect with the player kept, attempt 1 connecting, `timeupdate` at 43 s: the address names 43 | positive | `todo: AC-40` | `#isProcessing` counts as an opening: `9 !== 43` |
| 8 | file 3 opening, `timeupdate` at 130 s: the address still names file 2 at 120 s | negative | none | passes today; guards the opening |
| 9 | reconnect of an opening, its connect pending, `timeupdate` at 130 s: the address still names file 2 at 120 s | negative | none | passes today; guards the reconnect of an opening |
| 10 | rebuild, `timeupdate` at 2 s once the file-switch flow started: the address keeps what it named when the flow started | negative, boundary | none | passes today; guards the moment the player is rebuilt |

Not covered, with the reason: the 1 s throttle of `timeupdate` (unchanged); a reconnect over an HTTP transport (no kept
player: the ladder rebuilds at attempt 1, as case 9's opening does); `currentTime` exactly 1 s (the `> 1` rule of
`#pendingCurrentTime` is unchanged).

### 4. Rules and exit

1. Command: `timeout 120 node --test test/loading-reconnect-kept-player.test.js`. On 70bd78e: 10 tests, 5 pass, 5 `todo`
   listed under "failing tests" with the reasons of part 3.
2. Deterministic: no real timers (the gate's `setTimeout` is the test's, `setInterval` mocked), no network, no order
   dependence; each test has a 10 s bound as a backstop only.
3. Exit: `npm test` exits 0.
