# proxy-identity — delta spec (server)

## ADDED Requirements

### Requirement: A `k1-` proxy is registered only after a valid proof

After a proxy tunnel WebSocket opens with an `x-proxy-id` that starts with
`k1-`, the server SHALL send an `identity.challenge` with `{ nonce }` (32 random
bytes, base64url) and SHALL NOT register the proxy, list it, or relay any
message of that connection until it receives an `identity.proof` with
`{ publicKey, signature }` that is valid. A proof is valid when `x-proxy-id` equals
`k1-` plus the hex SHA-256 of the 32-byte raw `publicKey` and `signature` is an
Ed25519 signature by that key over the UTF-8 text
`torrent-tv proxy tunnel v1\n<nonce>\n<host>`, `<host>` being the server's
configured public host (`SERVER_PUBLIC_HOST`, `URL.host` form, compared in lower
case), never the request's `Host` header. When it is not configured, every
proof SHALL be refused.

#### Scenario: Before the proof
- **WHEN** a fake proxy socket has connected and not yet sent a proof
- **THEN** `GET /api/proxy-clients` does not list its id and an offer to that
  id is not given to it

#### Scenario: Valid proof
- **WHEN** the proof is valid
- **THEN** the proxy is listed and receives the offers of the pages

#### Scenario: Host not configured
- **WHEN** `SERVER_PUBLIC_HOST` is unset or empty and a `k1-` proxy sends a valid
  proof
- **THEN** the connection is closed with 1008 `identity proof failed`; a legacy
  id is still accepted

#### Scenario: A proof signed over the request's own Host
- **WHEN** the request carries `Host: evil.example` and the proof is signed over
  `evil.example` while `SERVER_PUBLIC_HOST` is `webauth.courses`
- **THEN** the connection is closed with 1008 `identity proof failed` and a
  verified connection of that id stays

#### Scenario: A socket closed before its proof
- **WHEN** a `k1-` socket closes before a valid proof
- **THEN** no "connected" or "disconnected" line is logged for its id

#### Scenario: Other host or other nonce
- **WHEN** the signature is over another host or another nonce
- **THEN** the connection is closed with 1008 `identity proof failed` and
  nothing is registered

### Requirement: A missing proof ends the connection

A `k1-` connection that sends no proof within 10 seconds SHALL be closed with
1008 `identity proof required`. A wrong proof SHALL be closed with 1008
`identity proof failed`. The server SHALL store no proxy secret and no challenge
state beyond the connection.

#### Scenario: No proof
- **WHEN** 10 seconds pass on a `k1-` connection with no proof
- **THEN** it is closed with 1008 `identity proof required`

### Requirement: Only a verified connection replaces a verified one

A verified connection SHALL replace a connection with the same id (a reconnect
of the same installation). A connection that is not verified SHALL NOT replace a
verified one: it is closed and the verified connection stays open.

#### Scenario: Another key, same id
- **WHEN** a second connection with the id of a verified proxy sends a proof made
  with another key
- **THEN** it is closed with 1008 and the first connection stays open

#### Scenario: Same installation reconnects
- **WHEN** a second connection with the id of a verified proxy sends a valid proof
- **THEN** the first is closed as `replaced` and the second carries the proxy

### Requirement: A replaced connection is logged

When `registerConnection` closes an open connection of the same id as
`replaced`, the server SHALL log one line
`[tunnel] Proxy <id> replaced its connection (previous: <state>, new: <state>)`,
`<id>` written with `JSON.stringify` and each `<state>` being `key proved` or
`no proof`. The line SHALL NOT be logged when there was no open connection of
that id, or when an unverified newcomer is refused against a verified
connection.

#### Scenario: Same installation reconnects
- **WHEN** a verified connection replaces a verified one for id `k1-abc`
- **THEN** the log has the line
  `[tunnel] Proxy "k1-abc" replaced its connection (previous: key proved, new: key proved)`

#### Scenario: Verified replaces unverified
- **WHEN** a verified connection replaces an unverified one
- **THEN** the line ends `(previous: no proof, new: key proved)`

#### Scenario: Unverified replaces unverified
- **WHEN** an unverified connection replaces an unverified one
- **THEN** the line ends `(previous: no proof, new: no proof)`

#### Scenario: Unverified newcomer refused
- **WHEN** an unverified connection is closed 1008 against a verified one
- **THEN** no "replaced" line is logged

#### Scenario: Nothing to replace
- **WHEN** the id has no connection, or its connection is already closed
- **THEN** no "replaced" line is logged

### Requirement: An invalid SERVER_PUBLIC_HOST is reported as invalid

`SERVER_PUBLIC_HOST` is unset when it is absent or empty after trimming
whitespace at both ends. It is invalid when it is set and, after that trim,
contains whitespace, `/`, `\`, `?`, `#` or `@`, or `new URL("https://" + value)`
throws. For an invalid value the startup warning and each refusal log line SHALL
say that `SERVER_PUBLIC_HOST` is invalid and quote the value with
`JSON.stringify`, and SHALL NOT say it is not set. Every `k1-` proof SHALL be
refused, as when it is unset; legacy ids are accepted. The route and the startup
warning SHALL judge the value by the same function.

#### Scenario: Value with a path, user info or whitespace
- **WHEN** `SERVER_PUBLIC_HOST` is `webauth.courses/path`,
  `user:pw@webauth.courses`, `https://webauth.courses` or `web auth.courses` and
  a `k1-` proxy sends a proof signed over `webauth.courses`
- **THEN** the connection is closed with 1008 `identity proof failed` and one
  warning says `SERVER_PUBLIC_HOST is invalid: <JSON.stringify(value)>`

#### Scenario: Value that is not a URL host
- **WHEN** `SERVER_PUBLIC_HOST` is `[`
- **THEN** the same, and the warning does not say "is not set"

#### Scenario: Startup
- **WHEN** the server starts with an invalid `SERVER_PUBLIC_HOST`
- **THEN** it logs
  `[server] SERVER_PUBLIC_HOST is invalid: <JSON.stringify(value)>: every proxy with a k1- id is refused at the tunnel`

### Requirement: Legacy ids are accepted without a proof

A connection whose id does not start with `k1-` and that sends no proof SHALL be
accepted as before this change, and SHALL NOT replace a verified connection. A
`k1-` id without a valid proof SHALL be refused.

#### Scenario: Legacy proxy
- **WHEN** a proxy with a UUID id connects and sends no proof
- **THEN** it is registered at once

#### Scenario: Legacy cannot replace
- **WHEN** `registerConnection` is called for a verified id with a connection that
  is not verified
- **THEN** the verified connection stays and the new one is closed

### Requirement: The register route writes nothing

`POST /api/proxy-clients/register` SHALL change no record and SHALL answer
`200 { client: { id } }` with the `id` of the request; a `name` in the request is ignored.

#### Scenario: Register call
- **WHEN** a proxy released earlier posts its id, name and base URL
- **THEN** the answer is 200 with its id and no name and `GET /api/proxy-clients`
  is unchanged
