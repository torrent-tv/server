# Tasks: seek-restore-owns-its-move (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Branch `fix/ttv-239-field-5`, worktree `server-ttv-239-r5`, from `origin/main` a35b42c (server 0.69.15). No paired proxy
change. Diagnosis: meta `research/diagnosis-ttv239-field5-2026-12-22.md` ("Question 1", "Fix A"). First server commit of
round 5.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/seek-restart-own-move.test.js test/forward-buffer.test.js \
  test/hls-player-request-streams.test.js test/media-failure.test.js test/restart-hls-load.test.js \
  test/start-level.test.js test/stopped-with-media-held.test.js test/track-buffers.test.js \
  test/loading-wait-wiring.test.js test/seek-position.test.js
```

The list is `git grep -l "hls-player.js"` over `test/` of 2026-12-22 (7 files), the files that cut the page's seek method
(`loading-wait-wiring.test.js`) and `SeekPosition` (`seek-position.test.js`), and the new file (its name is the test
writer's to settle). The test writer re-runs the search for every shared file the commit changes
(`public/domain/hls-player.js`) on or after that date and lists the result here. No check starts a torrent or a browser:
the production `createHlsPlayer` runs over a fake hls.js instance and a fake `HTMLVideoElement`, and the page's seek
methods are cut out of `loading.js` over a fake session, as `test/loading-wait-wiring.test.js` does.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-52 | A seek made through the time bar sends one `/seek`: with the production `createHlsPlayer` over a fake hls.js and a fake video element whose `currentTime` setter rounds to whole microseconds, and the page's `#moveToPosition` and `#reportSeekIntent` over a fake session, a control request at 3104.4592893 s, its answer and 400 ms of fake time leave `reportSeek` called once, the second `seeking` answered by `wasOwnMove` with `restarted loading at the seek target 3104.5s` and logged `— not reported as a seek`; the restart's line is `[torrent-tv][hls] seek restart: position set to <s>s, the element was at <t>s`; an element already at the target gets no record; a restart that waits for `loadedmetadata` records when it assigns; the record excuses one `seeking`, and a `seeking` further than 0.01 s away is reported; the rebuild path keeps its line and its record. | unit, new test file (fake hls.js, fake video, fake clock) |
| AC-35 | Field reading added for round 5 (issue, AC-35 (12)): per driver seek click one `seek intent` client line and one `[dc] POST .../seek body=<n> bytes` line in the proxy log; every `seek restart:` line is followed by `... — not reported as a seek`. Field check 5: two `seek intent` lines and two `/seek` for one click. | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 5).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-52 cases marked `{ todo: 'AC-52' }`, each
       shown failing for its reason; mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design 3 as one atomic commit
       `fix(page): own the position a seek restart assigns #ttv-239` with code, tests, this change archived
       (`openspec archive seek-restore-owns-its-move`) and its changeset (`fix`).
4. [x] Reviewer: one reviewer, every lens; design 3.1 and 3.2 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only. New file
`test/seek-restart-own-move.test.js`; the production `createHlsPlayer` runs over a fake hls.js (events kept, other methods
recorded no-ops) and a fake `HTMLVideoElement` that keeps `currentTime` in whole microseconds and fires one `seeking` for each
assignment; the page's `#moveToPosition` and `#reportSeekIntent` are cut out of `loading.js` over a fake session, the
production `SeekPosition` and a fake clock. `todo` marks the cases that fail on `a35b42c`; the two unmarked cases pass there
and guard what the change must keep.

| # | case | marker | fails today because |
|---|---|---|---|
| 1 | `seekTo(3104.4592893)` on an element at 12.25 s logs exactly `[torrent-tv][hls] seek restart: position set to 3104.4592893s, the element was at 12.25s` and no `after recovery` line | `todo: AC-52` | the line is `position restored to 3104.5s after recovery` |
| 2 | a `seeking` fired by that assignment is answered by `wasOwnMove` with `restarted loading at the seek target 3104.5s` (the record exists before the assignment) | `todo: AC-52` | `wasOwnMove` answers `null` |
| 3 | an element already at the target: no assignment, no record, no `seek restart` line, `stopLoad` and `startLoad(target)` still run | none (passes today, guard) | |
| 4 | element at `readyState` 0: nothing assigned and `wasOwnMove` is `null` before `loadedmetadata`; after it one assignment and one answer with the reason | `todo: AC-52` | `wasOwnMove` answers `null` after the assignment |
| 5 | the record excuses one `seeking`: the first `wasOwnMove` answers the reason, the second `null` | `todo: AC-52` | the first answer is `null` |
| 6 | a `seeking` 0.0101 s above or below the target is not excused and the record stays for the one on the target | `todo: AC-52` | the one on the target is not answered |
| 7 | the record ends at `playing`; a later restart records again | `todo: AC-52` | the restart records nothing |
| 8 | rebuild path (`error` event on the element, `recoverMediaError`, element back at zero): line `position restored to 1189.2s after recovery`, no `seek restart` line, the rebuild's reason answered twice and within the start tolerance | none (passes today, guard) | |
| 9 | whole chain: a control request at 3104.4592893 s, the time bar's own assignment, the session's answer and 400 ms of fake time leave `reportSeek` called once (field: twice), one `seek intent` line, one `restarted loading at the seek target 3104.5s (3104.5s) — not reported as a seek` line and one `seek restart` line whose second value is the element's own 3104.459289 | `todo: AC-52` | `reportSeek` is called twice, the second with 3104.459289 |
| 10 | after the chain of 9 a person's second `seeking` at the same place is reported once its debounce (`SEEK_REPORT_DEBOUNCE_MS`, read from `loading.js`) has passed, not before | `todo: AC-52` | `reportSeek` was already called twice before the person's seek |

Mutation (test writer, against a prototype of design 3 in a scratch copy, not committed): 10 mutants killed (no record made;
record after the assignment; record at the call even when nothing is assigned; record not consumed; range widened to 0.0101
and to 1 s; line says `after recovery`; line shows rounded values; the rebuild's call given the seek's record; record with
an age bound instead of ending at `playing`). Nothing survived.

Shared files of the commit (`git grep -l "hls-player.js"` of 2026-12-22): `forward-buffer`, `hls-player-request-streams`,
`media-failure`, `restart-hls-load`, `start-level`, `stopped-with-media-held`, `track-buffers` (as in the pass/fail command);
they pass on `a35b42c` and on the prototype. `loading-wait-wiring.test.js` and `seek-position.test.js` are listed for the
page's seek method and `SeekPosition`.
