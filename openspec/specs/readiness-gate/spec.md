# readiness-gate Specification

## Purpose
TBD - created by archiving change one-readiness-gate. Update Purpose after archive.

## Requirements

### Requirement: One readiness verdict
The page SHALL decide from `playbackReadiness` whether to release the picture
only through `readinessVerdict` in `public/domain/readiness-gate.js`, at start
and after a seek. A missing, null or unsupported-version forecast SHALL NOT
release the picture.

#### Scenario: Null forecast after a seek
- **WHEN** the proxy answers the seek hold's progress request with `playbackReadiness: null`
- **THEN** the picture stays held and the page asks again

#### Scenario: Answer asked before the seek was reported
- **WHEN** the progress request was sent before the proxy was told of the seek
- **THEN** the answer is not read (stale), whatever it says

#### Scenario: Timestamp gap after a seek
- **WHEN** a fresh answer after a seek has `reason: "media-continuity-unavailable"`
- **THEN** playback fails with the same message as at start

#### Scenario: Same verdicts at start and after a seek
- **WHEN** the same forecast reaches the start gate and the seek gate
- **THEN** both release, wait or fail alike

### Requirement: An answer that carries no forecast keeps the forecast the waiting overlay holds

The page SHALL name the proxy's two answers that carry no forecast (`forecast-running` and `viewer-not-waiting`) in one
predicate, `carriesForecast(readiness)` of `public/domain/readiness-gate.js`. The waiting model and the waiting overlay SHALL
keep the forecast they hold, with its reason, cushion and `operations`, when an answer carries none. `readinessVerdict` SHALL
be unchanged, and the overlay SHALL log one `[wait-text]` line for each run of such answers.

#### Scenario: A stub leaves the held forecast in the model (AC-49)
- **GIVEN** a `WaitingModel` holding `{ version: 1, ready: false, delaySeconds: 107, reason: "minimum-safe-delay",
  reserveSeconds: 4, operations: [...] }` and a browser buffer of 1 s
- **WHEN** it is updated with the `forecast-running` stub of proxy `forecast-stub.js:21-24`
- **THEN** the reason is `minimum-safe-delay` and the cushion is that of the held forecast; the same with `viewer-not-waiting`

#### Scenario: A stub with nothing held (AC-49)
- **GIVEN** a fresh `WaitingModel`
- **WHEN** it is updated with the stub
- **THEN** the reason is `forecast-not-received`

#### Scenario: A forecast after a stub replaces the held one (AC-49)
- **GIVEN** a model holding a forecast that then received the stub
- **WHEN** it is updated with a forecast of another reason
- **THEN** the reason and the cushion are those of the new forecast

#### Scenario: Null still replaces the held forecast (AC-49)
- **GIVEN** a model holding a forecast
- **WHEN** it is updated with `playbackReadiness: null`
- **THEN** the reason is `forecast-not-received`

#### Scenario: The predicate names the contract's two answers (AC-49)
- **GIVEN** `carriesForecast`
- **WHEN** it is given a forecast of any other reason, each of the two stubs, `null`, `undefined` and a string
- **THEN** it is true for the forecast and false for the rest

#### Scenario: The overlay keeps the output paths through a stub (AC-50)
- **GIVEN** the production `#onProxyMeasured` with a fake document and console, a `MEASURED` event carrying a forecast and two
  operations, and then one carrying the stub
- **WHEN** the second event is handled
- **THEN** the measurements still hold both operations and the reason `minimum-safe-delay`, `formatWaitingText` of them keeps
  both "output path" lines and ends with "Playback readiness has not been confirmed", and `readinessVerdict` of the stub is
  `wait`

#### Scenario: One log line for a run of stubs (AC-50)
- **GIVEN** the same overlay
- **WHEN** two stubs arrive one after the other, then a forecast, then a stub
- **THEN** a `[wait-text] kept the forecast held for <age>s: the answer carries none (forecast-running)` line is logged for
  the first stub and for the last, and none for the second
