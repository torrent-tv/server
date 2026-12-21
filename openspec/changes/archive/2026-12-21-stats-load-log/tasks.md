# Tasks: stats-load-log (torrent-tv/meta#239, item 3, AC-9 part 3)

Branch `fix/ttv-239-stats-load-log`, worktree `server-ttv-239`, from `origin/main` 0ff3eca. Paired proxy change:
`proxy/openspec/changes/unmapped-tail-delay` (its AC-9 part 3 reads this change's line; independent).

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the file of this change runs, under `timeout` set from the first measured passing run of the same file (none
measured yet):

```
npx biome lint . && node --test test/webrtc-control-connection.test.js
```

No check starts a torrent: `WebRtcProxy` runs with the fake peers, sockets and channels of that file.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-13 | Each completed `/api/sources/<key>/stats` request over the data channel writes one `[dc-load]` line. (a) `/api/sources/torrent%3Aabc/stats?fileIndex=0` answered with a 2-byte body: one debug line begins `[dc-load] /api/sources/torrent%3Aabc/stats?fileIndex=0 requestId=<id>`. (b) The same path with `&consumer=viewer&generation=1`: one line with the full path. (c) `/api/viewers/viewer/forecast`, `/api/sources/torrent%3Aabc/stats/extra`, `/api/sources/torrent%3Aabc/statsx`, `/api/sources/torrent%3Aabc/nested/stats`, `/api/viewers/viewer/stats` and `/api/sources//stats` answered with 2-byte bodies: no `[dc-load]` line. (d) The progress and media lines are unchanged (new test "progress and media requests still write their data channel load lines"). (e) `/api/sources/torrent%3Aabc/stats` without a query: one line with its path. | `test/webrtc-control-connection.test.js` (new cases beside the existing `[dc-load]` assertions, `debugLines` of `setup`) |
| AC-9.3 | Field, within proxy AC-9: in the page log, between the session opening and the start, every `[dc-load] …/progress` line is followed, before the next progress line, by exactly one `[dc-load] …/stats?fileIndex=0` line; the progress line the page stops on at the start may have none. | proxy `unmapped-tail-delay` AC-9 (3) |

## Tasks

1. [x] Planner: this change.
2. [x] Test writer (fresh, skill `writing-tests`): AC-13 cases marked `t.todo('AC-13')`, each shown failing for its
       reason (a and b write no line now; c and d already pass and stay as the guard of the pattern's edges); mutation
       pass on the new cases only.
3. [x] Implementer (fresh, from the test commit): design §3, removing the `todo` markers; one atomic commit
       `fix(page): log each source stats request over the data channel #ttv-239` with the code, this change archived
       and the changeset.
4. [x] Reviewer: one reviewer, every lens; design §3 against the diff.
5. [ ] Coordinator: merge by rebase; release App publishes; infra installs the release; released before or with the
       proxy of `unmapped-tail-delay`.
6. [ ] Field AC-9.3 within proxy AC-9 (last).

## Test plan

1. Scope and risk. In scope: `public/domain/webrtc-proxy.js` (`#logDataChannelLoad`), covered by the new cases in
   `test/webrtc-control-connection.test.js`. Out of scope: `public/components/loading/loading.js` (the pairing of one stats
   read with each progress read is tested by `test/prebuffer-supply-line.test.js`, archived `wait-supply-line`, AC-8) and
   the field count (AC-9.3). Risk: low (one debug line); depth is the positive cases and the pattern edges. No path reaches
   torrent startup: `WebRtcProxy` runs with the fake peers, sockets and channels of the file.
2. Level and command: unit, one file, `node --test test/webrtc-control-connection.test.js`. Exit command: `npm test`.
3. Cases, one behaviour each, all marked `{ todo: 'AC-13' }`:
   1. a stats request with `?fileIndex=0` writes one line beginning `[dc-load] <path> requestId=<id>` (positive; fails now:
      0 lines);
   2. a stats request with `&consumer=viewer&generation=1` writes one line with the full path (positive; fails now:
      0 lines);
   3. no line for `/api/viewers/viewer/forecast`, `/api/sources/<key>/stats/extra`, `/api/sources/<key>/statsx`,
      `/api/sources/<key>/nested/stats`, `/api/viewers/viewer/stats` and `/api/sources//stats` (negative and pattern
      edges; passes now; mutants that drop the end anchor, allow a nested key, allow an empty key or match any `/stats`
      each fail it);
   4. progress and media requests still write their lines (guard; passes now);
   5. a stats request without a query writes one line with its path (positive; added by the mutation pass, which found
      the mutant dropping the `$` alternative of the end anchor surviving).
   Not covered: a stats body over 65 536 bytes (the existing long-line branch is shared and unchanged), a null
   `waitMs`/`transferMs` (the existing early return).
4. Rules: no timers or sleeps (the fake channels answer after `flush`); each test closes its proxy in `t.after`. Expected
   failure before the code, command above: cases 1 and 2 fail on 0 lines against 1.
