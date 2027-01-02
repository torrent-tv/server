# log-lines Specification

## Purpose

TBD - created by archiving change log-values-on-one-line. Update Purpose after archive.

## Requirements

### Requirement: A value from outside stands on one line of the log with a bounded length

Every value from outside that a log line of the server holds SHALL be cut to a stated length and then written so that the
record stays one line.

- **A page's own log lines** (`POST /api/client-logs`) stay readable text: each control character (U+0000 to U+001F and U+007F)
  SHALL be replaced by one space, in every field, and nothing else SHALL be changed: quotes, backslashes and letters of any
  language stand as they were sent. The lengths, in characters: `tag` 40, `sessionId` 16, `signalSessionId` 36, `ts` 16, `level` 8,
  `msg` 2000. The line is `[client <tag> <sessionId>[ sig=<signalSessionId>][ batch=<seq>]] <ts> <level>: <msg>`.
- **Every other value** SHALL be written through `JSON.stringify`, which adds quotes and escapes quotes, backslashes and control
  characters. A proxy id is cut to 200 characters, or to 8 where the line holds only its beginning; the error a page
  gives for a proxy it could not use to 300. In a `[contract]` line the type and the path of a message are cut to 64 and escaped without
  quotes, each character outside U+0021 to U+007E as `\uXXXX` (`message-contract`).

#### Scenario: A page's line (AC-2.6)
- **WHEN** a field of a page's log line, `ts` and `level` included, holds line breaks or other control characters
- **THEN** one line is written, with a space for each of them

#### Scenario: A page's text stays readable (AC-2.6)
- **WHEN** a page's log line holds quotes, backslashes or letters that are not Latin
- **THEN** they are written as they were sent

#### Scenario: A field that is too long (AC-2.6)
- **WHEN** a field is one character longer than its length above
- **THEN** the line holds it without its last character

#### Scenario: A proxy a page could not reach (AC-2.6)
- **WHEN** a page names a tried proxy, one it could not reach or one that refused, with its error
- **THEN** the line is `[proxy-choice] a viewer could not use proxy <id8>: <error>`, `<id8>` the first 8 characters of the id, both
  through `JSON.stringify`; a missing error is `""`

#### Scenario: A proxy id in a line (AC-2.6)
- **WHEN** a proxy id with line breaks and quotes, or longer than 200 characters, is in a line of the tunnel or of the reachability check
- **THEN** the line is one line and holds at most 200 characters of the id, through `JSON.stringify`

### Requirement: Actual evidence is validated before it enters a log queue

The page SHALL validate each version 2 actual-evidence record using the same package as the proxy, reject unknown or malformed fields before serializing, retain whole bounded records, and declare losses when the pre-proxy queue evicts actual evidence. The page SHALL preserve original stream, sequence and capture identity on replay and report continuity through stream begin/end records. No private path, credential, media URL, or unrestricted error message SHALL enter the actual-evidence stream. A disabled trace SHALL emit no version 2 records.

#### Scenario: Connection is unavailable and the pre-sink queue is full
- **WHEN** the pending actual evidence exceeds the bounded queue
- **THEN** replay surviving whole records to the connected logger together with explicit loss counts
- **AND** do not rewrite their producer identities or sequences.

### Requirement: Opening evidence preserves causal request and operation identity

When the existing wait trace is enabled, opening observations SHALL use the bounded shared actual-evidence validator and its existing validated logger lane. Their owner mark, sequence and capture identity SHALL remain unchanged through forwarding. Before the first admitted progress the browser SHALL emit an early cutoff. A plan cutoff SHALL follow only an admitted current response; successful native playback MAY prove a no-plan cutoff when no plan was used. Missing work SHALL remain unknown rather than being reported as zero. Neither mode SHALL alter the playback decision or issue additional product requests.

#### Scenario: An opening spans more than one log batch

- **WHEN** a flush sends more than one existing FIFO batch
- **THEN** the complete matching sequence across those batches yields the early cutoff and original owner sequence without changing batch limits or order

#### Scenario: A stale body arrives after an attempt is replaced

- **WHEN** the old request returns after its scope or lifetime is no longer current
- **THEN** the retired request SHALL NOT become admitted evidence for the replacement

#### Scenario: An opening request waits for the native transport

- **WHEN** a queued WebRTC request has not successfully sent its native request frame
- **THEN** the browser SHALL NOT report native dispatch or unsent payload bytes. A native HTTP Fetch invocation SHALL report handoff only, not wire or byte proof.

#### Scenario: A transport response cannot be admitted

- **WHEN** a malformed body is decoded for the exact opening request
- **THEN** its opening observation SHALL retire without admission or a change to the original product failure and retry behavior.

#### Scenario: A real event wakes an opening retry

- **WHEN** an existing event permits an opening retry to proceed
- **THEN** the observer SHALL record the actual wake on that retry's operation and SHALL NOT invent a due time or attest dispatch before it happens.

