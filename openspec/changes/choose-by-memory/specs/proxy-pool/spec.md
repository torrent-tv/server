# proxy-pool — delta spec

## ADDED Requirements

### Requirement: An answer about proxies carries only their contact data

`chosen` and each entry of `candidates` of `POST /api/proxy-clients/choose`, and each entry of `clients` of
`GET /api/proxy-clients/health`, SHALL have `id`, `baseUrl` and `sameNetwork` and nothing else. Each entry of `clients` of
`POST /api/proxy-clients/can-serve` SHALL have `id` alone. No answer SHALL state what a proxy measured, holds or offers, or
why the choice was narrowed; `move` and the order of `candidates` follow from it.

#### Scenario: A choice
- **WHEN** a proxy that stated its load, memory and films is chosen
- **THEN** the answer has `chosen`, `move` and `candidates`, each proxy in it only the three fields, and its text holds none of
  the stated numbers

#### Scenario: A fact added later
- **WHEN** the server stores a further fact about a proxy
- **THEN** it is in none of these answers

#### Scenario: The deployment's check of the pool
- **WHEN** the infra check reads `clients` of the pool answer
- **THEN** each entry has the `id` it reads

### Requirement: The server says when the page should leave its proxy

`POST /api/proxy-clients/choose` SHALL answer `move`. It SHALL be true only when the request names `current`, another proxy is
chosen, and either that one holds the film, or the one in hand would refuse the stated torrent and the chosen one would
not. The page SHALL leave its proxy before a torrent is sent only when `move` is true.

#### Scenario: Another proxy holds the film
- **WHEN** the proxy in hand does not hold the film and one that does is chosen
- **THEN** `move` is true

#### Scenario: The proxy in hand has no memory for the torrent
- **GIVEN** a page connected before its film was known
- **WHEN** the torrent is above what its proxy takes and another reachable proxy takes it
- **THEN** `move` is true, and the page connects to the other before it sends the torrent

#### Scenario: A difference in load, or no proxy that takes it
- **WHEN** the chosen proxy differs from the one in hand for its load only, or both would refuse the torrent
- **THEN** `move` is false

### Requirement: The choice prefers a proxy that takes the torrent

Among the proxies left by reachability, and before room for an encode and the film held, the server SHALL prefer
those that would not refuse the stated torrent. A proxy would refuse it when the `takesBodyBytes` or the
`takesListedFiles` it stated is below the torrent's number. The server SHALL compute no need of memory. When every proxy
would refuse, all SHALL stay.

#### Scenario: One proxy has the memory
- **WHEN** a torrent of 713856 bytes and 10786 files is stated, one proxy states 3711321 and 8723, another 8107791 and 18998
- **THEN** the second is chosen, also when the first holds the film

#### Scenario: No proxy has the memory
- **WHEN** every proxy states a number below the torrent's
- **THEN** one is still chosen, and the proxy decides at the registration

#### Scenario: A proxy that states nothing, or a magnet link
- **WHEN** a proxy stated neither number, or no torrent is stated
- **THEN** memory leaves nobody out

### Requirement: The page states the size of its torrent

When the page asks for a proxy for a `.torrent` file it SHALL state `torrent: { bodyBytes, files }`, the length of the
torrent's text as it is sent and its number of files. For a magnet link it SHALL state none. A `torrent` whose numbers are
not both safe integers from 0 SHALL be answered `400`.

#### Scenario: A torrent file and a magnet link
- **WHEN** the page asks for a proxy for a `.torrent` file, and then for a magnet link
- **THEN** the first request holds both numbers and the second no `torrent`

#### Scenario: A wrong size
- **WHEN** a request states a negative, a fractional or a missing number
- **THEN** it is answered `400` and no proxy is chosen

### Requirement: A choice is logged with what decided it

For each choice that narrowed the pool and each one with a stated torrent the server SHALL write one line
`[proxy-choice] chose "<id8>" of <n>`, followed by `, narrowed by <reasons>` when it was narrowed and by
`; torrent <n> KiB, <n> file(s); it takes <n> KiB, <n> file(s)` when a torrent was stated, `not stated` standing for the proxy's numbers when it
stated none. The reasons are `reachability`, `memory`, `room` and `content`, joined by `+`. A choice of no proxy SHALL write no such line.

#### Scenario: One proxy in the pool
- **WHEN** a torrent is stated and the only proxy takes it
- **THEN** the line has the numbers of both and no reason

## MODIFIED Requirements

### Requirement: The pool answer lists the proxies that left

`GET /api/proxy-clients/health` SHALL answer `{ clients, left }`. `clients` is
the connected proxies, each with its contact data only. `left` is an array with one entry
`{ id, code, ownStop }` for each proxy whose current tunnel closed and that has
not registered again since: `id` the proxy id, `code` the close code the server
received, `ownStop` a boolean. `left` is `[]` when no such proxy exists. The
answer SHALL NOT contain the close reason.

#### Scenario: A connected proxy
- **WHEN** a proxy is connected and no proxy has left
- **THEN** `clients` lists it and `left` is `[]`

#### Scenario: A proxy that stopped itself
- **WHEN** a connected proxy closes its tunnel with code 1000 and reason
  `shutdown`
- **THEN** the answer is `{ clients: [], left: [{ id, code: 1000, ownStop: true }] }`
  and its text does not contain `shutdown`
