# request-demand-telemetry Specification delta

## ADDED Requirements

### Requirement: A request that the page cancels is closed in the step that cancels it

The page SHALL move a request that it aborts from `requestDemand.open` to `requestDemand.closed`, with the outcome `cancelled`, in the
synchronous step that aborts it. What the cancelled load reports later SHALL change nothing. So the first report that names a new seek SHALL
list no media request of the place left as open.

#### Scenario: A seek while picture and sound load (AC 3.2)
- **GIVEN** a segment of the picture and one of the sound being loaded
- **WHEN** the viewer seeks
- **THEN** the first report with the new seek's id has neither in `open` and each once in `closed`, with the outcome `cancelled`

## MODIFIED Requirements

### Requirement: A seek in its restatement window is stated by the player's stream entries

`SeekPosition` SHALL expose `restating`, true from the return of the `stopLoad()` of its latest `move` until the end of that move, and
false otherwise. A move ends with its `startLoad()`, with a wait for the answer that ends `connection-lost` or `superseded` or with a refusal,
with an error of one of its callbacks, or with a `reset()`. While it is true, every stream entry of the request demand in the viewer's report whose
state is `STOPPED` SHALL carry `stoppedFor: "seek-restatement"`. No other entry SHALL carry the key.

#### Scenario: The window of a seek (AC-33)
- **GIVEN** a `SeekPosition` and a `move` whose seek has no answer yet
- **WHEN** `restating` is read before `move`, after `stopLoad`, and after `startLoad` has run
- **THEN** it is false, true and false

#### Scenario: A refused seek ends the window (AC-33)
- **GIVEN** a `move` whose seek the proxy refuses
- **WHEN** the move has settled
- **THEN** it rejects with that error and `restating` is false

#### Scenario: A wait that ends without an answer ends the window (AC-33, AC 3.2)
- **GIVEN** a `move` whose wait ends `connection-lost`, and in a second run `superseded`
- **WHEN** the move has settled
- **THEN** it does not reject, `startLoad` and `restated` are not called, and `restating` is false

#### Scenario: A reset ends the window (AC-33)
- **GIVEN** a `move` whose seek has no answer yet
- **WHEN** `reset(0)` is called
- **THEN** `restating` is false, and the late answer does not call `startLoad`

#### Scenario: A later seek keeps its own window (AC-33)
- **GIVEN** two `move` calls whose answers arrive in the order second, first
- **WHEN** the second answer has arrived and then the first
- **THEN** `restating` is false after the second's end, the first's late answer calls no `startLoad`, and `restating`
  was true between the second `stopLoad` and the second answer

#### Scenario: A stopped stream says why (AC-33)
- **GIVEN** an `hls` whose `inFlightFragments.main` is `STOPPED` and `.audio` is `IDLE`, and `stoppedFor` given as
  `"seek-restatement"`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.video` is `{ state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: "seek-restatement" }` and
  `streams.audio` has no `stoppedFor`

#### Scenario: Without a reason the entry is as before (AC-33)
- **GIVEN** the same `hls` and no `stoppedFor`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.video` is `{ state: "STOPPED", sn: null, releasedAgeMs: null }`

#### Scenario: The report carries it during a seek (AC-33)
- **GIVEN** a `STOPPED` video stream marked `seek-restatement`
- **WHEN** the page writes `report`
- **THEN** its `requestDemand.streams.video.stoppedFor` is `"seek-restatement"`

#### Scenario: A stream that is not stopped never carries it (AC-33)
- **GIVEN** an `hls` whose `inFlightFragments.main` is `PARSED`, and `stoppedFor` given as `"seek-restatement"`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.video` is `{ state: "PARSED", sn: <its sn>, releasedAgeMs: <its age> }` with no `stoppedFor`

### Requirement: The page states its demand when the proxy has answered a seek

`SeekPosition.move` SHALL call its optional `restated` callback once, after the wait for the seek has ended `adopted` and only when the
move is still the latest, before `startLoad`. The page SHALL pass a callback that writes `report` at once. That report
SHALL name the seek and carry, for each stream whose state is `STOPPED`, `stoppedFor: "seek-restatement"`.
A seek that failed, was superseded or lost its connection SHALL write no such report.

#### Scenario: The order of a seek (AC-41, AC 3.2)
- **GIVEN** the production `SeekPosition` and viewing store over a fake connection, and a fake hls whose streams are `STOPPED`
- **WHEN** a move is made and `seekAnswer` arrives with its id
- **THEN** the calls are, in order, `stopLoad`, the seek written, one report, the answer, one report, `startLoad`; both reports name the seek, and each `STOPPED` stream in
  them carries `stoppedFor: "seek-restatement"`

#### Scenario: A failed seek writes no second report (AC-41, AC 3.2)
- **WHEN** the answer is `adopted: false`
- **THEN** no report follows it, `startLoad` is not called, and `restating` is false

### Requirement: The page states its demand in the step that announces a new viewing

`SeekPosition.move` SHALL write the seek and then call its optional `announced` callback in one synchronous step, before it waits for the answer, and the page SHALL pass a callback
that writes `report` with the seek's id and position. The seek and that report SHALL be two changes in this order, so the proxy adopts the seek before it reads the report. The
report at the answer (`restated`) SHALL stay. Neither SHALL need a session: a seek without one is written the same way.

#### Scenario: The order of a seek's messages (AC-53, AC 3.2)
- **WHEN** a move is made and a progress read is requested in the next microtask
- **THEN** the control connection carries the change with the seek, the change with its report, then the progress request

#### Scenario: A superseded move has written its own report (AC-53, AC 3.2)
- **GIVEN** two moves, and the answer to the second only
- **THEN** `announced` was called twice, each report naming its own seek; `restated` and `startLoad` were called once, for the second

#### Scenario: A throwing `announced` ends the window (AC-53, AC 3.2)
- **GIVEN** a move whose `announced` throws
- **WHEN** the move settles
- **THEN** it rejects with that error, `restating` is false, and the end of the wait is no unhandled rejection

#### Scenario: The page announces with the seek and survives a failing report (AC-53, AC 3.2)
- **GIVEN** the page's `#moveToPosition` over the production `SeekPosition`, and a `reportNow` that throws
- **WHEN** a seek is made and answered
- **THEN** one line `[torrent-tv][seek] report with the seek failed` is logged and loading still restarts

#### Scenario: A move without `announced` (AC-53)
- **WHEN** a `move` is given no `announced`
- **THEN** the calls are `stopLoad`, the seek, `startLoad`, and `restating` is true between the first and the last

## REMOVED Requirements

### Requirement: A session start states the viewing's generation

**Reason**: a start is sent only after the present seek is answered and carries no position (`viewer-intents`, "The loading waits for the answer to the present seek").
**Migration**: none; page and proxy are updated together.
