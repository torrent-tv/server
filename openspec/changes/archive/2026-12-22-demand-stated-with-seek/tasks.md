# Tasks: demand-stated-with-seek (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Branch `fix/ttv-239-field-5`, worktree `server-ttv-239-r5`, from `origin/main` a35b42c (server 0.69.15). No paired proxy
change (proxy 2.108.58 stays). Diagnosis: meta `research/diagnosis-ttv239-field5-2026-12-22.md` ("Question 2", "Fix B",
open assumptions 2 and 3). Second server commit of round 5.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/seek-position.test.js test/net-report-request-demand.test.js \
  test/loading-wait-wiring.test.js test/early-wait-estimate.test.js test/loading-attempt-failure.test.js \
  test/prebuffer-asks-on-arrival.test.js test/prebuffer-supply-line.test.js test/progress-no-capacity.test.js \
  test/proxy-viewing-advice.test.js test/readiness-gate-callers.test.js test/seek-hold-progress-reader.test.js \
  test/seek-readiness.test.js test/torrent-session-report-seek.test.js
```

The list is `git grep -l` of 2026-12-22 over `test/` for `seek-position` (3 files) and `loading/loading.js` (10 files). The
test writer adds the test file for `TorrentSession.reportSeek` and re-runs the search for every shared file the commit changes
(`public/domain/seek-position.js`, `public/components/loading/loading.js`) on or after that date. No check starts a torrent
or a browser: `SeekPosition` runs with function fakes, the net reporter with the fake transport of
`test/net-report-request-demand.test.js`, `TorrentSession.reportSeek` over a fake transport, the page's seek method cut out
of `loading.js` as `test/loading-wait-wiring.test.js` does.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-53 | After a seek, no progress request of the new generation reaches the transport before a net report of that generation: the order is `/seek(N)`, `net-report(N)` (generation N, each `STOPPED` stream `stoppedFor: "seek-restatement"`), `progress(N)`, on the session branch and on the source-playback branch of `reportSeek`; the report at the answer still precedes `startLoad`; a superseded move and a failed `reportSeek` have sent their announcement; a throwing `announced` ends the window and leaves no unhandled rejection; the page passes `announced` calling `reportNow`, logs `seek announced: net report sent with the /seek to <s>s, generation <g>`, and a throwing `reportNow` is caught and logged while loading restarts; a `move` without `announced` is as before. | unit, `test/seek-position.test.js`, `test/net-report-request-demand.test.js`, `test/loading-wait-wiring.test.js` and a new file for `reportSeek` (fakes only) |
| AC-35 | Field readings added for round 5 (issue, AC-35 (13) and (15)): after each client `seek intent` line a `[torrent-tv] net-report` line and a `seek announced:` line before the first progress request of that generation; in the proxy log after each `[dc] POST .../seek` line a `[dc] POST .../net-report` line before the first `[dc] GET .../progress?...generation=<g>` of the generation it raised; 0 `playback readiness` lines with `delaySeconds: null` after the encode-rate line; the count of `request-demand-unavailable` lines whose progress request carries a `generation=` below the viewer's current one (assumption A3). Field check 5: a `delaySeconds: null` line at 16:29:34.601 (the read at 34.456 came before the report at 34.614). | end to end on HA |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22 (round 5).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-53 cases marked `{ todo: 'AC-53' }`, each
       shown failing for its reason; mutation pass on the new tests only.
3. [x] Implementer (fresh, from the test commit): design 3 as one atomic commit
       `fix(page): state the demand of a new viewing with its seek #ttv-239` with code, tests, `docs/layout.md`, this change
       archived (`openspec archive demand-stated-with-seek`) and its changeset (`fix`). First step: run the two-session case of
       assumption A2 against `reportSeek` and report what the list is.
4. [x] Reviewer: one reviewer, every lens; design 3.1 and 3.3 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only. Fakes only: `SeekPosition` over
function fakes, the real net reporter over a fake transport, `TorrentSession.reportSeek` over a fake transport, the page's
`#moveToPosition` cut out of `loading.js`. Every case marked `todo: AC-53` fails on `a35b42c` because `announced` does not
exist; the unmarked case passes there and guards `move` without it.

`test/seek-position.test.js` (unit, function fakes)

