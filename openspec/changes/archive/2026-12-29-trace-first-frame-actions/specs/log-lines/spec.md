## ADDED Requirements

### Requirement: Actual evidence is validated before it enters a log queue

The page SHALL validate each version 2 actual-evidence record using the same package as the proxy, reject unknown or malformed fields before serializing, retain whole bounded records, and declare losses when the pre-proxy queue evicts actual evidence. The page SHALL preserve original stream, sequence and capture identity on replay and report continuity through stream begin/end records. No private path, credential, media URL, or unrestricted error message SHALL enter the actual-evidence stream. A disabled trace SHALL emit no version 2 records.

#### Scenario: Connection is unavailable and the pre-sink queue is full
- **WHEN** the pending actual evidence exceeds the bounded queue
- **THEN** replay surviving whole records to the connected logger together with explicit loss counts
- **AND** do not rewrite their producer identities or sequences.
