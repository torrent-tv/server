## ADDED Requirements

### Requirement: The page knows every fact its proxy writes

The pinned contract SHALL have every fact that a proxy in use writes: a server with the contract of a new fact SHALL be served before a proxy that writes it is installed. A fact the proxy does not write SHALL cost only what it says: no connection is closed for its absence.

#### Scenario: A proxy with the new facts (AC 4.1)
- **WHEN** the proxy writes `advice`, `sessions` and `material` beside `seekAnswer`
- **THEN** the seek is answered, and no connection is closed for them

#### Scenario: A proxy without them (AC 4.1)
- **WHEN** the proxy writes `viewing` and `seekAnswer` alone and sends `viewing-advice` and `session-gone` as messages
- **THEN** the seek is answered, each message is dropped with a log line, and no connection is closed
