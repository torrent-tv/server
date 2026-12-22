# request-demand-telemetry — delta spec (server)

## ADDED Requirements

### Requirement: The net report carries the page's request demand

Each net report SHALL carry `requestDemand`, taken at the same snapshot moment
as `appendService` and `fragmentService`, with the reporter's epoch, the page's
open requests, the requests closed in the last 30 s with their outcome, and
the state of each hls.js stream with `Hls#maxBufferLength`, and what it left out
for want of room (`cut`: how many `open` and `closed` entries, and whether an id
could repeat). When the page has no hls.js instance it SHALL say
`available: false` with reason `no-player`; on an HTTP transport, reason
`http-transport`.

#### Scenario: An open segment request (S-AC-1)
- **GIVEN** a media request sent 1.2 s before the snapshot with 4096 bytes received
- **WHEN** the report is built
- **THEN** `open` has one entry with `link: "media"`, `attempt: 1`,
  `releasedAgeMs` 1200, `receivedBytes` 4096, and an `id` of method, path
  without `consumer`, and `#1`

#### Scenario: Repeat after a cancel (S-AC-1)
- **GIVEN** a request aborted, then the same path requested again
- **THEN** the aborted attempt is in `closed` with outcome `cancelled` and its
  bytes so far, the new one is `open` with `attempt: 2` and a different `id`

#### Scenario: Replaced on a new connection (S-AC-1)
- **GIVEN** a request whose connection is retired and that the loader asks again
- **THEN** the first attempt is `closed` with outcome `replaced` and the second is `open`

#### Scenario: A control request (S-AC-1)
- **GIVEN** a progress request in flight
- **THEN** it is `open` with `link: "control"`; the net report's own earlier
  request, if still in flight, is listed the same way

#### Scenario: Stream states (S-AC-2)
- **GIVEN** `inFlightFragments` of `{ main: { state: "PARSED", frag: { sn: 7,
  stats: { loading: { start: 900 } } } }, audio: { state: "IDLE", frag: null } }`
  at `now` 1000 and `maxBufferLength` 30
- **THEN** `streams.video` is `{ state: "PARSED", sn: 7, releasedAgeMs: 100 }`,
  `streams.audio` is `{ state: "IDLE", sn: null, releasedAgeMs: null }` and
  `forwardLimitSeconds` is 30

#### Scenario: A state the wire does not name (S-AC-2)
- **GIVEN** a stream in `KEY_LOADING`
- **THEN** its state is `OTHER`

#### Scenario: The cap (S-AC-4)
- **GIVEN** more open requests than `MAX_ENTRIES`
- **THEN** `open` holds the first `MAX_ENTRIES` opened, `cut.open` is the number
  left out, and no entry is invented or reordered

#### Scenario: A closed list over the cap is counted, not hidden (S-AC-4)
- **GIVEN** 90 requests closed within the last 30 s and `MAX_ENTRIES` 64
- **THEN** `closed` holds the 64 closed most recently, in the order they were
  opened (a request opened first and closed last is kept), `cut.closed` is 26,
  `cut.open` is 0, and the report has no `truncated`

#### Scenario: Exactly the cap is whole (S-AC-4)
- **GIVEN** exactly `MAX_ENTRIES` open and exactly `MAX_ENTRIES` closed requests
- **THEN** `cut` is `{ open: 0, closed: 0 }`

#### Scenario: Many live keys are numbered apart (S-AC-4)
- **GIVEN** more than `MAX_ENTRIES` distinct method-and-path keys, every one with a
  record open or inside the 30 s window
- **THEN** every `id` is unique and `cut` has no `identity` member, because a key is
  forgotten only when no record of it is live (`live-request-key-kept`)

#### Scenario: A long session is not a cut (S-AC-4)
- **GIVEN** more than `MAX_ENTRIES` distinct paths opened over time, each closed
  longer ago than the 30 s window
- **THEN** no report has a non-zero `cut`

#### Scenario: The client log sender (S-AC-1)
- **GIVEN** `?waitTrace=1` and a request to `/api/client-logs`
- **THEN** it is in the ledger with `link: "control"` and writes no trace line

#### Scenario: A request refused before a channel (S-AC-1)
- **GIVEN** a request made while the data channel is closed
- **THEN** it is `closed` with outcome `failed` and its `link`

#### Scenario: The cut is said on its edge (S-AC-5)
- **GIVEN** a reporter whose `closed` list is cut by 26 on one report and by 27 on
  the next, then by 0
- **THEN** one `[torrent-tv][demand] closed list cut: dropped=26 …` line is
  written at the first, nothing at the second, one `closed list no longer cut`
  line at the third; an `open` cut writes one `console.warn` on its
  rise; a new reporter epoch starts with no memory of an earlier cut

#### Scenario: Identical requests in flight together (S-AC-5)
- **GIVEN** two requests of one method and path in flight together (progress
  polls started by two loops of the page)
- **THEN** `open` has both, with `attempt` 1 and 2 and different `id`s, each with
  its own release age and bytes; the ledger neither merges nor refuses them

#### Scenario: No ledger (S-AC-1)
- **GIVEN** an HTTP transport
- **THEN** `requestDemand` is exactly `{ available: false, reason: "http-transport" }`

### Requirement: Observing changes nothing

The ledger SHALL NOT change which requests are made, their options (apart from
the internal `demand` handle that `ProxyTransport` removes before an HTTP
fetch), their retries or their outcomes.

#### Scenario: HTTP transport (S-AC-3)
- **GIVEN** a transport made by `ProxyTransport.fromHttp`
- **THEN** the real `fetch` receives no `demand` option and the request result is unchanged
