# request-demand-telemetry — delta spec (server), request numbers in the report window

## ADDED Requirements

### Requirement: A request keeps its number while any record of its key is in the window

The ledger SHALL number requests per `method path` key and SHALL forget a key only when no record of it is open or inside
the report window. The count of keys SHALL NOT be bounded by a number of its own. The snapshot's `cut` SHALL be
`{ open, closed }`, the counts dropped from each list, and SHALL have no `identity` member.

#### Scenario: Many live keys are all numbered apart (AC-42)
- **GIVEN** 100 requests of 100 distinct keys opened within 30 s, none closed
- **WHEN** a request of the first key is opened again
- **THEN** its id is `<key> #2`, every id returned by the 100 first `open` calls is unique, and the snapshot's `cut` has no
  `identity` member

#### Scenario: A key whose records left the window is forgotten (AC-42)
- **GIVEN** a request opened and closed at time 0, and a later request of the same key opened at 40 s (past the window)
- **WHEN** it is opened
- **THEN** its id is `<key> #1`

#### Scenario: A key with a record in the window keeps counting (AC-42)
- **GIVEN** a request of a key closed at 10 s, and 100 other keys opened and closed in between
- **WHEN** the first key is opened at 20 s
- **THEN** its id is `<key> #2`

#### Scenario: The lists are still bounded (AC-42)
- **GIVEN** 100 open requests
- **WHEN** the snapshot is taken
- **THEN** `open` holds 64 entries and `cut.open` is 36

#### Scenario: Reset forgets all keys (AC-42)
- **GIVEN** a ledger with live keys
- **WHEN** `reset()` is called and a request of one of the keys is opened
- **THEN** its id is `<key> #1`
