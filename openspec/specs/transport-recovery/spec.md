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

### Requirement: A source registration counts only for the connection it was made over

The page SHALL keep a source registration per connection to a proxy, not per session. A request over a connection SHALL use a
registration made over that same connection: one `POST /api/sources` per connection and source, and none repeated over the
same connection. After the transport's connection is swapped in place, or a new transport or another proxy is connected, the
page SHALL register the source again over the new connection before it asks for a plan or a source's stats. A registration
whose request finishes after the connection was swapped SHALL NOT count for the new connection. Clearing the session SHALL drop
the registrations of every connection. Each registration SHALL log one line naming the source and the connection. A rebuild
after a proxy restart, on another proxy of the pool, and after the manual Retry SHALL register before it asks for a plan and
SHALL get no 404 for an unknown source key. The page SHALL NOT answer a 404 with a repeated plan request in place of the
registration.

#### Scenario: One registration per connection (AC-8)
- **GIVEN** a session over a WebRTC transport that holds a connection
- **WHEN** the source is registered twice over it
- **THEN** one `POST /api/sources` is sent, over that connection

#### Scenario: A swapped-in connection is registered on again (AC-8)
- **GIVEN** the source registered over a first connection
- **WHEN** the transport takes a second connection in place (`replaceWebRtcProxy`), or the page makes a new transport over a
  second connection with the same base URL, and the source is registered again
- **THEN** a `POST /api/sources` is sent over the second connection

#### Scenario: A registration that finishes late does not count for the new connection (AC-8)
- **GIVEN** a `POST /api/sources` over a first connection still unanswered when the transport takes a second connection
- **WHEN** the first request finishes, and the source is registered over the second connection
- **THEN** a `POST /api/sources` is sent over the second connection

#### Scenario: Clearing the session drops every connection's registrations (AC-8)
- **GIVEN** the source registered over two connections in turn
- **WHEN** the session is cleared and the source is registered again over each connection
- **THEN** a `POST /api/sources` is sent over each

#### Scenario: Each registration logs one line (AC-8)
- **WHEN** the source is registered over two connections, twice over the first
- **THEN** the session logs `source <key> registered on connection <id>` once for each connection and not for the repeated registration
- **AND** the page writes that line to `console.debug` with the `[evt]` prefix, control characters of the key escaped, so a key cannot break the line

#### Scenario: A rebuild after a proxy restart registers before it plans (AC-9)
- **GIVEN** a proxy that forgets its registrations when its connection is lost, and a file being opened from 754 s, or
  playing at 321.5 s
- **WHEN** the transport is lost and the proxy is back, as a restarted proxy with its transcode session gone, as another proxy
  of the pool after the same proxy could not be reached, or, after every attempt failed and the error screen came up, by the
  manual Retry
- **THEN** `POST /api/sources` reaches the proxy before `POST /api/playback-plan`, no request is answered 404, the file is
  replayed from its position and ends active, and the connection-lost screen is not raised
