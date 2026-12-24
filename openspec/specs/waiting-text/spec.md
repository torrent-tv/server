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
