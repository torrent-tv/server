## MODIFIED Requirements

### Requirement: Browser delivery evidence follows the actual operation and generation

The opt-in browser trace SHALL publish shared, bounded, versioned delivery
records for request, selection, validation and page work with action,
generation and exact physical attempt identity. Missing internal evidence
SHALL be named. The trace SHALL NOT alter viewer intents, allocation, retry,
playback decisions, continuity or forecast; disabled tracing SHALL write no
delivery records.

#### Scenario: The current selection and seek change while a reply is delayed
- **WHEN** allocation/playlist or HLS loaders face a newer adopted position, aborted attempt, soundtrack or quality choice
- **THEN** selected scope and old/new attempts SHALL remain distinct and preserve the original input time
- **AND** an old callback SHALL NOT complete the newer request or establish a new buffer’s coverage
- **AND** a late HLS body acceptance SHALL remain on the entered request and SHALL NOT publish a body-accepted cut under a stale scope
- **AND** allocation position adoption SHALL remain distinct from a live seek effect, without another allocation seek POST or added wait
- **AND** elapsed time, synthetic work, URL similarity, readiness or forecast data SHALL NOT replace missing owner evidence.

#### Scenario: Audio is absent, muxed, separate, unknown or changed
- **WHEN** values at the actual inventory or stream-choice owners are observed
- **THEN** pending empty inventory, known absent audio, shared muxed work and separate selected soundtrack SHALL be distinguishable
- **AND** same-stream reuse SHALL require evidence for the same still-valid item/selection lifetime
- **AND** a current media buffer cut after a revision or a seek SHALL be preceded by a read of the actual audio inventory in that scope, not an assumed copy of an earlier observation.
- **AND** a delayed soundtrack notification SHALL complete a diagnostic choice only when its actual event owner matches the current group and track, not a reused numeric slot. Ordinary playback callbacks SHALL remain unchanged.

#### Scenario: The current allocation attempt receives a terminal refusal
- **WHEN** the browser observes a terminal answer to the actual allocation POST
- **THEN** the opt-in trace SHALL capture a terminal cut after the refusal, naming the same operation, request, scope and original input time
- **AND** a retryable answer or warmup SHALL NOT emit a terminal cut, and the cut SHALL NOT establish allocation readiness or media work
- **AND** the ordinary rejection and any caller-level recovery policy SHALL remain unchanged.

#### Scenario: Source-only statistics accompany an active viewer
- **WHEN** buffering polls source-only statistics without a consumer
- **THEN** the request SHALL carry no viewer-action claim in the actual trace
- **AND** the request URL, statistics, scheduling and genuinely viewer-owned requests SHALL remain unchanged.

#### Scenario: The matched native response delivers ordinary frames and a final marker
- **WHEN** the browser observes an ordered response on the request's native lane
- **THEN** the trace SHALL witness ordinary body frames at the first and power-of-two positions, independently of header and final marker
- **AND** the checkpoints SHALL preserve separate payload and application-byte counts, with the first extra post-cancel payload observation never claiming an unmatched physical frame
- **AND** transport, partial receipt, cancellation and semantic admission SHALL remain distinct and unchanged.
