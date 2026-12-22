# Tasks: stopped-for-seek-reported (torrent-tv/meta#239, field check of 2026-12-22)

Branch `fix/ttv-239-wait-reports`, worktree `server-ttv-239`, from `origin/main` 430e692 (0.69.5). Paired proxy change:
`proxy/openspec/changes/forecast-inputs-known` (its commit 4 and AC-32 read this field; this change merges after the
add-on release carrying that commit).

## Pass/fail command

The repository's command is `npm test` (`biome lint .` and `node --test`); CI runs it on the pull request. Locally only
the files of this change run, under `timeout` set from the first measured passing run of the same files (none measured
yet):

```
npx biome lint . && node --test test/seek-position.test.js test/hls-request-streams.test.js \
  test/net-report-request-demand.test.js
```

No check starts a torrent or a browser: `SeekPosition` runs with function fakes, `inFlightStreamsOf` with a fake `hls`,
the net reporter with the fake transport of `net-report-request-demand.test.js`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-33 | The page states why a stream is stopped during a seek. (a) `SeekPosition.restating` is false before `move`, true after its `stopLoad`, false after its `startLoad`; false after its `reportSeek` rejects; false after a `reset(0)` in the window (the late answer then calls no `startLoad`); two moves whose answers arrive second then first: true between the second `stopLoad` and the second answer, false after, the first's late answer calls no `startLoad`. (b) `inFlightStreamsOf(hls, now, "seek-restatement")` with `main` `STOPPED` and `audio` `IDLE`: `streams.video` is `{ state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" }`, `streams.audio` has no `stoppedFor`; without the third argument no entry has it; a `PARSED` `main` has none. (c) The net report body carries `requestDemand.streams.video.stoppedFor` when `getRequestStreams` gives it. The existing cases of the three files pass unchanged. | `test/seek-position.test.js`, `test/hls-request-streams.test.js`, `test/net-report-request-demand.test.js` |
| AC-32 (proxy) | The proxy releases a stream marked `stoppedFor` at its seek answer. | proxy change `forecast-inputs-known` |

## Tasks

1. [x] Planner: this change, from the diagnosis of 2026-12-22.
2. [x] Test writer (fresh, skill `writing-tests`): AC-33 cases marked `{ todo: 'AC-33' }`, each shown failing for its
       reason; mutation pass on the new cases only.
3. [x] Implementer (fresh, from the test commit): design 2, removing the `todo` markers; one atomic commit
       `fix(page): say why a stream stopped #ttv-239` with the code, `docs/layout.md`, this change archived
       (`openspec archive stopped-for-seek-reported`) and the changeset.
4. [ ] Reviewer: one reviewer, every lens; design 2 against the diff.
5. [ ] Coordinator: merge by rebase after the add-on release carrying proxy commit 4; release App publishes; infra
       installs the release.
6. [ ] Field: within proxy AC-35 (a seek-stopped stream's readiness fact carries `stoppedFor`).

## Test plan

Written by the test writer (skill `writing-tests`).

1. Scope and risk.
   1. In scope: `public/domain/seek-position.js` (`restating`), tested by `test/seek-position.test.js`;
      `public/domain/request-demand.js` (`inFlightStreamsOf` third argument), tested by
      `test/hls-request-streams.test.js`; `public/domain/net-report.js` (carries the entries into the report body),
      tested by `test/net-report-request-demand.test.js`.
   2. Out of scope: the `loading.js` wiring line and `hls-player.js` `requestStreams` (one pass-through line each, with
      no page-free way to run them; their result is the field fact of proxy AC-35); the proxy's reading of the field
      (proxy change).
   3. Depth: the seek window (the revision logic of overlapping moves) is the risk of this change and has every case of
      part 3; the stream entries and the report body are low risk: the main positive case and the negatives. Nothing
      here touches torrent startup.
2. Levels and commands. Unit level for `SeekPosition` and `inFlightStreamsOf` (function and `hls` fakes); integration
   level for the net reporter with its fake transport. Commands, each under `timeout 300`:
   `node --test test/seek-position.test.js`, `node --test test/hls-request-streams.test.js`,
   `node --test test/net-report-request-demand.test.js`. The field level is proxy AC-35.
3. Cases.
   1. Positive: `restating` is false before `move`, true while `reportSeek` waits, false after `startLoad`; a `STOPPED`
      stream carries `stoppedFor` when it is given; both streams carry it when both are `STOPPED`; the report body
      carries it.
   2. Negative: `reportSeek` rejects, then `restating` is false; `reset(0)` in the window, then false and no
      `startLoad`; a `PARSED` stream never carries the key, with the reason given; with no reason given no entry
      carries the key; an `IDLE` audio stream beside a `STOPPED` video stream has no key.
   3. Boundary: two moves answered second then first (the later window is true until its own answer; the first's late
      answer calls no `startLoad`), and answered first then second (the first's answer does not clear the second's
      window).
   Not covered: a `move` with an invalid position (it returns before `stopLoad`; existing behaviour, not changed).
4. Rules and exit. Each new case marked `{ todo: 'AC-33' }` fails before the code exists: `restating` is `undefined`
   and the entries have no `stoppedFor`. Two cases pass before the code (no reason given; `PARSED` with a reason) and are
   written without `todo`: they hold the negative side against an implementation that marks too much. No timers, no
   network. Exit: `npm test`.
