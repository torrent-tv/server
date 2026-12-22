# Tasks: answer-without-forecast-keeps-held (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Branch `fix/ttv-239-field-4`, worktree `server-ttv-239-r4`, from `origin/main` 189ded6 (server 0.69.12). No paired proxy change
(the contract already says the stub carries no forecast). Diagnosis: meta `research/diagnosis-ttv239-ac35-5-2026-12-22.md`
(case 2, fix 2). Second server commit of round 4, after `wait-text-for-every-reason`.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/waiting-model.test.js test/waiting-screen-readiness.test.js \
  test/readiness-gate.test.js test/waiting-text.test.js test/retired-progress-shapes.test.js test/picture-holds.test.js \
  test/prebuffer-asks-on-arrival.test.js test/prebuffer-supply-line.test.js test/progress-no-capacity.test.js \
  test/readiness-gate-callers.test.js
```

The list is `git grep -l "waiting-model\|WaitingModel\|readiness-gate\|waiting/waiting.js"` over `test/` of 2026-12-22, plus
`waiting-text.test.js` (the overlay's measurements go through it). The test writer re-runs the search for every shared file
the commit changes (`public/domain/readiness-gate.js`, `public/domain/waiting-model.js`,
`public/components/waiting/waiting.js`) on or after that date and lists the result here. Re-run 2026-12-22 by the test
writer: the nine files of the search (`test/picture-holds.test.js`, `test/prebuffer-asks-on-arrival.test.js`,
`test/prebuffer-supply-line.test.js`, `test/progress-no-capacity.test.js`, `test/readiness-gate-callers.test.js`,
`test/readiness-gate.test.js`, `test/retired-progress-shapes.test.js`, `test/waiting-model.test.js`,
`test/waiting-screen-readiness.test.js`) and `test/waiting-text.test.js`: the command above. No check starts a torrent or a
browser.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-49 | A `WaitingModel` holding `{ ready: false, delaySeconds: 107, reason: "minimum-safe-delay", reserveSeconds: 4, operations: [...] }`, updated with the `forecast-running` stub of proxy `forecast-stub.js:21-24`, returns reason `minimum-safe-delay` and the same cushion; the same with `viewer-not-waiting`; a fresh model updated with a stub returns `forecast-not-received`; a forecast after the stub replaces the held one; `playbackReadiness: null` still replaces; `carriesForecast` is true for a forecast of another reason and false for each stub, `null`, `undefined` and a string. | unit, `test/waiting-model.test.js` and `test/readiness-gate.test.js` |
| AC-50 | The overlay given a `MEASURED` event with a forecast and two operations, then one with the stub, keeps both "output path" lines in the rendered text and the text ends with "Playback readiness has not been confirmed"; two stubs in a row log one `[wait-text] kept the forecast` line, and a stub after a forecast logs another; `readinessVerdict` of the stub is `wait` (unchanged). | unit, overlay cut out over a fake document and console, `test/waiting-screen-readiness.test.js` |
| AC-35 | Field (5), restated for round 4 in the issue: after every client line `seek hold: ... reason=forecast-running`, the samples until the next seek hold line keep their output path lines and end with a nonterminal wait text; with no such line in the session the unit checks carry the AC and the reading says so. | end to end on HA |

## Tasks

1. [ ] Planner: this change, from the diagnosis of 2026-12-22 (round 4).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-49 and AC-50 cases marked `{ todo: 'AC-49' }`
       and `{ todo: 'AC-50' }`, each shown failing for its reason; mutation pass on the new tests only.
3. [ ] Implementer (fresh, from the test commit): design 2 to 5 as one atomic commit
       `fix(page): keep the held forecast through an answer that carries none #ttv-239` with code, tests, this change
       archived (`openspec archive answer-without-forecast-keeps-held`) and its changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 3 and 4 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `carriesForecast`, `WaitingModel.update`, and `#onProxyMeasured` with its log line. The handler is cut out as
      `test/waiting-screen-readiness.test.js` does; its imports are arguments, so the harness passes `carriesForecast`, a fake
      `performance` (a clock the test sets) and a fake `console`, and declares `#forecastHeldAt` and `#noForecastSaid`. The
      production `#onFileChosen` and `#onStateChanged` are cut out beside it (the places design 5.1 clears the two fields at;
      the harness of `wait-text-for-every-reason`). The stub is the fixture `test/fixtures/forecast-stub.js`, field for field
      as the proxy makes it.
   2. Out of scope: the seek hold and the buffering poll (change `one-progress-reader-per-wait`); the text of reasons (change
      `wait-text-for-every-reason`); the field reading (AC-35).
   3. Depth: the display of an answer only. The risk is releasing or holding differently: `readinessVerdict` must be the same
      for every input, which the readiness-gate and caller tests already pin.
2. Types and levels: unit, `node:test`, no timers, fakes at the document and the console:
   `node --test test/waiting-model.test.js test/waiting-screen-readiness.test.js test/readiness-gate.test.js`.
3. Case coverage.
   1. Positive: the cases of AC-49 and AC-50 above, the stub taken from proxy `forecast-stub.js:21-24` field for field.
   2. Negative: a forecast with reason `minimum-safe-delay` and a forecast with `ready: true` replace the held one; `null`
      replaces it.
   3. Boundary: a stub as the first answer (nothing held) gives `forecast-not-received` and logs the "no forecast held" line;
      a stub whose `reason` is an unknown string is a forecast (replaces), since only the contract's two reasons are stubs.
   4. Not covered: the real seek hold (one reader per wait is the third change).
4. Rules and exit.
   1. Each new case marked `{ todo: '<AC id>' }` fails before the code for its reason: the stub replaces the held reason or
      the held operations (model, overlay); no `carriesForecast` export; no log line (the run, the reason of the stub, the
      first answer, the three places that clear the held time: file chosen, the state turning to waiting, the model's
      reset). The `null` cases, the replace-by-forecast cases (a forecast of another reason, a ready forecast, an unknown
      reason), the overlay's forecast-answer-not-said case and the stub's verdict case pass before the code and are guards.
   2. Run: `node --test test/waiting-model.test.js test/waiting-screen-readiness.test.js test/readiness-gate.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
