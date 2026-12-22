# transport-recovery Specification

## Purpose
TBD - created by archiving change reconnect-during-loading. Update Purpose after archive.

## Requirements

### Requirement: A transport lost while a file is opening is recovered like one lost while it plays

When the page's proxy transport is lost while a file is being opened, the page SHALL end the opening's running wait and run
the automatic reconnect for that opening, with the opening's file index, its start position and the current source. It SHALL
log `transport lost during loading — reconnecting (file <index>, from <seconds>s)`. The reconnect of an opening SHALL
rebuild playback of that file from its start position through the file-switch flow and SHALL NOT resume the player from
its buffer, even when the proxy still holds the session, because the loss cancelled the opening flow that would finish the
start; the opening SHALL end with that file active. A loss during playback SHALL take the path
it takes today, and so SHALL a loss while loading with no file chosen.

#### Scenario: A loss while the pre-buffer wait runs ends the wait and reconnects once (AC-4)
- **GIVEN** the production `#onTransportLost`, `#waitForPrebuffer` and `#runPlaybackTask` over a fake session and clock; file 3
  being opened from 754 s, parked at the pre-buffer wait with no readiness answer
- **WHEN** the page's transport is lost
- **THEN** the wait ends, `#autoReconnect` is called once with file index 3, start position 754 and the current source, and
  the page logs `transport lost during loading — reconnecting (file 3, from 754s)`

#### Scenario: The same on a cold start and on a switch from another file (AC-4)
- **GIVEN** the opening of the scenario above, once with no file playing and once with file 1 playing
- **WHEN** the page's transport is lost
- **THEN** the reconnect carries file index 3 in both

#### Scenario: An opening's reconnect rebuilds even when the proxy still holds the session (AC-4)
- **GIVEN** the production `#onTransportLost`, `#autoReconnect` and `#resumePlayback` over fakes at the edges; file 3 being
  opened from 754 s, once with no file playing and once with file 1 playing; the player already active; the proxy still
  answering transcode progress for the session after the loss
- **WHEN** the page's transport is lost
- **THEN** the file-switch flow restarts file 3 from 754 s with the current source, the player is not resumed from its
  buffer (`startLoad()` is not called), and file 3 ends active with no file opening

#### Scenario: A loss during playback keeps today's path (AC-4)
- **GIVEN** file 2 playing at 321.5 s, no loading flow
- **WHEN** the page's transport is lost
- **THEN** `#autoReconnect` is called once with file index 2, position 321.5 and the current source, and no line says
  `during loading`

#### Scenario: A loss with no file chosen starts no reconnect (AC-4)
- **GIVEN** a loading flow in which no file has been chosen
- **WHEN** the page's transport is lost
- **THEN** `#autoReconnect` is not called

#### Scenario: The loss of a connection the page no longer uses is ignored (AC-4)
- **GIVEN** file 3 being opened
- **WHEN** a connection other than the page's current proxy reports its loss
- **THEN** `#autoReconnect` is not called and the opening's wait goes on
