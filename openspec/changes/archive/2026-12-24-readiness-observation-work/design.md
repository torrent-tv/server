# Design

Base: server `origin/main` at the head of `feat/ttv-261-readiness-observation`.

## How the page learns of readiness today

There is no push and no long poll: every reading is `GET .../progress`, answered at once
(proxy `routes/api/transcode-sessions/progress/get.js`).

| Fact | Value and place | Owner |
|---|---|---|
| Start gate asks | 1500 ms after the last ask, or when the buffer grew by more than 0.01 s; tested on each pass (`#waitForPrebuffer`) | the gate's loop |
| Start gate pass | 250 ms after the previous pass ended (C1.6) | the gate's loop |
| Start gate evaluates | after the answer **and** the supply statistics read that follows it | the gate's loop |
| Seek gate asks | the earlier of 1500 ms and the stated delay after the answer (`nextSeekHoldAsk`), or at `seeked`/`canplay` (`#untilMediaArrivesOr`) | the gate's loop |
| Seek gate evaluates | at the answer; statistics are read only when it goes on waiting | the gate's loop |
| Request in flight | one per gate; a seek waits for a read already sent (`#readProgressInTurn`) | the gate's loop |
| Native seek report | 300 ms after the last `seeking` (`#reportSeekIntent`, `SEEK_REPORT_DEBOUNCE_MS`); the player's own control has none (`#onMediaSeekRequest`) | `#seekReportTimer` |
| First-segment poll | 1000 ms; its read in flight is handed to the start gate | `#startTranscodeProgressPoll` |

A `ready: true` answer always comes from a fresh forecast run: a kept result is never ready (proxy
`services/viewer/stored-forecast.js`, `keepable`).

## Decision: the page works the observation out

The timers, the events, the request in flight and the round trip are the page's facts. They change within 250 ms, while
the page's report goes every 1500 ms (`REPORT_INTERVAL_MS`), so a copy in the proxy would be stale. The proxy states
when the media and the cues are ready; the page adds when it will see that. No field is added to the net report. The
page does not decide readiness: `readinessVerdict` still releases only on the proxy's `ready: true`.

## Module `public/domain/readiness-observation.js`

Pure, on the page's `performance.now()` clock, passed in by the caller. `observeReadiness({ gate, log, trace })` with
`gate` `"start"` or `"seek"` returns one object per gate run:

| Call | Said by the loop |
|---|---|
| `askEveryMs`, `checkEveryMs` | The 1500 and 250 ms the loops now write as literals. They move here, so the loop and the calculation read one value |
| `asking(at)` | The gate wants an answer; its turn may not have come |
| `sent(at)` | The request left |
| `answered({ at, progress, evaluatedAt })` | The verdict was formed |
| `scheduled({ at, by })` | The next ask: `cadence`, `stated-delay` or `read-retry` |
| `woken({ at, by })` | An event brought the ask forward: `media-arrived`, `buffer-grown`, `subtitle-report-settled` |
| `subtitleReport({ state, reportedAt })` | Where the report of the current choice stands |
| `forecast(now)` | The result below |
| `released(at)`, `ended(outcome)` | The gate ended |

`forecast(now)` returns `{ earliestMs, latestMs, path, unknown }`, milliseconds from `now`; `path` is `in-flight`,
`event`, `cadence`, `stated-delay` or `read-retry`, the ask that is forecast to see readiness.

### Ready moment

From the last answer that carries a forecast, with delay `D` and age bounds `[a, b]` at its receipt `r`:
ready is in `[r + D - b, r + D - a]`. The bounds are `progressSnapshotAgeRange` with the snapshot at
`snapshotTransport.delayStatedAtProxyMs`, the proxy moment `D` counts from. `snapshotAgeRangeMs` is not used: a fresh delay counts
from before the statistics read and the snapshot mark is after it. `fetchTranscodeProgress` (`public/domain/torrent-session.js`)
states `readinessTiming: { requestedAtMs, receivedAtMs, proxyMs, statedAgeRangeMs }`, where `proxyMs` is
`responsePreparedAtProxyMs - requestReceivedAtProxyMs`. Half a round trip is never assumed.

