# fragment-telemetry — delta spec (server)

## ADDED Requirements

### Requirement: A fragment sample's bytes are the loader's byte count

The `bytes` of a fragment sample the page reports SHALL be
`data.frag.stats.loaded` at the hls.js `FRAG_LOADED` event. The page SHALL NOT
read `data.payload.byteLength`, which hls.js has already transferred to its
transmuxer worker at that event. A fragment whose `stats.loaded` is not a
positive safe integer SHALL NOT be recorded.

#### Scenario: Payload detached, loaded count present
- **GIVEN** a `FRAG_LOADED` event whose `payload` is a zero-length buffer and
  whose `frag.stats.loaded` is 64
- **WHEN** the fragment is then parsed
- **THEN** the recorded sample's `bytes` is 64

#### Scenario: No loaded count
- **GIVEN** a `FRAG_LOADED` event whose `frag.stats.loaded` is 0 or missing
- **WHEN** the fragment is then parsed
- **THEN** no sample is recorded
