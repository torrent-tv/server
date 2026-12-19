# proxy-pool — delta spec (server)

Replaces the requirements of `openspec/specs/proxy-pool/spec.md` that state the old
own-stop boolean by the cause of a close, and adds the carry at a handover.

## MODIFIED Requirements

### Requirement: The pool answer lists the proxies that left

`GET /api/proxy-clients/health` SHALL answer `{ clients, left }`. `clients` is
the connected proxies as before. `left` is an array with one entry
`{ id, code, cause }` for each proxy whose current tunnel closed and that has
not registered again since: `id` the proxy id, `code` the close code the server
received, `cause` one of `proxy`, `server`, `lost`. An entry SHALL have no other
key. `left` is `[]` when no such proxy exists. The answer SHALL NOT contain the
close reason.

#### Scenario: A connected proxy
- **WHEN** a proxy is connected and no proxy has left
- **THEN** `clients` lists it and `left` is `[]`

#### Scenario: A proxy that stopped itself
- **WHEN** a connected proxy closes its tunnel with code 1000 and reason
  `shutdown`
- **THEN** the answer is `{ clients: [], left: [{ id, code: 1000, cause: "proxy" }] }`
  and its text does not contain `shutdown`

#### Scenario: A proxy whose connection was lost
- **WHEN** a connected proxy's connection ends with no close frame (code 1006)
- **THEN** its entry is `{ id, code: 1006, cause: "lost" }`

### Requirement: An entry follows the current tunnel of the proxy

When the current tunnel connection of a proxy closes, the server SHALL keep one
entry for that proxy id with the close code and the cause; a later close of the
same proxy's current tunnel SHALL replace it. A connection that the server
replaced with a newer one of the same id, closing later with any code, and a
connection the server refused when it was offered, SHALL make no entry and SHALL
NOT change one. An entry SHALL be kept until the same proxy id registers a
tunnel again, the pool stops knowing the proxy (the record requirement below) or
the process ends: no timer, no age and no count limit of its own removes it.

#### Scenario: A replaced connection closes
- **WHEN** a proxy registers a second tunnel while the first is open and the
  first then finishes closing, with any code
- **THEN** `left` has no entry for that id

#### Scenario: A refused connection closes
- **WHEN** an unverified connection is refused because a verified one of the same
  id is open, and it then finishes closing
- **THEN** `left` has no entry for that id and the verified connection stays

#### Scenario: A late close of a replaced connection
- **WHEN** the current tunnel of a proxy has closed with 1006 and the connection
  it replaced then finishes closing
- **THEN** the entry of that id still has code 1006 and cause `lost`

#### Scenario: The proxy registers again
- **WHEN** a proxy that has an entry registers a tunnel again
- **THEN** its entry is gone and the entries of other proxies stay

#### Scenario: A new close after a registration
- **WHEN** a proxy left with `shutdown`, registered again and then closes with 1006
- **THEN** its entry has code 1006 and cause `lost`

#### Scenario: Time passes
- **WHEN** a long time passes after a proxy left and it has not registered again,
  and no one asks which proxies the pool knows
- **THEN** its entry is still held

### Requirement: `left` lists only the proxies the pool knows by record

