## ADDED Requirements

### Requirement: Browser opening and seek observations use the actual trace

The browser SHALL use the opt-in version 2 actual trace to record
`frame-observation`, `readiness-observation`, `subtitle-observation` and
`display-observation` at their owners. Each observation SHALL retain the
action and revision, the producer's monotonic clock and the known seek
identity. A readiness request, its response and the page's evaluation SHALL
share the transport request identifier. A record SHALL contain bounded
diagnostic data and SHALL exclude media addresses, cue text and credentials.

#### Scenario: An older response arrives after replacement

- **GIVEN** an earlier seek request is still in flight when the target changes
- **WHEN** the earlier response arrives
- **THEN** the response retains its captured request identity and cannot acknowledge the replacement.
