# viewing-advice — delta spec

## ADDED Requirements

### Requirement: The page takes a torrent to the next proxy when one refuses it

A `409` answer to `POST /api/sources` whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`. An
opening SHALL then note the refuser for this viewing, leave it, ask the server for a proxy with every refuser named
as tried, and register the torrent with that one, until one takes it or none is left. With none left the viewer SHALL see the
existing text for no capacity, with a Retry that opens the same again.

#### Scenario: Another proxy takes it
- **GIVEN** two proxies, the first of which answers the registration `409` `{outcome: "no-capacity", reason: "memory", figures: null}`
- **WHEN** a `.torrent` file or a magnet link is opened
- **THEN** the torrent is registered with the second, its files are asked there, the first connection is closed and no error is shown

#### Scenario: No other proxy
- **WHEN** every proxy of the pool refuses the registration
- **THEN** each was asked once, the viewer sees that the proxy has not enough capacity now, and Retry reads the torrent again

#### Scenario: A chosen file moves to a proxy that has not seen the torrent
- **WHEN** that proxy refuses the registration
- **THEN** the next one is asked in the same way, and with none left Retry opens the same file at its position

#### Scenario: The viewer leaves meanwhile
- **WHEN** the opening is cancelled while the server is asked for another proxy
- **THEN** no further proxy is asked and no error is shown

#### Scenario: A newer opening
- **WHEN** another opening replaces this one while it connects, registers or asks for another proxy
- **THEN** it ends with no error shown, and the proxies, the restriction and the Retry of the newer one are unchanged

#### Scenario: No other proxy can be connected to
- **WHEN** a proxy refuses the registration and none of the others can be connected to
- **THEN** the viewer sees that there is not enough capacity now, with Retry
- **AND** the same connection failure with no refusal before it is shown as before

#### Scenario: The next proxy cannot be connected to
- **GIVEN** three proxies, of which the server prefers the second for this film, and the second not on the viewer's own network
- **WHEN** the first refuses the registration and the second cannot be connected to
- **THEN** the torrent is registered with the third

#### Scenario: A restriction to proxies that can serve a described file
- **WHEN** a registration is refused while the page is restricted to them
- **THEN** no proxy outside them is asked
- **AND** the restriction holds for this viewing only: a later film or a Retry is asked of the whole pool, while a move to another proxy keeps it

#### Scenario: A chosen file that moved
- **WHEN** its registration moved to another proxy
- **THEN** the status after it says that the file's metadata is fetched, not that a proxy is being connected to

#### Scenario: Another failure
- **WHEN** a registration fails in any other way
- **THEN** no other proxy is asked, and the failure is handled as before