The tunnel server SHALL offer `departed(isKnown)`, where the optional `isKnown`
is a function of a proxy id returning a boolean. When it is given, the server
SHALL delete every entry of its own whose id `isKnown` does not accept and return
the others; when it is not given, it SHALL return every entry. Entries adopted at a
handover (the carry requirement below) are neither asked about nor deleted by
`isKnown`. The health route SHALL pass a function that accepts an id when the
proxy store holds a record of it (a record exists for a tunnel that sent
`x-proxy-name`, and is forgotten by the store's own idle limit). So `left` lists
only proxies the pool also knows by record, or that an earlier instance stated;
the entry of any other id is freed at once and for good. No count limit, no timer
and no new number bound the entries. A proxy whose entry was freed is listed again
by its next close.

#### Scenario: A tunnel that sent no name
- **WHEN** a proxy connects without `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is not in `left`, and its entry is gone from the tunnel server

#### Scenario: A tunnel that sent a name
- **WHEN** a proxy connects with `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is in `left` with cause `proxy`

#### Scenario: The store forgets the proxy
- **WHEN** the store drops the proxy's record after its idle limit
- **THEN** the next answers have no entry for it and the entry is freed

#### Scenario: No predicate
- **WHEN** `departed()` is called without an argument
- **THEN** every entry is returned and none is removed

**Limit: a record on an instance that is not serving.**

An entry stays on a server instance that is not serving until the proxy
registers on that instance again. At a release the old instance sends its entries
to the new one before it serves (the carry requirement), so the part of the
deployment before the new instance serves is covered. What stays: a proxy that does
not send `x-proxy-follows-moves: 1` and drops after `serve` and before the old
instance drains; the first release that ships the carry (the old instance sends
nothing); and an old instance that dies before it sends `serve`.

### Requirement: The close of a tunnel is logged with its code, reason, cause and last memory reading

When the connection of a proxy tunnel given to the tunnel server closes, the
server SHALL log one line
`[tunnel] Proxy disconnected: "<id>" (code <n>, <reason>, cause <cause>)`, with the
id and the reason quoted by `JSON.stringify`, and `, memFree <x>` before the closing
bracket when the last `proxy-state` of that proxy carried a finite number as
`memFree`. This holds for every such connection: the current one, a replaced one
and a refused one. The reason SHALL appear only in this log line. The route of the
tunnel SHALL NOT log the close itself.

#### Scenario: Own stop
- **WHEN** a proxy closes with 1000 `shutdown`
- **THEN** the log has `[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown", cause proxy)` once

#### Scenario: A lost connection of a proxy that stated its memory
- **WHEN** a proxy whose last state had `memFree` 0.052 closes with 1006 and no reason
- **THEN** the log has `[tunnel] Proxy disconnected: "proxy-1" (code 1006, "", cause lost, memFree 0.052)`

#### Scenario: A memFree that is not a finite number
- **WHEN** the last state's `memFree` is a string, null, a boolean, an object, not
  finite, or absent
- **THEN** the line has no `memFree`

#### Scenario: A reason with a quote and a line break
- **WHEN** the reason contains `"` and a line break
- **THEN** the reason is quoted and escaped, and the line is one line

#### Scenario: Replaced and refused connections
- **WHEN** the server replaced a connection, or refused one
- **THEN** each is logged with cause `server`

## REMOVED Requirements

### Requirement: Only the two closes of a proxy's own stop are own stops
**Reason**: replaced by "The cause of a close is who closed the tunnel": the boolean
field is gone; the two closes of a proxy's own stop are now the cause `proxy`.
**Migration**: readers use `cause`; `proxy` and `lost` say the server did not close
the tunnel, `server` says it did.

## ADDED Requirements

### Requirement: The cause of a close is who closed the tunnel

The server SHALL classify the close of the current tunnel of a proxy as one of:
`server`, when this process started the close (`closeAll`, the replacement of a
connection, the refusal of one); else `proxy`, when the code is 1000 with reason `shutdown` or the
code is 1011 with reason `torrent-worker-ended` (code and reason both exactly, the
closes a proxy sends when it stops itself on SIGINT or SIGTERM and when its torrent
worker ends); else `lost`. `server` is decided first, so a close this process started
is never `proxy`, whatever code it ends with. The shutdown flag is read when the close
happens.

#### Scenario: A close of the proxy's own stop
- **WHEN** the current tunnel closes with `(1000, "shutdown")` or `(1011, "torrent-worker-ended")`
- **THEN** its entry has that code and cause `proxy`

#### Scenario: Any other close by the peer
- **WHEN** the current tunnel closes with `(1006, "")`, `(1001, "going away")`,
  `(1000, "replaced")`, `(1000, "")`, a pair of one own stop's code and the other's
  reason, or a reason that differs from an own stop's in case, by a prefix, a suffix
  or a trailing space
- **THEN** its entry has that code and cause `lost`

#### Scenario: A close the server started
- **WHEN** the server calls `closeAll(1012, "server restart")` and the tunnel then closes,
  with 1012 or with the proxy's own close ending it
- **THEN** its entry has the code received and cause `server`

### Requirement: The departures of the old instance reach the new one

When the old instance tells the new one to serve, it SHALL send in the same message
the entries of its tunnel server that the pool knows by record (the same test as the
health route). The new instance SHALL adopt, before it serves, the entries that have
a string `id`, an integer `code` and a `cause` that is one of `proxy`, `server`,
`lost`, keeping only those three keys; it SHALL skip an entry of a proxy that is
connected to it or already has an entry of its own, and an entry or message that is
malformed or absent adopts nothing. Adopted entries SHALL be kept apart from the
instance's own: they are listed by `departed()` and the health route, they are not
removed by the record test, they end when that proxy registers at the new instance or
the process ends, and they SHALL NOT be sent on in a later `serve` message.

#### Scenario: A proxy leaves the old instance during the handover
- **WHEN** a proxy that was asked to move drops its connection to the old instance
  instead, and the new instance then serves
- **THEN** the new instance's `left` has `{ id, code, cause: "lost" }` for it

#### Scenario: A proxy that arrived at the new instance
- **WHEN** a proxy that left the old instance's connection had already arrived at the new one
- **THEN** it is not in the new instance's `left`

#### Scenario: Entries the pool does not know
- **WHEN** the old instance holds an entry whose id the record test does not accept
- **THEN** it is not sent

#### Scenario: A serve from an older instance, or a malformed one
- **WHEN** the `serve` message has no `departed`, a `departed` that is not an array, or
  entries with a non-string id, a non-integer code or another cause
- **THEN** the new instance serves and adopts nothing from the malformed parts

#### Scenario: An adopted entry ends
- **WHEN** the proxy of an adopted entry registers at the new instance
- **THEN** the entry is gone

#### Scenario: Not carried on
- **WHEN** the new instance later hands over to a further instance
- **THEN** its `serve` message has its own entries and no adopted one
