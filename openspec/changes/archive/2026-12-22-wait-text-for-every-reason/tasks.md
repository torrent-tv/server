# Tasks: wait-text-for-every-reason (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Branch `fix/ttv-239-field-4`, worktree `server-ttv-239-r4`, from `origin/main` 189ded6 (server 0.69.12). No paired proxy change.
Diagnosis: meta `research/diagnosis-ttv239-ac35-5-2026-12-22.md` (case 1, fix 1). First server commit of round 4.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/waiting-text.test.js test/waiting-screen-readiness.test.js \
  test/waiting-model.test.js test/subtitle-start.test.js test/prebuffer-supply-line.test.js
```

The list is `git grep -l "waiting-text.js\|formatWaitingText\|waiting/waiting.js"` over `test/` of 2026-12-22. The test writer
re-runs that search for every shared file the commit changes (`public/domain/waiting-text.js`,
`public/components/waiting/waiting.js`) on or after that date and lists the result here. Re-run 2026-12-22 by the test writer:
the same five files (`test/prebuffer-supply-line.test.js`, `test/subtitle-start.test.js`, `test/waiting-model.test.js`,
`test/waiting-screen-readiness.test.js`, `test/waiting-text.test.js`). No check starts a torrent or a
browser: the overlay's handler is cut out of the page over a fake document and console, as
`test/waiting-screen-readiness.test.js` does.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-48 | `formatWaitingText({ readinessReason })` for `init-size-unavailable`, `run-open-unavailable`, `encoder-input-path-unknown`, `forecast-running`, `encode-rate-unavailable`, `download-schedule-unavailable`, `cushion-exceeds-storage`, `download-slower-than-playback` and an invented `not-a-known-reason` ends with "Playback readiness has not been confirmed" (the last two named reasons still name no disk); the 13 reasons that keep an entry keep their text; `readinessUnavailable: true` keeps "This proxy needs an update before playback can start"; a finite `etaSeconds` keeps its text; no input gives "Required playback measurements are unavailable". The overlay given a `MEASURED` event with `{ ready: false, reason: "not-a-known-reason" }` twice in one wait logs one `[wait-text]` line; a second reason adds one; a new wait logs the first again. | unit, `test/waiting-text.test.js` and `test/waiting-screen-readiness.test.js` (cut-out handler, fake console) |
| AC-35 | Field (5), restated for round 4 in the issue: 0 samples of the default text in the whole session, before and after the rate; each `[wait-text]` line of the client log names a reason that the proxy's `playback readiness` lines of the same window also show. | end to end on HA |

## Tasks

1. [ ] Planner: this change, from the diagnosis of 2026-12-22 (round 4).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-48 cases marked `{ todo: 'AC-48' }`, each
       shown failing for its reason; mutation pass on the new and changed tests only.
3. [ ] Implementer (fresh, from the test commit): design 2 and 3 as one atomic commit
       `fix(page): show a wait that is not confirmed for a reason with no text #ttv-239` with code, tests, this change
       archived (`openspec archive wait-text-for-every-reason`) and its changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 2.1 (13 entries) and 4.1 against the diff and `git grep`.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Open question (for the coordinator, not the owner)

Design 2.4.3: the proxy's open change `forecast-shared-resources` states what the server does with `encode-rate-unavailable`
and with an unmapped reason (`tasks.md:186-189`, `:227-233`, `design.md:570-572`). Rule 3 says it changes in the same task, in
the proxy repository; `commit-changesets` refuses a commit that holds only OpenSpec files. Where that edit is committed is the
coordinator's decision.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `formatWaitingText`'s last line, `hasReasonText`, and `#onProxyMeasured`'s log line. The handler is cut out
      of the page as `test/waiting-screen-readiness.test.js` does; its imports are passed as arguments, so the harness
      passes `hasReasonText`, `UNCONFIRMED_TEXT` and a fake console. A new wait is made by the production
      `#onFileChosen` and `#onStateChanged`, cut out beside it (the two places design 2.3 empties the set at); the harness
      declares the field `#unmappedReasonsSaid`.
   2. Out of scope: the answer that carries no forecast (`answer-without-forecast-keeps-held`); the proxy's reasons; the
      field reading (AC-35).
   3. Depth: one function and one log line; the risk is a changed text for a reason that kept its entry (the 13) and the
      default text surviving through another path (`#onBuffer` also reads the model's reason).
2. Types and levels: unit, `node:test`, no timers, fakes at the document and the console:
   `node --test test/waiting-text.test.js test/waiting-screen-readiness.test.js`.
3. Case coverage.
   1. Positive: each reason of AC-48 gives the new last line; each of the 13 keeps its text (table-driven from the list
      in the spec); the overlay logs once for two identical events.
   2. Negative: no input gives the default text; `hasReasonText` is false for the two removed keys and an invented one.
   3. Boundary: `readinessUnavailable` and a finite `etaSeconds` win over the reason; a missing `readinessReason` is
      `forecast-not-received`; a reason that is a ready answer's (`trajectory-safe-now`) logs nothing, nor a reason under `readinessUnavailable`
      (the line is said only when the overlay shows the fallback text; review round 1 of server PR 69).
   4. Restated existing cases, all marked `{ todo: 'AC-48' }`: the case at `test/waiting-text.test.js:5-10` takes
      `link-rate-unavailable`, a reason that still has its text; the case at `:68-70` loses its
      `download-schedule-unavailable` half, which is now the case of the two removed reasons; the case at `:73-78` expects
      the new last line and keeps its "names no disk" half; the case of the ready answer's reason (`test/waiting-screen-readiness.test.js`)
      now expects no line (review round 1 of server PR 69). New in that round, marked `{ todo: 'AC-48' }`: a reason with no text under
      `readinessUnavailable` says nothing; it fails before the code because the line is logged. The title of the case at
      `test/waiting-text.test.js:153` says what it checks: the unavailable text is never shown.
4. Rules and exit.
   1. Each new case marked `{ todo: 'AC-48' }` fails before the code for its reason: the default text (the unknown, removed
      and room reasons, and the sweep over every input), no `hasReasonText` and no `UNCONFIRMED_TEXT` export, no log line
      (the once-per-reason cases, the ready answer's reason, both new-wait cases). The cases of the 13 kept texts, of the
      precedence of `readinessUnavailable` and of a finite estimate, of a missing reason, of a reason with its own text not
      said, and the restated case of `link-rate-unavailable` pass before the code and are guards.
   2. Run: `node --test test/waiting-text.test.js test/waiting-screen-readiness.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
