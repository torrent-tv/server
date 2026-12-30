## MODIFIED Requirements

### Requirement: A session the proxy lost is recreated under the kept player

When the reconnect ladder of a playback (not of an opening) reaches a proxy that no longer holds the session, at a
same-proxy attempt or at the rebuild step, while the player is active and the element holds media, the page SHALL first
wait until the present seek is answered on the new connection, register the source over it and create the session for the playing file. The start SHALL carry no
position: the proxy places the viewer by the last report, which the page writes with the live playhead when the connection opens. At the rebuild step it SHALL keep
the transport object the player's loader holds and connect a new connection into it, never one adopted by a failed
same-proxy attempt. Whether the player is kept SHALL be read again at each attempt: once a rebuild has cleared the player, a
later attempt SHALL rebuild over a new transport. When the new session's id equals the player's, the page SHALL keep the
player: no `clear()`, no `switch-file` release, no overlay; it SHALL start the loading once (by `startLoad()`, or by the start of a seek that has not loaded yet, at its position and after its answer) and log
`reconnect: session <id> recreated under the kept player from <t>s, <ahead>s still buffered`. When the id differs, the page
SHALL release the new session, log `reconnect: new session <id2> differs from the player's <id1>; rebuilding from <t>s` with
`<t>` the live playhead, and rebuild from the live playhead with the overlay. A failed recreate SHALL rebuild the same way, except that a loss of the connection SHALL fail the attempt with the
player kept and its buffer untouched, and a refused seek SHALL end the reconnect;
when the proxy refuses the registration or the start for want of capacity (`outcome: "no-capacity"`), the page SHALL leave that proxy, not ask it again, and rebuild from the live playhead on another one, or, when none can be connected, end the reconnect with the text for no capacity and Retry; an
abort SHALL end the reconnect as it does today. Without a kept player the rebuild step SHALL be unchanged. A session id in
these lines is the proxy's answer and SHALL be written escaped for a log line (AGENTS.md "Security" rule 5): an id holding a
line break gives one line.

#### Scenario: Same proxy, session gone, recreated with the same id (AC-41, AC 3.2)
- **GIVEN** the production ladder over the production `TorrentSession` and `ProxyTransport`; file 2 playing, its session
  `e79bbd3ac3a5bcba` on screen, its seek answered, the player holding 0-132 s; the transport lost at 9 s
- **WHEN** the element reaches 43 s while attempt 1 reconnects to the same proxy, restarted without the session, which makes
  the same output with the same id
- **THEN** the player is not cleared, no `switch-file` release is sent, no overlay is shown, `startLoad()` is called once, the
  one `POST /api/transcode-sessions` follows the answer to the seek and carries neither position nor generation, the report says 43 s, the start names the
  track and mode of the store's `soundtrack`, no `/warm` is sent, and the page logs `recreated under the kept player`

#### Scenario: The session's start is refused under the kept player (AC 3.4)
- **GIVEN** the playback of the first scenario, and a proxy that answers the new session's start with `409` and `outcome: "no-capacity"`
- **WHEN** another proxy can be connected; in a second run none can
- **THEN** the film is opened on the other proxy at the live playhead and the first one is asked for no further start; in the second run the text for no capacity is shown with Retry and the reconnect makes no further attempt

#### Scenario: The rebuild step with the player kept keeps the loader's transport object (AC-42)
- **GIVEN** the playback of the scenario above
- **WHEN** both same-proxy attempts time out and the rebuild step reaches the restarted proxy
- **THEN** the page's transport is the object the player's loader held, now over the new connection, the player is not
  rebuilt and `startLoad()` is called once

#### Scenario: The rebuild step does not reuse the connection of a failed same-proxy attempt (AC-48)
- **GIVEN** the playback of the first scenario
- **WHEN** attempt 1 adopts an open connection whose progress probe then rejects, attempt 2 times out, and the rebuild step
  runs
- **THEN** the page's transport ends over a connection made at the rebuild step, not the one adopted at attempt 1

#### Scenario: A rebuild that cleared the player and failed is followed by a rebuild over a new transport (AC-48)
- **GIVEN** the playback of the first scenario, the restarted proxy making another output with another id
- **WHEN** attempt 1 rebuilds the player, which clears it, and the rebuild fails
- **THEN** the next attempt rebuilds the player over a transport object other than the one the cleared player's loader held

#### Scenario: A session id holding a line break is logged on one line (AC-49)
- **GIVEN** the playback of the first scenario, the session ids holding a line break
- **WHEN** the session is recreated with the player's id, and, in a second run, with another id
- **THEN** the `recreated under the kept player` line, and in the second run the `differs` line, are each one line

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

### Requirement: A reconnect that keeps the player restates the file and the subtitle choice

After each reconnect that keeps the player, file, place, soundtrack and subtitle choice, off included, SHALL reach the proxy with the synchronization of `viewer.sync`, and by no request of their
own. No seek SHALL be written for a reconnect. A reconnect SHALL NOT leave a gate waiting.

#### Scenario: An embedded track after a seamless reconnect (AC5, AC 3.2)
- **GIVEN** a playing viewer at 600 s with an embedded track chosen
- **WHEN** the connection is lost and the seamless reconnect keeps the player
- **THEN** the proxy's replica has the file, the seek's id, the report at 600 s and the track, and the page sent no POST to `/api/playback-plan` or `/api/subtitles`

#### Scenario: A seek while the source is being registered (AC5, AC 3.2)
- **GIVEN** a reconnect at 600 s whose source registration is unanswered
- **WHEN** the viewer seeks to 1200 s
- **THEN** the store has that seek and a report at 1200 s that names it

#### Scenario: The other two paths (AC5, AC 3.2)
- **WHEN** the page moves to a second connection, or starts the session again under the kept player
- **THEN** the same store is given to the new connection

#### Scenario: The second connection answers before the page moves to it (AC 3.2)
- **GIVEN** an answered seek and a second connection raised beside a silent one
- **WHEN** the second one opens
- **THEN** no progress is asked for on it before its replica of `viewing.sync` has the answer to the seek, and the first connection stays until then

#### Scenario: The second connection loses its control association before the page moves to it (AC 3.2)
- **GIVEN** a second connection that has no answer yet, and a first one that is silent for less than 60 s
- **WHEN** the control association of the second one is lost
- **THEN** the second one is closed with `[dc] connection lost: control association ended inside a reconnect`, the next is raised, and the first stays

#### Scenario: A seek that was waiting (AC 3.2)
- **GIVEN** a seek without an answer when the connection was lost
- **WHEN** the reconnect keeps the player
- **THEN** the same seek is answered on the new connection, and its id is the only one the proxy got

#### Scenario: The soundtrack after a reconnect (AC 3.6)
- **GIVEN** a viewer at 600 s who switched to track 1 in place
- **WHEN** the connection is lost and the reconnect keeps the player
- **THEN** the proxy's replica has track 1 when it answers the seek, and the page sent no request that names a soundtrack before the player's own
