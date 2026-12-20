# proxy-pool — delta spec (server)

## ADDED Requirements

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
