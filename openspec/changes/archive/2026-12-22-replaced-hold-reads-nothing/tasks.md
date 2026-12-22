# Tasks: replaced-hold-reads-nothing (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Branch `fix/ttv-239-field-5`, worktree `server-ttv-239-r5`, from `origin/main` a35b42c (server 0.69.15). No paired proxy
change. Diagnosis: meta `research/diagnosis-ttv239-field5-2026-12-22.md` ("Question 3", "Fix C"). Third server commit of
round 5.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/seek-hold-progress-reader.test.js test/seek-readiness.test.js \
  test/progress-no-capacity.test.js test/readiness-gate-callers.test.js test/loading-wait-wiring.test.js \
  test/prebuffer-supply-line.test.js test/prebuffer-asks-on-arrival.test.js test/loading-attempt-failure.test.js \
  test/early-wait-estimate.test.js test/proxy-viewing-advice.test.js test/picture-holds.test.js
```

The list is `git grep -l "loading/loading.js"` over `test/` of 2026-12-22 (10 files) and `picture-holds.test.js` (the hold's
owner). The test writer re-runs the search for every shared file the commit changes
(`public/components/loading/loading.js`) on or after that date and lists the result here. No check starts a torrent or a
browser: the production methods are cut out of the page over a fake transport and session, as
`test/seek-hold-progress-reader.test.js` does. The harnesses that cut `#readProgressInTurn`
(`test/progress-no-capacity.test.js`, `test/readiness-gate-callers.test.js`, `test/seek-hold-progress-reader.test.js`) run
unchanged against the new default parameter; the test writer says here if one needs a change.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-54 | With the production `#holdSeekUntilReady` and poll over a fake transport and session: the poll's read in flight, seek 1's loop's read queued, seek 2 taking the hold, the poll's read answered: seek 1's loop sends no progress request, logs one `[progress] seek hold read dropped at its turn after <n> ms: its seek is no longer held` line and ends, the next progress request is seek 2's loop's and at most one request is in flight at any time; a read already sent at the takeover ends with its answer and logs no `dropped` line; a read whose loop still holds the seek is sent; a read whose playback epoch changed is dropped; the poll's read is never dropped; a loop that asks with the turn free and loses the hold in the same step sends nothing and logs only the `dropped` line. | unit, `test/seek-hold-progress-reader.test.js` (fake transport, session, clock) |
| AC-35 | Field reading added for round 5 (issue, AC-35 (14)): in a window with two seek intents inside the first seek's hold, every `[progress] seek hold read got its turn after <n> ms` line has an ask time (line time less `<n>`) after the last `seek intent` line before it, and a read asked before that `seek intent` that was still waiting has a `dropped` line. Field check 5: `got its turn after 599 ms` at 34.423, asked 33.824, before the `seek intent` of 34.134. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 5).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-54 cases marked `{ todo: 'AC-54' }`, each
       shown failing for its reason; mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design 3 as one atomic commit
       `fix(page): send no progress read for a seek hold that a later seek took #ttv-239` with code, tests, this change
       archived (`openspec archive replaced-hold-reads-nothing`) and its changeset (`fix`).
4. [x] Reviewer: one reviewer, every lens; design 3.1 and 3.2 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only. All cases are in
`test/seek-hold-progress-reader.test.js`, over the production `#holdSeekUntilReady`, `#showBuffering` and
`#readProgressInTurn` cut out of the page with the fake session, transport and clock of that file (one additive harness
method, `newPlayback()`, raises the playback epoch). `todo` marks the cases that fail on `a35b42c`; the three unmarked
cases pass there and guard what the change must keep.

| # | case | marker | fails today because |
|---|---|---|---|
| 1 | poll's read in flight, seek 1's loop queued, seek 2 takes the hold and its loop starts, poll answered at fake time +599 ms: 2 progress requests in all (the poll's and seek 2's), never more than one in flight, both loops and the poll ended, one stats read (the poll's), exactly one line `[progress] seek hold read dropped at its turn after 599 ms: its seek is no longer held` | `todo: AC-54` | 3 progress requests: the replaced loop sent one |
| 2 | seek 1's read already sent and unanswered, seek 2 takes the hold: after the answer seek 2's first request is the second request, no stats read, no `dropped` line | none (guard) | |
| 3 | a loop that still holds the seek, queued behind the poll's read: it is sent (2 requests), `got its turn after 200 ms`, no `dropped` line | none (guard) | |
| 4 | the playback epoch changes while the read waits: no request at the turn (1 in all), one `dropped` line, the loop ends | `todo: AC-54` | the loop sent a request |
| 5 | the poll asks with the turn free and a seek takes the hold in the same step: the poll's request is sent, no `dropped` line | none (guard) | |
| 6 | a loop asks with the turn free and loses the hold in the same step: 0 requests, the loop ends, the only `[progress]` line is `... dropped at its turn after 0 ms: its seek is no longer held` | `todo: AC-54` | one request was sent and no `dropped` line |

Mutation (test writer, against a prototype of design 3 in a scratch copy, not committed): killed: the check before the turn
instead of after; the poll dropped by default; the check only for a read that waited; the epoch ignored; the dropped read
still sending; the line without `at its turn`; the waited time not carried; the dropped read leaving the turn taken. One
mutant (the loop not ending on `superseded`) is equivalent: the existing `if (!current()) break;` after the `catch` ends it,
as design 3.2 says.

The harnesses that cut `#readProgressInTurn` (`progress-no-capacity.test.js`, `readiness-gate-callers.test.js`) run
unchanged on `a35b42c` and on the prototype with the new default parameter; no change to them. Shared files of the commit
(`git grep -l "loading/loading.js"` of 2026-12-22): the ten files of the pass/fail command, `seek-hold-progress-reader.test.js`
among them, plus `picture-holds.test.js`; all pass on `a35b42c` and on the prototype.
