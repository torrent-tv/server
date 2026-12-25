# proxy-reachability Specification

## Purpose

TBD - created by archiving change proxy-endpoint-check. Update Purpose after archive.

## Requirements

### Requirement: The address a proxy reports is checked before any use

The address a proxy reports SHALL be checked before any use. It SHALL be taken only as an object with `externalIp` null or a
text without a zone (`%`) that `node:net` `isIP` accepts, `externalPort` an integer from 1 to 65535, and `protocol` `"TCP"` or
`"UDP"`; only these three fields SHALL be kept. Anything else SHALL be dropped whole: nothing is stored, no connection is made, an address stored
before stays, and the tunnel stays open. The first one dropped on a connection SHALL write one line
`[reachability] <proxy id>: endpoint refused (<field>)` with the id through `JSON.stringify` and without the received value;
later ones on that connection SHALL write nothing. `<field>` is `externalIp`, `externalPort` or `protocol`, the one that is
missing or not accepted, and `endpoint` when the message holds no object (an array is not one).

#### Scenario: A valid address (AC-2.5)
- **WHEN** a proxy reports an object with a valid `externalIp`, `externalPort` and `protocol`, and other fields beside them
- **THEN** the three fields are stored and the others are not

#### Scenario: No external IP known (AC-2.5)
- **WHEN** a proxy reports `externalIp: null` with a valid port and protocol
- **THEN** the address is stored, its reachability is unknown and no connection is made

#### Scenario: Not an object (AC-2.5)
- **WHEN** a proxy reports a text, a number, an array, null or nothing as the address
- **THEN** nothing is stored, no connection is made, and the line names `endpoint`

#### Scenario: An `externalIp` that is not accepted (AC-2.5)
- **WHEN** `externalIp` is missing, neither null nor a text, or a text that `isIP` does not accept (a host name, an address
  with a port, a path or brackets, a short or decimal form), or an IPv6 address with a zone (`fe80::1%en0`), of any length
- **THEN** nothing is stored, no connection is made, and the line names `externalIp`

#### Scenario: An `externalPort` that is not accepted (AC-2.5)
- **WHEN** `externalPort` is missing, not a number, not an integer, below 1 or above 65535
- **THEN** nothing is stored, no connection is made, and the line names `externalPort`; 1 and 65535 are taken

#### Scenario: A `protocol` that is not accepted (AC-2.5)
- **WHEN** `protocol` is missing or anything but `"TCP"` or `"UDP"`, lower case included
- **THEN** nothing is stored, no connection is made, and the line names `protocol`

#### Scenario: An address stored before (AC-2.5)
- **GIVEN** a proxy with a stored address
- **WHEN** it reports one that is dropped
- **THEN** the stored address and its result stay as they were, the tunnel stays open, and the next valid address is taken

#### Scenario: Several dropped on one connection (AC-2.5)
- **WHEN** a proxy reports several addresses that are dropped, a valid one between them
- **THEN** only the first writes a line; the first one dropped on another connection, of this proxy or another, writes its own

#### Scenario: The line is one line (AC-2.5)
- **GIVEN** a proxy id holding a line break and quotes
- **WHEN** the proxy reports an address that is dropped
- **THEN** one line is written, the id through `JSON.stringify`, and it does not hold the received value

### Requirement: The server connects only to a public address

The server SHALL connect only to a public address. For a loopback, private, shared (100.64.0.0/10), link-local, unique local,
multicast, unspecified, documentation or reserved address, IPv4 written as IPv6 included, it SHALL make no connection and
record `reachable: false`, whatever the protocol and in the periodic round too.

These addresses are not public:

| kind | IPv4 | IPv6 |
|---|---|---|
| loopback | 127.0.0.0/8 | ::1 |
| private | 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 | |
| shared | 100.64.0.0/10 | |
| link-local | 169.254.0.0/16 | fe80::/10 |
| unique local | | fc00::/7 |
| multicast | 224.0.0.0/4 | ff00::/8 |
| unspecified | 0.0.0.0 | :: |
| documentation | 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 | 2001:db8::/32, 3fff::/20 |
| reserved | 0.0.0.0/8, 192.0.0.0/24, 198.18.0.0/15, 240.0.0.0/4 | 2001::/23 and everything else outside 2000::/3 |
| IPv4 in IPv6 | | ::ffff:0:0/96, ::/96, 64:ff9b::/96, 2002::/16, each whole |

#### Scenario: A public address (AC-2.5)
- **WHEN** a proxy reports a public address with the protocol TCP, the ones next to each range above included
- **THEN** the server requests its `/healthz`, follows no redirect and records whether the answer was 200

#### Scenario: An address of each kind above (AC-2.5)
- **WHEN** a proxy reports a loopback, private, shared, link-local, unique local, multicast, unspecified, documentation or
  reserved address, the first and the last of a range included
- **THEN** no connection is made and `reachable: false` is recorded

#### Scenario: IPv4 written as IPv6 (AC-2.5)
- **WHEN** a proxy reports an IPv4 address in an IPv6 form, dotted, hexadecimal, upper case or not shortened
- **THEN** no connection is made and `reachable: false` is recorded

#### Scenario: The periodic round (AC-2.5)
- **GIVEN** a stored address that is not public
- **WHEN** the periodic round checks it
- **THEN** no connection is made and `reachable: false` is recorded

### Requirement: A check that fails is logged and affects nothing else

A check that fails for any reason, also in the periodic round, SHALL be logged, and the server SHALL go on serving
every connection and checking the other proxies. The line starts with `[reachability]` and holds the message of the error.

#### Scenario: A check after a report fails (AC-2.5)
- **GIVEN** a proxy whose result cannot be stored
- **WHEN** it reports a valid address
- **THEN** the failure is logged, `/healthz` is answered, and another proxy's address is checked

#### Scenario: Checks of the periodic round fail (AC-2.5)
- **GIVEN** three proxies, the results of two of which cannot be stored
- **WHEN** the periodic round runs
- **THEN** each of the two failures is logged, the third proxy is checked, and the next round runs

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
