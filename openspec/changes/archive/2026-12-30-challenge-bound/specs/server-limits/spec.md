## ADDED Requirements

### Requirement: The tunnels in the identity challenge have a bound

At most 100 tunnel sockets (`MAX_TUNNELS`: after a release all the proxies that the server takes can come back in the same moment, and no more than that) SHALL be in the identity challenge at once. The next one SHALL be closed with 1013 `server full` before any message, with one line `[tunnel] refused: full challenged=<n> limit=100`, and SHALL count as a refusal of a full server. A socket SHALL leave the count, once, when it is registered, refused or closed. A second tunnel of a registered proxy is counted like any other. A proxy without a key has no challenge and SHALL NOT be counted.

#### Scenario: One socket too many (AC 5.8)
- **WHEN** 100 sockets wait for their proof and another one of a proxy with a key connects
- **THEN** it is closed with 1013 `server full` with one line, and the 100 still wait

#### Scenario: A place is free again (AC 5.8)
- **WHEN** one of the 100 is registered, is refused, gives no proof for 10 s or is closed by its client, also when `ws` itself began the close: the place is free at the socket's `close`
- **THEN** one more socket is asked for its proof, and only one

#### Scenario: A renewal (AC 5.8)
- **WHEN** 100 sockets wait and a registered proxy opens its second tunnel
- **THEN** it is closed with 1013, and the first tunnel stays

#### Scenario: All come back at once (AC 5.8)
- **WHEN** 100 proxies connect in the same moment and then prove their keys
- **THEN** all are registered and none is refused

#### Scenario: On a running server (AC 5.8)
- **WHEN** 100 proxies with a key connect to a running server at once, another one connects while they wait, and the 100 then prove their keys
- **THEN** the other one is closed with 1013 `server full` with `[tunnel] refused: full challenged=100 limit=100`, and all 100 are registered
