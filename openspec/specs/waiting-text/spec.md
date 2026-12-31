# waiting-text Specification

## Purpose
TBD - created by archiving change wait-text-for-every-reason. Update Purpose after archive.

## Requirements

### Requirement: A reason with no text of its own is shown as a wait that is not confirmed

The waiting overlay's last line SHALL be, for an answer that is not ready, the text of its reason when the page has one, and
otherwise "Playback readiness has not been confirmed", the text of `minimum-safe-delay`. The page SHALL NOT show "Required
playback measurements are unavailable" for any input. A finite estimate and `readinessUnavailable` SHALL keep their
precedence. The overlay SHALL log, once per wait and reason, that a reason has no text of its own.

#### Scenario: Reasons the page has no text for (AC-48)
- **GIVEN** `formatWaitingText` and the readiness reasons `init-size-unavailable`, `run-open-unavailable`,
  `encoder-input-path-unknown`, `forecast-running` and an invented `not-a-known-reason`
- **WHEN** each is given as `readinessReason`
- **THEN** the last line of each text is "Playback readiness has not been confirmed"

#### Scenario: Reasons that keep their text (AC-48)
- **GIVEN** the 12 reasons that keep an entry (`forecast-not-received`, `incomplete-state`, `separate-audio-not-observed`,
  `timeline-unavailable`, `link-rate-unavailable`, `segment-size-unavailable`, `download-rate-unavailable`,
  `minimum-safe-delay`, `source-input-ranges-unavailable`, `source-measurement-unavailable`, `media-continuity-unavailable`,
  `service-not-advancing`)
- **WHEN** each is given as `readinessReason`
- **THEN** the last line of each text is the text it had before this change

#### Scenario: The subtitle wait names the selected subtitles
- **GIVEN** the reason `subtitles-pending`
- **WHEN** it is given as `readinessReason`
- **THEN** the last line is "The selected subtitles are being read"

#### Scenario: The two reasons the proxy no longer sends (AC-48)
- **GIVEN** `encode-rate-unavailable` and `download-schedule-unavailable`
- **WHEN** each is given as `readinessReason`
- **THEN** the last line is "Playback readiness has not been confirmed", and `hasReasonText` is false for both

#### Scenario: The proxy's room reasons still name no disk (AC-48)
- **GIVEN** `cushion-exceeds-storage` and `download-slower-than-playback`
- **WHEN** each is given as `readinessReason`
- **THEN** the last line is "Playback readiness has not been confirmed" and the text names no disk, storage, free space or hold

#### Scenario: A proxy without the forecast and a finite estimate keep their text (AC-48)
- **GIVEN** `readinessUnavailable: true`, and separately a finite `etaSeconds`
- **WHEN** the text is formatted
- **THEN** the last line is "This proxy needs an update before playback can start", and "<duration> until playback", respectively

#### Scenario: The default text is gone (AC-48)
- **GIVEN** every input of the scenarios above
- **WHEN** their texts are collected
- **THEN** none contains "Required playback measurements are unavailable"

#### Scenario: The overlay says a missing text once per wait and reason (AC-48)
- **GIVEN** the production `#onProxyMeasured` with a fake document and console, and a `MEASURED` event carrying
  `{ ready: false, reason: "not-a-known-reason" }`
- **WHEN** the event arrives twice in one wait
- **THEN** one `[wait-text] reason not-a-known-reason has no text of its own; shown as "Playback readiness has not been
  confirmed"` line is logged; a second reason adds its own line, and a new wait (`#waitSequence` advanced) logs the first
  reason again

#### Scenario: The line is said only when the overlay shows that text (AC-48)
- **GIVEN** the same overlay
- **WHEN** a ready answer carries `trajectory-safe-now`, or `readinessUnavailable` is true so that the overlay shows its
  update text
- **THEN** no `[wait-text]` line is logged for it: the line names a reason only for an answer that keeps the wait and
  whose line is "Playback readiness has not been confirmed"; a ready answer releases the wait (review rounds 1 and 2 of
  server PR 69)

### Requirement: Playback readiness is not the first advancing audio-ready frame

The waiting presentation SHALL consume the current browser endpoint status and canonical first advancing audio-ready frame observation, using the same action identity and original frame timestamp as the page's diagnostics. A current pending endpoint SHALL name its missing required prerequisite for diagnostics, while preserving the existing readiness and cushion messages. A finite safe-continuity delay or gate-observation time SHALL NOT appear as the end-to-end "until playback" estimate. Without valid scoped service support for all required work, the numeric full-frame estimate SHALL be absent. The endpoint contract SHALL distinguish actual observed completion, external wait, and an unavailable future point.

