# Tasks: one-progress-reader-per-wait (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Branch `fix/ttv-239-field-4`, worktree `server-ttv-239-r4`, from `origin/main` 189ded6 (server 0.69.12). No paired proxy change.
Diagnosis: meta `research/diagnosis-ttv239-ac35-5-2026-12-22.md` ("Found during the diagnosis"). Third server commit of
round 4.

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only the
files of this change run, under `timeout` set from the first measured passing run of the same files (none measured yet):

```
npx biome lint . && node --test test/seek-hold-progress-reader.test.js test/seek-readiness.test.js \
  test/progress-no-capacity.test.js test/readiness-gate-callers.test.js test/loading-wait-wiring.test.js \
  test/picture-holds.test.js test/prebuffer-supply-line.test.js test/prebuffer-asks-on-arrival.test.js \
  test/loading-attempt-failure.test.js test/early-wait-estimate.test.js test/proxy-viewing-advice.test.js
```

The list is `git grep -l "loading/loading.js"` over `test/` of 2026-12-22 (9 files), `picture-holds.test.js` (the hold's
owner) and the new file. The test writer re-runs the search for every shared file the commit changes
(`public/components/loading/loading.js`) on or after that date and lists the result here. No check starts a torrent or a
browser: the production methods are cut out of the page over a fake transport and session, as
`test/prebuffer-supply-line.test.js` and `test/progress-no-capacity.test.js` do; `test/progress-no-capacity.test.js`,
`test/loading-wait-wiring.test.js`, `test/readiness-gate-callers.test.js` and `test/seek-readiness.test.js` cut out
`#showBuffering` or `#holdSeekUntilReady` and name the page's private fields, so their harnesses gain `#seekHoldLoops`,
`#waitProgressRead`, `#readProgressInTurn` and `#noteEffectiveQuality` where they cut those methods. Re-run 2026-12-22 by
the test writer: `git grep -l "loading/loading.js"` over `test/` gives the same nine files. Of them the harnesses of
`test/progress-no-capacity.test.js` (the seek hold, the stall wait and the moving page) and `test/readiness-gate-callers.test.js`
(the seek) cut the changed methods and are changed in the test commit: they declare `#seekHoldLoops` and `#waitProgressRead`
and cut `#readProgressInTurn` once the page has it, and the seek's harness of `test/readiness-gate-callers.test.js` also
stands in for `#noteEffectiveQuality`, `#fetchBufferingStats`, `#activeFileIndex` and `#lastDownloadStats`. They pass before
and after the code. `test/seek-readiness.test.js` matches the text of the loop and `test/loading-wait-wiring.test.js` stubs
`#holdSeekUntilReady`: neither is changed.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-51 | With the production `#holdSeekUntilReady` and the production buffering poll over a fake transport and session: while the loop runs the poll's tick sends no progress and no stats request; each progress read of the loop that keeps the wait is followed by exactly one `/api/sources/<key>/stats?fileIndex=<playing file>` request before the next progress request, and the read that releases has none; at no time are two progress requests in flight (a poll read in flight when the loop starts, and an earlier seek's loop with a read in flight when a later seek's loop starts, both end before the next read is sent); the stats answer reaches `#lastDownloadStats` and the published `MEASURED` event, and `#noteEffectiveQuality` is called once per answer read; the sleep before the next ask is the forecast's ask time less the time since the answer; after the last loop ended the poll reads again, progress then stats; a failed or aborted read frees the turn. | unit, new `test/seek-hold-progress-reader.test.js` (fake transport, fake clock) |
| AC-35 | Field (11), added for round 4 in the issue: in the window from a seek's `[dc-load] .../seek` answer line to its `seek hold released` line, between two `[dc-load] .../progress` lines exactly one `[dc-load] .../stats?fileIndex=0` line (the progress line before `released` may have none); each progress line's asked time (line time less `waitMs`) is after the previous progress line's time; 0 proxy lines `forecast run ... running for` and 0 `were told to wait while it ran` in the window. Field check 4 of the same window: 29 progress, 13 stats, 7 overlapping pairs, one pair of proxy lines. | end to end on HA |

## Tasks

1. [ ] Planner: this change, from the diagnosis of 2026-12-22 (round 4).
2. [x] Test writer (fresh, skill `writing-tests`): the test plan below, filled; AC-51 cases marked `{ todo: 'AC-51' }`, each
       shown failing for its reason; mutation pass on the new tests only.
3. [ ] Implementer (fresh, from the test commit): design 2 to 5 as one atomic commit
       `fix(page): read the progress of a seek hold with one loop #ttv-239` with code, tests, this change archived
       (`openspec archive one-progress-reader-per-wait`) and its changeset (`fix`). First step: read the connection-lost path
       of `webrtc-proxy.js` for assumption A3 and report.
