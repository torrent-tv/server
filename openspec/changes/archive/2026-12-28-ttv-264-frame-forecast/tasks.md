# Tasks for torrent-tv/meta#264

## 1. Specify browser behavior

- [x] 1.1 Test writer records the test plan and adds pending fake-clock and deferred-reply cases alongside `test/first-advancing-frame-page.test.js`, `test/waiting-model.test.js` and `test/progress-readiness-timing.test.js`. Capture pre-change failures (bounded local test writer red checks, no live torrent).
- [x] 1.2 Cover a valid estimate turning unavailable, duplicates, reordering, late source after progress, reconnect with a reused identity, cancellation, observation and superseding seek (acceptance criterion 1).
- [x] 1.3 Replay unequal transit times with independently shifted clock origins, delayed parsing, invalid or missing epoch and aged inputs. Assert both age and completion bounds, including the separate delay origin (criterion 2).
- [x] 1.4 Exercise the running composer and overlay with matching observed final service and all dependencies satisfied. Compare the countdown after a duplicate and after expiration. Exercise missing service, interrupted samples, partial delivery, uncertain time without a supported point and external blocking (criterion 3).

## 2. Implement the single browser endpoint

- [x] 2.1 Carry scope and capture bounds through loading and `TorrentSession`. Reject obsolete results after each asynchronous boundary. Keep readiness decisions independent.
- [x] 2.2 Feed current scoped service evidence into the existing frame join. Publish revisions, diagnostics and invalidations through `FRAME_ENDPOINT`. Use the original deadline in `WaitingModel` and the existing overlay timer.
- [x] 2.3 Update affected documentation, layout and diagrams, add the server changeset and remove pending test markers.

- [x] 2.4 Keep the supported tail visible without the spinner in ADVANCING, do not delay real play permission, clear the visible tail on observation, cancellation, invalidation or expiry, and log only rendered numeric estimates.
- [x] 2.5 Verify the visible-tail production fixtures, including both component subscription orders, terminal/stale evidence, hidden picker diagnostics and the two extracted-method regression fixtures. The isolated writer verified the new tests red; bounded targeted green and mutation passes verified 82 meaningful mutants were killed without launching torrents.

- [x] 2.6 Derive the one presentation refresh from the visible waiting state or supported advancing tail, including prepared native seeks with no app-state transition. Verify that duplicates retain one timer, new actions replace deadlines, expiry or terminal results stop the timer, and later supported actions can restart it. Isolated final mutation verification killed 92/92 meaningful mutants; 103/103 focused tests passed.

## Workflow follow-up

- Archive with implementation and tests in one atomic commit. Require GitHub `Required checks` and reviewer approval. Merge by rebase only after the new add-on has shipped with the paired proxy.
- Record the server release, infrastructure installation and live `/env.js` version alongside installed proxy and add-on versions (criterion 4). Verify action transitions on Home Assistant with a muted viewer. Record observed availability and reasons separately from synthetic supported cases.

## Browser test plan

### Scope and risk

High risk: the existing `loading.js` action owner, `torrent-session.js` request generation and `first-advancing-frame.js` join must agree with the overlay's accepted attempt and deadline. Check `waiting-model.js` and `waiting.js` at the production event boundary, including refresh, unavailable and terminal results. `progress-snapshot-age.js` already bounds the clock spans: the new request tests check the source/file/progress wiring rather than duplicating its arithmetic. The relay, codecs, HLS production, proxy internals and application state graph are not changed; existing regression tests cover them.

### Levels and checks

- Unit and integration: `node --test test/waiting-model.test.js test/first-advancing-frame-page.test.js test/progress-readiness-timing.test.js`. Fake clock, explicitly dispatched media events, controlled fake HTTP answers and actual page/session code. The session test supplies its current-scope callback as the second constructor argument, returning `{ action, sourceKey, fileIndex, playbackEpoch }`; it may return null for unscoped requests. The page tests exercise the published `forecastRevision` field on `FRAME_ENDPOINT`. No network, proxy process or torrent is started. The command is bounded to 60 seconds; each asynchronous test has a 10-second backstop.
- Full pass/fail: `npm test` (required GitHub checks; no duplicate full local run). AC-4 is verified by the paired release evidence, not by a test that asserts a future version or runs the live system.
- Field: record installed paired versions and advance/cancel/seek on the permitted field path; no live torrent as part of this test writer's work.

### Cases

| AC | Input / case | Independent expected result |
|---|---|---|
| 1 | Same action, same attempt and forecast revision, elapsed browser clock; duplicate with changed timestamp and point; overlay timer without a response | Original deadline is unchanged, old result expires to unknown; render tick never renews it |
| 1 | Newer unavailable then older supported result (even if it arrives at a later clock mark); cancellation and later result; replacement attempt | No restoration of superseded point; new attempt can display its own point |
| 1 | File query then source poll then active request; action/revision/request query fields | All reads state page action and attempt, request revisions strictly ascend; an unscoped discovery carries no action |
| 1 | Deferred old progress parses after the selected attempt changes while generation is reused | Old answer cannot change the current endpoint |
| 2 | Shifted proxy epoch/origin, request 1000–1100, proxy 50–80, snapshot 70 and delay origin 55; source capture at 4015–4025 within 4000–4035, browser 100–200 | Progress snapshot age [10,80], stated delay age [25,95]; source snapshot age [10,85]; mismatched or absent clock evidence cannot support a point |
| 3 | Known final playing-to-frame service from one uninterrupted prepared seek, repeat with the same scope dimensions | Production loading owner and overlay display a supported remaining point; confirmation latency is excluded |
| 3 | Same observed service, but a different rate, interrupted service, missing audio, or unsupported delivery | No matching service or complete graph means no point; diagnostic names the missing fact; readiness/cushion remain independent |

Pre-change expected failures: repeated duration stays fixed; stale record can restore a point; request scope is missing; a reused generation is insufficient to identify an obsolete response; absent clock identity can still yield age; the production owner always supplies unknown presentation. Existing gate/cushion and frame-observation cases remain covered.
