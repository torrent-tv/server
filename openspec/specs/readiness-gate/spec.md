# readiness-gate Specification

## Purpose
TBD - created by archiving change one-readiness-gate. Update Purpose after archive.

## Requirements

### Requirement: One readiness verdict
The page SHALL decide from `playbackReadiness` whether to release the picture
only through `readinessVerdict` in `public/domain/readiness-gate.js`, at start
and after a seek. A missing, null or unsupported-version forecast SHALL NOT
release the picture. The one release that reads no forecast SHALL be the seek
hold of a picture the viewer has stopped, which ends on its frame (requirement
"A seek of a stopped picture ends on its frame; a play from a position no
forecast has cleared passes the seek gate").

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

### Requirement: A seek of a stopped picture ends on its frame; a play from a position no forecast has cleared passes the seek gate
The proxy gives no forecast to a viewer who has paused, so the page SHALL own the fact that a seek of a stopped picture is
done. `pausedSeekDone(video)` in `public/domain/playback-intent.js` SHALL be true only when the viewer has stopped the element
(`viewerHasStopped`), the element is not seeking and its `readyState` is at least `HAVE_CURRENT_DATA`; it SHALL be false for any
value that is not a video element. The seek hold (`#holdSeekUntilReady` in `public/components/loading/loading.js`) SHALL check
it for the seek that still holds the picture at the top of each pass, before the progress read, after a progress read that
cannot be read or keeps the wait (before the S2.6 wait), and after each wait for media; when it holds, the hold SHALL be
released once, the page SHALL log `seek hold released: viewer paused, frame shown at <t>s ahead=<a>s` and the state SHALL go
from `SWITCHING` to `PAUSED`. A later seek SHALL take the hold over; the earlier seek's frame
SHALL release nothing. The seek hold of a picture the viewer did not stop SHALL end only on a forecast, as before.

The fact that no forecast has cleared the paused position SHALL have one owner, the page: its mark `#playAwaitsForecast`,
which counts only while it names the current playback (`#playbackEpoch`) and playback is live. The machine
(`public/components/torrent-tv/torrent-tv.js`) SHALL keep no copy: when `RESUMED` arrives in `PAUSED` it SHALL ask the page
synchronously on the `APP_EVENTS.SIGNAL` channel (`APP_EVENTS.PLAY_AWAITS_FORECAST`, through `playAwaitsForecast` of
`StateContext`, `public/domain/app-state.js`). When the page answers yes, `RESUMED` in `PAUSED` SHALL lead to `SWITCHING`, not
`ADVANCING`, so the player never starts the element before the forecast; when the mark no longer names a live playback, a play
SHALL go `PAUSED -> ADVANCING` with no hold, so the machine is never left in `SWITCHING` without an owner of the hold. The machine SHALL commit the
viewer's `viewerWantsPlayback` on every event it accepts, a self-transition included, so a play that reaches it in `SWITCHING`
is what the hold's end reads.

After such a release, the viewer's next play request in the same playback SHALL take a seek hold in the same synchronous
dispatch of `RESUMED`, whichever of the machine's and the page's `APP_EVENTS.SIGNAL` listeners runs first: the path is
`PAUSED -> SWITCHING`, the state is `SWITCHING` when the player reads `acceptsPlaybackInput`, the element's play is prevented
and the player starts no element before the release. The page SHALL log `play after a
paused seek: picture held until the forecast at <t>s`, and the hold SHALL end only on a `ready: true` forecast, after which the
state SHALL go from `SWITCHING` to `ADVANCING`. A play from `PAUSED` without a seek, or after a seek hold that a `ready: true`
forecast released, SHALL go from `PAUSED` to `ADVANCING` with no hold.

#### Scenario: The predicate of a done seek of a stopped picture (AC-23)
- **WHEN** `pausedSeekDone` is asked about an element the viewer stopped that is not seeking with `readyState` 2, 3 or 4
- **THEN** it answers true
- **AND** it answers false when the viewer did not stop the element, or stopped and then played it, when the element is seeking,
  when its `readyState` is 0 or 1, and for `null`, `undefined`, a plain object and a media element that is not a video element

#### Scenario: The seek hold of a stopped viewer ends on its frame (AC-24)
- **WHEN** the viewer has stopped the element, seeks, the proxy answers `viewer-not-waiting` on every read, and the element fires
  `seeked` and `canplay` with `readyState` 2 and `currentTime` 8389
- **THEN** the hold is released once, before the next progress read, `SWITCH_FINISHED` is signalled once, the page logs
  `seek hold released: viewer paused, frame shown at 8389.0s` and the state goes `SWITCHING -> PAUSED`

#### Scenario: A frame shown while a progress read is in flight ends the hold on that read (AC-24)
- **WHEN** the frame of a stopped picture is shown while the hold's progress read is in flight
- **THEN** the hold is released when that read returns, with no S2.6 wait, and the state goes to `PAUSED`

#### Scenario: The seek hold of a viewer who did not stop the picture keeps waiting for a forecast (AC-24)
- **WHEN** the same answers and frame reach a seek hold of an element the viewer did not stop
- **THEN** the hold is kept, the forecast is asked again and no `SWITCH_FINISHED` is signalled

#### Scenario: A second seek while paused takes the hold over (AC-24)
- **WHEN** the viewer seeks again while paused before the first seek's frame is shown
- **THEN** the first seek's wait ends and releases nothing, and the second seek's frame releases the hold once and the state
  goes to `PAUSED`

#### Scenario: A play after a paused seek passes the seek gate (AC-25)
- **WHEN** the viewer presses play after a seek hold that ended on its frame, with the machine's `SIGNAL` listener added before
  the page's, and again with the page's added first
- **THEN** the only transition is `PAUSED -> SWITCHING`, the state is `SWITCHING` when the player reads
  `acceptsPlaybackInput`, the element's play is prevented, the player starts no element, the picture is held, and the page logs
  `play after a paused seek: picture held until the forecast at 8389.0s`

#### Scenario: The play waits for a forecast that says ready (AC-25)
- **WHEN** the proxy answers that play's hold with `ready: false` (`encoder-run-stopped` or `minimum-safe-delay`)
- **THEN** the picture stays held in `SWITCHING`
- **AND** a later `ready: true` answer releases it once, the state goes `SWITCHING -> ADVANCING` and the element is started
  once, in both listener orders

#### Scenario: A play with no paused seek to clear starts at once (AC-25)
- **WHEN** the viewer presses play from `PAUSED` without a seek, after a seek hold that a `ready: true` forecast released, or
  after a seek ended on its frame followed by a seek that a `ready: true` forecast released
- **THEN** the state goes `PAUSED -> ADVANCING` with no hold, no forecast is asked for and the element's play is not prevented

#### Scenario: A play once the page's mark is stale starts at once (AC-25)
- **WHEN** the viewer presses play after a seek hold that ended on its frame, once playback is no longer live or the playback
  has changed without a change of state, in both listener orders
- **THEN** the state goes `PAUSED -> ADVANCING` with no hold, no forecast is asked for and the element is started