4. [ ] Reviewer: one reviewer, every lens; design 2 and 4 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release.

## Test plan

Written by the test writer (skill `writing-tests`) from the issue and this change only.

1. Scope and risk.
   1. In scope: `public/components/loading/loading.js`: `#holdSeekUntilReady`, the `poll` of `#showBuffering`,
      `#readProgressInTurn`, `#fetchBufferingStats`. New `test/seek-hold-progress-reader.test.js` cuts them out of the page as
      `test/prebuffer-supply-line.test.js` does, with `#publishTranscodeMeasurements` and every other page method they call
      (the harness stands in only for `#dispatchBuffering`, `#noteEffectiveQuality`, `#untilMediaArrivesOr`, `#logEvt`,
      `#failWith`, `#moveToAnotherProxy` and `#rebuildAtPosition`) and the real `PictureHolds`, `readinessVerdict` and
      `nextSeekHoldAsk`; the session, transport, `waitTrace`, the video element, the timers and the clock are fakes; the fake
      session records every progress request with the number of requests then in flight. The harness declares the fields
      `#seekHoldLoops` and `#waitProgressRead` of design 3.1 and 4 and cuts `#readProgressInTurn` once the page has it.
   2. Out of scope: the start waits and the reconnect probes; the proxy's stub; the display of a stub
      (`answer-without-forecast-keeps-held`); the field reading (AC-35).
   3. Depth: the two loops and their pairing of reads. High risk: release delayed by the turn or by the stats read; a poll
      that never reads again after a loop (counter not decremented on an error); a loop that publishes after it is superseded.
      Nothing touches torrent startup.
2. Types and levels: unit, `node:test`, no real timers (the sleeps and the poll's tick are driven by the test):
   `node --test test/seek-hold-progress-reader.test.js`. The field level is AC-35 reading (11).
3. Case coverage.
   1. Positive: the scenarios of the delta spec: poll tick during the loop (no request), the pairing of progress and stats
      over three `wait` answers and a releasing fourth, the turn when a poll read is in flight at the loop's start, the turn
      between two seeks' loops, the stats answer reaching `#lastDownloadStats`, the published event and the quality note,
      the sleep counted from the answer, the poll reading again after the loop.
   2. Negative: a failed read (`unread`): no stats request, a retry after 1500 ms, the turn free; an aborted read ends the
      loop and frees the turn; a `stale` answer: no stats read and no quality note; a `fail` verdict: no stats read.
   3. Boundary: `#seekHoldLoops` is back to 0 after a loop ends by release, by `fail`, by an abort, by a superseding seek
      and by a thrown error (the poll reads again each time); the poll stays silent until the last of two overlapping
      loops has ended; a loop whose `current()` turns false during the stats read breaks without publishing; a stats read
      for an invalid index makes no request and the loop goes on; a forecast whose ask time is shorter than the cadence,
      one with no delay, and a stats read longer than the ask time (sleep 0); three poll ticks while a read is in flight send
      and queue nothing, and the first tick after the answer sends one; a read that waits for the turn logs its two edge
      lines, a read that finds the turn free logs none (review round 1 of server PR 69, design 2.3.3 and section 4 item 3).
   4. Not covered: the connection-lost path (assumption A3, read by the implementer); a forecast whose `operations` name
      source files besides the playing one (one stats request per file index, as `#fetchBufferingStats` does today: the
      test answers have no `operations`, so one request per read); `requestedAt` taken after the turn rather than before
      it (the loop's `reportedAt` precedes the loop, so no test input tells the two apart).
4. Rules and exit.
   1. Each new case marked `{ todo: 'AC-51' }` fails before the code for its reason: the poll's tick sends its progress and
      stats requests, the loop sends no stats request, the loop's request is sent while another is in flight (two requests
      in flight), the quality is not noted, the stats answer is not kept or published, the sleep is not reduced by the time
      since the answer, the tick queued behind a read in flight sends its request after the answer, no edge line is logged.
      The cases of the failed read, of the answer that releases and of the timestamp gap with no stats
      read, of the poll reading again after each of the five ways a loop ends, and of the invalid file index pass before
      the code and are guards. Each case carries `timeout: BOUND` (a backstop for a read or loop that never ends; no case
      waits for it).
   2. Run: `node --test test/seek-hold-progress-reader.test.js`, then the files of the pass/fail command that cut
      `loading.js`.
   3. Exit: `npm test` (`biome lint .` and `node --test`), the repository's command.
