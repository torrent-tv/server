# Tasks: audio-waits-reported (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Branch `fix/ttv-239-field-3`, worktree `server-ttv-239-r3`, from `origin/main` 5fb8a0d. Paired proxy change:
`proxy/openspec/changes/audio-waits-placed` (AC-36; this change merges after the add-on release carrying that commit).
Diagnosis: meta `research/diagnosis-ttv239-ac9-round3-2026-12-22.md`. Second server commit.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/hls-request-streams.test.js test/net-report-request-demand.test.js \
  test/proxy-transport-request-demand.test.js test/request-demand.test.js
```

The list is `git grep -l` of 2026-12-22 for `request-demand.js` in `test/`.

The test writer adds the existing test files of every shared file the commit changes (`public/domain/request-demand.js`)
from `git grep -l` on 2026-12-22 or later. No check starts a torrent or a browser: a fake `hls`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-37 | `inFlightStreamsOf` sends `WAITING_INIT_PTS` (with `sn` 0 and the entry's age) and `WAITING_TRACK` as they are, with no `stoppedFor`; `KEY_LOADING`, `FRAG_LOADING_WAITING_RETRY` and `NOT_A_STATE` as `OTHER`. The existing test that expected the two names as `OTHER` is changed. | unit, `test/hls-request-streams.test.js` |
| AC-36 | Proxy: the forecast places both states. | proxy change `audio-waits-placed` |
| AC-35 | Field: reading (1), 0 `request-release-unavailable` after the encode-rate line; the audio stream fact names its state. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 3).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-37 cases marked `{ todo: 'AC-37' }`, each
       shown failing for its reason; mutation pass on the new and changed tests only.
3. [x] Implementer (fresh, from the test commit): design 2 and 4 as one atomic commit
       `fix(page): name the audio stream's waits #ttv-239` with code, tests, docs, this change archived
       (`openspec archive audio-waits-reported`) and its changeset (`fix`).
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase after the add-on release carrying proxy `audio-waits-placed`; release App publishes;
       infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `public/domain/request-demand.js` (`WIRE_STATES`, read by `inFlightStreamsOf`): tests in
      `test/hls-request-streams.test.js`. Shared-file test classes that must still pass: `test/net-report-request-demand.test.js`
      (the report carries the streams), `test/proxy-transport-request-demand.test.js`, `test/request-demand.test.js` (the
      ledger in the same file).
   2. Out of scope: the proxy's placing of the two states (proxy change `audio-waits-placed`, AC-36); `docs/layout.md` (a
      sentence); `KEY_LOADING` and `FRAG_LOADING_WAITING_RETRY` stay `OTHER` (the change's out-of-scope list), and a case
      keeps that so.
   3. Depth: the wire set is a closed list read by the proxy; the waiting model and the forecast are not touched. Low risk:
      the positive case of each name, the exact entry of one, and a negative per unlisted name.
2. Types and levels: unit, `node:test`, a fake `hls` object, no torrent and no browser:
   `node --test test/hls-request-streams.test.js`. The field level is AC-35 reading (1).
3. Case coverage.
   1. Positive: `WAITING_INIT_PTS` with `sn` 0 and its release age is sent whole; `WAITING_TRACK` is sent by name (AC-37).
   2. Negative: `KEY_LOADING`, `FRAG_LOADING_WAITING_RETRY` and `NOT_A_STATE` stay `OTHER` (the existing cases, the two
      names removed from their list); both new names carry no `stoppedFor` when a reason is given (AC-37).
   3. Boundary: `sn` 0 (the spec's own value; the existing case "fragment number 0 is a valid number" covers the main
      stream). Not covered: the new names on the main stream (one code path, `streamOf`, for both streams).
4. Rules and exit.
   1. Each new test fails before the code exists, marked `{ todo: 'AC-37' }`: the name arrives as `OTHER`. The changed list of
      the existing `OTHER` test drops the two names and still passes.
   2. Run: `node --test test/hls-request-streams.test.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
