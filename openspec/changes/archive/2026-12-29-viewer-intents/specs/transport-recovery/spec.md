# transport-recovery Specification delta

## ADDED Requirements

### Requirement: A connection is judged by its silence from its opening

A media connection and a control connection SHALL each be lost when nothing has arrived on them for 60 s (`TRANSPORT_SILENCE_WINDOW_MS`) since they opened or since the
last message, whether or not a request or a seek waits and whether or not a probe was ever seen, unless the transport holds a message the page
has not handled. The verdict that a delivery is stalled SHALL keep its conditions.

#### Scenario: Open and never a message (AC 3.2)
- **WHEN** a media connection, and in a second run a control connection, opens and nothing ever arrives, with nothing waiting
- **THEN** it is lost after 60 s

#### Scenario: Silent later (AC 3.2)
- **WHEN** a connection that delivered probes falls silent, with nothing waiting
- **THEN** it is lost 60 s after the last message

#### Scenario: A late timer (AC 3.2)
- **WHEN** the check runs after 60 s and the transport has received more messages than the page has handled
- **THEN** the connection is not lost

### Requirement: The control association is built again until it works

With no seek waiting, the page SHALL build a lost control association again at once and then every 2 s (`RECONNECT_BACKOFF_MS`), as long as the media
association is open. With a seek waiting it SHALL build it again once; if that one does not open, or is lost before the answer, the whole connection SHALL be reported lost with
`[dc] connection lost: control association ended while a seek waits`. A seek made between two attempts SHALL start the next at once, and that is the one. A control request made
between two attempts with no seek waiting SHALL start the next at once too, as today; its failure rejects that request and is no loss, and the 2 s count from it. There SHALL never be two attempts at a time.
But for those two, no attempt SHALL start sooner than 2 s after the one before it, also when that one opened and ended early. The one rebuild of a waiting seek SHALL be counted for that seek, however its association ends.

Inside an attempt of a reconnect, and on a second connection the page has not moved to yet, a lost control association SHALL NOT be built again: it SHALL be the loss of that connection, with
`[dc] connection lost: control association ended inside a reconnect`, whether a seek waits or not. `WebRtcProxy` SHALL be told whether it is inside one.

#### Scenario: No seek waits (AC 3.2)
- **GIVEN** an answered seek and a control association that fails to open five times
- **WHEN** the sixth attempt opens
- **THEN** media requests went on all the time, the connection was not reported lost, and the page has the facts written meanwhile

#### Scenario: A seek waits and the rebuilt association falls silent (AC 3.2)
- **GIVEN** a waiting seek and a lost control association
- **WHEN** the rebuilt one opens, delivers one probe and falls silent
- **THEN** the connection is reported lost 60 s after the seek, and the reconnects run

#### Scenario: A seek waits and the rebuilt association closes at once (AC 3.2)
- **GIVEN** a waiting seek and a lost control association
- **WHEN** the rebuilt one opens and closes 50 ms later, before the answer
- **THEN** no other is built, the connection is reported lost at that close, and the reconnects run

#### Scenario: No seek waits and each rebuilt association closes at once (AC 3.2)
- **GIVEN** an answered seek and a proxy that closes each control association 50 ms after it opens
- **WHEN** 10 s pass
- **THEN** the attempts start 2 s apart, media requests go on, and the connection is not reported lost

#### Scenario: Lost inside an attempt (AC 3.2)
- **GIVEN** an attempt of a reconnect that waits for the answer to the seek, and, in a second run, for the session it started
- **WHEN** its control association is lost while its media association is open
- **THEN** no control association is built again, the connection is reported lost once, the attempt has failed and the next one follows;
  the player is neither cleared nor rebuilt, and plays on from its buffer

#### Scenario: Each new connection falls silent after its first answers (AC 3.2)
- **GIVEN** a waiting seek and a proxy that falls silent on every connection
- **WHEN** the reconnects run
- **THEN** they end in the connection-lost screen