### Time of an answer

Measured in this gate run only, so nothing survives a seek, a file or a session:

- `proxyMs` of the last answer from a fresh run (`carriesForecast` and no `stored`): the forecast (P14) and the
  handling around it. A kept answer's `proxyMs` is not used, because the observing answer is never a kept one.
- transit: the last round trip less its own `proxyMs`.
- page: from the last receipt to its verdict. In the start gate it contains the statistics read; in the seek gate not.

Their sum `S` is the last measurement, not a mean. Before the first fresh answer it is unknown.

### Which ask sees it

An ask sent at `s` sees readiness when the proxy's snapshot is at or after the ready moment. The snapshot lies in
`[s, s + transit]`; the latest bound takes `s` and the earliest `s + transit`. If the request in flight, else the scheduled
ask, sees it, the finish is `s + S`. Otherwise the next ask follows by the gate's own rule (start: the first pass at or after
the last ask plus `askEveryMs`; seek: `nextSeekHoldAsk`), and so on. An event is not predicted: until it happens the timer is the plan, and `woken` replaces it.

A seek ask that does not see readiness is answered with the wait that remains then: the ready moment less the proxy's snapshot
of that ask. `nextSeekHoldAsk` takes that remaining delay, so the next ask is at its receipt plus the smaller of it and
1500 ms. Each bound keeps its own ready moment and snapshot through the whole chain. `path` is that of the latest bound, the
ask that sees readiness in every case.

### Unknown, first that holds

`readiness-not-stated` (the last answer was null, so nothing states a ready moment); `subtitle-report-in-flight`;
`subtitle-choice-not-weighed` (the last stated ready moment is that of another subtitle choice); `progress-read-ahead`
(between `asking` and `sent`); the proxy's `subtitles.unknown`; the
proxy's `reason` when `delaySeconds` is null; `answer-age-unknown`; `forecast-run-unmeasured`. A run without any answer yet is
`forecast-run-unmeasured`, unless an earlier name holds.

A ready moment counts for one subtitle choice. It is of another choice, and is not used, when its answer was asked for before
the report of the current choice settled (`requestedAtMs` before `reportedAt`), or when the current choice needs no read
(`none`) and the answer's `subtitles` was pending. All such an answer states of the ready moment
is of the other choice, its unknown facts included, so `subtitle-choice-not-weighed` is named before them. The measured parts of an answer stay. The next answer that weighs the
choice states a new ready moment.

An answer without a forecast (`forecast-running`, `viewer-not-waiting`) keeps the ready moment held, as `WaitingModel` does. A
null forecast clears it.

## Native seek

`seekFramePrerequisites({ targetHeld, holdTaken, reportDueAt, now })` in the same module:

| State | `waitsFor` | Remaining |
|---|---|---|
| A hold is taken (`#holds`) | `seek-hold` | the gate's `forecast` |
| No hold, target buffered | `nothing` | 0; `reportRemainingMs` is stated beside it |
| No hold, target not buffered | `seek-report` | `reportDueAt - now`, not below 0 |

`#reportSeekIntent` calls it at the event, with `bufferedAheadSeconds(video) > 0`. It logs only when `waitsFor` changes, so a drag
writes one line:
`[evt] native seek frame waits for <waitsFor>: remaining <n|unknown>ms, report in <n>ms` (the report part only while one is due).
The result is `{ waitsFor, remainingMs, reportRemainingMs }`, the last null when no report is due, `remainingMs` null for
`seek-hold`, whose time is the gate's own forecast. Evidence that such a frame does not wait: proxy
`docs/first-frame-wait-model.md`, prepared native seeks presented at 57.6, 116.2 and 133.7 ms with the debounce ending at
305.3, 306.7 and 308.1 ms. What the hold does after that frame is continuity, not the first frame.

