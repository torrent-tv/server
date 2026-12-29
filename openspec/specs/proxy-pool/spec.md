# proxy-pool Specification

## Purpose

Which proxies the server knows, what a page is told about them, and which one is chosen for a viewer's film.

## Requirements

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

### Requirement: The server keeps no browser signal for a proxy without an open tunnel

When a browser's `offer` names a proxy that has no open tunnel, the server SHALL keep no part of the offer and answer the
browser `{ type: "proxy-offline", waiting }` with the offer's `connectionId` when it has one. `waiting` SHALL be `true`
when the server has a record of that proxy leaving (an entry of `departures`) and `false` otherwise. The server SHALL keep a
waiting record only for an id it has recorded as departed, one listener for each browser socket; a later offer on the socket
SHALL replace the socket's listener, and the socket's close SHALL remove it. A `candidate` for such a proxy SHALL be dropped
with no reply. When the proxy's tunnel registers with an open socket, the server SHALL send each waiting browser
`{ type: "proxy-connected" }` once, with the `connectionId` of the offer that waits, and send the proxy nothing the browser
had sent. A proxy not in `departures` SHALL get no waiting record, and its registration SHALL tell no browser anything.

#### Scenario: An offer for a proxy that left (AC-55)
- **GIVEN** a proxy whose tunnel closed
- **WHEN** a browser sends an offer for it, then two candidates
- **THEN** the browser gets `proxy-offline` with `waiting: true` and no reply to the candidates

#### Scenario: The proxy's tunnel registers (AC-55)
- **GIVEN** the scenario above
- **WHEN** the proxy registers its tunnel
- **THEN** the browser gets `proxy-connected` once, the proxy receives no message from the server, and no part of the offer
  or the candidates is in a log line

#### Scenario: A proxy the server never saw (AC-55)
- **WHEN** a browser sends an offer for an id that is not in `departures`
- **THEN** the browser gets `proxy-offline` with `waiting: false`; the server adds no record for the id; when a proxy later
  registers under that id the browser is told nothing

#### Scenario: The browser leaves first, or offers again (AC-55)
- **GIVEN** a browser waiting for a proxy that left
- **WHEN** its socket closes before the proxy registers, or it sends a second offer, or an offer for another proxy
- **THEN** no listener of the closed socket stays; after the second offer the socket has one listener, so one
  `proxy-connected` follows the registration, and an offer for another proxy moves the wait to that proxy

#### Scenario: The `connectionId` (AC-55)
- **WHEN** an offer carries `connectionId: "control-1"`, and in a second case `connectionId: 7`
- **THEN** `proxy-offline` and `proxy-connected` carry `control-1` in the first case; the second offer is dropped with no reply
  and no wait (`websocket-messages`)

#### Scenario: A listener that throws (AC-55)
- **GIVEN** two listeners of a departed proxy, the first throwing
- **WHEN** the proxy registers
- **THEN** the registration completes, the second listener is called, and the server logs one line
  `[signal] waiting listener for proxy <id8> failed: <message>`, the id written by `JSON.stringify(id.slice(0, 8))`

#### Scenario: The server's line is one line (AC-55)
- **GIVEN** a proxy id holding a line break, recorded as departed
- **WHEN** it registers after a browser's offer found no tunnel
- **THEN** the server logs one line `[signal] session <id8> told proxy <id8> connected <ms> ms after its offer found no
  tunnel` through `console.log`, `<ms>` read from `Date.now()`, each id written by `JSON.stringify(id.slice(0, 8))`

### Requirement: The page sends its offer and candidates again when the proxy connects

The page's signalling session SHALL keep the SDP it sent and every candidate message it sent, in order, until the answer is
applied, and clear them then. On `proxy-offline` it SHALL report `{ state: "offline", waiting }` to its owner. On
`proxy-connected`, when the session is open, no answer is applied and an offer was sent, it SHALL send on its socket the offer
as it was sent and then every kept candidate in order, within the same attempt (no new socket, no new peer connection), and
report `{ state: "connected", resent: 1 + k, waitedMs }`, `waitedMs` the time since `proxy-offline` read from
`performance.now()`, rounded to milliseconds, or `null` when none came; when the socket is not open it SHALL send nothing and
report `{ state: "socket-closed" }`. After the answer is
applied `proxy-connected` SHALL make the page send nothing. Both messages SHALL be read only after the peer exists and, when
the session has a `connectionId`, only with that `connectionId`. The media peer SHALL log
`[signal] proxy <id8> has no tunnel yet (waiting: <true|false>)` and
`[signal] proxy <id8> connected, offer and <k> candidate(s) sent again <ms> ms after it had no tunnel`, the proxy id written
by `JSON.stringify(id.slice(0, 8))`: an id holding a line break gives one line. When `waitedMs` is `null` the second line
ends `sent again (no report before that it had no tunnel)` in place of the milliseconds.