#### Scenario: A seek between two attempts (AC 3.2)
- **GIVEN** a failed attempt with nothing waiting
- **WHEN** the viewer seeks 500 ms later
- **THEN** the next attempt starts at once, and its failure is a loss of the connection

### Requirement: The count of reconnects does not return to zero during a wait

The 30 s after which the count of reconnects is zero again (`RECONNECT_STABLE_RESET_MS`) SHALL start when the present seek is answered.

#### Scenario: Silent after each reconnect (AC 3.2)
- **GIVEN** a seek that is never answered
- **WHEN** 30 s pass after a reconnect
- **THEN** the count is not zero

## MODIFIED Requirements

### Requirement: A control association that ends is reported apart from a loss of the connection

When the control association of an established connection to a proxy ends after it opened, by an `error` or a `close` of its
channel, by its peer failing, or by a silence the connection declares lost, while the media association is open, the
connection SHALL report it once through `onControlEnded`, with the error of the end, before the requests that end rejects are
handled. It SHALL write `[dc] control association ended: <message>; rebuilding it beside the open media association`, reject the
requests pending on that control channel with an `Error` carrying that message and `code` `CONTROL_ENDED`, and rebuild the
control association alone, as "The control association is built again until it works" says; inside a reconnect it is a loss of the connection instead, as said there. The connection SHALL otherwise be kept: it SHALL report no loss, and the media association, its peer and the
requests pending on it SHALL stay as they are. A failing `onControlEnded` handler SHALL NOT stop the rejection or the rebuild.
A control association that ends before it opened, or before the connection was established, SHALL report no control end and
stay on the connect's own failure path. A deliberate close of the connection, and a connection already reported lost, SHALL
report no control end.

#### Scenario: Each end of the control association is reported once, before the waiting request's rejection is handled (AC-16)
- **GIVEN** a connected `WebRtcProxy` with a separate control association, a `POST /api/playback-plan` waiting on the control
  channel and a `GET /stream` waiting on the media channel
- **WHEN** the control channel gets an `error` event, or closes, or the control peer's `connectionState` becomes `failed` (each
  run separately)
- **THEN** `onControlEnded` is called once with the error of the end, before the plan request's rejection handler runs, the plan
  request rejects with `code` `CONTROL_ENDED` and the message of the end, `onConnectionLost` is not called, and the page logs
  `[dc] control association ended: <message>; rebuilding it beside the open media association`

#### Scenario: The connection is kept and the control association is rebuilt (AC-16)
- **GIVEN** the connection of the scenario above after the control end
- **WHEN** the control association it rebuilt opens and a control request is sent
- **THEN** a third `RTCPeerConnection` carries the request and answers it, the plan request is not sent again, and `/stream` is
  still pending on the media channel, which answers it

#### Scenario: Each control association that ended after it opened is reported once (AC-16)
- **GIVEN** a control association rebuilt after a control end
- **WHEN** it opens and ends, and, in a second run, when it ends before it opened
- **THEN** `onControlEnded` is called again for the one that opened and not for the one that never did

#### Scenario: A handler that throws does not stop the recovery of the connection (AC-16)
- **GIVEN** an `onControlEnded` handler that throws
- **WHEN** the control association ends
- **THEN** the waiting request still rejects with `code` `CONTROL_ENDED` and the control association is rebuilt

#### Scenario: An end that precedes the connection is not a control end (AC-16)
- **GIVEN** a connect whose control channel has not opened, and, in a second run, one whose control channel opened and whose media
  channel has not
- **WHEN** the control channel closes
- **THEN** neither `onControlEnded` nor `onConnectionLost` is called, and a connect that waits for the control channel fails with
  that error

#### Scenario: A deliberate close reports nothing (AC-16)
- **WHEN** `close()` is called on a connected `WebRtcProxy`
- **THEN** neither `onControlEnded` nor `onConnectionLost` is called and no `[dc] connection lost` or
  `[dc] control association ended` line is written

### Requirement: A reported loss closes the whole connection

