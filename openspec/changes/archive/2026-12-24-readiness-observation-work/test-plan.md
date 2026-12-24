# Test plan

## Scope and risk

| Area | Files | Depth |
|---|---|---|
| The waiting model: the observation module | `public/domain/readiness-observation.js` | High: every scenario, the boundaries of an ask, each named unknown |
| The start and seek gates | `public/components/loading/loading.js` | High: each call the design names, seen in the log lines; the subtitle hold of the seek gate |
| The subtitle choice | `public/components/loading/SubtitlePlayback.js` | High: each state of the report, a replaced choice |
| The answer's timing | `public/domain/torrent-session.js` | Low: the stated values and one missing proxy mark |

Out of scope: `readinessVerdict`, `nextSeekHoldAsk`, `subtitleStartHold` and `progressSnapshotAgeRange` do not change and
keep their tests (`readiness-gate`, `picture-holds`, `subtitle-start`, `progress-snapshot-age`). The proxy's delay and marks
are tested in the proxy.

No test starts a browser, a proxy, a connection or a torrent.

## Levels and commands

Unit, `node --test test/<name>.test.js`. The module and `SubtitlePlayback` are imported. The gates' methods are cut out of
`loading.js` and run over fakes with one fake clock, as `test/seek-hold-progress-reader.test.js` does. The check on
Home Assistant compares `forecast` with `actual` in the `readiness observed` line (`tasks.md`).

## Cases

`module` is `test/readiness-observation.test.js`, `gates` is `test/readiness-observation-gates.test.js`.

| Scenario | File | What is asserted |
|---|---|---|
| Ready before the next scheduled ask (AC2) | module, gates | Both bounds are the ask and one answer time; the path is the ask's |
| A request in flight sees readiness (AC2) | module | 60 ms and `in-flight`; also for a request sent exactly at the ready moment |
| A request in flight was sent too early (AC2) | module | The finish of the next ask: start, the first pass after the period and a pass exactly at it; seek, a cadence after the answer |
| An event brings the ask forward (AC2) | module, gates | One answer time from the event, path `event`; `canplay`, `seeked` and a grown buffer |
| The start gate asks on its own passes (AC2) | module, gates | The ask at 1600 ms and, when that is too early, the one at 3200 ms |
| Transit is not split (AC2) | module | The two bounds from the two ends of a 100 ms ready range, before, across and after the ask |
| A kept answer after a fresh one (AC2) | module | 300 ms at the proxy with the kept answer's transit and page time; the same for the two answers without a forecast; a later fresh run replaces the value |
| No fresh answer yet (AC2) | module | `forecast-run-unmeasured` |
| The cue service is not measured (AC1) | module, gates | No number and `subtitle-cue-service-unmeasured` |
| No subtitle is required (AC1) | module | Numeric with `subtitles` null and with `ready: true` |
| Order of the named unknowns (AC1) | module | Seven cases in the order of the design, `subtitle-choice-not-weighed` second; a null answer clears the ready moment |
| The answer's timing (AC2, AC1) | `test/progress-readiness-timing.test.js` | `readinessTiming`, with the age from `delayStatedAtProxyMs`; no age without that mark |
| The target is buffered (AC3) | module, `test/seek-log-lines.test.js` | `nothing`, 0 ms, 300 ms for the report; a drag writes one line |
| The target is not buffered (AC3) | module, `test/seek-log-lines.test.js` | `seek-report` with 180 ms; 0 at and after the due moment |
| The player's own control (AC3) | module | With a hold taken: `seek-hold` and no report time |
| Nothing failed (AC3) | module, gates | No `read-retry`; the bounds of the scheduled ask |
| A read failed (AC3) | module, gates | The retry the loop set, path `read-retry` |
| A second seek (AC4) | module, gates | The second run begins with `forecast-run-unmeasured`; one release line, the second seek's |
| A late answer of the ended run (AC4) | module, gates | No number in the second run |
| Another track during a seek (AC4) | module, gates, `test/subtitle-follow-lifecycle.test.js` | Held while the report is unanswered and on an answer asked before it settled; released by the next ready answer; the report's state follows the current choice |
| Subtitles off during a seek (AC4) | gates, `test/subtitle-follow-lifecycle.test.js` | A ready answer releases; state `none` for off and for a file, `refused` for a refused report |
| Another track was reported after the last answer (AC4) | module | `subtitle-choice-not-weighed` for a report settled while the request is in flight, before it was sent, and 1 ms after the last answer was asked for; numeric when it settled at that very moment; numeric again after a kept answer asked later, with the fresh run's proxy time; an answer without a forecast changes nothing |
| Subtitles off after an answer with a pending subtitle (AC4) | module | `subtitle-choice-not-weighed` with a known finish and with an unmeasured cue service; numeric after the next answer |
| Subtitles off after an answer without a pending subtitle (AC4) | module | The number stays with `subtitles` null and with `ready: true` |
| What the waiting model is given by the seek gate (AC4) | gates | Held for the subtitle: the answer with `ready: false`, `delaySeconds: null`, `subtitles-pending`; a wait for media and a release: the proxy's own answer |
| The text of the subtitle wait (AC4) | `test/waiting-text.test.js`, `test/subtitle-start.test.js` | "The selected subtitles are being read" |
| A release (AC2) | module, gates | One `readiness observed` line with the last forecast before the request, the actual time and the three parts; `C1.observation` and `S2.observation` in the trace |
| The report settles after the answer (AC2, AC4) | gates | A seek asks at 100 ms, `wokenBy: subtitle-report-settled`, and the ready answer releases it; accepted and refused; after a refusal the path is `event` with one answer time from the settling |
| The report settled while the request was in flight (AC2, AC4) | gates | A seek asks at 60 ms, a start at its next pass; a report refused by then holds no seek |
| Subtitles off, or a file, while the page holds a seek (AC1, AC4) | gates | Off, a file beside the video and a downloaded file at 100 ms: released at 100 ms by the answer the gate has, one ask in all, no report answered; chosen before the gate's wait began, released without that wait; a start at its next pass |
| Subtitles off while the proxy waits for a track (AC1, AC4) | gates | Off, both files and another track, the report accepted and refused at 200 ms: a seek asks at 200 ms, a start at its next pass, `wokenBy: subtitle-report-settled`; nothing at the choice. Settled while the request was in flight: one ask more, then the gate's own rule. Settled before the seek's wait began: no wait |
| The start gate (AC2) | gates | The next pass after the report settled asks, accepted and refused |
| A report another choice replaced (AC4) | gates | It wakes nothing; the report of the current choice does |
| The proxy waits for the subtitle and no choice was made (AC2) | gates | No choice, and a choice whose report is unanswered: both gates keep the ask of their own rule |
| A downloaded file after an embedded track (AC1, AC4) | `test/subtitle-follow-lifecycle.test.js` | OpenSubtitles and Jimaku: the video's index, `trackIndex: null, off: true`, state `none` |
| A subtitle file beside the video (AC1) | `test/subtitle-follow-lifecycle.test.js` | That file's index, `trackIndex: null, off: false` |
| The menu's choice raises the track event (AC4) | `test/subtitle-follow-lifecycle.test.js` | One post for an embedded track, a file and off; a `change` after the proxy's answer keeps `reported`; told again after a refusal, after another choice, in the next file and in the same file opened again |
| The chosen track finishes loading before the track event (AC4) | `test/subtitle-follow-lifecycle.test.js` | Shown, `reporting`, one post, then `reported`; the default track stays off after the choice of another track or a file; off or another track chosen before the deferred application of the mode stays |
| Tracks the language does not tell apart (AC4) | `test/subtitle-follow-lifecycle.test.js` | Two tracks of one language without a title, and two without a language, each chosen last before they load: the only one shown, its own report awaited and then recorded; chosen again after its load, told once |
| A choice in the browser's own controls (AC4) | `test/subtitle-follow-lifecycle.test.js` | `change` without the menu: the chosen track stays the only one when one of its language or the default loads later; off stays off |
| The next file (AC4) | `test/subtitle-follow-lifecycle.test.js` | Opens with the track of the language and title chosen before, whatever its number; with none after off; with its default after a track without a language |
| A line break in a reason (AC1) | gates | `reason` and `subtitles.unknown`, both gates, through the page's own `#logEvt`: one line with `\u000a` |
| The session's lines are escaped once (AC1) | `test/source-registration-page-log.test.js` | The existing test: each control character of a source key is written once as `\u` and four digits |
| The subtitle wait names the selected subtitles | `test/waiting-text.test.js` | The existing row of `REASONS_WITH_TEXT` |

