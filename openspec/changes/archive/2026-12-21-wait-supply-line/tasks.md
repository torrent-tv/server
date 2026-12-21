# Tasks: wait-supply-line (torrent-tv/meta#239, item 3)

Branch `fix/ttv-239-wait-supply-line`, worktree `server-ttv-239`, from `origin/main` a94f74b. Paired proxy change:
`proxy/openspec/changes/unmapped-tail-delay` (independent; this change needs no new proxy answer).

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request.
Locally only the files of this change run, under `timeout` set from the first measured passing run of the same
files (none measured yet):

```
npx biome lint . && node --test test/prebuffer-supply-line.test.js test/prebuffer-asks-on-arrival.test.js \
  test/readiness-gate-callers.test.js test/progress-no-capacity.test.js
```

No check starts a torrent: the page's methods are cut from `loading.js` and run with a fake transport, clock,
video element and session, as `test/prebuffer-asks-on-arrival.test.js` does.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-8 | The supply line reads during the start wait. (a) Production `#waitForPrebuffer` and `#fetchBufferingStats` cut from `loading.js` as in `test/prebuffer-asks-on-arrival.test.js`, `#activeFileIndex = -1`, opening file index 3, forecasts holding the start for two reads: each forecast read is followed by one `/api/sources/<key>/stats?fileIndex=3` request, and the `MEASURED` event after the second read carries the second answer (its rate and bytes differ from the first). (b) Production `#startTranscodeProgressPoll` and `#fetchBufferingStats`, same setup, two progress reads: each is followed by one such request and `#lastDownloadStats` holds the newest answer when `#renderTranscodeProgress` runs. (c) `#fetchBufferingStats(-1 \| undefined \| 1.5)` answers `null` with no request. | `test/prebuffer-supply-line.test.js` (new) |
| AC-9.3 | Field, within proxy AC-9: between the session opening and the start, the proxy log has one `GET /api/sources/…/stats?fileIndex=0` per progress request of the wait. | proxy `unmapped-tail-delay` AC-9 |

## Tasks

1. [x] Planner: this change, from the plan of 2026-11-12 re-checked on 2026-12-21.
2. [x] Test writer (fresh, skill `writing-tests`): test plan below; AC-8 tests marked `t.todo('AC-8')`, each shown
       failing for its reason; the existing tests that cut `#waitForPrebuffer` keep passing (they stub
       `#fetchBufferingStats` and call `wait(video)` without a file index); mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design §4, removing the `todo` markers it makes pass; one atomic
       commit `fix(page): read the supply line for the file being opened during the start wait #ttv-239` with
       code, comment, this change archived and the changeset.
4. [ ] Reviewer: one reviewer, every lens; design §3–§4 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.
6. [ ] Field AC-9.3 within proxy AC-9 (last).

## Test plan

Written by the test writer (skill `writing-tests`).

1. Scope and risk.
   1. In scope: `public/components/loading/loading.js`: `#fetchBufferingStats`, `#waitForPrebuffer`,
      `#startTranscodeProgressPoll` (design §4.1.1-§4.1.3). Tests: `test/prebuffer-supply-line.test.js` (new).
   2. Out of scope: `#showBuffering` (design §4.1.4) passes `#activeFileIndex`, the value it read before; it has no
      test file and its behaviour does not change. `docs/` text (design §4.3) is not testable. The proxy side is
      AC-9.3, a field check.
   3. Depth: the supply row shown while a film waits (the waiting overlay) is medium risk: the main positive case per
      wait phase, the invalid-index negatives, and the case that separates the given index from the playing file.
      No test starts a torrent: the page's methods run with a fake transport, session, video element and timers.
2. Level and command. Unit, one file, the production methods cut out of `loading.js` as in
   `test/prebuffer-asks-on-arrival.test.js`:
   `timeout 300 node --test test/prebuffer-supply-line.test.js`. Exit: `npm test` (lint plus `node --test`), run in CI.
3. Cases (all `AC-8`).
   1. Prebuffer wait: `#activeFileIndex = -1`, opening file 3, two forecast reads hold the start and a third
      releases: each read is followed by one request `/api/sources/<key>/stats?fileIndex=3`, and the `MEASURED`
      event after each holding read carries that read's answer (the second differs in rate, peers and bytes).
   2. First-segment wait: same setup, two progress reads: read, request, then render, and `#lastDownloadStats` holds
      the newest answer when `#renderTranscodeProgress` runs (the initial value is a different, older reading).
   3. The index comes from the caller: with file 1 playing, `#fetchBufferingStats(3, [])` requests file 3 only.
   4. Invalid index: `-1`, `undefined` and `1.5` answer `null` with no request, while another file (2) plays.
   Not covered: a failing request (existing behaviour, unchanged); `operations` naming several files (existing
   behaviour of `sourceFileIndexesForOperations`).
4. Rules. Timers are replaced by the next macrotask and the page's buffer growth drives the second read, so no test
   waits on the clock. Expected failure now: cases 1 and 2 record no stats request (`#activeFileIndex < 0` answers
   `null`); case 3 requests `fileIndex=1`; case 4 answers a reading, not `null`.
