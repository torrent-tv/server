## ADDED Requirements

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

For a native seek with no hold taken, the page SHALL state that the frame waits for nothing when the target is buffered, with
the time left to the seek report beside it, and that it waits for the report when the target is not buffered.

#### Scenario: The target is buffered (AC3)
- **GIVEN** a native `seeking` event to a buffered position, with the report due in 300 ms
- **THEN** the frame waits for `nothing` with 0 ms, and 300 ms is stated for the report

#### Scenario: The target is not buffered (AC3)
- **GIVEN** the same event to a position that is not buffered, 120 ms later
- **THEN** the frame waits for `seek-report` with 180 ms

#### Scenario: The player's own control (AC3)
- **WHEN** the seek comes from the player's control
- **THEN** the hold is taken at once, the frame waits for `seek-hold` and no report time is stated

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

A ready moment SHALL NOT be used for another subtitle choice than the one its answer weighed: not when the answer was asked
for before the report of the current choice settled, and not when the current choice needs no read and the answer stated a
pending subtitle. Until an answer weighs the current choice the observation SHALL name `subtitle-choice-not-weighed`.

#### Scenario: Another track was reported after the last answer (AC4)
- **GIVEN** a gate with a numeric observation from an answer asked at 1000 ms
- **WHEN** the report of another embedded track settles at 1200 ms
- **THEN** the observation has no number and names `subtitle-choice-not-weighed`, and an answer asked after 1200 ms makes it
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

While the report of the viewer's current choice of an embedded track is unanswered, and for an answer asked before it was
answered, neither gate SHALL release. Turning subtitles off, a subtitle file and a refused report SHALL NOT hold a gate.

#### Scenario: Another track during a seek (AC4)
- **GIVEN** a seek gate with a request in flight
- **WHEN** the viewer chooses another embedded track and that request is answered `ready: true`
- **THEN** the picture stays held with `subtitles-pending`, and a ready answer asked after the report settled releases it
- **AND** while it is held the waiting model is given `ready: false` with the reason `subtitles-pending`

#### Scenario: Subtitles off during a seek (AC4)
- **GIVEN** a seek held by a pending subtitle
- **WHEN** the viewer turns subtitles off
- **THEN** the page holds for no subtitle of its own, and a ready answer releases the picture

### Requirement: A gate does not wait for its timer when the subtitle wait has ended on the page

When a gate's last answer was ready and refused only because the report of an embedded track was unanswered when it was asked
for, and the viewer turns subtitles off or chooses a file, that answer SHALL release the picture: in the seek gate at once, in
the start gate at its next pass.

When a gate's last answer was refused with `subtitles-pending`, by the page or by the proxy, and the report of the current choice
has settled since that answer was asked for, accepted or refused, the gate SHALL ask again without waiting for its scheduled ask:
the seek gate at once, the start gate at its next pass.

#### Scenario: The report settles after the answer (AC2, AC4)
- **GIVEN** a seek gate whose answer at 60 ms was `ready: true` while the report of another track was unanswered
- **WHEN** the report settles at 100 ms
- **THEN** the gate asks at 100 ms, the ask is traced as woken by `subtitle-report-settled`, and the ready answer to it releases
  the picture
- **AND** until that answer the observation names `subtitle-choice-not-weighed` when the report was accepted, and has the path
  `event` when it was refused

#### Scenario: The report settled while the request was in flight (AC2, AC4)
- **GIVEN** a seek gate that asked at 0 ms, a report that settled at 50 ms and a ready answer at 60 ms
- **THEN** the gate asks again at 60 ms

#### Scenario: Subtitles off, or a file, while the page holds a seek (AC1, AC4)
- **GIVEN** a seek gate whose ready answer at 60 ms the page refused for the unanswered report of an embedded track
- **WHEN** the viewer turns subtitles off, or chooses a file, at 100 ms
- **THEN** the picture is released at 100 ms with no further ask, before that choice's own report is answered

#### Scenario: Subtitles off while the proxy waits for a track (AC1, AC4)
- **GIVEN** a gate whose last answer was `ready: false` with the reason `subtitles-pending`
- **WHEN** the viewer turns subtitles off and the proxy answers that report at 200 ms
- **THEN** the seek gate asks at 200 ms and the start gate at its next pass

#### Scenario: The start gate (AC2)
- **GIVEN** a start gate held by the page for the report, with the next ask due in 1400 ms
- **WHEN** the report settles
- **THEN** its next pass asks

#### Scenario: The proxy waits for the subtitle and no choice was made (AC2)
- **GIVEN** an answer `ready: false` with the reason `subtitles-pending`
- **WHEN** no report has settled since it was asked for
- **THEN** the next ask stays the one by the gate's own rule

### Requirement: The proxy is told each subtitle choice once and as it is

The page SHALL report a downloaded subtitle file as no selection of the torrent's subtitles (`off: true`), so that the proxy
drops the embedded track chosen before. It SHALL report one choice once while it stays the current choice, and SHALL report it
again when the viewer makes it after a refusal, after another choice or in another subtitle context. A track that finishes
loading SHALL be shown or not by the choice the viewer has already made, whether or not the text tracks have raised `change`.

#### Scenario: A downloaded file after an embedded track (AC1, AC4)
- **GIVEN** an embedded track the proxy recorded
- **WHEN** the viewer chooses an OpenSubtitles or Jimaku file
- **THEN** the page posts `trackIndex: null, off: true` with the video's file index, and holds no gate for a subtitle

#### Scenario: A subtitle file beside the video (AC1)
- **WHEN** the viewer chooses a subtitle file of the torrent
- **THEN** the page posts that file's index with `trackIndex: null, off: false`

#### Scenario: The menu's choice raises the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** the text tracks raise `change` for it
- **THEN** the proxy is told once

#### Scenario: The chosen track finishes loading before the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** that track finishes loading before the text tracks raise `change`
- **THEN** it is shown, and the state of its report stays that of the choice

#### Scenario: Tracks the language does not tell apart (AC4)
- **GIVEN** two embedded tracks of one language without a title, or a track without a language
- **WHEN** the viewer chooses one of them and the tracks finish loading
- **THEN** only the chosen track is shown, and its report is the one that counts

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
