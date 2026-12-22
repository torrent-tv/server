# Tasks: live-request-key-kept (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Branch `fix/ttv-239-field-3`, worktree `server-ttv-239-r3`, from `origin/main` 5fb8a0d. Paired proxy change:
`proxy/openspec/changes/identity-cut-removed` (AC-43; this change merges after the add-on release carrying that commit:
proposal, "Order"). Diagnosis: meta `research/diagnosis-ttv239-ac9-round3-2026-12-22.md`. Third server commit.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/request-demand.test.js test/net-report-request-demand.test.js \
  test/proxy-transport-request-demand.test.js test/hls-request-streams.test.js
```

The list is `git grep -l` of 2026-12-22 for `request-demand.js` in `test/`.

The test writer adds the existing test files of every shared file the commit changes (`public/domain/request-demand.js`)
from `git grep -l` on 2026-12-22 or later. No check starts a torrent or a browser: the ledger with plain values.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-42 | 100 distinct keys opened within 30 s, all live: 100 unique ids, a second request of the first key is `#2`, the snapshot's `cut` has no `identity` member, `open` holds 64 and `cut.open` is 36. A key whose records left the window restarts at `#1`; a key with a record in the window keeps counting while 100 other keys come and go; `reset()` forgets all. The test that expected `identity: true` is replaced; every `cut` expectation drops `identity`. | unit, `test/request-demand.test.js` (and the files that carry `cut`: `net-report-request-demand.test.js`, `proxy-transport-request-demand.test.js`) |
| AC-43 | Proxy: a report without `cut.identity` is read. | proxy change `identity-cut-removed` |
| AC-35 | Field: reading (1), 0 `request-demand-invalid` after the encode-rate line; 0 `ids may repeat` lines in the client log. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 3).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-42 cases marked `{ todo: 'AC-42' }`, each
       shown failing for its reason; mutation pass on the new and changed tests only.
3. [x] Implementer (fresh, from the test commit): design 2 and 4 as one atomic commit
       `fix(page): keep a request's number while it is in the report window #ttv-239` with code, tests, the edits of the open
       change `request-demand-report` (design 2.5), this change archived (`openspec archive live-request-key-kept`) and its
       changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase after the add-on release carrying proxy `identity-cut-removed`; release App publishes;
       infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `public/domain/request-demand.js` (`RequestDemand`: `open`, `#forget`, `snapshot`, `reset`, the cut log line):
      `test/request-demand.test.js`; the files that carry `cut`: `test/net-report-request-demand.test.js` (a new
      reporter's cleared ledger) and `test/proxy-transport-request-demand.test.js` (a WebRTC transport's snapshot, the
      long session, the many live paths). Shared-file test class that must still pass: `test/hls-request-streams.test.js`.
   2. Out of scope: the proxy's reading of a `cut` (proxy change `identity-cut-removed`, AC-43); the lists' own bounds
      (unchanged, their existing cases keep running with the new `cut` shape); the edits of the open change
      `request-demand-report` and `docs` (text, no behaviour).
   3. Depth: the ledger decides the request ids the proxy joins its forecast on; a repeated id makes the proxy refuse the
      report. High risk: every case of part 3.
2. Types and levels: unit, `node:test`, plain values with the ledger's own clock argument (no timers, no network, no
   torrent): `node --test test/request-demand.test.js`; the two files that carry `cut` run the same way. The field level
   is AC-35 reading (1) (0 `request-demand-invalid`, 0 `ids may repeat`).
3. Case coverage.
   1. Positive: 100 keys live at once get 100 distinct ids and the first key's next request is `#2`; the report's `cut` of
      them is the lists' own (`open` 64, `cut.open` 36) with no `identity` member; a key with a record in the window keeps
      counting while 100 other keys open and close; live keys in both lists with no list cut give a cut of zero (AC-42).
   2. Negative: a key whose records all left the window starts at `#1` (opened and closed at 0, reopened at 40 s); no line
      says `ids may repeat` (AC-42).
   3. Boundary: a key's last record closed at 1 s is still counted at 31 s (window edge, inclusive as the existing list
      rule) and not at 31.001 s; a key with an open request is not forgotten after five windows; `reset()` forgets 100
      live keys.
   4. Changed existing cases: every `cut` expectation drops `identity` (`NO_CUT` and the literal cuts); the case that
      expected `identity: true` is replaced by the first three positive cases; the identity-warning case is replaced by the
      no-line case. Cases that now fail before the code are marked `{ todo: 'AC-42' }`.
   5. Not covered: the reset case cannot fail on `reset()` alone, because `open` forgets every key with no record and a
      reset empties the records; the mutation pass found that mutant equivalent.
4. Rules and exit.
   1. Each new case that needs the new code fails before it, marked `{ todo: 'AC-42' }`: the second request of the first
      key repeats `#1`, the cut carries `identity`, a forgotten key continues at `#2`. The long-open-key and reset cases pass
      before the code and are guards the mutation pass proves.
   2. Run: `node --test test/request-demand.test.js test/net-report-request-demand.test.js
      test/proxy-transport-request-demand.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
