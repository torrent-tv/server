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
