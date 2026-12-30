## ADDED Requirements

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
- **AND** allocation position adoption SHALL remain distinct from a live seek effect, without another allocation seek POST or added wait
- **AND** elapsed time, synthetic work, URL similarity, readiness or forecast data SHALL NOT replace missing owner evidence.

#### Scenario: Audio is absent, muxed, separate, unknown or changed
- **WHEN** values at the actual inventory or stream-choice owners are observed
- **THEN** pending empty inventory, known absent audio, shared muxed work and separate selected soundtrack SHALL be distinguishable
- **AND** same-stream reuse SHALL require evidence for the same still-valid item/selection lifetime.
- **AND** a delayed soundtrack notification SHALL complete a diagnostic choice only when its actual event owner matches the current group and track, not a reused numeric slot. Ordinary playback callbacks SHALL remain unchanged.

### Requirement: Browser evidence distinguishes delivery, clock, parse and buffer execution

The page SHALL distinguish actual transfer acceptance from parse, missing and
consumed picture timing, buffer creation, init/media append request, queue
release, native execution, acknowledgement/failure and observed track ranges.
Where native work is inaccessible it SHALL use a truthful bracket or a named
missing reason. Overlapping callback or request envelopes SHALL not establish
processor time.

#### Scenario: Accepted audio awaits an exact picture timestamp
- **WHEN** the complete current sound response is accepted before picture timing and the pin-matching timing announcement is observed before it is consumed
- **THEN** transport SHALL be complete at the earlier cut but audio SHALL remain blocked until the consuming branch
- **AND** a wrong continuity counter, earlier player generation or preexisting unrelated anchor SHALL NOT release it.

#### Scenario: A current MAIN clock is retained and consumed without a cache wait
- **WHEN** the pinned audio parser uses a clock that its still-current MAIN owner produced earlier
- **THEN** the verified retained-ready edge SHALL cite the exact earlier MAIN availability and retain the MAIN selection, track, item, fragment, part and chunk coordinates
- **AND** the distinct alternate audio consumption SHALL cite that retained-ready edge, and the actual audio parser dispatch SHALL cite the consumption release
- **AND** the two selections, tracks, items and fragment or part coordinates need not be equal; their current player, scope, continuity and actual owner lifetimes SHALL match the observed dependency
- **AND** direct warm use SHALL NOT invent a pending-cache wait or wake. Cached audio must remain blocked until the actual take.

#### Scenario: A current chunk is parsed and its append remains queued
- **WHEN** a matching audio/page fragment has parsed and the required append is queued or blocked on buffer setup or a picture append
- **THEN** remaining transfer SHALL be independent of queue and execution
- **AND** only matching current operation/attempt acknowledgement and current track-range evidence SHALL establish completion
- **AND** stale ranges, updateend after an error, a numeric sequence or timestamp overlap alone SHALL not grant that proof.

#### Scenario: Metadata readiness is observed for the current player

- **WHEN** a metadata-only wait succeeds on the current player
- **THEN** only its actual media ready state is proven, not dimensions, decoding or presentation
- **AND** a current media error, abort and obsolete completion SHALL retain distinct dispositions without changing settlement even when the diagnostic subscriber fails.

#### Scenario: Exact native response evidence precedes processing

- **WHEN** the native receiver observes a response header and sampled ordinary binary frames
- **THEN** exact local wire, association, lane, encoded frame size and cumulative application bytes SHALL identify observed occurrences, without an invented remote ordinal or acknowledgement
- **AND** only matching semantic validation and exact-once native admission at the matching status, full byte count and final marker SHALL authorise an accepted-body cut
- **AND** late cancelled or unmatched bytes SHALL remain physical observations only.

#### Scenario: A current seek reuses the same native buffer

- **WHEN** the current seek samples an already attached buffer and its still-selected logical track
- **THEN** current retention SHALL cite the earlier proven membership and include the exact native range and observed target
- **AND** coverage SHALL require the target inside the half-open track range; a missing sample, track change, detached buffer or uncovered position cannot satisfy it
- **AND** exact numeric ranges SHALL be published in bounded slices without approximation or truncation.

#### Scenario: One muxed append supplies both required logical tracks

- **WHEN** the real selected muxed stream is bound to a native audio/video buffer
- **THEN** distinct logical audio and video tracks SHALL cite the same physical membership and matching append and range evidence
- **AND** their views SHALL NOT duplicate a transfer, divide its bytes or infer decoding.

#### Scenario: Pinned parser hands off or flushes a chunk

- **WHEN** an actual parser push or flush executes
- **THEN** its distinct chunk metadata and owner lifetime SHALL pair dispatch with result or no output
- **AND** an unrelated result or unobservable execution SHALL NOT prove the downstream append's parser dependency
- **AND** a timestamp announcement alone SHALL NOT prove the audio cache took it; the take SHALL cite matching current MAIN chunk, fragment and part evidence.

#### Scenario: A captured report is published or coalesced before native send

- **WHEN** the owner publishes a full or reduced report, refuses a report or replaces an unsent report
- **THEN** the disposition, exact captured scope and actual replica wire occurrence SHALL belong to that report
- **AND** omitted demand lists and unobserved remote adoption SHALL NOT be inferred
- **AND** a request's ledger release and terminal disposition SHALL name its own request and attempt, independently of response validation.
