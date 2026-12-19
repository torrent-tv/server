# proxy-pool Specification

## Purpose

TBD - created by archiving change state-how-each-tunnel-closed. Update Purpose after archive.

## Requirements

### Requirement: The pool answer lists the proxies that left

`GET /api/proxy-clients/health` SHALL answer `{ clients, left }`. `clients` is
the connected proxies as before. `left` is an array with one entry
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

### Requirement: An entry follows the current tunnel of the proxy

When the current tunnel connection of a proxy closes, the server SHALL keep one
entry for that proxy id with the close code and `ownStop`; a later close of the
same proxy's current tunnel SHALL replace it. A connection that the server
replaced with a newer one of the same id, closing later, SHALL make no entry and
SHALL NOT change one. An entry SHALL be kept until the same proxy id registers a
tunnel again, the pool stops knowing the proxy (next requirement) or the process
ends: no timer, no age and no count limit of its own removes it.

#### Scenario: A replaced connection closes
- **WHEN** a proxy registers a second tunnel while the first is open and the
  first then finishes closing
- **THEN** `left` has no entry for that id

#### Scenario: A late close of a replaced connection
- **WHEN** the current tunnel of a proxy has closed with 1006 and the connection
  it replaced then finishes closing
- **THEN** the entry of that id still has code 1006

#### Scenario: The proxy registers again
- **WHEN** a proxy that has an entry registers a tunnel again
- **THEN** its entry is gone and the entries of other proxies stay

#### Scenario: A new close after a registration
- **WHEN** a proxy left with `shutdown`, registered again and then closes with 1006
- **THEN** its entry has code 1006 and `ownStop: false`

#### Scenario: Time passes
- **WHEN** a long time passes after a proxy left and it has not registered again,
  and no one asks which proxies the pool knows
- **THEN** its entry is still held

### Requirement: `left` lists only the proxies the pool knows by record

The tunnel server SHALL offer `departed(isKnown)`, where the optional `isKnown`
is a function of a proxy id returning a boolean. When it is given, the server
SHALL delete every entry whose id `isKnown` does not accept and return the
others; when it is not given, it SHALL return every entry. The health route
SHALL pass a function that accepts an id when the proxy store holds a record of
it (a record exists for a tunnel that sent `x-proxy-name`, and is forgotten by
the store's own idle limit). So `left` lists only proxies the pool also knows by
record; the entry of any other id is freed at once and for good. No count limit,
no timer and no new number bound the entries. A proxy whose entry was freed is
listed again by its next close.

#### Scenario: A tunnel that sent no name
- **WHEN** a proxy connects without `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is not in `left`, and its entry is gone from the tunnel server

#### Scenario: A tunnel that sent a name
- **WHEN** a proxy connects with `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is in `left` with `ownStop: true`

#### Scenario: The store forgets the proxy
- **WHEN** the store drops the proxy's record after its idle limit
- **THEN** the next answers have no entry for it and the entry is freed

#### Scenario: No predicate
- **WHEN** `departed()` is called without an argument
- **THEN** every entry is returned and none is removed

**Limit: a record on an instance that is not serving.**

An entry stays on a server instance that is not serving until the proxy
registers on that instance again. Every proxy of this product sends
`x-proxy-follows-moves: 1` (proxy `services/transport/tunnel-client.js`) and so
registers on the instance about to serve (`instance-role.js` of the server),
which clears the entry. A proxy that left an instance that does not serve
afterwards is not seen by the serving instance (the issue's design, residual).

### Requirement: Only the two closes of a proxy's own stop are own stops

`ownStop` SHALL be `true` exactly when the close is code 1000 with reason
`shutdown` or code 1011 with reason `torrent-worker-ended`: the closes the proxy
sends when it stops itself on SIGINT or SIGTERM and when its torrent worker
ends. The code and the reason must both match. Any other close, including a
close the server started (`closeAll`, `replaced`) or a close with no frame
(code 1006), SHALL have `ownStop: false`.

#### Scenario: A close that is not an own stop
- **WHEN** a proxy's current tunnel closes with `(1006, "")`, `(1001, "going away")`,
  `(1000, "replaced")`, `(1000, "")`, a pair of one own stop's code and the other's
  reason, or the server's `closeAll(1012, "server restart")`
- **THEN** its entry has that code and `ownStop: false`

### Requirement: The close of a tunnel is logged with its code and reason

When a proxy's tunnel connection closes, the server SHALL log
`[tunnel] Proxy disconnected: "<id>" (code <n>, <reason>)` with the id and the
reason quoted by `JSON.stringify`. The reason SHALL appear only in this log
line.

#### Scenario: Own stop
- **WHEN** a proxy closes with 1000 `shutdown`
- **THEN** the log has `[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown")`

#### Scenario: A reason with a quote and a line break
- **WHEN** the reason contains `"` and a line break
- **THEN** the reason is quoted and escaped, and the line is one line