When an established connection to a proxy is lost, meaning its media association ended (its channel closed, its peer failed, or
the delivery silence verdict), its control association ended while the media association is not open, it could not be built again while a seek waits, it ended inside a reconnect, the present seek was not answered, or the proxy's store was refused, the connection SHALL
write `[dc] connection lost: <reason>` once (`media channel closed`, `media peer failed`, `media delivery lost: <verdict>`,
`control association ended: <message>`, `control association ended while a seek waits`, `control association ended inside a reconnect`, `the seek was not answered` or `the proxy's store was refused`), reject every pending request with `code` `TRANSPORT_LOST`, close every channel and
peer it holds (the media channel and peer, the probe channel, the control channel and peer, a rebuilt control peer), and only then
call `onConnectionLost`, once. After that `isOpen` SHALL be false and a later request or `ping()` SHALL reject with
`Data channel is not open.`, not with an `AbortError`. A later end of the other association SHALL report nothing. A deliberate
`close()` SHALL report no loss.

#### Scenario: A close of the media channel after a control end is reported once, before the waiting request's rejection is handled (AC-16)
- **GIVEN** the connection of the scenarios above after its control end, `/stream` waiting on the media channel
- **WHEN** the media channel closes
- **THEN** `onConnectionLost` is called once, before `/stream`'s rejection handler runs, `onControlEnded` is not called again,
  `/stream` rejects with `code` `TRANSPORT_LOST`, and the page logs `[dc] connection lost: media channel closed`

#### Scenario: The whole connection is closed when the loss is reported (AC-16)
- **GIVEN** the same connection
- **WHEN** the media channel closes, and, in a second run, the media peer's `connectionState` becomes `failed` while the media
  channel still reads `open`
- **THEN** when `onConnectionLost` runs `proxy.isOpen` is false and the media, control and rebuilt control peers each have
  `closed` of at least 1, and afterwards `proxy.fetch("/api/sources")` and `proxy.ping()` reject with
  `Data channel is not open.` and not with an `AbortError`; the second run logs `[dc] connection lost: media peer failed`

#### Scenario: Stopped media delivery is a loss with the verdict's reason (AC-16)
- **GIVEN** a connected `WebRtcProxy` with a request waiting on the media channel and media probes that stop
- **WHEN** the connection declares the delivery lost
- **THEN** the page logs one line, `[dc] connection lost: media delivery lost: <verdict>`, and the request rejects with `code`
  `TRANSPORT_LOST`

#### Scenario: A control end with the media association not open is a loss (AC-16)
- **GIVEN** a connected `WebRtcProxy` whose media channel is not open, and a request waiting on the control channel
- **WHEN** the control channel closes
- **THEN** `onConnectionLost` is called once, before the request's rejection handler runs, `onControlEnded` is not called, the
  request rejects with `code` `TRANSPORT_LOST`, and the page logs
  `[dc] connection lost: control association ended: Control data channel closed.`

### Requirement: A session the proxy lost is recreated under the kept player

When the reconnect ladder of a playback (not of an opening) reaches a proxy that no longer holds the session, at a
same-proxy attempt or at the rebuild step, while the player is active and the element holds media, the page SHALL first
wait until the present seek is answered on the new connection, register the source over it and create the session for the playing file. The start SHALL carry no
position: the proxy places the viewer by the last report, which the page writes with the live playhead when the connection opens. At the rebuild step it SHALL keep
the transport object the player's loader holds and connect a new connection into it, never one adopted by a failed
same-proxy attempt. Whether the player is kept SHALL be read again at each attempt: once a rebuild has cleared the player, a
later attempt SHALL rebuild over a new transport. When the new session's id equals the player's, the page SHALL keep the
player: no `clear()`, no `switch-file` release, no overlay; it SHALL restate the soundtrack, start the loading once (by `startLoad()`, or by the start of a seek that has not loaded yet, at its position and after its answer) and log
`reconnect: session <id> recreated under the kept player from <t>s, <ahead>s still buffered`. When the id differs, the page
SHALL release the new session, log `reconnect: new session <id2> differs from the player's <id1>; rebuilding from <t>s` with
`<t>` the live playhead, and rebuild from the live playhead with the overlay. A failed recreate SHALL rebuild the same way, except that a loss of the connection SHALL fail the attempt with the
player kept and its buffer untouched, and a refused seek SHALL end the reconnect; an
abort SHALL end the reconnect as it does today. Without a kept player the rebuild step SHALL be unchanged. A session id in
these lines is the proxy's answer and SHALL be written escaped for a log line (AGENTS.md "Security" rule 5): an id holding a
line break gives one line.

