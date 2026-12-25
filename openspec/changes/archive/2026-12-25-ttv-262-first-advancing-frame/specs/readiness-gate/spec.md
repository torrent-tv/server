## MODIFIED Requirements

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

## ADDED Requirements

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
- **WHEN** a new target or generation invalidates its predecessor, or fresh current facts identify a new missing prerequisite
- **THEN** the old result cannot label the current endpoint, whose status reflects the new current facts
