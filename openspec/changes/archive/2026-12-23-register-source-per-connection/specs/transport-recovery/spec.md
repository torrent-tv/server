# transport-recovery — delta spec (server), a source registration per connection

## ADDED Requirements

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

#### Scenario: A rebuild after a proxy restart registers before it plans (AC-9)
- **GIVEN** a proxy that forgets its registrations when its connection is lost, and a file being opened from 754 s, or
  playing at 321.5 s
- **WHEN** the transport is lost and the proxy is back, as a restarted proxy with its transcode session gone, as another proxy
  of the pool after the same proxy could not be reached, or, after every attempt failed and the error screen came up, by the
  manual Retry
- **THEN** `POST /api/sources` reaches the proxy before `POST /api/playback-plan`, no request is answered 404, the file is
  replayed from its position and ends active, and the connection-lost screen is not raised
