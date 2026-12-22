# request-demand-telemetry — delta spec (server), the audio stream's waits

## ADDED Requirements

### Requirement: The audio stream's wait states are sent by name

`inFlightStreamsOf` SHALL send the hls.js stream states `WAITING_INIT_PTS` and `WAITING_TRACK` of a stream entry as they
are, with the entry's `sn` and `releasedAgeMs` as for any other state. A state it does not list SHALL still be sent as
`OTHER`.

#### Scenario: An audio fragment waits for the picture's timestamps (AC-37)
- **GIVEN** an `hls` whose `inFlightFragments.audio` is `{ frag: { sn: 0 }, state: "WAITING_INIT_PTS" }`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio` is `{ state: "WAITING_INIT_PTS", sn: 0, releasedAgeMs: <its age or null> }` with no `stoppedFor`

#### Scenario: The audio stream waits for its track (AC-37)
- **GIVEN** an `hls` whose `inFlightFragments.audio.state` is `WAITING_TRACK`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio.state` is `WAITING_TRACK`

#### Scenario: An unlisted name is still `OTHER` (AC-37)
- **GIVEN** an `hls` whose audio state is `KEY_LOADING`, `FRAG_LOADING_WAITING_RETRY` or `NOT_A_STATE`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio.state` is `OTHER`

#### Scenario: The names carry no stop reason (AC-37)
- **GIVEN** `stoppedFor` given as `"seek-restatement"` and an audio stream in `WAITING_INIT_PTS`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio` has no `stoppedFor`
