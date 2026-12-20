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
it (a record exists for every proxy whose tunnel connected, after its proof for
a `k1-` id, and is forgotten by the store's own idle limit). So `left` lists
only proxies the pool also knows by record; the entry of any other id is freed
at once and for good. No count limit, no timer and no new number bound the
entries. A proxy whose entry was freed is listed again by its next close.

#### Scenario: A tunnel that sent no name
- **WHEN** a proxy connects without `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is in `left` with `ownStop: true`

#### Scenario: A tunnel that sent a name
- **WHEN** a proxy connects with `x-proxy-name` and closes with 1000 `shutdown`
- **THEN** it is in `left` with `ownStop: true`, as a proxy that sent no name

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

### Requirement: Every proxy is stored after its checks

The server SHALL store a record of a proxy that connects to the tunnel, whether
or not the connection carries `x-proxy-name`. A proxy with a legacy id SHALL be
stored when it connects; a proxy with a `k1-` id SHALL be stored only after a
valid `identity-proof`. A stored proxy that has an open tunnel SHALL be listed
by `GET /api/proxy-clients` and SHALL be a candidate of
`POST /api/proxy-clients/choose`.

#### Scenario: A legacy proxy that sends no name
- **WHEN** a proxy with a legacy id connects without `x-proxy-name`
- **THEN** `GET /api/proxy-clients` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy that sends no name
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and then sends
  a valid `identity-proof`
- **THEN** `GET /api/proxy-clients` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy before its proof
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and has not
  yet sent a valid proof
- **THEN** no record of it is stored and `GET /api/proxy-clients` does not list it

### Requirement: The server ignores `x-proxy-name`

The server SHALL NOT read the header `x-proxy-name` of a tunnel connection. A
proxy that still sends it SHALL be handled exactly like one that does not: the
same record, the same listing and the same answers.

#### Scenario: An older proxy that sends the header
- **WHEN** a proxy connects with `x-proxy-name` set to any value, including one
  that is not valid percent-encoding
- **THEN** its record and every answer of the proxy routes equal those of a
  proxy with the same id and base URL that sent no such header

### Requirement: A proxy record and the proxy answers carry no name

A proxy record SHALL have no `name`. The answers of `GET /api/proxy-clients`,
`GET /api/proxy-clients/health` (each entry of `clients`),
`POST /api/proxy-clients/can-serve`, `POST /api/proxy-clients/choose` (each
candidate and `chosen`) and `POST /api/proxy-clients/register` SHALL carry no
`name`. `POST /api/proxy-clients/register` SHALL still accept a body that has
`name`, ignore it, and answer 200 `{ client: { id } }`; its 400 answers for a
missing `id` or `baseUrl` are unchanged.

#### Scenario: The listing
- **WHEN** a proxy is connected and `GET /api/proxy-clients` is asked
- **THEN** its entry has `id`, `baseUrl`, `createdAt` and `lastSeenAt` and no `name`

#### Scenario: A choice
- **WHEN** `POST /api/proxy-clients/choose` names a connected proxy
- **THEN** `chosen` and every entry of `candidates` have no `name`

#### Scenario: Register with a name
- **WHEN** a proxy released earlier posts `id`, `name` and `baseUrl` to
  `POST /api/proxy-clients/register`
- **THEN** the answer is 200 `{ client: { id } }` and no record changes

### Requirement: The page names a proxy by its id

`public/components/proxy-selector/proxy-selector.js` SHALL name the proxy by its
`id` in the console warning it writes when a connection to a chosen proxy
fails. The argument of `onConnecting` and the log field that carries it in
`public/components/loading/loading.js` SHALL be the proxy `id`; the field is
`proxyId`, not `proxyName`.

#### Scenario: A connection fails
- **WHEN** the page cannot connect to a chosen proxy and asks for another
- **THEN** the console warning contains that proxy's `id`

#### Scenario: A proxy is chosen
- **WHEN** the page has chosen a proxy and starts to connect
- **THEN** `onConnecting` is called with its `id`, and the wait-trace field of a
  retry is `proxyId` with the same value

### Requirement: The server states whether it holds a tunnel for a proxy id

`POST /api/proxy-clients/seen` SHALL accept a JSON body `{ id }` where `id` is a string
of 1 to 200 characters and SHALL answer `{ seen }` with `seen` a boolean: `true` exactly when
the tunnel server holds an open tunnel connection for that id. The answer SHALL contain no
other field. The route SHALL keep no state, per caller or per id, and SHALL read no proxy
store record. It SHALL answer 400 for a body that is missing, not an object, has no string `id`,
an empty `id` or an `id` longer than 200 characters.

#### Scenario: A connected proxy
- **WHEN** a proxy with an open tunnel is asked about
- **THEN** the answer is `{ seen: true }`

#### Scenario: An unknown or departed proxy
- **WHEN** the id has no open tunnel connection (never connected, closed, or closing)
- **THEN** the answer is `{ seen: false }`

#### Scenario: A bad body
- **WHEN** the body has no `id`, a number, an empty string, 201 characters, or is not JSON
- **THEN** the answer is 400 and nothing is changed

#### Scenario: Many ids
- **WHEN** a caller asks about a thousand distinct ids
- **THEN** the tunnel server and the store hold nothing more than before

### Requirement: The route reveals only what a viewer can already learn

The answer SHALL NOT state a name, address, state, film, round trip or any fact other than
whether a tunnel connection is open. Whether a proxy has an open tunnel for an id is
already learnable by any viewer: `GET /api/proxy-clients` lists the connected proxies with
their ids, and a signal sent to `/ws/browser-signal` for an id is answered by that proxy only
when its tunnel is open.

#### Scenario: The answer for a proxy that is connected
- **WHEN** `seen` is `true`
- **THEN** the id is also in the `clients` of `GET /api/proxy-clients` whenever the store holds
  a record of that proxy (a proxy without a record is connected and not listed)