## Recovery

| Branch | Condition | Effect here |
|---|---|---|
| Progress read failed | the read threw | `scheduled({ by: "read-retry" })` at the retry the loop sets |
| Loader restarted at the buffered end (C1.4) | buffer above 0 and still for 4000 ms | none: the restart is synchronous; what it loads is in the next answer |
| Generation refused | `409` | the answer is null, the ready moment is cleared |
| Move to another proxy | `no-capacity` | the gate ends, a new one begins |
| Reconnect, session rebuilt | connection or session lost | the gate ends with its playback epoch |

None is stated before its condition.

## The subtitle choice

`SubtitlePlayback` owns where the report of the choice stands, today only for the opening track (`#start`). Move the write into
`#reportSubtitleSelection`: an embedded track of the current file sets `{ state: "reporting", epoch, fileIndex, trackIndex }`; off
or a file sets `{ state: "none" }`; the answer settles it by `#settleStart`, which already ignores a replaced state. The early
`reporting` in the embedded loader stays: it is said before the report is sent. `startSelection()` then answers for the current
choice; update its comment and the field's.

`#holdSeekUntilReady` passes `subtitleHold: subtitleStartHold(startSelection(), readiness, requestedAt)` to
`readinessVerdict`, as the start gate does. An answer asked before the report settled no longer releases the seek. The start
gate's rule stays.

### What the page tells the proxy

`#reportSubtitleSelection` posts for each choice:

| Choice | `fileIndex` | `trackIndex` | `off` |
|---|---|---|---|
| Embedded track | its file | its number | false |
| Subtitle file beside the video | that file | null | false |
| Downloaded file (OpenSubtitles, Jimaku): an entry with no track and the video's own file index | the video's | null | true |
| Off | the video's | null | true |

The proxy accepts a null track only for a subtitle file of the torrent (`server.js`, the subtitle selection handler), so today it
refuses the third with 409 and keeps the embedded track chosen before; later seeks then wait for it.

One choice is reported once. Before this change `select()` reported it and the text-track `change` event it caused reported
it again (`#rememberSubtitleChoice`), and the second report restarted the hold. A choice equal to the last reported one of the same subtitle
context is not sent again while it is the current choice and its report is unanswered or accepted. After a refusal it is
sent.

Within the open file the viewer's choice is the menu entry itself: its track, or off. `select()` records it at once, and the `change`
event records it for a choice made in the browser's own controls. From then on `#applySubtitleMode` shows a track of this file only
if it is the chosen one. The language and title (`#rememberedSubtitle`) decide only until the viewer has chosen in this file, which
is the next episode's opening: they do not tell apart two tracks of one language without a title, nor find a track without a language.
A new file starts with no choice of its own. Today only the event records the choice, so a track that finishes loading between the two is turned off against the viewer's choice and its report is marked
refused: the browser queues `load` and `change` from different task sources, with no order between them. The second, deferred
application of the mode in `#applySubtitleMode` decides again at that moment instead of applying the earlier decision.

### What ends a wait for subtitles

The gate does not wait for its timer when the page itself learns that the wait is over (AGENTS.md, "Events first").
`SubtitlePlayback` tells its owner when the current choice changes to off or a file, and when the report of the current choice
settles, accepted or refused, whatever the choice. A report that another choice replaced tells nothing.

1. The last answer was ready and refused only by the page's own hold (`subtitleStartHold`), and the choice is now off or a file:
   nothing is left to wait for, so that answer releases the picture. The seek gate does it at once, the start gate at its next pass
   (it already judges its last answer again on each pass).
2. The last answer was refused with `subtitles-pending`, by the page or by the proxy, and the report of the current choice has
   settled since that answer was asked for: the next answer can differ, so the gate asks. The seek gate asks at once, or without a
   wait when the report settled before its wait began; the start gate asks at its next pass, as it does for a grown buffer. The
   ask is `woken` by `subtitle-report-settled`.

