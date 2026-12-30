## MODIFIED Requirements

### Requirement: The address a proxy reports is checked before any use

The fact `endpoint` of a proxy SHALL be checked before any use: its form by the contract, and `externalIp`, when it is not null, as a text without a zone (`%`) that `node:net` `isIP` accepts. One that `isIP` refuses SHALL be dropped whole:
nothing is stored, no connection is made, an address stored before and the tunnel stay, and one line `[reachability] <proxy id>: endpoint refused (externalIp)` is written, with the id through `JSON.stringify` and without the value.

#### Scenario: A valid address (AC-2.5)
- **WHEN** a proxy writes `endpoint` with a valid `externalIp`, `externalPort` and `protocol`
- **THEN** the three fields are stored

#### Scenario: No external IP known (AC-2.5)
- **WHEN** a proxy reports `externalIp: null` with a valid port and protocol
- **THEN** the address is stored, its reachability is unknown and no connection is made

#### Scenario: Not an object (AC-2.5)
- **WHEN** a proxy writes a text, a number or an array as `endpoint`
- **THEN** nothing is stored, no connection is made, and its store is refused (`proxy-stores`)

#### Scenario: An `externalIp` that is not accepted (AC-2.5)
- **WHEN** `externalIp` is a text that `isIP` does not accept (a host name, an address
  with a port, a path or brackets, a short or decimal form), or an IPv6 address with a zone (`fe80::1%en0`), of at most the
  contract's 45 characters
- **THEN** nothing is stored, no connection is made, and the line names `externalIp`

#### Scenario: An `externalIp` longer than the contract takes (AC-2.5)
- **WHEN** `externalIp` is a text of more than 45 characters
- **THEN** nothing is stored, no connection is made, its store is refused, and the tunnel is closed with 1008

#### Scenario: An `externalPort` that is not accepted (AC-2.5)
- **WHEN** `externalPort` is missing, not a number, not an integer, below 1 or above 65535
- **THEN** nothing is stored, no connection is made, and its store is refused; 1 and 65535 are taken

#### Scenario: A `protocol` that is not accepted (AC-2.5)
- **WHEN** `protocol` is missing or anything but `"TCP"` or `"UDP"`, lower case included
- **THEN** nothing is stored, no connection is made, and its store is refused

#### Scenario: An address stored before (AC-2.5)
- **GIVEN** a proxy with a stored address
- **WHEN** it reports one that is dropped
- **THEN** the stored address and its result stay as they were, the tunnel stays open, and the next valid address is taken

#### Scenario: Several dropped on one connection (AC-2.5)
- **WHEN** a proxy writes several texts that are no address, a valid one between them
- **THEN** only the first writes a line; after a renewal of the tunnel the next one that is refused writes one

#### Scenario: The line is one line (AC-2.5)
- **GIVEN** a proxy id holding a line break and quotes
- **WHEN** the proxy reports an address that is dropped
- **THEN** one line is written, the id through `JSON.stringify`, and it does not hold the received value

### Requirement: Only the result of a current check is stored

The result of an address check SHALL be stored only while the proxy is connected, its store is the one of the check's beginning, and the last address accepted from that store is the checked one or there is none; otherwise it
SHALL be dropped and what is stored SHALL stay. A refused address SHALL NOT replace the last accepted one.

#### Scenario: The proxy connected again during a check (AC-2.6)
- **WHEN** a check ends after a newer connection of the same proxy process registered
- **THEN** its result is stored, because the address did not change (AC 5.2)
- **WHEN** the newer connection is of a proxy that restarted
- **THEN** its result is not stored, and the address of the new store is checked

#### Scenario: The proxy left during a check (AC-2.6)
- **WHEN** a check ends after the last connection of the proxy has closed
- **THEN** its result is not stored

#### Scenario: Another address during a check (AC-2.6)
- **WHEN** a proxy reports a second address while the first is being checked
- **THEN** only the result of the second is stored, whichever check ends first

#### Scenario: A refused address during a check (AC-2.6)
- **WHEN** a proxy reports an address that is refused while a valid one is being checked
- **THEN** the result of the valid one is stored

#### Scenario: The periodic round (AC-2.6)
- **WHEN** the proxy restarts or writes another address during a check of the round, or the round starts while another
  address is being checked
- **THEN** the result of the round for the stored address is not stored

#### Scenario: The round after a new connection (AC-2.6)
- **GIVEN** a proxy that connected again and has reported no address since
- **WHEN** the round checks its stored address
- **THEN** the result is stored
