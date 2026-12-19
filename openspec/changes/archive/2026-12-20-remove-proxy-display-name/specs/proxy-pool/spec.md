# proxy-pool — delta spec (server)

## ADDED Requirements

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

## MODIFIED Requirements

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
