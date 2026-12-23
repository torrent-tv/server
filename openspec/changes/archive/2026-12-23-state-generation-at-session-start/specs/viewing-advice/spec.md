# viewing-advice — delta spec (server), a refusal of the current generation is logged

## MODIFIED Requirements

### Requirement: The page moves the viewer when the proxy refuses a wait

A `409` progress answer whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`; every other `409` SHALL still be read as a superseded
generation and dropped. When such a `409` answers a request of the page's current generation, the page SHALL log
`[progress] proxy refused generation <n> of the current viewing (409)` once per generation. The start wait, the seek hold and the stall wait SHALL answer it by moving the viewer: the refusing proxy is excluded for the viewing, the
server is asked which proxies can serve (once per wait), the pool is restricted to them, and the file is opened again there at the captured position by the
page's recovery path, with the old session released. The reconnect probes SHALL read it as an answer. No poll and no request SHALL be added, and no Retry SHALL be shown.

#### Scenario: The seek hold is refused and another proxy can serve

- **GIVEN** a seek hold on a proxy that answers `409` `{outcome: "no-capacity", figures: null}` and a pool with another proxy that can serve the file
- **WHEN** the answer arrives
- **THEN** the hold ends, the viewer is moved by a re-open at the position, no further progress request goes to the refusing proxy and no Retry is shown

#### Scenario: The start wait is refused and another proxy can serve

- **WHEN** the start's progress answer is the refusal
- **THEN** the file is opened again on another proxy that can serve it, from the start position, as for the opening's refusal

#### Scenario: Two proxies refuse in turn

- **GIVEN** a viewer moved once because proxy A refused
- **WHEN** proxy B refuses too and the pool holds only A and B
- **THEN** A is not tried again in this viewing, and the page keeps waiting on B

#### Scenario: No other proxy can serve

- **WHEN** the server names no proxy that is not already refused
- **THEN** the wait goes on at its own cadence, the server is not asked again in that wait, and no Retry is shown

#### Scenario: A `409` for a superseded generation

- **WHEN** a progress request is answered `409` with no `outcome`
- **THEN** it is read as before: the answer is dropped and the wait goes on

#### Scenario: A `409` for the current generation is logged once per generation (AC-35)

- **GIVEN** a production `TorrentSession` at generation `n` whose progress requests a fake fetch answers `409` with no
  `outcome` (an empty object or no JSON body)
- **WHEN** two progress requests are answered, then a seek raises the generation and one more is answered
- **THEN** each answer is dropped, one line `[progress] proxy refused generation n of the current viewing (409)` is logged for
  the first two, and one for `n + 1`

#### Scenario: A `409` for a generation replaced while the request was out is not logged

- **GIVEN** a progress request whose fake fetch raises the generation by a seek before it answers `409` with no `outcome`
- **WHEN** the answer arrives
- **THEN** it is dropped and no `proxy refused generation` line is logged; a `409` with `outcome: "no-capacity"` is raised as
  `NoCapacityError` and logs no such line either

#### Scenario: A reconnect probe is refused

- **WHEN** the probe after a reconnect is answered with the refusal
- **THEN** it counts as an answer (the session exists) and the reconnect resumes
