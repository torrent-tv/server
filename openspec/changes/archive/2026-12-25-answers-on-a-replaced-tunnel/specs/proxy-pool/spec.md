# proxy-pool delta

## ADDED Requirements

### Requirement: What a proxy says of itself is taken only from its current tunnel

From a connection the server replaced with a newer one of the same proxy id, the server SHALL take a `signal` and a
`can-serve-response` until that connection has closed, as from the current one: a proxy answers on the connection a request came
in on, and learns that it was replaced only from the close. Every other message of it SHALL change nothing, neither the proxy's
state or round trip nor its address, and SHALL be dropped without a line; only one that `websocket-messages` drops for its form has the
line stated there. An address in a `proxy-endpoint` of a replaced connection is dropped unread, whatever its form. All this SHALL
hold also after the newer connection has closed.

What the server knew of the proxy before the replacement SHALL stay until the newer connection sends its own: a proxy sends its
state on every connection (`resend()`, proxy `services/transport/proxy-state.js`).

#### Scenario: State (AC-2.6)
- **WHEN** a `proxy-state` or an `rtt-echo` arrives on the earlier connection after the newer one registered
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

### Requirement: A question ends when its connection closes

A can-serve question that is open when the connection it was asked on closes SHALL end at once without an answer, whether that
connection was replaced or not: the proxy answers a question only on the connection it came in on. A question asked on another
connection of the proxy SHALL stay open.

#### Scenario: The earlier connection closes unanswered (AC-2.6)
- **GIVEN** one question asked on the earlier connection and one on the newer
- **WHEN** the earlier connection closes
- **THEN** the first question ends without an answer at once, and the second stays open

#### Scenario: The only connection closes (AC-2.6)
- **WHEN** a proxy's connection closes with a question open
- **THEN** the question ends without an answer at once
