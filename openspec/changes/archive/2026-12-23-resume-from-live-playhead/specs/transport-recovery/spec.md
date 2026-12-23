# transport-recovery — delta spec (server), a reconnect rebuild resumes from the live playhead

## ADDED Requirements

### Requirement: A reconnect rebuild resumes from the live playhead

When the reconnect ladder of a playback (not of an opening) rebuilds the player, the page SHALL start the rebuild from the
media element's current position when the element holds media (`readyState > 0`, a finite `currentTime`), and from the
position captured at the loss otherwise. It SHALL log
`rebuild resumes at <t>s (captured <c>s at the loss, element live)`, or `element holds nothing` in place of `element live`,
`<t>` and `<c>` with one decimal. The rebuild of an opening SHALL start from the opening's start position, as it does today.

#### Scenario: The kept player played on during the failed attempts (AC-39)
- **GIVEN** the production `#onTransportLost`, `#autoReconnect`, `#resumePlayback` and `#playWithProxyTranscode` over the
  production `TorrentSession` and `ProxyTransport` and a fake proxy; file 2 playing at 9 s, the address naming 9 s
- **WHEN** the transport is lost, the element advances to 31 s and then 43 s (a `timeupdate` each time) while attempts 1 and
  2 time out, and attempt 3 rebuilds on a proxy that gives another output
- **THEN** the rebuild's `POST /api/transcode-sessions` carries `startPositionSeconds` 43, and the page logs
  `starting from 43s (field=43 url=43)` and `rebuild resumes at 43.0s (captured 9.0s at the loss, element live)`

#### Scenario: The element was torn down after the loss (AC-39)
- **GIVEN** the playback of the scenario above
- **WHEN** the element reports `readyState` 0 and `currentTime` 0 during the failed attempts
- **THEN** the rebuild starts at 9 s and the page logs
  `rebuild resumes at 9.0s (captured 9.0s at the loss, element holds nothing)`

#### Scenario: A loss during an opening rebuilds from the opening's start position (AC-39)
- **GIVEN** file 3 being opened from 754 s, the element still at 120 s of file 2
- **WHEN** the transport is lost
- **THEN** the rebuild's session start carries file 3 and `startPositionSeconds` 754

### Requirement: The address bar follows a player the reconnect keeps

While the reconnect ladder of a playback runs with the player kept, the page SHALL write the element's position into the
address on `timeupdate`, as during playback. During a file opening, during the reconnect of an opening, and once a rebuild's
file-switch flow has started, the address SHALL keep its value.

#### Scenario: A timeupdate during the reconnect is written (AC-40)
- **GIVEN** file 2 playing at 9 s with the address naming 9 s, a fake `location` and `history`
- **WHEN** the transport is lost and, while attempt 1 is connecting, the element reaches 43 s and fires `timeupdate`
- **THEN** the address names `currentTime=43`

#### Scenario: An opening keeps the address (AC-40)
- **GIVEN** file 2 at 120 s in the address, file 3 being opened from 754 s
- **WHEN** the element fires `timeupdate` at 130 s, once while the opening waits and once while its reconnect connects
- **THEN** the address still names file 2 at 120 s

#### Scenario: A rebuild keeps the address once its file-switch flow started (AC-40)
- **GIVEN** the reconnect ladder rebuilding file 2
- **WHEN** the element fires `timeupdate` at 2 s after the file-switch flow started
- **THEN** the address keeps the position it named when that flow started
