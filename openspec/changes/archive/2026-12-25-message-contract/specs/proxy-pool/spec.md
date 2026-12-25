# proxy-pool Specification delta

## MODIFIED Requirements

### Requirement: Every proxy is stored after its checks

The server SHALL store a record of a proxy that connects to the tunnel, whether
or not the connection carries `x-proxy-name`. A proxy with a legacy id SHALL be
stored when it connects; a proxy with a `k1-` id SHALL be stored only after a
valid `identity.proof`. A stored proxy that has an open tunnel SHALL be listed
by `GET /api/proxy-clients` and SHALL be a candidate of
`POST /api/proxy-clients/choose`.

#### Scenario: A legacy proxy that sends no name
- **WHEN** a proxy with a legacy id connects without `x-proxy-name`
- **THEN** `GET /api/proxy-clients` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy that sends no name
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and then sends
  a valid `identity.proof`
- **THEN** `GET /api/proxy-clients` lists it and `POST /api/proxy-clients/choose`
  can choose it

#### Scenario: A `k1-` proxy before its proof
- **WHEN** a proxy with a `k1-` id connects without `x-proxy-name` and has not
  yet sent a valid proof
- **THEN** no record of it is stored and `GET /api/proxy-clients` does not list it

### Requirement: What a proxy says of itself is taken only from its current tunnel

From a connection the server replaced with a newer one of the same proxy id, the server SHALL take a `signal` and a
`can-serve-response` until that connection has closed, as from the current one: a proxy answers on the connection a request came
in on, and learns that it was replaced only from the close. Every other message of it SHALL change nothing, neither the proxy's
state or round trip nor its address, and SHALL be dropped without a line; only one that `message-contract` or `websocket-messages` drops for its form has
the line stated there. An address in a `proxy-endpoint` of a replaced connection is dropped unread, whatever its form. All this SHALL
hold also after the newer connection has closed.

What the server knew of the proxy before the replacement SHALL stay until the newer connection sends its own: a proxy sends its
state on every connection (`resend()`, proxy `services/transport/proxy-state.js`).

#### Scenario: State (AC-2.6)
- **WHEN** a `proxy-state` or a `link.echo` arrives on the earlier connection after the newer one registered
- **THEN** the state and the round trip stay what the newer connection said, or, when it has said nothing yet, what the server
  knew before the replacement, and no line is written

#### Scenario: Address (AC-2.6)
- **WHEN** a `proxy-endpoint` arrives on the earlier connection
- **THEN** it is not checked or stored, and no line is written

#### Scenario: An answer to a question (AC-2.6)
- **WHEN** a `can-serve-response` with the id of an open question arrives on the earlier connection
- **THEN** the question ends with that answer

#### Scenario: A signal (AC-2.6)
- **WHEN** a `signal` for an open page arrives on the earlier connection
- **THEN** the page receives it

#### Scenario: An offer and a question answered after the replacement (AC-2.6)
- **GIVEN** a page's offer and a can-serve question that a proxy received on one connection
- **WHEN** a newer connection of the proxy registers and the proxy then answers both on the earlier one
- **THEN** the page receives the answer, and the question is answered with the proxy's offer

#### Scenario: The newer connection has closed (AC-2.6)
- **GIVEN** a proxy whose newer connection has closed while the earlier one has not
- **WHEN** messages arrive on the earlier one
- **THEN** no state or address is stored for the proxy; a signal and an answer are taken
