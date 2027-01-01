# readiness-gate Specification

## Purpose
TBD - created by archiving change one-readiness-gate. Update Purpose after archive.

## Requirements

### Requirement: One readiness verdict
The page SHALL decide from `playbackReadiness` whether to release the picture
only through `readinessVerdict` in `public/domain/readiness-gate.js`, at start
and after a seek. A missing, null or unsupported-version forecast SHALL NOT
release the picture. The one release that reads no forecast SHALL be the seek
hold of a picture the viewer has stopped, which ends on its frame (requirement
"A seek of a stopped picture ends on its frame; a play from a position no
forecast has cleared passes the seek gate").

#### Scenario: Null forecast after a seek
- **WHEN** the proxy answers the seek hold's progress request with `playbackReadiness: null`
- **THEN** the picture stays held and the page asks again

#### Scenario: Answer asked before the seek was reported
- **WHEN** the progress request was sent before the proxy was told of the seek
- **THEN** the answer is not read (stale), whatever it says

#### Scenario: Timestamp gap after a seek
- **WHEN** a fresh answer after a seek has `reason: "media-continuity-unavailable"`
- **THEN** playback fails with the same message as at start

#### Scenario: Same verdicts at start and after a seek
- **WHEN** the same forecast reaches the start gate and the seek gate
- **THEN** both release, wait or fail alike

### Requirement: An answer that carries no forecast keeps the forecast the waiting overlay holds

The page SHALL name the proxy's two answers that carry no forecast (`forecast-running` and `viewer-not-waiting`) in one
predicate, `carriesForecast(readiness)` of `public/domain/readiness-gate.js`. The waiting model and the waiting overlay SHALL
keep the forecast they hold, with its reason, cushion and `operations`, when an answer carries none. `readinessVerdict` SHALL
be unchanged, and the overlay SHALL log one `[wait-text]` line for each run of such answers.

#### Scenario: A stub leaves the held forecast in the model (AC-49)
- **GIVEN** a `WaitingModel` holding `{ version: 1, ready: false, delaySeconds: 107, reason: "minimum-safe-delay",
  reserveSeconds: 4, operations: [...] }` and a browser buffer of 1 s
- **WHEN** it is updated with the `forecast-running` stub of proxy `forecast-stub.js:21-24`
- **THEN** the reason is `minimum-safe-delay` and the cushion is that of the held forecast; the same with `viewer-not-waiting`

#### Scenario: A stub with nothing held (AC-49)
- **GIVEN** a fresh `WaitingModel`
- **WHEN** it is updated with the stub
- **THEN** the reason is `forecast-not-received`

#### Scenario: A forecast after a stub replaces the held one (AC-49)
- **GIVEN** a model holding a forecast that then received the stub
- **WHEN** it is updated with a forecast of another reason
- **THEN** the reason and the cushion are those of the new forecast

#### Scenario: Null still replaces the held forecast (AC-49)
- **GIVEN** a model holding a forecast
- **WHEN** it is updated with `playbackReadiness: null`
- **THEN** the reason is `forecast-not-received`

#### Scenario: The predicate names the contract's two answers (AC-49)
- **GIVEN** `carriesForecast`
- **WHEN** it is given a forecast of any other reason, each of the two stubs, `null`, `undefined` and a string
- **THEN** it is true for the forecast and false for the rest

#### Scenario: The overlay keeps the output paths through a stub (AC-50)
- **GIVEN** the production `#onProxyMeasured` with a fake document and console, a `MEASURED` event carrying a forecast and two
  operations, and then one carrying the stub
- **WHEN** the second event is handled
- **THEN** the measurements still hold both operations and the reason `minimum-safe-delay`, `formatWaitingText` of them keeps
  both "output path" lines and ends with "Playback readiness has not been confirmed", and `readinessVerdict` of the stub is
  `wait`

#### Scenario: One log line for a run of stubs (AC-50)
- **GIVEN** the same overlay
- **WHEN** two stubs arrive one after the other, then a forecast, then a stub
- **THEN** a `[wait-text] kept the forecast held for <age>s: the answer carries none (forecast-running)` line is logged for
  the first stub and for the last, and none for the second

### Requirement: A seek of a stopped picture ends on its frame; a play from a position no forecast has cleared passes the seek gate
The proxy gives no forecast to a viewer who has paused, so the page SHALL own the fact that a seek of a stopped picture is
done. `pausedSeekDone(video)` in `public/domain/playback-intent.js` SHALL be true only when the viewer has stopped the element
(`viewerHasStopped`), the element is not seeking and its `readyState` is at least `HAVE_CURRENT_DATA`; it SHALL be false for any
value that is not a video element. The seek hold (`#holdSeekUntilReady` in `public/components/loading/loading.js`) SHALL check
it for the seek that still holds the picture at the top of each pass, before the progress read, after a progress read that
cannot be read or keeps the wait (before the S2.6 wait), and after each wait for media; when it holds, the hold SHALL be
released once, the page SHALL log `seek hold released: viewer paused, frame shown at <t>s ahead=<a>s` and the state SHALL go
from `SWITCHING` to `PAUSED`. A later seek SHALL take the hold over; the earlier seek's frame
SHALL release nothing. The seek hold of a picture the viewer did not stop SHALL end only on a forecast, as before.

The fact that no forecast has cleared the paused position SHALL have one owner, the page: its mark `#playAwaitsForecast`,
which counts only while it names the current playback (`#playbackEpoch`) and playback is live. The machine
(`public/components/torrent-tv/torrent-tv.js`) SHALL keep no copy: when `RESUMED` arrives in `PAUSED` it SHALL ask the page
synchronously on the `APP_EVENTS.SIGNAL` channel (`APP_EVENTS.PLAY_AWAITS_FORECAST`, through `playAwaitsForecast` of
`StateContext`, `public/domain/app-state.js`). When the page answers yes, `RESUMED` in `PAUSED` SHALL lead to `SWITCHING`, not
`ADVANCING`, so the player never starts the element before the forecast; when the mark no longer names a live playback, a play
SHALL go `PAUSED -> ADVANCING` with no hold, so the machine is never left in `SWITCHING` without an owner of the hold. The machine SHALL commit the
viewer's `viewerWantsPlayback` on every event it accepts, a self-transition included, so a play that reaches it in `SWITCHING`
is what the hold's end reads.

After such a release, the viewer's next play request in the same playback SHALL take a seek hold in the same synchronous
dispatch of `RESUMED`, whichever of the machine's and the page's `APP_EVENTS.SIGNAL` listeners runs first: the path is
`PAUSED -> SWITCHING`, the state is `SWITCHING` when the player reads `acceptsPlaybackInput`, the element's play is prevented
and the player starts no element before the release. The page SHALL log `play after a
paused seek: picture held until the forecast at <t>s`, and the hold SHALL end only on a `ready: true` forecast, after which the
state SHALL go from `SWITCHING` to `ADVANCING`. A play from `PAUSED` without a seek, or after a seek hold that a `ready: true`
forecast released, SHALL go from `PAUSED` to `ADVANCING` with no hold.

#### Scenario: The predicate of a done seek of a stopped picture (AC-23)
- **WHEN** `pausedSeekDone` is asked about an element the viewer stopped that is not seeking with `readyState` 2, 3 or 4
- **THEN** it answers true
- **AND** it answers false when the viewer did not stop the element, or stopped and then played it, when the element is seeking,
  when its `readyState` is 0 or 1, and for `null`, `undefined`, a plain object and a media element that is not a video element

#### Scenario: The seek hold of a stopped viewer ends on its frame (AC-24)
- **WHEN** the viewer has stopped the element, seeks, the proxy answers `viewer-not-waiting` on every read, and the element fires
  `seeked` and `canplay` with `readyState` 2 and `currentTime` 8389
- **THEN** the hold is released once, before the next progress read, `SWITCH_FINISHED` is signalled once, the page logs
  `seek hold released: viewer paused, frame shown at 8389.0s` and the state goes `SWITCHING -> PAUSED`

#### Scenario: A frame shown while a progress read is in flight ends the hold on that read (AC-24)
- **WHEN** the frame of a stopped picture is shown while the hold's progress read is in flight
- **THEN** the hold is released when that read returns, with no S2.6 wait, and the state goes to `PAUSED`

#### Scenario: The seek hold of a viewer who did not stop the picture keeps waiting for a forecast (AC-24)
- **WHEN** the same answers and frame reach a seek hold of an element the viewer did not stop
- **THEN** the hold is kept, the forecast is asked again and no `SWITCH_FINISHED` is signalled

#### Scenario: A second seek while paused takes the hold over (AC-24)
- **WHEN** the viewer seeks again while paused before the first seek's frame is shown
- **THEN** the first seek's wait ends and releases nothing, and the second seek's frame releases the hold once and the state
  goes to `PAUSED`

#### Scenario: A play after a paused seek passes the seek gate (AC-25)
- **WHEN** the viewer presses play after a seek hold that ended on its frame, with the machine's `SIGNAL` listener added before
  the page's, and again with the page's added first
- **THEN** the only transition is `PAUSED -> SWITCHING`, the state is `SWITCHING` when the player reads
  `acceptsPlaybackInput`, the element's play is prevented, the player starts no element, the picture is held, and the page logs
  `play after a paused seek: picture held until the forecast at 8389.0s`

#### Scenario: The play waits for a forecast that says ready (AC-25)
- **WHEN** the proxy answers that play's hold with `ready: false` (`encoder-run-stopped` or `minimum-safe-delay`)
- **THEN** the picture stays held in `SWITCHING`
- **AND** a later `ready: true` answer releases it once, the state goes `SWITCHING -> ADVANCING` and the element is started
  once, in both listener orders

#### Scenario: A play with no paused seek to clear starts at once (AC-25)
- **WHEN** the viewer presses play from `PAUSED` without a seek, after a seek hold that a `ready: true` forecast released, or
  after a seek ended on its frame followed by a seek that a `ready: true` forecast released
- **THEN** the state goes `PAUSED -> ADVANCING` with no hold, no forecast is asked for and the element's play is not prevented

#### Scenario: A play once the page's mark is stale starts at once (AC-25)
- **WHEN** the viewer presses play after a seek hold that ended on its frame, once playback is no longer live or the playback
  has changed without a change of state, in both listener orders
- **THEN** the state goes `PAUSED -> ADVANCING` with no hold, no forecast is asked for and the element is started

### Requirement: The page works out when it observes readiness

Each readiness gate (start and seek) SHALL state the earliest and latest moment it is forecast to observe readiness, from
the proxy's stated delay with its age bounds, the request in flight or the next scheduled ask, and the last measured time of
an answer in the same gate run. It SHALL NOT add a polling period, half a round trip, a mean or a constant.

#### Scenario: Ready before the next scheduled ask (AC2)
- **GIVEN** a seek gate, readiness 200 ms from now, the next ask in 700 ms and an answer time of 100 ms
- **THEN** both bounds are 800 ms and the path is the scheduled ask's

#### Scenario: A request in flight sees readiness (AC2)
- **GIVEN** a request sent 40 ms ago, after the ready moment, and an answer time of 100 ms
- **THEN** both bounds are 60 ms and the path is `in-flight`

#### Scenario: A request in flight was sent too early (AC2)
- **GIVEN** a request in flight whose proxy snapshot cannot be at or after the ready moment
- **THEN** the finish is that of the first later ask by the gate's own rule

#### Scenario: An event brings the ask forward (AC2)
- **GIVEN** the next ask in 1400 ms and readiness reached
- **WHEN** `canplay` ends the seek gate's wait, or the buffer has grown at a start gate's pass
- **THEN** the finish is one answer time from that ask, the path is `event`, and nothing of the 1400 ms remains

#### Scenario: The start gate asks on its own passes (AC2)
- **GIVEN** a start gate that last asked at 0 ms, passes every 250 ms from 100 ms and readiness at 1300 ms
- **THEN** the ask is at 1600 ms, the first pass at or after 1500 ms

#### Scenario: Transit is not split (AC2)
- **GIVEN** an answer whose age bounds are 20 and 120 ms
- **THEN** the ready moment has a 100 ms range and the two bounds follow from its ends

### Requirement: The time of the observing answer is that of a fresh forecast

The time of an answer SHALL be the last round trip without its proxy time, the proxy time of the last answer from a fresh
forecast run, and the page's time from receipt to verdict, all of the same gate run.

#### Scenario: A kept answer after a fresh one (AC2)
- **GIVEN** a fresh answer with 300 ms at the proxy, then a kept answer with 20 ms at the proxy and 50 ms of transit
- **THEN** the proxy part is 300 ms and the transit part 50 ms

#### Scenario: No fresh answer yet (AC2)
- **GIVEN** a gate run whose answers were all kept or without a forecast
- **THEN** the observation is unknown with `forecast-run-unmeasured`

### Requirement: An unknown prerequisite is named

When the ready moment or the time of an answer is not known, the observation SHALL have no number and SHALL name the first
missing fact: `readiness-not-stated`, `subtitle-report-in-flight`,
`subtitle-choice-not-weighed`, `progress-read-ahead`, the proxy's `subtitles.unknown`, the proxy's `reason` for a
null delay, `answer-age-unknown` or `forecast-run-unmeasured`.

#### Scenario: The cue service is not measured (AC1)
- **GIVEN** an answer with `delaySeconds: 2` and `subtitles.unknown: "subtitle-cue-service-unmeasured"`
- **THEN** the observation has no number and names `subtitle-cue-service-unmeasured`

#### Scenario: No subtitle is required (AC1)
- **GIVEN** the same delay and `subtitles` null or `ready: true`
- **THEN** the observation is numeric

### Requirement: A prepared native seek does not wait for its report

For a native seek with no hold taken, the first advancing audio-ready frame SHALL NOT depend on the seek report when the actual required video and audio ranges cover the target. It SHALL still depend on outstanding decoder/presentation and play permission work. When the required media is not held and the report is necessary to obtain it, the report SHALL be a predecessor. The page SHALL state the report's remaining time separately. An actual hold SHALL keep its own readiness prerequisites; no hold is bypassed.

#### Scenario: The target is buffered (AC2)
- **GIVEN** a native `seeking` event to a position covered by the required tracks, with no hold taken and the report due in 300 ms
- **THEN** the report is not a predecessor of the frame and 300 ms is stated for the report separately
- **AND** the outstanding decoder and presentation work remains in the frame endpoint

#### Scenario: The target is not buffered (AC2)
- **GIVEN** the same event without the required video or required audio range, 120 ms later
- **THEN** the frame waits for the required `seek-report` with 180 ms, in addition to its downstream work

#### Scenario: The player's own control (AC2)
- **WHEN** the seek comes from the player's control and takes a hold at once
- **THEN** the frame waits for `seek-hold` and no unrelated debounce is stated as a predecessor

### Requirement: A recovery enters only after its condition

The observation SHALL hold no recovery time before the recovery's condition has occurred.

#### Scenario: Nothing failed (AC3)
- **GIVEN** a gate whose reads were all answered
- **THEN** no forecast has the path `read-retry`, and the bounds equal those worked out from the scheduled ask alone

#### Scenario: A read failed (AC3)
- **WHEN** a seek gate's read throws and the loop sets its retry
- **THEN** the next ask is that retry and the path is `read-retry`

### Requirement: The observation ends with its gate run

An observation SHALL belong to one gate run. A cancelled gate, a later seek, another file and another proxy session SHALL
leave nothing of it to the next run: no ready moment, no scheduled ask and no measured answer.

#### Scenario: A second seek (AC4)
- **GIVEN** a seek gate with a numeric observation
- **WHEN** another seek takes the hold
- **THEN** the first run ends as cancelled and the second begins with `forecast-run-unmeasured`

#### Scenario: A late answer of the ended run (AC4)
- **WHEN** an answer of the first run arrives after the second began
- **THEN** it changes nothing in the second

### Requirement: A ready moment counts for one subtitle choice

A ready moment SHALL NOT be used for another subtitle choice than the one its answer weighed: not when the current choice is an embedded track and the answer's `subtitles`
does not name its file and track, and not when the current choice needs no read and the answer stated a
pending subtitle. Until an answer weighs the current choice the observation SHALL name `subtitle-choice-not-weighed`.

#### Scenario: Another track was chosen after the last answer (AC4, AC 3.2)
- **GIVEN** a gate with a numeric observation from an answer that names track 1
- **WHEN** the viewer chooses embedded track 2
- **THEN** the observation has no number and names `subtitle-choice-not-weighed`, and an answer that names track 2 makes it
  numeric again with the measured parts kept

#### Scenario: Subtitles off after an answer with a pending subtitle (AC4)
- **GIVEN** an answer whose `subtitles` is pending with a known finish
- **WHEN** the viewer turns subtitles off
- **THEN** the observation names `subtitle-choice-not-weighed` until the next answer

#### Scenario: Subtitles off after an answer without a pending subtitle (AC4)
- **GIVEN** a numeric observation from an answer whose `subtitles` is null or read
- **WHEN** the viewer turns subtitles off
- **THEN** the observation keeps its number

### Requirement: A gate releases only on an answer that knows the current subtitle choice

While the viewer's current choice is an embedded track, neither gate SHALL release on an answer whose `subtitles` does not name that file and track. An answer
that names it SHALL count whether the proxy reads the track or refused it. Turning subtitles off and a subtitle file SHALL NOT hold a gate.

#### Scenario: Another track during a seek (AC4, AC 3.2)
- **GIVEN** a seek gate with a request in flight
- **WHEN** the viewer chooses another embedded track and that request is answered `ready: true` without naming it
- **THEN** the picture stays held with `subtitles-pending`, and a ready answer that names the track releases it
- **AND** while it is held the waiting model is given `ready: false` with the reason `subtitles-pending`

#### Scenario: A track the proxy refuses (AC4, AC 3.2)
- **WHEN** a ready answer names the chosen track with `ready: true` because it cannot be read
- **THEN** the picture is released

#### Scenario: Subtitles off during a seek (AC4)
- **GIVEN** a seek held by a pending subtitle
- **WHEN** the viewer turns subtitles off
- **THEN** the page holds for no subtitle of its own, and a ready answer releases the picture

### Requirement: A gate does not wait for its timer when the subtitle wait has ended on the page

When a gate's last answer was ready and refused only because it did not name the chosen embedded track, and the viewer turns subtitles off or chooses a file, that
answer SHALL release the picture: in the seek gate at once, in the start gate at its next pass.

When a gate's last answer was refused with `subtitles-pending`, by the page or by the proxy, and the viewer has made another choice since that answer was asked for, the gate
SHALL ask again once without waiting for its scheduled ask: the seek gate at once, the start gate at its next pass. The choice is written before that ask, on the same connection.

#### Scenario: The choice was made while the request was in flight (AC2, AC4, AC 3.2)
- **GIVEN** a seek gate that asked at 0 ms, another embedded track chosen at 50 ms and a ready answer at 60 ms that does not name it
- **THEN** the gate asks again at 60 ms, the ask is traced as woken by `subtitle-choice-written`, and a ready answer that names the track releases the picture

#### Scenario: That answer does not name it either (AC2, AC 3.2)
- **WHEN** the answer to the second ask does not name the track
- **THEN** the next ask is the one by the gate's own rule

#### Scenario: Subtitles off, or a file, while the page holds a seek (AC1, AC4)
- **GIVEN** a seek gate whose ready answer at 60 ms the page refused because it did not name the chosen track
- **WHEN** the viewer turns subtitles off, or chooses a file, at 100 ms
- **THEN** the picture is released at 100 ms with no further ask

#### Scenario: Subtitles off while the proxy waits for a track (AC1, AC4, AC 3.2)
- **GIVEN** a gate whose last answer was `ready: false` with the reason `subtitles-pending`
- **WHEN** the viewer turns subtitles off at 200 ms
- **THEN** the seek gate asks at 200 ms and the start gate at its next pass

#### Scenario: The start gate (AC2, AC 3.2)
- **GIVEN** a start gate held by the page for a choice the last answer did not name, with the next ask due in 1400 ms
- **WHEN** the choice was made after that answer was asked for
- **THEN** its next pass asks

#### Scenario: The proxy waits for the subtitle and no choice was made (AC2)
- **GIVEN** an answer `ready: false` with the reason `subtitles-pending`
- **WHEN** no choice was made since it was asked for
- **THEN** the next ask stays the one by the gate's own rule

### Requirement: The proxy is told each subtitle choice once and as it is

The page SHALL write the current choice as the fact `subtitles` of the viewer's store, and a downloaded subtitle file as `{ off: true }`, so that the proxy
drops the embedded track chosen before. Writing the choice that is there already SHALL send nothing. A track that finishes
loading SHALL be shown or not by the choice the viewer has already made, whether or not the text tracks have raised `change`.

#### Scenario: A downloaded file after an embedded track (AC1, AC4)
- **GIVEN** an embedded track the proxy recorded
- **WHEN** the viewer chooses an OpenSubtitles or Jimaku file
- **THEN** the fact is `{ off: true }`, and no gate is held for a subtitle

#### Scenario: A subtitle file beside the video (AC1)
- **WHEN** the viewer chooses a subtitle file of the torrent
- **THEN** the fact is that file's index with `trackIndex: null`

#### Scenario: The menu's choice raises the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** the text tracks raise `change` for it
- **THEN** one change is sent

#### Scenario: The chosen track finishes loading before the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** that track finishes loading before the text tracks raise `change`
- **THEN** it is shown, and the fact stays that of the choice

#### Scenario: Tracks the language does not tell apart (AC4)
- **GIVEN** two embedded tracks of one language without a title, or a track without a language
- **WHEN** the viewer chooses one of them and the tracks finish loading
- **THEN** only the chosen track is shown, and it is the one in the fact

### Requirement: A value of the proxy stays on its log line

The page's `[evt]` lines SHALL have their control characters escaped.

#### Scenario: A line break in a reason (AC1)
- **GIVEN** an answer whose `subtitles.unknown` or `reason` holds a line break
- **THEN** each `[evt]` line written for it is one line, with `\u000a` in its place

### Requirement: The observation is compared with what happened

The page SHALL log the observation when its path or its unknown fact changes, and at the release SHALL log the last forecast
made before the releasing request was sent, the actual time and the three parts of the answer.

#### Scenario: A release (AC2)
- **WHEN** a gate releases
- **THEN** one `readiness observed` line carries the forecast bounds, the actual time and the proxy, transit and page parts

### Requirement: The canonical first advancing frame has the required audio

The page SHALL observe the first advancing audio-ready frame of the current action, with tracing on or off. It SHALL use actual finite media time and frame progression, the active required track facts and actual half-open range coverage at the frame's media time. A paused target, a still-seeking frame, a frame under a hold, a duplicate or stale callback, unknown required-audio coverage or unproved current decoder evidence SHALL NOT establish completion. The published observed endpoint SHALL carry the current action/attempt/seek identity, original monotonic frame timestamp and elapsed from the original action, and a distinct later confirmation timestamp when needed. It SHALL be emitted once and all production consumers and optional wait traces SHALL use that result. A new source, attempt, seek, target, required track, hold or pause invalidates obsolete candidates as appropriate. These observations SHALL NOT change the existing release verdict, user pause behavior or the paused-target-ready rule.

#### Scenario: Video precedes required audio (AC1)
- **GIVEN** video frames with no required audio covering the media time, including the case that media time equals the audio range's end
- **WHEN** frame callbacks arrive
- **THEN** completion is absent; the first eligible advancing frame with the required audio evidence supplies the canonical timestamp when its advance is established
- **AND** later callbacks/confirmation SHALL NOT replace its timestamp

#### Scenario: A paused target is not an advancing frame (AC1)
- **GIVEN** a paused target frame whose media becomes available
- **WHEN** a later unpaused eligible frame advances
- **THEN** the paused target is not the canonical frame; the moving frame is observed at its actual mark

#### Scenario: Stale or unproved facts (AC1)
- **GIVEN** a new seek/source/attempt and a callback from its predecessor, duplicated frame count, a pending audio inventory, or only an old source's cumulative decoder evidence
- **THEN** none is evidence of current completion

#### Scenario: Trace and page agree (AC1)
- **GIVEN** the same current action, with tracing enabled and disabled in separate deterministic replays
- **THEN** each page emits exactly one canonical frame result with the same timestamp and elapsed; optional trace records that same timestamp when enabled

### Requirement: The completion forecast joins only actual required predecessors

The page SHALL compute the first advancing audio-ready frame endpoint from the current required media/metadata, readiness observation, actual hold owners and play permission, and actual decoder/presentation predecessors. Independent required completion marks SHALL join at the later finish; serial work SHALL enter once after its actual predecessor. A satisfied or absent operation SHALL NOT add time. An unknown required operation SHALL NOT become zero. The readiness observation SHALL NOT be added to its already included continuity/subtitle/report work. A C6 action-sized envelope SHALL NOT be added as work to its own children. C6a SHALL be recorded only for its actual applicable presentation tail after `playing`; it SHALL NOT duplicate an equivalent cold-start C6 tail, or become negative if the frame precedes `playing`.

#### Scenario: Independent branches and serial tail (AC3)
- **GIVEN** separate video, audio, gate and other hold finish marks of 70, 110, 140 and 120 ms from one origin, followed by actual serial permission and presentation work of 20 and 15 ms
- **THEN** release is at 140 ms and completion is at 175 ms; C6 enclosing that entire wait adds nothing

#### Scenario: Another hold finishes last (AC3)
- **GIVEN** the same media and tail with a gate finish at 90 ms and other actual hold ending at 120 ms
- **THEN** completion is at 155 ms

#### Scenario: Prepared and unprepared (AC2, AC3)
- **GIVEN** a genuinely prepared hold-free seek with 40 ms of known remaining presentation work and 300 ms until an unrelated report
- **THEN** its endpoint is 40 ms in this synthetic schedule
- **AND** an actual hold ending at 200 ms, when that same work follows release, makes it 240 ms

### Requirement: The running page publishes the current endpoint and its unknown facts

The production browser path SHALL call the completion calculation with current owner-provided action and gate/media/hold/permission/presentation facts, revising or invalidating them when they change. It SHALL expose the resulting endpoint status to the existing observation and waiting consumers, including a named unknown for any missing required fact and a distinct external wait for blocked autoplay or viewer interaction. On completion the observed canonical frame and its timestamp SHALL replace pending status, not pretend that a forecast became exact. A numeric full-frame point SHALL be absent unless all required pending work has valid scoped service/uncertainty support. Unsupported decoder or presentation work, unknown track readiness, invalid time marks, and external waits SHALL leave a full numeric point unavailable. No historical whole-wait or arbitrary correction duration SHALL substitute. A hardcoded absent point without live dependency status or an unused pure helper SHALL NOT satisfy this requirement.

#### Scenario: Continuity is measured but presentation is not (AC4)
- **GIVEN** a real current readiness observation and required media facts whose numerical times are supported, and no scoped model of the remaining decoder/presentation service
- **WHEN** the production consumer processes that observation
- **THEN** the pending full-frame endpoint names the missing decoder/presentation fact and publishes no full numeric point; the readiness forecast retains its existing meaning

#### Scenario: Permission requires the viewer (AC4)
- **GIVEN** the browser refuses autoplay with `NotAllowedError` or the viewer deliberately stops playback
- **THEN** the endpoint reports an external wait, not an estimated viewer reaction time
- **WHEN** permission is granted and advancing audio-ready playback is established
- **THEN** the endpoint records the actual frame mark

#### Scenario: A later action or answer (AC4)
- **GIVEN** a pending endpoint for an action with an earlier numerical readiness observation
- **WHEN** a new target or seek invalidates its predecessor, or fresh current facts identify a new missing prerequisite
- **THEN** the old result cannot label the current endpoint, whose status reflects the new current facts

#### Scenario: The required report of a seek (AC 3.2)
- **GIVEN** a pending seek endpoint that requires the seek's report
- **WHEN** the wait of that seek ends `adopted`, and in a second run the wait of an earlier seek does
- **THEN** the obligation is settled in the first run and not in the second; a reconnect in between writes no new seek

### Requirement: Actual first-frame action evidence preserves causal identity

The opt-in browser wait trace SHALL publish versioned actual-evidence records using the shared contract. The original input is observed before source identity is known; the selected playlist file starts its own wait at the choice, rather than charging the time the viewer spent choosing. The frame action retains its original browser-monotonic mark through revisions and retries. A viewer-authorized Retry after a failed, timed-out or no-frame terminal SHALL explicitly reopen that action at a higher revision and preserve the old terminal; other terminals and late callbacks SHALL NOT reopen it. A distinct seek gesture (even to the same position) supersedes its predecessor; a continuous native seek revision is not a new gesture. A track hold or a verified picture-stopping quality change has an action of its own, not a fabricated wait during continuous playback. Completion SHALL use the original presentation mark of the existing canonical first advancing audio-ready frame and keep any later confirmation separate. Replaced callbacks SHALL NOT settle the current action. Each request SHALL capture its page, action, revision, consumer, the id of the present seek (`seekId`, null while no file is open) and its request identity in one step, before its own asynchronous work; a media request that waits for the answer to a seek SHALL capture them after that wait. An abort SHALL preserve that context; a reissue SHALL preserve page, action, revision, consumer and `seekId` and have a request identity of its own. The page SHALL state the id in the context and in the records `identity` of a request and `clock`, SHALL NOT take it from an address, and SHALL compare it for equality only. The overlay sequence, trace wait and attempt, and pre-file input SHALL be linked by explicit identities. Trace absence SHALL NOT affect playback release or control decisions. On permanent page departure, the browser SHALL end each still-outstanding request observation as cancelled and detach its demand before closing the evidence stream. Later callbacks SHALL NOT settle those observations again or reopen the stream. This retirement SHALL NOT cancel the proxy’s work or alter transport behavior.

#### Scenario: Original and replacement action
- **WHEN** a single-file open is retried or reconnects, or a viewer makes a new seek to an identical target
- **THEN** a retry retains its action origin; a new gesture has its own origin and the previous action ends as superseded
- **AND** the first accepted advancing frame ends only its own action at the actual presentation mark.

#### Scenario: Clock observation of a captured request
- **WHEN** a response supplies the exact captured `page`, `action`, `revision`, `consumer`, `seekId` and `request` in validated `traceClock` metadata, with the native proxy stream incarnation and matching clock epoch
- **THEN** publish the dedicated browser `clock-witness` send and receipt boundaries once, before the clock record, with their original boundary times and actual publication time; ordinary opening marks retain their independent timestamps
- **AND** report bounded age using only differences on the same clock and ordered capture brackets; if the identity or interval is missing, mismatched or stale, give an explicit reason instead.

#### Scenario: Requests on both sides of a seek (AC 3.2)
- **GIVEN** a page that sent a request before a file was opened, one under seek `a` and one after seek `b` was written
- **THEN** their contexts have `seekId` null (written, not left out), `a` and `b`, also while `b` is not answered yet

#### Scenario: A media request waits for the answer (AC 3.2)
- **GIVEN** a load that begins while seek `b` is unanswered, with the frame action revised during the wait
- **WHEN** the seek is answered and the request is sent
- **THEN** its context has `b` and the action and revision of that moment

#### Scenario: A media request is sent again on another connection (AC 3.2)
- **GIVEN** a load sent under seek `a` whose connection is replaced
- **WHEN** it is asked again after the page's action and present seek have changed
- **THEN** it has a new request identity, and the action, revision and `seekId` `a` it was first sent with

#### Scenario: A response that names another seek (AC 3.2)
- **WHEN** a response arrives after a seek, or its request scope or its `frameForecast` has another `seekId` than the request was sent with, null included
- **THEN** its `clock` has the `seekId` it was sent with, an explicit reason and no age
- **AND** the reason of a response that arrives after a seek is `stale-revision`

### Requirement: A film that plays from its web seed waits for no forecast

While the element plays a file from an `http:` or `https:` address of its own, no proxy prepares or forecasts it. This goes before what other requirements say of a seek and of a play after one. A seek of the viewer SHALL take no hold, by the player's control or the browser's own, with a connection to a proxy, with none, and with one lost during the seek. The film SHALL play on from the new place as soon as the element can play, in the state `ADVANCING`. A seek of a film that the viewer has paused SHALL leave it paused at the new place in `PAUSED`, and the next play SHALL start at once. A later seek SHALL replace an earlier one.

While the element has no data for its place, the state of a film that is not paused SHALL be `STALLED`. The waiting notice SHALL be shown, for a paused film too, and SHALL go when the element has the picture. A start at a place from the address and a Retry SHALL have no wait but the opening. The page SHALL log `no seek hold: the film plays from its web seed` for each seek.

A film that a proxy serves SHALL wait for its forecast as before, also when its torrent names a web seed, and also after another file played from its web seed.

#### Scenario: The place is there (AC 7)
- **WHEN** the viewer moves a film that plays from its web seed to a place the element can play, forward or back, with a connection, with none, or with one that came after a loss
- **THEN** it plays on from there within a second, in `ADVANCING`, and with no waiting notice

#### Scenario: The place comes later (AC 7)
- **WHEN** the web seed gives the data of the new place 5 s after the seek
- **THEN** the state is `STALLED` with the waiting notice until then, and the film plays on from there

#### Scenario: The connection is lost during the seek (AC 7)
- **WHEN** the connection to the proxy is lost while the element waits for the new place
- **THEN** the wait goes on, no error comes, and the film plays on once the element has the data

#### Scenario: Two seeks (AC 7)
- **WHEN** the viewer moves the film twice, at once, 100 ms or 1 s apart, or again while the element waits for the first place
- **THEN** it plays on from the second place

#### Scenario: A seek while paused (AC 7)
- **WHEN** the viewer moves a paused film, and later plays it
- **THEN** it stays paused at the new place in `PAUSED`, and then plays on from there at once

#### Scenario: A start at a place and Retry (AC 7)
- **WHEN** the film is opened at a place from the address, and is opened again by Retry after the element failed
- **THEN** it plays at that place, and where it failed, and the states are `OPENING` and `ADVANCING` alone

#### Scenario: The proxy serves the film (AC 7)
- **WHEN** the viewer moves a film that comes over the proxy, and the forecast is not ready although the element could play
- **THEN** the film stays held in `SWITCHING`, and plays on when the forecast is ready

### Requirement: Actual readiness and first frame have separate evidence

In the actual trace the browser SHALL relate the original intent to the
track coverage, report requirement, independent holds, readiness decision,
subtitle veto, permission and canonical frame. An unneeded report SHALL be
marked as skipped for presentation even when it is scheduled in the
background. Response receipt, page verdict and hold release SHALL remain
separate. Frame evidence SHALL retain the candidate and advancing
confirmation marks, including local coverage and audio counter evidence.

#### Scenario: A prepared seek precedes its report

- **GIVEN** the native seek target is already covered by its required tracks and has no hold
- **WHEN** playback advances before the report timer wakes
- **THEN** the trace records the report exclusion and the independently observed frame and confirmation.
