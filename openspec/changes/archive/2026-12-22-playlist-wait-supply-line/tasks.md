# Tasks: playlist-wait-supply-line (torrent-tv/meta#239, field check of 2026-12-22)

Branch `fix/ttv-239-wait-reports`, worktree `server-ttv-239`, from `origin/main` 430e692 (0.69.5). Independent of the
proxy changes; a second commit of the same branch, after `stopped-for-seek-reported`.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/prebuffer-supply-line.test.js test/playlist-wait-state.test.js
```

No check starts a torrent or a browser: the production methods are cut out of `loading.js` as
`test/prebuffer-supply-line.test.js` does, with a fake transport and session.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-34 | The playlist wait reads the supply line after each progress read. With a fake transport (playlist 202 twice, then a segment; distinct progress answers; stats answers that differ per request), `waitForHlsPlaylist` wired to the production `#showWaitProgress` with `#activeFileIndex` -1 and file index 3 being opened: each progress request is followed by exactly one `/api/sources/<key>/stats?fileIndex=3` before the next progress request or the playlist request that ends the wait, and the render follows its stats read. The same handler serves the first-segment poll with the same sequence. A failing stats request leaves the previous answer, the progress is still rendered and the wait ends normally. File index -1 or `undefined`: no stats request, progress rendered. The existing cases of the two files pass unchanged. | `test/prebuffer-supply-line.test.js`, `test/playlist-wait-state.test.js` |
| AC-9.3 | Field, within proxy AC-35: in the page log, between the session opening and the start, every `[dc-load] .../progress` line is followed, before the next progress line, by exactly one `[dc-load] .../stats?fileIndex=0` line; the progress line the page stops on at the start may have none. | proxy change `forecast-inputs-known` AC-35 (6) |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22.
2. [x] Test writer (fresh, skill `writing-tests`): AC-34 cases marked `{ todo: 'AC-34' }`, each shown failing for its
       reason (the playlist wait's progress has no stats read now); mutation pass on the new cases only.
3. [x] Implementer (fresh, from the test commit): design 2, removing the `todo` markers; one atomic commit
       `fix(page): read the supply line after the playlist wait's progress read #ttv-239` with the code, the JSDoc of
       `torrent-session.js:588` and `:878`, this change archived (`openspec archive playlist-wait-supply-line`) and the
       changeset.
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.
6. [ ] Field: within proxy AC-35.

## Test plan

Written by the test writer (skill `writing-tests`).

1. Scope and risk.
   1. In scope: `#showWaitProgress` and `#fetchBufferingStats` of `public/components/loading/loading.js` (cut out of the
      page as `test/prebuffer-supply-line.test.js` does) together with `waitForHlsPlaylist` of
      `public/domain/torrent-session.js`, tested in `test/prebuffer-supply-line.test.js`.
   2. Out of scope: the `onTranscodeProgress` wiring line at `loading.js:5591` (inside `#playWithProxyTranscode`, which
      cannot be cut out; its field fact is proxy AC-35 (6)); the JSDoc changes; the prebuffer loop (existing tests);
      `test/playlist-wait-state.test.js` (its cases do not use `onProgress` and must pass unchanged).
   3. Depth: the waiting model is the risk area; every case of part 3 for the handler in the playlist wait; the
      first-segment poll keeps its existing tests. Nothing here starts a torrent: fake transport and fake session only.
2. Levels and commands. Integration level: the real `waitForHlsPlaylist` with the production handler, a fake
   transport and the mocked clock (`mock.timers` for `Date` and `setTimeout`). Command, under `timeout 300`:
   `node --test test/prebuffer-supply-line.test.js`.
3. Cases.
   1. Positive: playlist 202 twice then a segment, two progress reads: the sequence is progress, stats for file 3,
      render, playlist, then again, and each render holds its own stats answer; the poll and the playlist wait make the
      same sequence for the same progress.
   2. Negative: a failing stats request leaves the previous answer, the progress is rendered and the wait ends.
   3. Boundary: file index -1 and `undefined`: no stats request, progress rendered.
   Not covered: a progress read that returns nothing (the wait never calls the handler; existing behaviour).
4. Rules and exit. Each new case is marked `{ todo: 'AC-34' }` and fails before the code exists because the page has
   no `#showWaitProgress` (the cut-out asserts the method is missing). The existing `pageWith` cut-outs of the poll add
   the handler to the cut when the page defines it, so the existing poll cases stay unchanged and pass before and after.
   No sleeps: the mocked clock advances 500 ms per step. Exit: `npm test`.