| # | case | marker |
|---|---|---|
| 1 | `announced(target)` runs in the synchronous step of `move`: the calls are `stopLoad`, `reportSeek begins`, `announced` (with `restating` true) before `move` returns its promise; after the answer `restated`, `startLoad`; window ends | `todo` |
| 2 | two moves answered second then first: `announced` for 100 and 500, `restated` and `startLoad` for 500 only | `todo` |
| 3 | `reportSeek` rejects: `announced` called once before the rejection, the move rejects with that error, `restating` false | `todo` |
| 4 | `announced` throws and `reportSeek` rejects later: the move rejects with the throw, `restating` false, the later rejection is not unhandled (a `process` listener sees none) | `todo` |
| 5 | no `announced`: `stopLoad`, `reportSeek`, `restated`, `startLoad`, `restating` true to the last | none (guard) |

`test/net-report-request-demand.test.js` (the existing `seekRig`, now also giving `raiseGeneration`; real `SeekPosition`,
real reporter, fake transport and fake hls)

| # | case | marker |
|---|---|---|
| 6 | list `stopLoad`, `/seek(2)`, `net-report`, `progress(2)` (next microtask), `net-report` (at the answer), `startLoad`; both reports carry generation 2 | `todo` |
| 7 | the report sent with the `/seek` (before the answer) has `STOPPED` video and audio streams, each `stoppedFor: "seek-restatement"` | `todo` |
| 8 | two moves answered second first: reports of generations 2, 3 and then 3 at the later answer; only `startLoad(500)` | `todo` |
| 9 | `reportSeek` fails: one report sent, list `stopLoad`, `net-report`, nothing restarted | `todo` |

`test/torrent-session-report-seek.test.js` (new; production `TorrentSession.reportSeek` and `SeekPosition.move` with
`announced: reportNow`, real reporter, a fake transport that records every `fetch`)

| # | case | marker |
|---|---|---|
| 10 | session branch: before any answer the list is `/seek(1)` (POST to `/api/transcode-sessions/on-screen/seek`) then `net-report(1)`; after the answer a second `net-report(1)`; calls `stopLoad`, `startLoad` | `todo` |
| 11 | source-playback branch (`prepareProxyPlaybackPlan` over a fake transport): POST to `reportPath` with `seek: true`, then `net-report(1)` to the same path, before any answer; a second report at the answer | `todo` |
| 12 | a real `fetchActiveTranscodeProgress` asked in the next microtask follows: `/seek(1)`, `net-report(1)`, `progress(1)`, `net-report(1)` | `todo` |
| 13 | two sessions in the map (assumption A2): the list is `lingering:/seek(1)`, `on-screen:net-report(1)`, `on-screen:/seek(1)`, `on-screen:net-report(1)` (the report goes between the two `/seek` requests; this is the order the implementer's first step reports) | `todo` |
| 14 | the on-screen `/seek` answered 500: `/seek(1)`, `net-report(1)` sent, the move rejects with `Seek request failed (500)`, `startLoad` not called | `todo` |

`test/loading-wait-wiring.test.js` (page method cut out of `loading.js`; helper `seekingPage` takes an optional session)

| # | case | marker |
|---|---|---|
| 15 | the existing "a failing report at the seek answer" case, restated for the new behaviour: both `reportNow` calls throw; calls `stopLoad`, `reportSeek`, `reportNow`, `reportNow`, `startLoad`; one `[torrent-tv][seek] report with the seek failed: ...` and one `... report at the seek answer failed: ...` line | `todo` |
| 16 | the page announces before the answer: after `move(30.5)` the calls are `stopLoad`, `reportSeek`, `reportNow`; one line `seek announced: net report sent with the /seek to 30.5s, generation 4` (`viewGeneration` of the fake session); after the answer `reportNow`, `startLoad`, still one such line | `todo` |
| 17 | only the announcement's `reportNow` throws: one `report with the seek failed` line, no `seek announced` line, loading restarts, no `report at the seek answer failed` line | `todo` |

Mutation (test writer, against a prototype of design 3 in a scratch copy, not committed): killed: `announced` after the
await; no catch on the early promise; `announced` outside the restating window; `announced` before `reportSeek`; the page's
`announced` sending nothing, logging a wrong generation, logging nothing, and not catching; `restated` removed. One mutant
(announced skipped for a superseded move) is equivalent: the revision is always current in the synchronous step.

Shared files of the commit (`git grep -l` of 2026-12-22): `seek-position` in `loading-wait-wiring`,
`net-report-request-demand`, `seek-position`; `loading/loading.js` in the ten files of the pass/fail command; all pass on
`a35b42c` and on the prototype. The new `torrent-session-report-seek.test.js` is added to the command above.
