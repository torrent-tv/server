# Tasks: reconnect-during-loading (torrent-tv/meta#247, server)

Branch `fix/ttv-247-reconnect-during-loading`, worktree `server-ttv-247`, from `origin/main` 145f2df. The proxy change
`bound-forecast-marks-cost` is a separate pull request; this one does not depend on its answer.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-4 | In a test with fakes, a transport lost while `#waitForPrebuffer` waits makes that wait end and calls `#autoReconnect` once. The call carries the opening's file index and start position, and the page logs `transport lost during loading — reconnecting`. When the proxy still answers transcode progress for the session after the loss, the opening still resumes through the rebuild, not the seamless resume, and the opening ends with the file active. A loss during playback still takes today's path. | unit, `test/loading-transport-lost.test.js` and `test/loading-transport-lost-resume.test.js`; `npm test` in server |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-4 cases marked `{ todo: 'AC-4' }`,
       each shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `#onTransportLost` and `#autoReconnect` of
       `public/components/loading/loading.js` (`#waitForPrebuffer` and `#waitForStart` end on the new playback task's
       epoch bump and are not edited), as one atomic commit with the applied unmark patch, this change archived
       (`openspec archive reconnect-during-loading`) and its changeset (`fix`).
3. [x] Mutation pass of the new tests by a fresh test writer, after the implementer's commit.
4. [ ] Reviewer: one reviewer, every lens.
5. [ ] Coordinator: merge by rebase; the release App publishes; infra installs the release; AC-6 on the host.

## Test plan

Written by the test writer from the issue and this change only.

### 1. Scope and risk

1. Files in scope: `public/components/loading/loading.js` (`#onTransportLost`, `#waitForPrebuffer`), covered by
   `test/loading-transport-lost.test.js`, and, for the branch the ladder takes after an opening's loss (`#autoReconnect`,
   `#resumePlayback`), `test/loading-transport-lost-resume.test.js` (review of server#71, round 1, finding 1).
   `#waitForStart` is not edited: it ends on the epoch bump of the new playback task; see 3.4.
2. Files out of scope: the ladder's levels and attempts (`test/loading-transport-lost.test.js` fakes `#autoReconnect`; the
   resume test runs it with the network, the clock and the file-switch flow faked; the real reconnect over a real transport
   is AC-6), `public/domain/webrtc-proxy.js` (which raises the loss), `public/domain/app-state.js` and
   `docs/app-state-machine.md` (no state, transition or trigger changes: the reconnect already runs through
   `#runPlaybackTask`).
3. Depth per risk area. Waiting model (the pre-buffer wait): high, every case of part 3. WebRTC signalling and the
   reconnect ladder: low in `test/loading-transport-lost.test.js` (faked at its entry, `#autoReconnect`); the choice between
   the seamless resume and the rebuild after an opening's loss is high risk and has its own cases (8 to 11 of part 3);
   the real ladder is checked on the host by AC-6. State machine, HLS
   delivery, disk and retention, release scripts: not touched. Torrent startup: not touched; no test starts a torrent, a
   browser or a connection (fakes at every boundary). Checked statically: the test file imports only `node:` modules and
   four `public/domain/` modules (`playback-tasks.js`, `seek-position.js`, `readiness-gate.js`, `subtitle-start.js`) that
   hold no network or browser calls.

### 2. Types and levels

1. Unit, one level: the production `#onTransportLost`, `#waitForPrebuffer`, `#runPlaybackTask`, `#beginPlaybackAttempt`,
   `#throwIfCancelled` and `#isAbortError` are cut out of the page, with any other method of the page they call, over a fake
   session, clock, video element and log, as `test/prebuffer-supply-line.test.js` does. Command:
   `node --test test/loading-transport-lost.test.js`.
2. AC-4 is checked at this level: it names a test with fakes. The real reconnect over a real transport is AC-6 (Home
   Assistant, after the release).
