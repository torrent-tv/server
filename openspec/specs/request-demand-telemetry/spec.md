# request-demand-telemetry Specification

## Purpose
TBD - created by archiving change stopped-for-seek-reported. Update Purpose after archive.

## Requirements

### Requirement: A seek in its restatement window is stated by the player's stream entries

`SeekPosition` SHALL expose `restating`, true from the return of the `stopLoad()` of its latest `move` until that move's `startLoad()`,
its `reportSeek` throwing or a `reset()`, and false otherwise. While it is true, every stream entry of the net report's
request demand whose state is `STOPPED` SHALL carry `stoppedFor: "seek-restatement"`. No other entry SHALL carry the key.

#### Scenario: The window of a seek (AC-33)
- **GIVEN** a `SeekPosition` and a `move` whose `reportSeek` has not answered
- **WHEN** `restating` is read before `move`, after `stopLoad`, and after `startLoad` has run
- **THEN** it is false, true and false

#### Scenario: A failed report ends the window (AC-33)
- **GIVEN** a `move` whose `reportSeek` rejects
- **WHEN** the move has settled
- **THEN** `restating` is false

#### Scenario: A reset ends the window (AC-33)
- **GIVEN** a `move` whose `reportSeek` has not answered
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
- **GIVEN** the net reporter started with `getRequestStreams` that gives a `STOPPED` video stream marked
  `seek-restatement`
- **WHEN** a report is sent
- **THEN** the body's `requestDemand.streams.video.stoppedFor` is `"seek-restatement"`

#### Scenario: A stream that is not stopped never carries it (AC-33)
- **GIVEN** an `hls` whose `inFlightFragments.main` is `PARSED`, and `stoppedFor` given as `"seek-restatement"`
- **WHEN** `inFlightStreamsOf` reads it
- **THEN** `streams.video` is `{ state: "PARSED", sn: <its sn>, releasedAgeMs: <its age> }` with no `stoppedFor`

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

`SeekPosition.move` SHALL call `reportSeek` and then its optional `announced` callback in one synchronous step, before it
awaits the answer, and the page SHALL pass a callback that sends a net report at once. The control channel SHALL then carry
the `/seek` of the new generation, the net report of it, then any request of it, on both branches of
`TorrentSession.reportSeek`. The report at the answer (`restated`) SHALL stay.

#### Scenario: The order of a seek's messages (AC-53)
- **GIVEN** a net reporter started with a fake transport that records every `fetch` in order, a `getGeneration` that
  `reportSeek` raises, and a `getRequestStreams` that reads a fake hls whose streams are `STOPPED` through `inFlightStreamsOf`
  with the reason given by `SeekPosition.restating`; a `reportSeek` that raises the generation and hands its `/seek` to the
  fake transport before its first `await`; and a `SeekPosition` whose `move` is given `announced: reportNow`
- **WHEN** a move is made and a progress read of the new generation is requested in the next microtask
- **THEN** the transport's list is `/seek(N)`, `net-report(N)`, `progress(N)`; the net report's generation is N and each
  `STOPPED` stream in its `requestDemand.streams` carries `stoppedFor: "seek-restatement"`, and when the answer arrives a
  second net report precedes `startLoad`

#### Scenario: Both branches of `reportSeek` hand their request over first (AC-53)
- **GIVEN** the production `TorrentSession.reportSeek` over a fake transport, once with one entry in
  `activeTranscodeSessions` and once with no session and a source playback (`reportPath`), each with a net reporter started on
  the same fake transport
- **WHEN** `SeekPosition.move` is run with the session's `reportSeek` and `announced: reportNow`
- **THEN** in both cases the transport's list is the seek request (`/seek` with the new `generation`, or the POST to
  `reportPath` with `seek: true`), then one net report carrying that generation, before any answer is given

#### Scenario: A superseded move has sent its own report (AC-53)
- **GIVEN** two moves whose answers arrive second, then first
- **WHEN** both have settled
- **THEN** `announced` was called twice, once per move, each report carrying its own move's generation; `restated` and
  `startLoad` were called once, for the second

#### Scenario: A failed seek has announced (AC-53)
- **GIVEN** a move whose `reportSeek` rejects
- **WHEN** the move settles
- **THEN** `announced` was called once before the rejection, the move rejects with that error, and `restating` is false

#### Scenario: A throwing `announced` ends the window (AC-53)
- **GIVEN** a move whose `announced` throws and whose `reportSeek` rejects later
- **WHEN** the move settles
- **THEN** the move rejects with the error of `announced`, `restating` is false, and the later rejection of `reportSeek` is
  not an unhandled rejection

#### Scenario: The page announces with the seek and survives a failing report (AC-53)
- **GIVEN** the page's `#moveToPosition` cut out of `public/components/loading/loading.js` over fakes with the production
  `SeekPosition`, once with a `reportNow` that records and once with one that throws
- **WHEN** a seek is made
- **THEN** the calls are `stopLoad`, `reportSeek`, `reportNow` (announced), then after the answer `reportNow` (restated) and
  `startLoad`; one line `seek announced: net report sent with the /seek to <s>s, generation <g>` is logged; with the throwing
  `reportNow` one `[torrent-tv][seek] report with the seek failed` line is logged for the announcement and loading still
  restarts

#### Scenario: A move without `announced` is as before (AC-53)
- **GIVEN** a `move` given no `announced`
- **WHEN** it runs
- **THEN** the calls are `stopLoad`, `reportSeek`, `startLoad` (with `restated` as in `demand-reported-at-seek-answer`), and
  `restating` is true between the first and the last
