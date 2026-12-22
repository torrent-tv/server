# request-demand-telemetry — delta spec (server), the demand at the seek answer

## ADDED Requirements

### Requirement: The page states its demand when the proxy has answered a seek

`SeekPosition.move` SHALL call its optional `restated` callback once, after `reportSeek` has resolved and only when the
move is still the latest, before `startLoad`. The page SHALL pass a callback that sends a net report at once. That report
SHALL carry the viewing's new generation and, for each stream whose state is `STOPPED`, `stoppedFor: "seek-restatement"`.
A seek whose `reportSeek` fails, or that a later move or a reset superseded, SHALL send no such report.

#### Scenario: The order of a seek (AC-41)
- **GIVEN** a net reporter started with a fake transport, a `getGeneration` that `reportSeek` raises, and a
  `getRequestStreams` that reads a fake hls whose streams are `STOPPED` through `inFlightStreamsOf` with the reason given
  by `SeekPosition.restating`; and a `SeekPosition` whose `move` is given those fakes and `restated: reportNow`
- **WHEN** a move is made and its `reportSeek` answers
- **THEN** the calls are, in order, `stopLoad`, `reportSeek` answered, one net-report body, `startLoad`; the body's
  generation is the raised one, and each `STOPPED` stream in its `requestDemand.streams` carries
  `stoppedFor: "seek-restatement"`

#### Scenario: A failed seek sends no report (AC-41)
- **GIVEN** the setup of the previous scenario with a `reportSeek` that rejects
- **WHEN** the move settles
- **THEN** no net-report body was sent for it, and `restating` is false

#### Scenario: A superseded seek sends no report (AC-41)
- **GIVEN** two moves whose answers arrive second, then first
- **WHEN** both have settled
- **THEN** one `restated` call was made, for the second; the first's late answer called neither `restated` nor `startLoad`

#### Scenario: A reset ends the window without a report (AC-41)
- **GIVEN** a move whose `reportSeek` has not answered
- **WHEN** `reset(0)` is called and then the answer arrives
- **THEN** `restated` and `startLoad` are not called

#### Scenario: A throwing `restated` ends the window (AC-41)
- **GIVEN** a move whose `restated` throws
- **WHEN** the move settles
- **THEN** the move rejects with that error and `restating` is false

#### Scenario: The page reports at the seek answer (AC-41)
- **GIVEN** the page's call of `#seekPosition.move` in `public/components/loading/loading.js`
- **WHEN** its options are read
- **THEN** they hold `restated` calling the page's `reportNow`

#### Scenario: A failing report at the seek answer does not stop loading (AC-41)
- **GIVEN** the page's `restated` and a `reportNow` that throws
- **WHEN** the seek is answered
- **THEN** the error is caught and logged once, `startLoad` runs, and the seek does not fail

#### Scenario: A move without `restated` is as before (AC-41)
- **GIVEN** a `move` given no `restated`
- **WHEN** it runs
- **THEN** the calls are `stopLoad`, `reportSeek`, `startLoad`, and `restating` is true between the first and the last
