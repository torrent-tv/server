# proxy-reachability delta

## ADDED Requirements

### Requirement: Only the result of a current check is stored

The result of an address check SHALL be stored only while the connection it was started for is still the proxy's current one and
the address is still the last one the proxy reported; otherwise the result SHALL be dropped and what is stored SHALL stay as it
was. A reported address that is refused is not one the proxy reported. The periodic round follows the same rule: its check is
started for the connection that is current then, and an address stored from an earlier connection counts as the last one reported
until the proxy reports another.

#### Scenario: The proxy connected again during a check (AC-2.6)
- **WHEN** a check ends after a newer connection of the proxy registered, whatever its result, also when the newer connection reported the same address
- **THEN** its result is not stored

#### Scenario: The proxy left during a check (AC-2.6)
- **WHEN** a check ends after the connection it was started for has closed
- **THEN** its result is not stored

#### Scenario: Another address during a check (AC-2.6)
- **WHEN** a proxy reports a second address while the first is being checked
- **THEN** only the result of the second is stored, whichever check ends first

#### Scenario: A refused address during a check (AC-2.6)
- **WHEN** a proxy reports an address that is refused while a valid one is being checked
- **THEN** the result of the valid one is stored

#### Scenario: The periodic round (AC-2.6)
- **WHEN** the proxy connects again or reports another address during a check of the round, or the round starts while another
  address is being checked
- **THEN** the result of the round for the stored address is not stored

#### Scenario: The round after a new connection (AC-2.6)
- **GIVEN** a proxy that connected again and has reported no address since
- **WHEN** the round checks its stored address
- **THEN** the result is stored