#### Scenario: The offer and the candidates are sent again (AC-55)
- **GIVEN** a session that sent its offer and two candidates and was told `proxy-offline`
- **WHEN** `proxy-connected` arrives
- **THEN** the socket receives the offer, as sent (no `a=sctp-init`), then the two candidates in their order; the session
  keeps its socket and peer connection, and reports `resent: 3` and the milliseconds since `proxy-offline`

#### Scenario: No earlier `proxy-offline`, or a socket that is not open (AC-55)
- **WHEN** `proxy-connected` arrives with no `proxy-offline` before it in the attempt
- **THEN** the page sends again as above and reports `waitedMs: null`
- **WHEN** `proxy-connected` arrives on a signalling socket that is not open
- **THEN** the page sends nothing and logs `[signal] proxy <id8> connected but the signalling socket is closed; the attempt
  ends when the socket closes`; the socket's close event settles the attempt, or its connect timeout when no close event
  comes

#### Scenario: After the answer nothing is sent (AC-55)
- **GIVEN** a session whose answer is applied
- **WHEN** `proxy-connected` arrives
- **THEN** the page sends nothing

#### Scenario: The page's lines are one line each (AC-55)
- **GIVEN** a media peer whose proxy id holds a line break
- **WHEN** it is told `proxy-offline` and then `proxy-connected`
- **THEN** each of the two lines is one line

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
`takesValues` it stated is below the torrent's number. The server SHALL compute no need of memory. When every proxy
would refuse, all SHALL stay.

#### Scenario: One proxy has the memory
- **WHEN** a torrent of 713856 bytes and 64741 values is stated, one proxy states 3711321 and 52365, another 8107791 and 99668
- **THEN** the second is chosen, also when the first holds the film

#### Scenario: No proxy has the memory
- **WHEN** every proxy states a number below the torrent's
- **THEN** one is still chosen, and the proxy decides at the registration

#### Scenario: A proxy that states nothing, or a magnet link
- **WHEN** a proxy stated neither number, or no torrent is stated
- **THEN** memory leaves nobody out

### Requirement: A proxy without the memory is not named as one that can serve

`POST /api/proxy-clients/can-serve` SHALL accept the torrent's size as `choose` does, and SHALL neither ask nor name a proxy
that would refuse that torrent. The proxy the page names as the one in hand (`current`) has the torrent already and SHALL be
asked whatever it states. When it leaves one out it SHALL log how many and the torrent's size.

#### Scenario: The proxy that suits the picture has no memory
- **GIVEN** a proxy that could serve the described file and states a number below the torrent's
- **WHEN** the page asks with the torrent's size
- **THEN** that proxy is not in the answer

#### Scenario: The proxy in hand
- **GIVEN** the proxy in hand holds the torrent and states less than the torrent needs
- **WHEN** the page asks which proxies can serve a file by its name
- **THEN** that proxy is asked, and when it can serve the file the page stays with it

#### Scenario: A wrong size
- **WHEN** `torrent` is not two whole numbers from 0
- **THEN** the answer is `400`

### Requirement: The page states the size of its torrent

When the page asks for a proxy for a `.torrent` file it SHALL state `torrent: { bodyBytes, values }`, the length of the
torrent's text as it is sent and its number of bencoded values, keys included. For a magnet link it SHALL state none. A `torrent` whose numbers are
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
`; torrent <n> KiB, <n> value(s); it takes <n> KiB, <n> value(s)` when a torrent was stated, `not stated` standing for each number the proxy did
not state. The reasons are `reachability`, `memory`, `room` and `content`, joined by `+`. A choice of no proxy SHALL write no such line.

#### Scenario: One proxy in the pool
- **WHEN** a torrent is stated and the only proxy takes it
- **THEN** the line has the numbers of both and no reason
