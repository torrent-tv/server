## MODIFIED Requirements

### Requirement: Every proxy is stored after its checks

The server SHALL store a record of a proxy that connects to the tunnel, whether
or not the connection carries `x-proxy-name`. A proxy with a legacy id SHALL be
stored when it connects; a proxy with a `k1-` id SHALL be stored only after a
valid `identity.proof`. A stored proxy that has an open tunnel SHALL be listed
by `GET /api/proxy-clients/health` and SHALL be a candidate of
`POST /api/proxy-clients/choose`.

#### Scenario: A legacy proxy that sends no name
- **WHEN** a proxy with a legacy id connects without `x-proxy-name`
- **THEN** `GET /api/proxy-clients/health` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy that sends no name
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and then sends
  a valid `identity.proof`
- **THEN** `GET /api/proxy-clients/health` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy before its proof
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and has not
  yet sent a valid proof
- **THEN** no record of it is stored and `GET /api/proxy-clients/health` does not list it

### Requirement: A proxy record and the proxy answers carry no name

A proxy record SHALL have no `name`. The answers of `GET /api/proxy-clients/health` (each entry of `clients`), `POST /api/proxy-clients/can-serve` and `POST /api/proxy-clients/choose` (each candidate and `chosen`) SHALL carry no `name`.

#### Scenario: The listing
- **WHEN** a proxy is connected and `GET /api/proxy-clients/health` is asked
- **THEN** its entry has no `name`

#### Scenario: A choice
- **WHEN** `POST /api/proxy-clients/choose` names a connected proxy
- **THEN** `chosen` and every entry of `candidates` have no `name`

#### Scenario: Register with a name
- **WHEN** `POST /api/proxy-clients/register` or `GET /api/proxy-clients` is asked
- **THEN** the answer is 404 and no record changes

### Requirement: The route reveals only what a viewer can already learn

The answer SHALL NOT state a name, address, state, film, round trip or any fact other than
whether a tunnel connection is open. Whether a proxy has an open tunnel for an id is
already learnable by any viewer: `GET /api/proxy-clients/health` lists the connected proxies with
their ids, and the page's socket says for the proxy of its offer whether its
tunnel is open.

#### Scenario: The answer for a proxy that is connected
- **WHEN** `seen` is `true`
- **THEN** the id is also in the `clients` of `GET /api/proxy-clients/health` whenever the store holds
  a record of that proxy (a proxy without a record is connected and not listed)
