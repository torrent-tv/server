# viewing-advice Specification delta

## MODIFIED Requirements

### Requirement: The page moves the viewer when the proxy refuses a wait

A `409` progress answer whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`. The poll of the session on screen SHALL drop one that answers a request made before the present seek or for a session since replaced: it speaks of a place the viewer has left, and the next poll answers for the present one. Every other `409` SHALL be
dropped, with one line `[progress] proxy refused a progress request (409)` for each seek. The start wait, the seek hold and the stall wait SHALL answer it by moving the viewer: the refusing proxy is excluded for the viewing, the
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

#### Scenario: A refusal of a place the viewer has left (AC 3.2)

- **GIVEN** a progress request of the session on screen, during which the viewer seeks
- **WHEN** it is answered `409` with `outcome: "no-capacity"`
- **THEN** the viewer is not moved, and the answer of the next request, made under the new seek, decides

#### Scenario: A `409` without an outcome (AC-35, AC 3.2)

- **WHEN** two progress requests of one seek are answered `409` with no `outcome`
- **THEN** both answers are dropped, the wait goes on, and one line is logged

#### Scenario: A reconnect probe is refused

- **WHEN** the probe after a reconnect is answered with the refusal
- **THEN** it counts as an answer (the session exists) and the reconnect resumes