#### Scenario: Same proxy, session gone, recreated with the same id (AC-41, AC 3.2)
- **GIVEN** the production ladder over the production `TorrentSession` and `ProxyTransport`; file 2 playing, its session
  `e79bbd3ac3a5bcba` on screen, its seek answered, the player holding 0-132 s; the transport lost at 9 s
- **WHEN** the element reaches 43 s while attempt 1 reconnects to the same proxy, restarted without the session, which makes
  the same output with the same id
- **THEN** the player is not cleared, no `switch-file` release is sent, no overlay is shown, `startLoad()` is called once, the
  one `POST /api/transcode-sessions` follows the answer to the seek and carries neither position nor generation, the report says 43 s, the soundtrack of
  `e79bbd3ac3a5bcba` is restated, and the page logs `recreated under the kept player`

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

### Requirement: A reconnect rebuild resumes from the live playhead

When the reconnect ladder of a playback (not of an opening) rebuilds the player, the page SHALL start the rebuild from the
media element's current position when the element holds media (`readyState > 0`, a finite `currentTime`), and otherwise from the place in the viewer's store: the position of the
last report when it names the present seek, else the position of that seek. Only a file that has no store yet SHALL start from the position captured at the loss. Retry SHALL do the same. It SHALL log
`rebuild resumes at <t>s (captured <c>s at the loss, element live)`, or `element holds nothing` in place of `element live`,
`<t>` and `<c>` with one decimal. The rebuild of an opening SHALL start from the store's place too, which is the opening's start position until the viewer seeks.

#### Scenario: The kept player played on during the failed attempts (AC-39, AC 3.2)
- **GIVEN** the production `#onTransportLost`, `#autoReconnect`, `#resumePlayback` and `#playWithProxyTranscode` over the
  production `TorrentSession` and `ProxyTransport` and a fake proxy; file 2 playing at 9 s, the address naming 9 s
- **WHEN** the transport is lost, the element advances to 31 s and then 43 s (a `timeupdate` each time) while attempts 1 and
  2 time out, and attempt 3 rebuilds on a proxy that gives another output
- **THEN** the report says 43 s when the rebuild's `POST /api/transcode-sessions` is sent, that request carries no position, the player starts at 43 s, and the page logs
  `starting from 43s (field=43 url=43)` and `rebuild resumes at 43.0s (captured 9.0s at the loss, element live)`

#### Scenario: The element was torn down after the loss (AC-39, AC 3.2)
- **GIVEN** the playback of the scenario above
- **WHEN** the element plays on to 43 s, a report says so, and it then reports `readyState` 0 and `currentTime` 0 during the failed attempts
- **THEN** the rebuild starts at 43 s and the page logs
  `rebuild resumes at 43.0s (captured 9.0s at the loss, element holds nothing)`

#### Scenario: A loss during an opening rebuilds from the opening's start position (AC-39, AC 3.2)
- **GIVEN** file 3 being opened from 754 s, the element still at 120 s of file 2
- **WHEN** the transport is lost
- **THEN** the rebuild's session start carries file 3 and no position, and the store has a seek to 754 s in that file

### Requirement: A reconnect that keeps the player restates the file and the subtitle choice

After each reconnect that keeps the player, file, place and subtitle choice, off included, SHALL reach the proxy with the synchronization of `viewer.sync`, and by no request of their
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
