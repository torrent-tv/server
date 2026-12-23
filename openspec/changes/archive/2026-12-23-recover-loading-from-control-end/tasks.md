# Tasks: recover-loading-from-control-end (torrent-tv/meta#247, server)

Branch `fix/ttv-247-control-loss-is-connection-loss`, worktree `server-ttv-247-ctl2`, from `origin/main` b4f57c9. This change
replaces the first design of the pull request (commit `e86c9bb`, change `control-loss-is-connection-loss`), which reported the end
of the control association as a loss of the connection. No proxy change.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-16 | The end of either association during loading reaches its recovery, and a reported loss closes the whole connection. (a) Over a real `WebRtcProxy` with fakes, an `error` event on the control channel, a `close` of it and the control peer `failed` each call `onControlEnded` once before the waiting plan request's rejection is handled, reject it with `code` `CONTROL_ENDED`, call no `onConnectionLost`, log `[dc] control association ended`, create a new control peer that answers a later request, and leave `/stream` pending on the media channel. (b) After that, a media `close` calls `onConnectionLost` once before `/stream`'s rejection and rejects it with `TRANSPORT_LOST`; then `isOpen` is false, every peer has `closed` of at least 1, and `fetch` and `ping` reject with `Data channel is not open.`; the same for the media peer `failed` with its channel open; `close()` calls neither callback. (c) Wired to the production `#onControlEnded`, `#onTransportLost`, `#runPlaybackTask`, `#failWith`, `#failPlayback` and `#onRetryPlayback`: file 3 opening from 754 s reconnects once and raises no failure; playback goes on over the media association with no reconnect and no close; a source flow with no file chosen runs again once, past `RECONNECT_MAX_CYCLES` raises one connection-lost failure that Retry answers by running it again; a control end during a playback reconnect starts nothing and fails that attempt with `CONTROL_ENDED`. | unit and page level, `node --test test/control-end-during-loading.test.js test/webrtc-control-connection.test.js test/loading-transport-lost.test.js test/loading-transport-lost-resume.test.js`; `npm test` in server |
| AC-10 | Home Assistant, after the server release: the AC-6 run, and the page log shows, before `transport lost during loading — reconnecting`, either `[dc] control association ended` and `control association ended during loading`, or `[dc] connection lost: media ...`. | field run of 10 minutes (issue body) |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-16 cases marked `{ todo: 'AC-16' }`,
       each shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `#teardown`, `#fireConnectionLost(reason)`, `onControlEnded` and `onClosed` of
       `#openSeparateControl` in `public/domain/webrtc-proxy.js`; `#onControlEnded`, the source-flow mark, `#onTransportLost` and
       `#onRetryPlayback` in `public/components/loading/loading.js`; one atomic commit with the applied unmark patch, the
       `docs/app-state-machine.md` and open OpenSpec changes the issue names, this change archived
       (`openspec archive recover-loading-from-control-end`) and its changeset (`fix`), replacing `e86c9bb`.
3. [ ] Mutation pass of the new and changed tests by a fresh test writer, after the implementer's commit.
4. [ ] Reviewer: one reviewer, every lens.
5. [ ] Coordinator: merge by rebase; the release App publishes; infra installs the release; AC-10 on the host.

## Test plan

Written by the test writer from the issue and this change only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `public/domain/webrtc-proxy.js` (`#teardown`, `#fireConnectionLost`, `onControlEnded`, `onClosed` of `#openSeparateControl`,
     `close`): parts (a) and (b) of `test/control-end-during-loading.test.js` and the rewritten test of
     `test/webrtc-control-connection.test.js`, over the production `WebRtcProxy` with fake peers, channels and sockets.
   - `public/components/loading/loading.js` (`#onControlEnded`, `#onTransportLost`, `#onProcessPlayback`, `#onProcessMagnet`,
     `#onRetryPlayback`, and the wiring beside `proxy.onConnectionLost`): part (c) of `test/control-end-during-loading.test.js`,
     the production methods cut out of the page, wired to the production `WebRtcProxy` as the page wires it. The wiring line
     itself sits inside a large method that needs a browser, so it is read from the source, as
     `test/loading-wait-wiring.test.js` reads its joins.