#### Scenario: A partial forecast arrives (AC4)
- **GIVEN** a current production update with a finite continuity and readiness observation but unmeasured decoder/presentation work
- **THEN** the full-frame ETA is unavailable, the endpoint diagnostic names the missing work, and existing readiness/cushion text still describes the real gate

#### Scenario: Completion notification is later than the frame (AC1, AC4)
- **GIVEN** the canonical frame was observed at 200 ms from the action and established or notified later
- **THEN** the consumer records 200 ms rather than the notification time, and stale or subsequent callbacks cannot change it

### Requirement: One revisioned deadline follows the viewer action

The page SHALL use the first advancing audio-ready frame as the endpoint through file selection, source statistics and active playback. A deadline SHALL belong to the current action and attempt. The waiting overlay SHALL count down a supported point against its original browser mark. A repeated or out-of-order result SHALL NOT renew, clear or restore a newer deadline. A newer loss of required evidence SHALL clear the old number immediately. The observation of the frame or cancellation SHALL end the corresponding revision.

#### Scenario: A duplicate arrives after time has passed
- **WHEN** a supported result is repeated after the browser clock advances
- **THEN** the remaining duration decreases by the elapsed browser time and has the original deadline
- **AND** the expiry of a still-unconfirmed prediction leaves the time unavailable

#### Scenario: An unavailable result supersedes a point
- **WHEN** the current action loses a required service after displaying a number and an older valid response then arrives
- **THEN** the display stays nonnumeric until a newer complete result arrives

#### Scenario: A late source or old attempt answers
- **WHEN** a source read returns after active playback took over, or a request returns after reconnect, cancellation or a replacement seek
- **THEN** that response cannot change the current endpoint or the observed frame, including when the same file is read again


#### Scenario: Permission to play precedes frame presentation
- **WHEN** the gate releases playback, the current action enters ADVANCING, and a complete supported frame-tail point remains pending
- **THEN** the element may play immediately and the overlay visibly counts down that point, without the waiting spinner
- **AND** observation, cancellation, invalidation or expiry clears the advancing overlay, and a stale or terminal answer cannot restore it
- **AND** a numeric estimate is logged as rendered only when it is visible to the viewer; states that do not show the player cannot render one


#### Scenario: Prepared native seeks never leave ADVANCING
- **WHEN** a prepared native seek obtains a supported pending frame-tail point without entering a waiting state
- **THEN** the overlay starts its own one-shot refresh and counts down the original deadline even with no further media or app-state events
- **AND** duplicates cannot reset or multiply that refresh, replacement actions use their own deadlines, and expiry or a terminal result stops refreshing
- **AND** the playback element receives no extra play request from presenting the estimate

### Requirement: The displayed point requires supported work up to the canonical frame

The browser SHALL preserve the asymmetric capture age interval and evaluate all required dependencies on its own monotonic clock. Only a complete supported frame forecast SHALL display a number. The page SHALL retain diagnostic reasons, support and intervals independently. No readiness decision SHALL depend on the displayed forecast.

#### Scenario: Asymmetric transport
- **WHEN** the clocks have different origins and transit in each direction can differ
- **THEN** source and progress keep the full range of possible ages, and uncertainty without a supported point remains nonnumeric
- **AND** invalid epochs or impossible marks cannot provide a required time

#### Scenario: All remaining work is supported
- **WHEN** the running page has matching service evidence for the last operation and every prerequisite is satisfied or supported
- **THEN** the waiting overlay displays the full forecast and logs its action, revision and original deadline

#### Scenario: Only delivery is measured
- **WHEN** first required fragments, safe readiness or a gate observation have finite times but required presentation or audio evidence is missing
- **THEN** the endpoint names the missing fact, the estimate stays absent and the readiness and cushion messages remain available

### Requirement: Numeric visibility is observed at the waiting overlay

The opt-in actual trace SHALL retain the overlay's estimate revision,
deadline, raw seconds, formatted label and observed DOM visibility when an
estimate is shown. It SHALL retain when the overlay clears the number or
does not show one. The canonical frame mark SHALL identify a render that
occurred after the frame. Observed DOM visibility SHALL carry no claim of
paint.

#### Scenario: A later confirmation exposes a late display

- **GIVEN** the overlay displays a subsecond number after the candidate frame
- **WHEN** the second callback confirms that earlier frame
- **THEN** the trace retains the render and records its late disposition.
