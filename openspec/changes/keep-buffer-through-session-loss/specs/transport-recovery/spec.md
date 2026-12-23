# transport-recovery — delta spec (server), a session the proxy lost is recreated under the kept player

## ADDED Requirements

### Requirement: A session the proxy lost is recreated under the kept player

When the reconnect ladder of a playback (not of an opening) reaches a proxy that no longer holds the session, at a
same-proxy attempt or at the rebuild step, while the player is active and the element holds media, the page SHALL first
register the source over the new connection and create the session for the playing file from the end of the buffered range
that holds the playhead, stating the current generation. At the rebuild step it SHALL keep the transport object the player's
loader holds and connect the new connection into it. When the new session's id equals the player's, the page SHALL keep the
player: no `clear()`, no `switch-file` release, no overlay; it SHALL restate the soundtrack, call `startLoad()` once and log
`reconnect: session <id> recreated under the kept player from <edge>s, <ahead>s still buffered`. When the id differs, the page
SHALL release the new session, log `reconnect: new session <id2> differs from the player's <id1>; rebuilding from <t>s` with
`<t>` the live playhead, and rebuild from the live playhead with the overlay. A failed recreate SHALL rebuild the same way; an
abort SHALL end the reconnect as it does today. Without a kept player the rebuild step SHALL be unchanged.

#### Scenario: Same proxy, session gone, recreated with the same id (AC-41)
- **GIVEN** the production ladder over the production `TorrentSession` and `ProxyTransport`; file 2 playing, its session
  `e79bbd3ac3a5bcba` on screen, generation 2, the player holding 0-132 s; the transport lost at 9 s
- **WHEN** the element reaches 43 s while attempt 1 reconnects to the same proxy, restarted without the session, which makes
  the same output with the same id
- **THEN** the player is not cleared, no `switch-file` release is sent, no overlay is shown, `startLoad()` is called once, the
  one `POST /api/transcode-sessions` carries `startPositionSeconds` 132 and `generation` 2, the soundtrack of
  `e79bbd3ac3a5bcba` is restated, and the page logs `recreated under the kept player`

#### Scenario: The rebuild step with the player kept keeps the loader's transport object (AC-42)
- **GIVEN** the playback of the scenario above
- **WHEN** both same-proxy attempts time out and the rebuild step reaches the restarted proxy
- **THEN** the page's transport is the object the player's loader held, now over the new connection, the player is not
  rebuilt and `startLoad()` is called once

#### Scenario: The rebuild step without a kept player rebuilds (AC-42)
- **GIVEN** the playback of the scenario above with the player not active
- **WHEN** the transport is lost
- **THEN** the player is rebuilt for file 2 once, with the overlay

#### Scenario: A recreated session with another id is released and the player rebuilt (AC-43)
- **GIVEN** the playback of the first scenario, the restarted proxy making another output with another id
- **WHEN** the session is recreated
- **THEN** the new session is released before the player is rebuilt, the page logs `differs` and `rebuilding from 43s`, and
  the player is rebuilt once from 43 s with the overlay

#### Scenario: A failed recreate rebuilds (AC-43)
- **GIVEN** the playback of the first scenario, the restarted proxy refusing the first session start
- **WHEN** the session is recreated
- **THEN** the player is rebuilt once from 43 s with the overlay, its start succeeds and no playback failure is raised

#### Scenario: An abort ends the reconnect (AC-43)
- **GIVEN** the playback of the first scenario, the restarted proxy holding the session start
- **WHEN** the viewer cancels while the start is out
- **THEN** the page logs `reconnect abandoned`, the player is not rebuilt, and neither the connection-lost screen nor a
  playback failure is raised