2. Files out of scope: `public/domain/transport/control-connection.js` and `public/domain/proxy-transport.js` (unchanged);
   the reconnect ladder `#autoReconnect` (a fake here; its behaviour is `test/loading-transport-lost-resume.test.js` and
   `test/source-registration-rebuild.test.js`); `#processPlayback` and `#processMagnetPlayback` themselves (large methods that
   need a browser: fakes that hold `#isProcessing` as the page's do, started through the page's own `#onProcessPlayback` and
   `#onProcessMagnet`); the real SCTP behaviour of a dying association (AC-10 on the host);
   `test/loading-transport-lost.test.js` and `test/loading-transport-lost-resume.test.js` stay as they are: the case "a transport
   lost in a loading flow with no file chosen starts no reconnect" still holds (`#autoReconnect` is not called), and the
   source-flow restart it no longer covers is part (c) of the new file.
3. Depth per risk area. WebRTC signalling and the connection's loss report: high, every case of part 3. The reconnect ladder and
   the state of the loading flow: high for the five situations of AC-16 (c), low beyond them. The waiting model, HLS delivery,
   disk and retention, release scripts, the state machine (`app-state.js`: the new `PLAYBACK_FAILED` and Retry paths use events
   and transitions that exist): not touched. Torrent startup: not touched. Checked statically: the new file imports `node:`
   modules and `public/` modules (`webrtc-proxy.js`, `playback-tasks.js`, `seek-position.js`, `viewer-failure.js`,
   `proxy-refusal.js`, `events.js`) that open no network connection of their own; `RTCPeerConnection`, `WebSocket` and `location`
   are fakes installed on `globalThis` for each test and restored after it; every channel answers from memory; the source flows
   are fakes that start no torrent.

### 2. Types and levels

1. Unit, parts (a) and (b), and the rewritten test of `test/webrtc-control-connection.test.js`:
   `node --test test/control-end-during-loading.test.js test/webrtc-control-connection.test.js`. The production
   `WebRtcProxy` and `ControlConnection` over fakes of `RTCPeerConnection`, its data channels and `WebSocket`; the clock of the
   delivery-silence case is `mock.timers` with a faked `performance.now`.
2. Integration, part (c), same command: the production `WebRtcProxy` and the page's production methods run together; the
   reconnect ladder, the source flow bodies, the session and the player are fakes.
