# request-demand-telemetry Specification

## Purpose
TBD - created by archiving change stopped-for-seek-reported. Update Purpose after archive.

## Requirements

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

### Requirement: The audio stream's wait states are sent by name

`inFlightStreamsOf` SHALL send the hls.js stream states `WAITING_INIT_PTS` and `WAITING_TRACK` of a stream entry as they
are, with the entry's `sn` and `releasedAgeMs` as for any other state. A state it does not list SHALL still be sent as
`OTHER`.

#### Scenario: An audio fragment waits for the picture's timestamps (AC-37)
- **GIVEN** an `hls` whose `inFlightFragments.audio` is `{ frag: { sn: 0 }, state: "WAITING_INIT_PTS" }`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio` is `{ state: "WAITING_INIT_PTS", sn: 0, releasedAgeMs: <its age or null> }` with no `stoppedFor`

#### Scenario: The audio stream waits for its track (AC-37)
- **GIVEN** an `hls` whose `inFlightFragments.audio.state` is `WAITING_TRACK`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio.state` is `WAITING_TRACK`

#### Scenario: An unlisted name is still `OTHER` (AC-37)
- **GIVEN** an `hls` whose audio state is `KEY_LOADING`, `FRAG_LOADING_WAITING_RETRY` or `NOT_A_STATE`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio.state` is `OTHER`

#### Scenario: The names carry no stop reason (AC-37)
- **GIVEN** `stoppedFor` given as `"seek-restatement"` and an audio stream in `WAITING_INIT_PTS`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.audio` has no `stoppedFor`

### Requirement: A request keeps its number while any record of its key is in the window

The ledger SHALL number requests per `method path` key and SHALL forget a key only when no record of it is open or inside
the report window. The count of keys SHALL NOT be bounded by a number of its own. The snapshot's `cut` SHALL be
`{ open, closed }`, the counts dropped from each list, and SHALL have no `identity` member.

#### Scenario: Many live keys are all numbered apart (AC-42)
- **GIVEN** 100 requests of 100 distinct keys opened within 30 s, none closed
- **WHEN** a request of the first key is opened again
- **THEN** its id is `<key> #2`, every id returned by the 100 first `open` calls is unique, and the snapshot's `cut` has no
  `identity` member

#### Scenario: A key whose records left the window is forgotten (AC-42)
- **GIVEN** a request opened and closed at time 0, and a later request of the same key opened at 40 s (past the window)
- **WHEN** it is opened
- **THEN** its id is `<key> #1`

#### Scenario: A key with a record in the window keeps counting (AC-42)
- **GIVEN** a request of a key closed at 10 s, and 100 other keys opened and closed in between
- **WHEN** the first key is opened at 20 s
- **THEN** its id is `<key> #2`

#### Scenario: The lists are still bounded (AC-42)
- **GIVEN** 100 open requests
- **WHEN** the snapshot is taken
- **THEN** `open` holds 64 entries and `cut.open` is 36

#### Scenario: Reset forgets all keys (AC-42)
- **GIVEN** a ledger with live keys
- **WHEN** `reset()` is called and a request of one of the keys is opened
- **THEN** its id is `<key> #1`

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

### Requirement: The seek intent line names its input

The page's `seek intent` line SHALL name the input that made the seek: `player-seek-request <element>` for a
`mediaseekrequest` from the player's controller, `<element>` being the element the request came from, or
`native-seeking-event` for the video element's own `seeking` after its debounce.

#### Scenario: A time bar request (AC-34)
- **GIVEN** the page's `#onMediaSeekRequest`, `#reportSeekIntent` and `#moveToPosition` cut out of
  `public/components/loading/loading.js` over fakes
- **WHEN** a `mediaseekrequest` from a `media-time-range` inside the player's controller is handled
- **THEN** one `seek intent` line is logged, naming `player-seek-request media-time-range`

#### Scenario: The element's own seeking (AC-34)
- **WHEN** the video element fires `seeking` and the debounce passes
- **THEN** one `seek intent` line is logged, naming `native-seeking-event`

#### Scenario: A request from outside the controller
- **WHEN** a `mediaseekrequest` whose path does not include the player's controller is handled
- **THEN** no `seek intent` line is logged

### Requirement: A request that the page cancels is closed in the step that cancels it

The page SHALL move a request that it aborts from `requestDemand.open` to `requestDemand.closed`, with the outcome `cancelled`, in the
synchronous step that aborts it. What the cancelled load reports later SHALL change nothing. So the first report that names a new seek SHALL
list no media request of the place left as open.

#### Scenario: A seek while picture and sound load (AC 3.2)
- **GIVEN** a segment of the picture and one of the sound being loaded
- **WHEN** the viewer seeks
- **THEN** the first report with the new seek's id has neither in `open` and each once in `closed`, with the outcome `cancelled`
