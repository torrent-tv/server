## ADDED Requirements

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
