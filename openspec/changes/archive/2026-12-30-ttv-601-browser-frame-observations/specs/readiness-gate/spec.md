## ADDED Requirements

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