#### Scenario: An opening request carries the current viewer-intent context

- **WHEN** an actually traced proxy request has a valid captured opening generation and an unchanged viewer-store seek identity
- **THEN** it SHALL carry that generation in one canonical `x-ttv-opening-generation` header, independently of the exact six-field `x-ttv-actual-context`. The generation SHALL NOT determine the product seek, and an absent or invalid generation SHALL NOT allow typed remote attribution. Registry and external requests SHALL NOT receive the diagnostic header.

#### Scenario: An actual same-source revision succeeds without a proxy plan

- **WHEN** a later native Webseed revision succeeds for the same original opening while the earlier actual source, validated returned file list, and selected physical connection/control remain current
- **THEN** the browser SHALL associate only the held original owner effects and separately released competing work before its exact no-plan cut. The retained metadata effect SHALL refer to the exact earlier accepted A6 operation; a different source, connection or action SHALL NOT authorize it. The cut SHALL NOT invent remote service, reuse old worker quantities or issue new product requests.

#### Scenario: An actual files retry is rejected or cancelled after its wake

- **WHEN** an existing files retry wakes and its native request send fails, or the accepted replacement request is retired while its body is still being admitted
- **THEN** the browser SHALL retire that exact retry once at the real failure or cancellation, preserving any actual successful send as historical only. An unsent request SHALL NOT prove dispatch, and a late response SHALL NOT adopt the retired result or terminate a newer retry.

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
- **AND** a retryable answer SHALL NOT emit a terminal cut, and the cut SHALL NOT establish allocation readiness or media work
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

### Requirement: Browser opening and seek observations use the actual trace

The browser SHALL use the opt-in version 2 actual trace to record
`frame-observation`, `readiness-observation`, `subtitle-observation` and
`display-observation` at their owners. Each observation SHALL retain the
action and revision, the producer's monotonic clock and the known seek
identity. A readiness request, its response and the page's evaluation SHALL
share the transport request identifier. A release on that evaluation SHALL
retain the evaluation's exact request, action, revision and seek identity;
scheduled, woken and cancelled gate observations retain the gate's original
identity even when the response belongs to a newer revision. A record SHALL contain bounded
diagnostic data and SHALL exclude media addresses, cue text and credentials.

#### Scenario: A selected subtitle track applies material changes

- **GIVEN** a material replica carries the native immutable version of each cue cell
- **WHEN** a selected DOM track successfully adds or changes a cue
- **THEN** the installation names only the winning record's native material, row and stamp, preserving bounded unlinked changes without manufacturing publication identity
- **AND** the inherited choice at a readiness gate is observed without another selection write or a new operation.

#### Scenario: An older response arrives after replacement

- **GIVEN** an earlier seek request is still in flight when the target changes
- **WHEN** the earlier response arrives
- **THEN** the response retains its captured request identity and cannot acknowledge the replacement.

#### Scenario: An accepted reply supplies exact clock boundaries

- **GIVEN** ordinary opening marks and captured request-clock boundaries occur at different times
- **WHEN** a reply provides the exact validated captured request identity and native proxy epoch
- **THEN** the browser publishes dedicated `clock-witness` records before its `clock` observation, retaining the captured boundary marks without backdating publication or duplicating ordinary opening witnesses.

### Requirement: Browser prediction observations retain their original scope

The browser SHALL emit bounded immutable records of its changed first-frame prediction and component facts with exact original action, revision, owner clock, and forecast revision, without changing its playback decisions. Existing current-request validation SHALL remain authoritative.

#### Scenario: A prediction is unknown or replaced before frame confirmation
- **WHEN** a required component is unavailable, an action or prediction is replaced, or a frame is not reached
- **THEN** recorded outcomes SHALL preserve that state and any earlier prediction's exact scope without inventing a numeric point.
- **AND** a later valid confirmation SHALL join a pre-frame cut through its exact action and action revision; a display event SHALL join through its exact action revision, forecast revision and overlay sequence. Confirmation time SHALL NOT replace the canonical frame timestamp, and paint uncertainty SHALL remain separate.

#### Scenario: An action or request has no applicable typed identity yet
- **WHEN** a new or revised seek is published before its exact seek association, a direct local path has no same-revision typed request, an unrelated or earlier-revision opening remains in memory, or a matched current response lacks usable timing
- **THEN** the cut SHALL include optional consumer and seek identities only with an exact current-viewer typed same-action/revision request claim, and opening generation and attempt only with an applicable qualified native same-revision opening send. Local adoption, attachment, state or direct Fetch handoff SHALL NOT authorize those opening identities.
- **AND** absent typed custody SHALL NOT replace or erase the actual local action, opening or frame observations. An independently validated admitted request SHALL retain its identity even when its capture age is unavailable; a stale, mismatched or foreign-viewer receipt SHALL NOT authorize it, and later association SHALL NOT rewrite an older cut.
