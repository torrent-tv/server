## ADDED Requirements

### Requirement: Playback readiness is not the first advancing audio-ready frame

The waiting presentation SHALL consume the current browser endpoint status and canonical first advancing audio-ready frame observation, using the same action identity and original frame timestamp as the page's diagnostics. A current pending endpoint SHALL name its missing required prerequisite for diagnostics, while preserving the existing readiness and cushion messages. A finite safe-continuity delay or gate-observation time SHALL NOT appear as the end-to-end "until playback" estimate. Without valid scoped service support for all required work, the numeric full-frame estimate SHALL be absent. The endpoint contract SHALL distinguish actual observed completion, external wait, and an unavailable future point.

#### Scenario: A partial forecast arrives (AC4)
- **GIVEN** a current production update with a finite continuity and readiness observation but unmeasured decoder/presentation work
- **THEN** the full-frame ETA is unavailable, the endpoint diagnostic names the missing work, and existing readiness/cushion text still describes the real gate

#### Scenario: Completion notification is later than the frame (AC1, AC4)
- **GIVEN** the canonical frame was observed at 200 ms from the action and established or notified later
- **THEN** the consumer records 200 ms rather than the notification time, and stale or subsequent callbacks cannot change it