## Found by mutation

1. The chains of asks of both gates, bounds seen by two different asks, asks and answers that are overdue, slow and failed reads
   of the start gate.
2. A subtitle change between two asks, a stale answer, and a proxy's own `subtitles-pending`, whose delay stays.
3. Every way a gate run ends, the listeners and timers it leaves, the release line without a number, missing proxy marks.
4. A native seek during a hold, one line for each drag, the lines of the subtitle report.

## Not covered

An ask in hand sent before the report settled, apart from its ready moment: requests of a gate follow one another, so the
last answer was asked for before that ask, and `subtitle-choice-not-weighed` is named first.

## Existing tests

The name lists of the tests that run the changed methods get `observeReadiness`, `seekFramePrerequisites`,
`subtitleStartHold` and `#subtitlePlayback`; those that run `#reportSeekIntent` also get `bufferedAheadSeconds` and the
production `PictureHolds`. Those that declare the page's fields by hand (`prebuffer-asks-on-arrival`, `prebuffer-supply-line`,
`readiness-gate-callers`, `seek-hold-progress-reader`, gates) take any other member the cut text names from the page itself
(`test/fixtures/page-source.js`). The gates' settled-report tests run the page's own `SubtitlePlayback`, built by the page's
statement, over the fakes of `test/fixtures/subtitle-playback.js`. `prebuffer-supply-line` no longer expects a start to stay
held for turns after a report settled: the next pass asks. `seek-readiness` and `loading-wait-wiring` run no changed method and stay as they are.

## Exit

Every new test fails before the code exists: the module's because `public/domain/readiness-observation.js` is missing, the
others on an assertion of the missing behaviour. After the implementation `npm test` exits 0.
