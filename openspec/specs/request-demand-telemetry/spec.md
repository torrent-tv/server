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
