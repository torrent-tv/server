# wait-supply-line — delta spec (server), the handover between the two start waits

## ADDED Requirements

### Requirement: The first-segment poll's progress read in flight is the pre-buffer wait's first read

When the first-segment poll is stopped while a progress read of its own is in flight, that read SHALL be handed to the
pre-buffer wait, whose first progress read SHALL be that read, not a new request. The supply-line read that follows every
progress read of the pre-buffer wait SHALL follow it. With no read in flight the pre-buffer wait SHALL read as before.

#### Scenario: Metadata resolves while a poll read is in flight (AC-44)
- **GIVEN** the production `#startTranscodeProgressPoll`, `#showWaitProgress`, `#waitForPrebuffer` and
  `#fetchBufferingStats` with a fake transport whose first progress answer is held, and file index 3 being opened
- **WHEN** the poll's stop function is called before that answer arrives, and the pre-buffer wait is started with what stop
  returned, and then the answer is released
- **THEN** exactly one progress request was sent for that read, and exactly one request
  `/api/sources/<key>/stats?fileIndex=3` follows it before the next progress request

#### Scenario: The handed-over read keeps the time the poll asked it (AC-44)
- **GIVEN** a poll read asked at time t1, a subtitle answered at t2 > t1, and the pre-buffer wait taking that read over at
  t3 > t2
- **WHEN** the wait stores the read's answer
- **THEN** its `cachedProgressRequestedAt` is t1, and the subtitle hold counts the subtitle as not weighed

#### Scenario: No read in flight (AC-44)
- **GIVEN** the same page and a poll that is between two reads when it is stopped
- **WHEN** the stop function is called
- **THEN** it returns null, and the pre-buffer wait sends its own first progress request as before

#### Scenario: The handed-over read fails (AC-44)
- **GIVEN** a held poll read that then fails with a `no-capacity` outcome while another proxy may serve
- **WHEN** the pre-buffer wait has taken it over
- **THEN** the wait handles the failure as it handles a failure of its own read, and no second progress request is sent for it

#### Scenario: The poll renders nothing after its stop (AC-44)
- **GIVEN** the first scenario
- **WHEN** the answer is released
- **THEN** the poll makes no stats request and renders no progress of its own: only the pre-buffer wait reads stats for it
