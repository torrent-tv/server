# Tasks: demand-reported-at-seek-answer (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Branch `fix/ttv-239-field-3`, worktree `server-ttv-239-r3`, from `origin/main` 5fb8a0d. No paired proxy change is needed
(proxy commit 080e1e5c, in the field proxy 2.108.54, already reads `stoppedFor` and the seek answer's time). Diagnosis: meta
`research/diagnosis-ttv239-ac9-round3-2026-12-22.md`. First server commit.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/seek-position.test.js test/net-report-request-demand.test.js \
  test/hls-request-streams.test.js test/loading-wait-wiring.test.js test/early-wait-estimate.test.js \
  test/loading-attempt-failure.test.js test/prebuffer-asks-on-arrival.test.js test/prebuffer-supply-line.test.js \
  test/progress-no-capacity.test.js test/proxy-viewing-advice.test.js test/readiness-gate-callers.test.js \
  test/seek-readiness.test.js
```

The list is `git grep -l` of 2026-12-22 for `seek-position` and `loading/loading.js` in `test/`, plus the test files of the
change.

The test writer adds, from `git grep -l` on 2026-12-22 or later, the existing test files of every shared file the commit
changes (`public/domain/seek-position.js`, `public/components/loading/loading.js`) and lists them here. No check starts a
torrent or a browser: `SeekPosition` runs with function fakes, `inFlightStreamsOf` with a fake `hls`, the net reporter with
the fake transport of `net-report-request-demand.test.js`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-41 | The order of a seek is `stopLoad`, `/seek` answered, one net-report body, `startLoad`; the body has the raised generation and every `STOPPED` stream with `stoppedFor: "seek-restatement"`. A rejected `reportSeek`, a superseded move and a `reset` send no such report and call no `startLoad`; a `move` without `restated` behaves as before. | unit, `test/seek-position.test.js` and `test/net-report-request-demand.test.js` (real `SeekPosition`, real `startNetReporter` and `reportNow`, fake transport and hls) |
| AC-35 | Field (proxy AC-35 reading (4)): after each seek the readiness line's seek-stopped stream fact carries `stoppedFor` with a finite delay; 0 `request-demand-unavailable` after the encode-rate line. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 3).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; tests of AC-41 marked `{ todo: 'AC-41' }`,
       each shown failing for its reason; mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design 2 and 4 as one atomic commit
       `fix(page): report the demand at the seek answer, before loading resumes #ttv-239` with code, tests, `docs/layout.md`,
       this change archived (`openspec archive demand-reported-at-seek-answer`) and its changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `public/domain/seek-position.js` (`restated`): `test/seek-position.test.js` (function fakes) and
      `test/net-report-request-demand.test.js` (real `SeekPosition`, real `startNetReporter` and `reportNow`, fake
      transport and hls); `public/components/loading/loading.js` (the `#seekPosition.move` call passes `restated`):
      `test/loading-wait-wiring.test.js`, which reads the call from the page's source because the call is inside a method
      that needs a browser. Shared-file test classes that must still pass: `test/hls-request-streams.test.js` (the streams
      the report carries) and the files that cut methods out of `loading.js`: `early-wait-estimate`,
      `loading-attempt-failure`, `prebuffer-asks-on-arrival`, `prebuffer-supply-line`, `progress-no-capacity`,
      `proxy-viewing-advice`, `readiness-gate-callers`, `seek-readiness` (all `test/<name>.test.js`).
   2. Out of scope: any other `reportNow()` trigger (the change's out-of-scope list); the proxy's handling of a late
      report (no proxy change); `docs/layout.md` (a sentence, no behaviour).
   3. Depth: the page's state machine and waiting model are not changed; the risk is the order of three calls and which
      moves send a report. High risk (the AC itself): every case of part 3. The `loading.js` wiring is one positive case.
      Nothing touches torrent startup.
2. Types and levels. All unit, `node:test`, one file per command, fakes only (no torrent, no browser, no timers: the reporter's
   interval is mocked):
   1. `node --test test/seek-position.test.js`
   2. `node --test test/net-report-request-demand.test.js`
   3. `node --test test/loading-wait-wiring.test.js`
   The field level is AC-35 reading (4), not repeated here.
3. Case coverage.
   1. Positive: `restated` runs once between `reportSeek` and `startLoad` with the target while `restating` is true
      (AC-41); the real reporter sends one body between the proxy's answer and `startLoad`, with the raised generation and
      `stoppedFor: "seek-restatement"` on every `STOPPED` stream (AC-41); the page passes `reportNow` as `restated` (AC-41).
   2. Negative: a rejected `reportSeek` calls neither `restated` nor `startLoad` and sends no body; a superseded move's late
      answer calls neither, and the later move is the one reported; a `reset` in the window calls neither and sends no body;
      a throwing `restated` ends the window (design 2.1; no spec scenario names it, the design text does).
   3. Boundary: a `move` without `restated` is as before (the spec's own scenario); two moves answered second then first.
   4. Not covered: a `restated` that is not a function (the callback is optional by `?.`; no case in the spec); a move to an
      invalid position (unchanged code, `test/seek-position.test.js` has no case today and none is added here).
4. Rules and exit.
   1. Each new test below fails before the code exists for the reason of its AC, marked `{ todo: 'AC-41' }`: the three
      `seek-position` cases of `restated` (not called, so no call recorded, no late-answer filtering, no rejection), the
      three reporter cases (no body is sent at the answer) and the wiring case (`restated` is absent from the call). The
      cases of a failed seek, a reset and a move without `restated` pass before the code (it never calls `restated`); they
      are guards the mutation pass proves.
   2. Run: `node --test test/seek-position.test.js test/net-report-request-demand.test.js test/loading-wait-wiring.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
5. Review round 1 of server PR 68 (test writer, from the amended spec only).
   1. Case: a failing report at the seek answer does not stop loading (AC-41, spec scenario "A failing report at the seek
      answer does not stop loading"): `test/loading-wait-wiring.test.js`, the page's seek method cut out of the source over
      fakes with the real `SeekPosition` and a `reportNow` that throws; the calls are `stopLoad`, `reportSeek`, `reportNow`,
      `startLoad`, and the error is logged once. Marked `{ todo: 'AC-41' }`; fails before the fix because the throw reaches
      the seek's error handling and `startLoad` is never called.
