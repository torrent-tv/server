# viewing-advice — delta spec

## ADDED Requirements

### Requirement: The page takes a torrent to the next proxy when one refuses it

A `409` answer to `POST /api/sources` whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`. An
opening SHALL then note the refuser for this viewing, ask the server for the others with every refuser named, and
register the torrent with one of them, until one takes it or none is left. With none left the viewer SHALL see the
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

#### Scenario: Another failure
- **WHEN** a registration fails in any other way
- **THEN** no other proxy is asked, and the failure is handled as before