A `subtitles-pending` of the proxy with no report settled since keeps the ask of the gate's own rule.

While the seek gate waits on that hold, the waiting model gets what the start gate gives it: the answer with `ready: false`,
`delaySeconds: null` and `reason: "subtitles-pending"`. The proxy's own `ready: true` would show the viewer a wait that is over.
Both gates replace only a `ready: true`: when the proxy itself answers `subtitles-pending`, its `delaySeconds` stays, in the model and
in the wait line.
The text of `subtitles-pending` (`public/domain/waiting-text.js`) becomes "The selected subtitles are being read": the wait is
no longer only that of the track the film opens with.

## `public/components/loading/loading.js`, in order

1. `#waitForPrebuffer`: one `observeReadiness({ gate: "start" })` per run; say the calls above; read the two periods from it;
   end it on every exit (release, cancel, error, video error).
2. `#holdSeekUntilReady`: the same with `"seek"`; the subtitle hold; end it in `finally`.
   `#untilMediaArrivesOr` resolves with what ended it.
3. `#readProgressInTurn(reader, stillWanted, sent)`: calls `sent(requestedAt)` just before the request.
4. `#reportSeekIntent`: `seekFramePrerequisites`.

`#waitForPrebuffer` keeps `Date.now()` for its cadence test; the module gets `performance.now()`.

Existing tests run these methods' text with an explicit list of names. The test writer adds `observeReadiness`,
`seekFramePrerequisites`, `subtitleStartHold` and `#subtitlePlayback` to those lists in the tests' commit; the old code does not
read them, so those tests pass before and after. Files: `prebuffer-asks-on-arrival`, `prebuffer-supply-line`,
`progress-no-capacity`, `readiness-gate-callers`, `seek-hold-paused`, `seek-hold-progress-reader`, `seek-log-lines`,
`seek-readiness`, `seek-restart-own-move`, `loading-*`, `source-registration-rebuild` where they cut a changed method.

## Log

`#logEvt` escapes control characters in every line it writes, in the form the session's lines already have (`\u` and four hex
digits); the session's own escaping is then removed. The reasons and unknown facts are the proxy's text.


`[evt] readiness observation <gate>: path=<path> in <earliest>..<latest>ms unknown=<name|none>`, when `path` or `unknown`
changes. At the release: `[evt] readiness observed <gate>: path=<path> forecast <earliest>..<latest>ms actual <n>ms (proxy
<n>, transit <n>, page <n>)`, where the forecast is the last one made before the releasing request was sent, `path` is that
forecast's, and `actual` counts from the moment that forecast was made. When that forecast had no number the line says
`forecast unknown=<name>` in place of the bounds. A hold that ends on a paused viewer's frame observed no readiness: it is
`ended("frame-shown")` and writes no such line. The loop calls `forecast` after every call that changes the plan, `woken`
included, before the next request. The same fields
go to the wait trace as `C1.observation` and `S2.observation`.
An event that brings an ask forward is traced with `wokenBy`. A run that ends without a release is traced with its outcome: `cancelled`,
`frame-shown`, `moved` (another proxy), `error` or `video-error`. A null delay without a reason is named `forecast-unavailable`. A
transit below 0 is not a measurement, and the last measured one stays.

## Who reads the result

The log and the trace. torrent-tv/meta#262 joins it with the release, play and first frame, all of them the page's work;
`WaitingModel.etaSeconds` stays null until then.

## Alternatives

1. The page reports its timers and the proxy schedules them: a second, stale copy of the page's facts, and the proxy cannot measure
   the round trip.
2. A push from the proxy when readiness changes: the proxy forecasts only when asked (torrent-tv/meta#539), so it would need its own
   timer and runs. It would change the observation, which this task is to calculate.
3. A fixed half or whole period: refused by the acceptance criteria.

## Assumptions and what settles each

1. The last answer's `S` describes the next one. Settled by the release line, `forecast` against `actual`.
2. Late timers and the pass's own synchronous work are small beside the periods. Settled by the same line.