3. Integration of the page's own methods, in `test/loading-transport-lost-resume.test.js`: the production `#onTransportLost`,
   `#autoReconnect`, `#resumePlayback`, `#waitForPrebuffer`, `#runPlaybackTask`, `#beginPlaybackAttempt`,
   `#throwIfCancelled` and `#isAbortError` run together over fakes at the edges: the session (it still answers
   transcode progress after the loss), the proxy selector, the player, the clock, and the file-switch flow
   (`#switchToVideoFile`, which records what it was started with and ends as the page's does, with the file active).
   Command: `node --test test/loading-transport-lost-resume.test.js`.
4. Local pass/fail command: the repository's command is `npm test` (`biome lint .` and `node --test`). Locally only the files of
   this change run (owner's rule: no whole-suite run without permission), under `timeout`:
   ```
   npx biome lint . && node --test test/loading-transport-lost.test.js test/early-wait-estimate.test.js \
     test/loading-attempt-failure.test.js test/loading-wait-wiring.test.js test/prebuffer-asks-on-arrival.test.js \
     test/prebuffer-supply-line.test.js test/progress-no-capacity.test.js test/proxy-viewing-advice.test.js \
     test/readiness-gate-callers.test.js test/seek-hold-progress-reader.test.js test/seek-readiness.test.js \
     test/seek-restart-own-move.test.js test/loading-transport-lost-resume.test.js test/silent-failure.test.js \
     test/public-parses.test.js
   ```
   The list is the new file and `git grep -l "loading/loading.js" -- test/` of 2026-12-22 (11 files), the shared file the
   change edits; the resume test file (2.3) is added to it, and so are `test/silent-failure.test.js` and
   `test/public-parses.test.js`. CI runs the whole of `npm test`.

### 3. Case coverage

`todo` marks the cases that fail on 145f2df; the unmarked cases pass there and guard what the change must keep.

| # | case | marker | fails today because |
|---|---|---|---|
| 1 | file 3 from 754 s parked at the pre-buffer wait's gate, the transport lost, the gate passes: the opening's task has ended | `todo: AC-4` | the loss is ignored while `#isProcessing`, the wait goes on |
| 2 | the same on a cold start (no file playing): `#autoReconnect` called once with file index 3, position 754 and the current source | `todo: AC-4` | `#autoReconnect` is not called |
| 3 | the same while file 1 plays and file 3 opens: the reconnect carries file index 3, not 1 | `todo: AC-4` | `#autoReconnect` is not called |
| 4 | the loss is logged as `transport lost during loading — reconnecting (file 3, from 754s)` | `todo: AC-4` | no such line |
| 5 | a connection other than the page's current proxy reports its loss while file 3 opens: no reconnect, the opening goes on | none (guard) | |
| 6 | a loading flow with no file chosen, the transport lost: no reconnect | none (guard) | |
| 7 | file 2 playing at 321.5 s, no loading flow, the transport lost: `#autoReconnect` called once with file index 2, position 321.5 and the current source, no `during loading` line | none (guard) | |
| 8 | file 3 from 754 s opening on a cold start with the player already active, the transport lost, the proxy still answering transcode progress for the session: the file-switch flow (`#switchToVideoFile`) is started once with file 3, position 754 (`#pendingCurrentTime`) and the current source | `todo: AC-4` | the ladder takes the seamless branch and the switch flow is not started |
| 9 | the same: the player's `startLoad()` is never called (the seamless resume is not taken) | `todo: AC-4` | the seamless branch calls `startLoad()` once |
| 10 | the same: when the ladder ends, file 3 is the active file, no file is being opened and no flow holds the page | `todo: AC-4` | nothing finishes the opening: the active file stays -1 |
| 11 | file 2 playing at 321.5 s, no loading flow, the transport lost, the proxy still holding the session: the soundtrack is restated at 321.5, `startLoad()` is called once, the switch flow is not started, no connection-lost screen | none (guard) | |

Cases 8 to 10 are run for a cold start (`#activeFileIndex` -1) and for a switch from file 1; in the switch the active file
must end as 3, not stay 1.

1. Positive cases: 1 to 4 (the behaviour of the AC, on a cold start and a switch).
2. Negative cases: 5 (a loss of a replaced connection), 6 (a loss with nothing chosen), 7 (a loss outside a loading flow).
3. Boundary values: the cold start has `#activeFileIndex` -1 and the switch has an earlier file (cases 2 and 3), so the file
   index must come from the opening and not from `#activeFileIndex`; the start position is the viewer's destination
   (`#seekPosition`, set when the output is opened), which the video element's position is not (it stands at 0 while the
   file opens).
4. Not covered, with the reason: the loss during `#waitForStart`'s first-segment wait (no harness for it here, AC-4 names
   `#waitForPrebuffer`; it is part of AC-6 on the host); a start from the beginning (the issue does not state the position
   carried then); the reconnect's own outcome after the call (the ladder is unchanged).

### 4. Rules and exit

1. Every `todo` case fails before the code exists, for the reason in the table:
   `node --test test/loading-transport-lost.test.js` on 145f2df lists the four cases under "failing tests" with `# AC-4`
   (case 1: `the wait went on after the transport was lost`; cases 2 and 3: `0 !== 1` calls of `#autoReconnect`; case 4: the
   log holds no `transport lost during loading` line).
   `node --test test/loading-transport-lost-resume.test.js` on 0593310 (the pull request head, which has the loss ending the
   wait) lists the six cases of 8 to 10 under "failing tests" with `# AC-4`: case 8 with `[]` for the expected one switch
   start, case 9 with `1 !== 0` calls of `startLoad()`, case 10 with the active file `-1 !== 3` on a cold start and
   `1 !== 3` on a switch. Case 11 passes there.
2. No real timers: the wait's 250 ms gate is a timer the test fires; the loop and the playback task are chained promises, so
   one `setImmediate` turn after each step lets them settle. No test waits for a fixed time.
3. No operation here can block: every wait is a promise chain that ends within the test's own steps, so no runner timeout
   is needed.
4. One test, one behaviour (table above).
5. Exit: `npm test` in server; locally the command of 2.3.
