# Tasks: poll-read-handed-over (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Branch `fix/ttv-239-field-3`, worktree `server-ttv-239-r3`, from `origin/main` 5fb8a0d. No paired proxy change. Diagnosis:
meta `research/diagnosis-ttv239-ac9-round3-2026-12-22.md`. Fourth server commit.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/prebuffer-supply-line.test.js test/prebuffer-asks-on-arrival.test.js \
  test/loading-attempt-failure.test.js test/progress-no-capacity.test.js test/readiness-gate-callers.test.js \
  test/early-wait-estimate.test.js test/loading-wait-wiring.test.js test/proxy-viewing-advice.test.js \
  test/seek-readiness.test.js
```

The list is `git grep -l` of 2026-12-22 for `loading/loading.js` in `test/`, plus the test files of the change.

The test writer adds the existing test files of every shared file the commit changes
(`public/components/loading/loading.js`) from `git grep -l` on 2026-12-22 or later and lists them here. No check starts a
torrent or a browser: the production methods are cut out of the page, as `prebuffer-supply-line.test.js` does, over a fake
transport.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-44 | Metadata resolving while a poll read is in flight: exactly one progress request is sent for that read, followed by exactly one stats request before the next progress request, and the poll renders nothing after its stop. Stop with no read in flight returns null and the pre-buffer wait reads as today. A handed-over read that fails is handled by the pre-buffer wait's own error handling, with no second request. The existing callers of the poll's return value pass unchanged. | unit, `test/prebuffer-supply-line.test.js` (fake transport) |
| AC-35 | Field: AC-9 (3) as written in the issue: every progress line is followed by one stats line before the next progress line, the line the page stops on excepted. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 3).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-44 cases marked `{ todo: 'AC-44' }`, each
       shown failing for its reason; mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design 2 and 4 as one atomic commit
       `fix(page): hand the first-segment poll's progress read to the pre-buffer wait #ttv-239` with code, tests, this change
       archived (`openspec archive poll-read-handed-over`) and its changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `public/components/loading/loading.js` (`#startTranscodeProgressPoll`'s stop function, `#waitForStart`,
      `#waitForPrebuffer`'s first progress read): `test/prebuffer-supply-line.test.js`, which cuts the page's production
      methods out of the source over a fake transport (precedent: `test/loading-attempt-failure.test.js`). The start wait
      is cut out whole with the production poll, pre-buffer wait, `#showWaitProgress` and `#fetchBufferingStats`; only
      the player's metadata wait (`#ensureVideoReady`), the session and the transport are fakes.
   2. Out of scope: the proxy's handling of the extra read (none); the forecast and the wait texts; a handed-over read that
      fails with an error other than `no-capacity` (the pre-buffer wait's existing failure handling, unchanged, covered by
      `test/progress-no-capacity.test.js` for its own reads); the field reading (AC-35). Other test files that read
      `loading.js` must still pass: `prebuffer-asks-on-arrival`, `loading-attempt-failure` (its poll caller),
      `progress-no-capacity`, `readiness-gate-callers`, `early-wait-estimate`, `loading-wait-wiring`,
      `proxy-viewing-advice`, `seek-readiness`.
   3. Depth: the start wait and the supply row (AC-9 (3)) only; the state machine and HLS delivery are not touched. High
      risk for this AC: every case of part 3. Nothing touches torrent startup: no torrent client, only function fakes.
2. Types and levels: unit over the cut-out production methods, `node:test`, fakes at the transport and session, no timers
   of its own (the page's sleeps run on the next macrotask, as in the file's other cases):
   `node --test test/prebuffer-supply-line.test.js`. The field level is AC-35 reading (6).
3. Case coverage.
   1. Positive: the metadata resolves while the poll's read is held: the calls are one progress request, its supply
      read, then the wait's next progress request and its supply read (AC-44); a pre-buffer wait given no read sends its own
      first progress request and then its supply read.
   2. Negative: the held read fails with `no-capacity` while another proxy may serve: the start wait ends with that failure
      and no second progress request or supply read was made; the stopped poll renders nothing of the handed-over answer.
   3. Boundary: a poll stopped between two reads (from inside its own render) returns null.
   4. Not covered: the handed-over read answering with nothing (the poll treats it as no progress today; the spec names no
      case); a rejection other than `no-capacity` (see out of scope).
4. Rules and exit.
   1. Each case that needs the new code fails before it, marked `{ todo: 'AC-44' }`: two progress requests for one read,
      no rejection from the start wait, `undefined` from the stop function. The cases of the stopped poll's render and of a
      wait given no read pass before the code and are guards the mutation pass proves.
   2. Run: `node --test test/prebuffer-supply-line.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
5. Review round 1 of server PR 68 (test writer, from the amended spec only).
   1. Case: the handed-over read keeps the time the poll asked it (AC-44, spec scenario "The handed-over read keeps the time
      the poll asked it"): `test/prebuffer-supply-line.test.js`, through the production start wait with a held poll read and a
      subtitle answered after the poll asked and before the metadata resolves; the wait must not end on that read, and ends on
      the next read, asked after the answer. Marked `{ todo: 'AC-44' }`; fails before the fix because the wait ends at once
      (it stamps the read with its own later iteration time).