3. The real loss of a control association against a real proxy is AC-10 (Home Assistant, after the release).
4. Local pass/fail: the repository's command is `npm test` (`biome lint .` and `node --test`). Locally only the files of this
   change and the test files of the shared files it changes run (owner's rule: no whole-suite run without permission), under
   `timeout 120`: the two files above, `test/loading-transport-lost.test.js`, `test/loading-transport-lost-resume.test.js`, the
   test files that import `public/domain/webrtc-proxy.js` or `public/components/loading/loading.js`
   (`git grep -l -E "domain/webrtc-proxy\.js|components/loading/loading\.js" -- test` of 2026-12-23), `test/silent-failure.test.js`
   and `test/public-parses.test.js`. CI runs the whole of `npm test`.

### 3. Case coverage

`todo` marks the cases that fail on b4f57c9; the unmarked cases (guards) pass there and hold what the change must keep. E1 is an
`error` event on the control channel, E2 a `close` of it, E3 the control peer's `connectionState` `failed`; M1 is a `close` of the
media channel, M2 the media peer's `connectionState` `failed` while the media channel reads `open`. Every part (b) case runs
after a control end of E2, so the connection holds a media, a control and a rebuilt control peer.

`test/control-end-during-loading.test.js`, part (a), the media association open, `/api/playback-plan` waiting on control and
`/stream` on media:

| # | case | marker | fails on b4f57c9 because |
|---|---|---|---|
| 1 | E1, E2, E3 each: `onControlEnded` is called once, before the plan request's rejection handler (`["control ended", "plan rejected"]`) | `todo: AC-16` | `onControlEnded` is not called: `["plan rejected"]` |
| 2 | each: `onControlEnded` gets the error of the end (`Control data channel failed.`, `Control data channel closed.`, `Control peer connection failed.`) | `todo: AC-16` | no call: `0 !== 1` |
| 3 | each: the plan request rejects with `code` `CONTROL_ENDED` and the message of the end | `todo: AC-16` | the rejection has no code |
| 4 | each: no call of `onConnectionLost`, no `[dc] connection lost` line | none (guard) | |
| 5 | each: the log holds exactly `[dc] control association ended: <message>; rebuilding it beside the open media association` | `todo: AC-16` | no such line: `[]` |
| 6 | each: a third peer is created, opens, answers a later control request, and is not sent the plan request again | none (guard) | |
| 7 | each: `/stream` stays pending on the open media channel (media peer `closed` 0) and is answered over it | none (guard) | |
| 8 | a replacement association that opened and ended is reported again: two calls for two associations | `todo: AC-16` | no call: `[]` |
| 9 | a replacement that ended before it opened is not reported: one call for the first end only | `todo: AC-16` | no call: `[]` |
| 10 | a control end whose callback throws still rejects the request with `CONTROL_ENDED` and rebuilds the control peer | `todo: AC-16` | the rejection has no code |
| 11 | the media channel not open (`readyState` `closing`), E2: `onConnectionLost` once, before the rejection, and no control end | `todo: AC-16` | `["plan rejected"]` |
| 12 | the same: the plan request rejects with `code` `TRANSPORT_LOST` | `todo: AC-16` | the rejection has no code |
| 13 | the same: the log holds `[dc] connection lost: control association ended: Control data channel closed.` | `todo: AC-16` | no such line: `[]` |
| 14 | a control channel that closes before the connection is established fails the connect with its error and calls nothing | none (guard) | |
| 15 | a control channel that opened and closed before the media channel opened calls nothing and writes no line | none (guard) | |
| 16 | `close()` on a connected proxy calls neither callback and writes no `[dc] connection lost` or `[dc] control association ended` line | none (guard) | |

Part (b):

| # | case | marker | fails on b4f57c9 because |
|---|---|---|---|
| 17 | M1, M2 each: `onConnectionLost` is called once, before `/stream`'s rejection handler, and `onControlEnded` is not called again (`["lost", "stream rejected"]`) | none (guard) | |
| 18 | each: `/stream` rejects with `code` `TRANSPORT_LOST` | none (guard) | |
| 19 | each: the log holds exactly `[dc] connection lost: media channel closed` or `media peer failed` | `todo: AC-16` | no such line: `[]` |
| 20 | each: when `onConnectionLost` runs, `isOpen` is false and the three peers each have `closed` of at least 1 | `todo: AC-16` | the media peer is open: `[false, true, true]`; M2 also `isOpen` true |
| 21 | each: `isOpen` is false after the loss | M1 none (guard); M2 `todo: AC-16` | M2: `true !== false` |
| 22 | each: the media, control and rebuilt control peers each have `closed` of at least 1 | `todo: AC-16` | `[false, true, true]` |
| 23 | each: `proxy.fetch("/api/sources")` rejects with an `Error` named `Error` and the message `Data channel is not open.` | M1 none (guard); M2 `todo: AC-16` | M2: `AbortError`, `Control connection closed.` |
| 24 | each: `proxy.ping()` rejects the same way | M1 none (guard); M2 `todo: AC-16` | M2: the same |
| 25 | stopped media delivery (probes stop; `mock.timers`) logs one `[dc] connection lost: media delivery lost: <verdict>` | `todo: AC-16` | no such line: `0 !== 1` |

Part (c), the production methods of the page over a real `WebRtcProxy` (faked: `#autoReconnect`, the source flow bodies, the
session, the player). The page's own `#onProcessPlayback`, `#onProcessMagnet` and `#onRetryPlayback` are cut out beside the
others; a name the page does not yet define is skipped, so the file loads on b4f57c9:

| # | case | marker | fails on b4f57c9 because |
|---|---|---|---|
| 26 | the page wires `proxy.onConnectionLost = () => this.#onTransportLost(proxy);` | none (guard) | |
| 27 | the page wires `proxy.onControlEnded = () => this.#onControlEnded(proxy);` | `todo: AC-16` | no such line in `loading.js` |
| 28 | file 3 opening from 754 s, awaiting its plan request; E1, E2, E3 each: one `#autoReconnect` with file 3, position 754 and the page's source | `todo: AC-16` | `0 !== 1` |
| 29 | the same: the page logs `transport lost during loading — reconnecting (file 3, from 754s)` | `todo: AC-16` | the log holds only `playback failure, not shown to the viewer: <message of the end>` |
| 30 | the same: the page logs `stale playback failure ignored` | `todo: AC-16` | the same lines: the failure is current |
| 31 | the same: no `PLAYBACK_FAILED` event | `todo: AC-16` | one event, `canRetry: false` |
| 32 | M1 in the same opening: the four assertions of 28-31 | none (guard) | |
| 33 | the control end of a connection other than the page's `#proxy`: no reconnect, the opening goes on, no `control association ended` line | none (guard) | |
| 34 | file 2 playing at 321.5 s, and the file choice; E1: no reconnect, no failure, media peer `closed` 0, nothing treated as a lost transport | none (guard) | |
| 35 | the same: the log holds `control association ended; playback goes on over the media association` | `todo: AC-16` | nothing logged |
| 36 | a source flow with no file chosen (started by `#onProcessMagnet`), awaiting a control request and parked in its wait; E1 and, in separate runs, M1: the source flow runs again exactly once, `#autoReconnect` is not called | `todo: AC-16` | `1 !== 2` |
| 37 | the same four runs: the old connection's peers each have `closed` of at least 1 | `todo: AC-16` | an old peer is open |
| 38 | the same four runs: the log holds `transport lost before a file was chosen — reading the torrent again (cycle 1)` | `todo: AC-16` | no such line |
| 39 | the same four runs: no `PLAYBACK_FAILED` event | awaiting a request `todo: AC-16`; parked none (guard) | a failure is dispatched, `canRetry: false` |
| 40 | a lost magnet source flow, and a lost torrent file source flow, run again with the arguments they started with | `todo: AC-16` | the source flow is not started again: one start where two are expected |
| 41 | a second magnet link, and a second torrent file, started while the first was running: a loss runs the second again | `todo: AC-16` | the source flow is not started again: two starts where three are expected |
| 42 | `RECONNECT_MAX_CYCLES` losses, each reading the torrent again, then one more: one `PLAYBACK_FAILED` with the connection-lost description and `canRetry: true` | `todo: AC-16` | the first loss starts no source flow: `1 !== 2` |
| 43 | the same: no further source flow and no `#autoReconnect` after the last loss | `todo: AC-16` | the same |
| 44 | the same: `RETRY_PLAYBACK` runs the source flow once more with the arguments it started with | `todo: AC-16` | the same |
| 45 | a resume state of file 2 at 321.5 s, `RETRY_PLAYBACK`: the file-switch resume runs for file 2 and no source flow | none (guard) | |
| 46 | a playback reconnect in progress, a finished source flow on record; E1 on its new connection, and M1 in a separate run: no second reconnect, no source flow | none (guard) | |
| 47 | the same, E1: the attempt's request rejects with `code` `CONTROL_ENDED` | `todo: AC-16` | the rejection has no code |
| 48 | the same, E1: `#isAbortError` of the attempt's error is false and the page is not cancelled, so the attempt is a failed one, not abandoned | none (guard) | |
| 50 | the case of 42-44, then `RETRY_PLAYBACK` and one more loss: the source flow runs again, no second `PLAYBACK_FAILED` (the counter of source flow restarts is reset by Retry) | `todo: AC-16` | a second `PLAYBACK_FAILED` comes up: `2 !== 1` |
| 51 | a source flow restarted `RECONNECT_MAX_CYCLES` times that then ends without error, then a playback loss: `#autoReconnect` is called once, no `PLAYBACK_FAILED` (the flow's restarts do not count against the ladder) | `todo: AC-16` | the restarts used the ladder's counter, so the ladder gives up: one `PLAYBACK_FAILED` |
| 52 | a second magnet link started after the first used `RECONNECT_MAX_CYCLES` restarts: `RECONNECT_MAX_CYCLES` more restarts, no `PLAYBACK_FAILED` | `todo: AC-16` | the first loss after the start brings up the connection-lost screen: one `PLAYBACK_FAILED` |

Cases 50-52 are run in this file by the fake `#autoReconnect`, which counts its calls in `#reconnectCycles` and past
`RECONNECT_MAX_CYCLES` dispatches the connection-lost screen, as the first lines of the page's `#autoReconnect` do; the
harness declares `#sourceFlowCycles` so the page's own field is the one the cut-out methods use. They fail on 74ce17c (PR head;
cases 50-52 are the review round 2 finding that reconnect allowances leak between runs).

`test/webrtc-control-connection.test.js`:

| # | case | marker | fails on b4f57c9 because |
|---|---|---|---|
| 49 | "control loss rejects its requests, preserves media and reconnects without replaying actions" in its `origin/main` form (control end, media kept, control rebuilt, the seek rejected and not replayed), plus: `onControlEnded` is called once with the error, `onConnectionLost` is not called, and the seek rejects with `code` `CONTROL_ENDED` | `todo: AC-16` | the rejection has no code |

Positive cases: 1-3, 5-8, 10, 17-24, 28-31, 35-44, 47, 49-53. Negative cases: 4 (no loss), 9 (a rebuilt association that never
opened), 14-16 (an end before the connection, an end before the media opened, a deliberate close), 33 (another connection), 34
(no loading flow), 45 (Retry of a playback), 46 (no second reconnect), 48 (not abandoned). Boundary values: each of the three
ends of the control association and of the two ends of the media association; the first call of each callback and the call
for the next association; the media channel `closing` against `open`; `RECONNECT_MAX_CYCLES` cycles and one past it; a source
flow parked against one awaiting a request; a second source started before the first ended.

Not covered, with the reason: a control end while no request waits (the report does not depend on a waiting request: case 15
and the case 8 replacement have none); the control peer `failed` in the part (b) scenes (the same `ControlConnection.#reject`
path as E1 and E2, covered by cases 1-3 and 5); a loss during playback (`#onTransportLost` is unchanged there,
`test/loading-transport-lost.test.js`); the media peer `failed` at a media channel that reads `closing` (the two media ends are
the two guards of `#fireConnectionLost`); the body of `#processPlayback` and `#processMagnetPlayback` (fakes, see part 1).

### 4. Rules and exit

1. Every `todo` case fails before the code exists, for the reason in part 3:
   `node --test test/control-end-during-loading.test.js test/webrtc-control-connection.test.js` on b4f57c9 lists the 65 and 1
   `todo` cases under "failing tests" with `# AC-16`, the 33 unmarked cases of the first file pass, and the command exits 0.
2. Existing tests changed by the test commit: only the first test of the control rebuild in
   `test/webrtc-control-connection.test.js` (case 49). The other tests of that file keep their `origin/main` form: the control
   association is rebuilt as before, so "cancelling control preparation sends no request and does not interrupt media", "lost
   signalling does not stop playback and control recovery gets a fresh signalling session" and "silent control is replaced without
   losing a media connection that still delivers" still hold. The tests of `test/loading-transport-lost.test.js` and
   `test/loading-transport-lost-resume.test.js` are unchanged (part 1.2).
3. No real timers: the delivery-silence case uses `mock.timers` and a faked `performance.now`; every other wait is a promise chain
   that settles within a few `setImmediate` turns after each step, and the page cases wait for the page to settle (the replaced
   task ended and the next source flow connected and waiting), never for a fixed time. To show that something did not happen
   (no second reconnect, no second report) the tests let the same promise work finish and check the record.
4. A test that could block is bounded by its own steps: each request it waits for is rejected by the event the test fires, or by
   `proxy.close()` in the test's cleanup; the runner's `--test-timeout` is only a backstop.
5. One test, one behaviour (parts 3.1 and 3.2), except case 49, which keeps the assertions of the test it replaces (the seek is
   rejected and not replayed, media is kept and control is rebuilt) beside the new ones.
6. Exit: `npm test` in server; locally the command of 2.4.
