# transport-recovery Specification

## Purpose
TBD - created by archiving change reconnect-during-loading. Update Purpose after archive.

## Requirements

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

### Requirement: A transport lost while a file is opening is recovered like one lost while it plays

When the page's proxy transport is lost, or the control association of its connection ends, while a file is being opened, the
web-seed opening requirement applies first. For other openings, the page SHALL end the opening's running wait and run the automatic reconnect for that opening, with the opening's file index, its
start position and the current source. It SHALL log `transport lost during loading — reconnecting (file <index>, from <seconds>s)`.
The reconnect of an opening SHALL rebuild playback of that file from its start position through the file-switch flow and SHALL
NOT resume the player from its buffer, even when the proxy still holds the session, because the loss cancelled the opening flow
that would finish the start; the opening SHALL end with that file active. The failure of the request the end rejected SHALL be a
stale failure and raise no playback failure. A loss during playback SHALL take the path it takes today, and a control end during
playback, with no loading flow, SHALL leave the playback going over the media association and log it. A loss, or a control end,
in a loading flow with no file chosen SHALL start that flow again over a new connection, at most `RECONNECT_MAX_CYCLES` times
before the connection-lost screen, whose Retry SHALL start that flow again. A control end during a playback reconnect SHALL start
no second reconnect and no source flow; the reconnect's own request SHALL fail with `code` `CONTROL_ENDED` as a failed attempt,
not an abandoned one.
The restarts of a source flow SHALL be counted apart from the cycles of the playback reconnect ladder: neither SHALL use the
allowance of the other. The count of source-flow restarts SHALL be reset when the viewer starts a source and when a source flow
ends without error, and a Retry SHALL reset it too. A Retry SHALL also give the playback reconnect ladder its full allowance
again.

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

#### Scenario: The loss of a connection the page no longer uses is ignored (AC-4)
- **GIVEN** file 3 being opened
- **WHEN** a connection other than the page's current proxy reports its loss, or the end of its control association
- **THEN** `#autoReconnect` is not called, the page logs no control end, and the opening's wait goes on

#### Scenario: Each end of either association while a file opens reaches the reconnect (AC-16)
- **GIVEN** the production `#onControlEnded`, `#onTransportLost`, `#runPlaybackTask`, `#failWith` and `#failPlayback` wired to a real
  `WebRtcProxy` as the page wires it, `#autoReconnect` faked; file 3 being opened from 754 s, awaiting its plan request
- **WHEN** the control channel gets an `error` event, or closes, or the control peer fails, or, in a fourth run, the media channel
  closes
- **THEN** `#autoReconnect` is called once with file index 3, position 754 and the current source, the page logs
  `transport lost during loading — reconnecting (file 3, from 754s)` and `stale playback failure ignored`, and dispatches no
  `PLAYBACK_FAILED` event

#### Scenario: A control end during playback keeps playing over the media association (AC-16)
- **GIVEN** file 2 playing at 321.5 s with no loading flow, and, in a second run, the file choice
- **WHEN** the control channel gets an `error` event
- **THEN** neither `#autoReconnect` nor `proxy.close()` is called (the media peer's `closed` stays 0), no `PLAYBACK_FAILED` event
  is dispatched, the page treats nothing as a lost transport, and it logs
  `control association ended; playback goes on over the media association`

#### Scenario: A loss with no file chosen reads the torrent again over a new connection (AC-16)
- **GIVEN** a source flow with no file chosen, once awaiting a control request and once parked in its wait between file list
  requests, started by the page's `#onProcessMagnet` or `#onProcessPlayback`
- **WHEN** the control channel gets an `error` event, and, in a separate run, the media channel closes
- **THEN** `#autoReconnect` is not called, the source flow runs again exactly once with the arguments it started with, the old
  connection's peers are closed, the page logs `transport lost before a file was chosen — reading the torrent again (cycle 1)`,
  and, for the flow that awaited a request, dispatches no `PLAYBACK_FAILED` event

#### Scenario: A source flow started after another is the one read again (AC-16)
- **GIVEN** a second magnet link, or a second torrent file, started while the first source flow was running
- **WHEN** the connection is lost
- **THEN** the flow that runs again is the second

#### Scenario: Past the cycle limit the connection-lost screen comes up and Retry reads the torrent again (AC-16)
- **GIVEN** the source flow of the scenario above that lost its connection `RECONNECT_MAX_CYCLES` times, each time read again
- **WHEN** it loses its connection once more
- **THEN** one `PLAYBACK_FAILED` event is dispatched with the connection-lost description and `canRetry` true, the source flow is
  not run again, and `RETRY_PLAYBACK` then runs it again once with the arguments it started with

#### Scenario: A loss after Retry reads the torrent again instead of showing the connection-lost screen (AC-16)
- **GIVEN** the source flow of the scenario above, past the cycle limit, and `RETRY_PLAYBACK` dispatched once
- **WHEN** it loses its connection once more
- **THEN** the source flow runs again and no second `PLAYBACK_FAILED` event is dispatched

#### Scenario: A Retry gives the playback reconnect ladder its allowance again (AC-17)
- **GIVEN** a playback whose reconnect ladder gave up past `RECONNECT_MAX_CYCLES` (one `PLAYBACK_FAILED` event) and a resume state
  of file 2 at 321.5 s
- **WHEN** `RETRY_PLAYBACK` is dispatched and the playback is lost once more
- **THEN** `#autoReconnect` is called again and no second `PLAYBACK_FAILED` event is dispatched

#### Scenario: Restarts of a source flow that ended do not leak into the playback ladder (AC-16)
- **GIVEN** a source flow restarted `RECONNECT_MAX_CYCLES` times that then ended without error
- **WHEN** the playback is lost
- **THEN** `#autoReconnect` is called once and no `PLAYBACK_FAILED` event is dispatched

#### Scenario: A source the viewer starts gets its restarts again (AC-16)
- **GIVEN** a source flow that used `RECONNECT_MAX_CYCLES` restarts
- **WHEN** the viewer starts a second source and its connection is lost
- **THEN** the second source flow is restarted, up to `RECONNECT_MAX_CYCLES` times, before any `PLAYBACK_FAILED` event

#### Scenario: Retry after a lost playback resumes it and reads no torrent (AC-16)
- **GIVEN** a resume state of file 2 at 321.5 s
- **WHEN** `RETRY_PLAYBACK` is dispatched
- **THEN** the file-switch resume runs for file 2 and no source flow runs

#### Scenario: A control end during a playback reconnect fails its attempt and starts nothing (AC-16)
- **GIVEN** a playback reconnect in progress (`#isProcessing`, no file opening, no source flow running, a finished source flow on
  record), its request waiting on the control channel of its new connection
- **WHEN** the control channel of that connection gets an `error` event, and, in a separate run, its media channel closes
- **THEN** no second reconnect and no source flow starts, and after the control end the attempt's request rejects with `code`
  `CONTROL_ENDED`, an error `#isAbortError` does not take for an abort, so the attempt is logged as failed, not abandoned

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
  playing at 321.5 s with an element that holds no media (so no player is kept to start the session again under)
- **WHEN** the transport is lost and the proxy is back, as a restarted proxy with its transcode session gone, as another proxy
  of the pool after the same proxy could not be reached, or, after every attempt failed and the error screen came up, by the
  manual Retry
- **THEN** `POST /api/sources` reaches the proxy before `POST /api/playback-plan`, no request is answered 404, the file is
  replayed from its position and ends active, and the connection-lost screen is not raised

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
when the proxy refuses the registration or the start for want of capacity (the problem `no-capacity`), the page SHALL leave that proxy, not ask it again, and rebuild from the live playhead on another one, or, when none can be connected, end the reconnect with the text for no capacity and Retry; an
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
- **GIVEN** the playback of the first scenario, and a proxy that answers the new session's start with `409` and the problem `no-capacity`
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

### Requirement: A session id from the proxy is written escaped in the page's session log lines

The session id in the answer to `POST /api/transcode-sessions` is the proxy's and untrusted (AGENTS.md "Security" rules 1
and 5). The page's `transcode-session create` and `transcode-session release` lines, and its `transcode-session gone` line of a
session that left the proxy's store, SHALL write it escaped for a log line: an id holding a line break gives one line.

#### Scenario: A created and a released session with a forged id are each logged on one line (AC-49)
- **GIVEN** the production `TorrentSession` over a fake transport whose session start answers the id `e79b\n[evt] forged`
- **WHEN** the session is created, and then released
- **THEN** the `transcode-session create` line and the `transcode-session release` line are each one line

#### Scenario: A forged id that leaves the proxy's store is logged on one line (AC-49)
- **GIVEN** the page holding an active session whose id, answered by the proxy, is `e79b\n[evt] forged`
- **WHEN** that id leaves `sessions` of the proxy's store
- **THEN** the `transcode-session gone` line is one line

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

### Requirement: Playback that stops lets a lost connection's transport go

When the page stops playback, it SHALL let the transport go, also when no connection is in hand, unless the connection is open and kept for the next file. The next file or release asked for SHALL be opened over a new connection, and a proxy that is there again SHALL serve it without a Retry first.

#### Scenario: A file is chosen after no proxy was reachable (AC 7)
- **WHEN** a film's connection was lost, no proxy was reachable until the connection-lost screen came, a proxy is there again, and the viewer goes back to the list and chooses a file
- **THEN** a new connection is made and the file plays

#### Scenario: Back from the connection-lost screen (AC 7)
- **WHEN** the same screen is left by the browser's Back to another file of the release, with a proxy there again
- **THEN** a new connection is made and that file plays

#### Scenario: The film is left while the reconnect runs (AC 7)
- **WHEN** a film's connection was lost, and before the reconnect gives up the viewer goes back to the list while another file is being opened, or to the picker, and then opens a file or another release with a proxy there again
- **THEN** a new connection is made and it plays

#### Scenario: An open connection is kept (AC 7)
- **WHEN** a film is left for the picker or the list with its connection open, and another file or release is opened
- **THEN** it is opened over the same connection

#### Scenario: Still no proxy (AC 7)
- **WHEN** a file is chosen while no proxy is reachable yet, that fails, and one is chosen again once a proxy is there
- **THEN** the second choice makes a new connection and the file plays

### Requirement: An opening that gets no connection says so and offers Retry

When an opening ends because no connection to a proxy could be made, the page SHALL say that no video source is available right now and SHALL offer Retry. It SHALL NOT say that the video cannot be played, nor that a connection was lost, also when one opened and ended before the page could use it. A connection lost while a film plays or is being opened SHALL keep its own text. This holds for a first opening, for a file chosen after a lost connection and for Retry itself. An error of the connect that offers Retry with its own text, as for a full server or full proxies, SHALL keep that text. Retry SHALL open what was asked for, at its place. A proxy that connects to the server while the opening waits for one SHALL be taken then, not at the end of the wait. The page SHALL wait for the viewer to allow the local network only when a local address of a proxy was met.

#### Scenario: No proxy comes (AC 7)
- **WHEN** a release is opened by its magnet or with a file, a file is chosen after a lost connection, or Retry is pressed, and no proxy comes until the opening ends
- **THEN** the error screen says that no video source is available right now and offers Retry

#### Scenario: No proxy comes and the local network is denied (AC 7)
- **WHEN** the browser has denied the page the local network, and no proxy comes until the opening ends
- **THEN** the opening ends as without that permission, with the same text and Retry, and a proxy that comes before is taken

#### Scenario: The connection ends at its first ping (AC 7)
- **WHEN** the only proxy's connection opens and ends before it has answered the page's ping, at a first opening
- **THEN** the error screen says that no video source is available right now and offers Retry

#### Scenario: Retry once a proxy is there (AC 7)
- **WHEN** Retry is pressed on that screen, also after another Retry that ended the same way, and a proxy is there
- **THEN** the file plays from its place, or the list is shown when no file was asked for

#### Scenario: A proxy comes during the wait (AC 7)
- **WHEN** a proxy connects to the server while an opening waits for one
- **THEN** the opening goes on over it at once

### Requirement: A film that plays from its web seed outlives the connection to the proxy

While the element plays a file from an `http:` or `https:` address, playing or paused, the loss of the connection to the proxy SHALL NOT touch it: the picture SHALL NOT stop, the state SHALL stay, and neither the loading screen nor an error SHALL come. No reconnect of the playback SHALL start. This goes before what other requirements say of a loss during playback.

The page SHALL let the dead connection go and start to connect again at once, behind the film and with nothing said on screen. When no proxy comes, the end of that connect SHALL NOT be shown. A file or information that needs a proxy SHALL use the connection that came of it, SHALL join a connect that still runs, and SHALL start a new one when none runs.

A web seed that fails after the loss SHALL end as one that fails with a connection: the player-stopped text with Retry, which opens the film where it was. A film that the proxy serves SHALL be reconnected as before, also when its torrent names a web seed.

#### Scenario: No proxy comes (AC 7)
- **WHEN** a film plays from its web seed, the connection is lost and no proxy comes for 400 s
- **THEN** the film plays on without a stop, its state stays, and no loading screen and no error come

#### Scenario: A proxy comes (AC 7)
- **WHEN** a proxy is there again 30 s after the loss
- **THEN** the page connects to it once, the film plays on, and the same holds for a second loss

#### Scenario: Paused at the loss (AC 7)
- **WHEN** the film is paused when the connection is lost
- **THEN** it stays paused at its place, and plays on from there when the viewer says so

#### Scenario: A file that needs a proxy (AC 7)
- **WHEN** the viewer chooses a file that the browser cannot play from its web seed, while the page connects again, after it has, or after a connect that found no proxy
- **THEN** the file plays over one connection once a proxy is there, and with none the error says that no video source is available right now, with Retry

#### Scenario: The web seed fails after the loss (AC 7)
- **WHEN** the element fails after the loss, and Retry is pressed with a proxy there again
- **THEN** the error says that the player stopped, and the film plays from where it was

#### Scenario: The proxy serves the film (AC 7)
- **WHEN** the connection is lost while the proxy serves a film whose torrent names a web seed
- **THEN** the reconnect runs: the film plays on over the next proxy, and without one the connection-lost screen comes with Retry

### Requirement: A file opening from its web seed outlives the connection to the proxy

This requirement takes precedence over the automatic reconnect for an opening that can proceed directly from its web seed. When the proxy connection is lost while the element is loading the file being opened from its web seed, the page SHALL leave the ongoing media load in place. If an address for that file is available but has yet to attach, the page SHALL restart the opening of the same file at its requested start position without waiting for a proxy. The page SHALL log its decision, release the lost connection, and try to connect again in the background without showing a reconnect or connection-lost screen or asking for local-network permission.

If the direct opening then fails, the page SHALL try its proxy route. When no connection to a proxy can be made, the page SHALL show the existing no-source text and offer Retry for the same file and position. A reconnect after a further proxy loss in that opening, and Retry with a proxy available, SHALL open the file through the proxy while the direct source remains unavailable.

The automatic reconnect SHALL still apply when the opening has no direct web-seed address for the selected file or already needs the proxy because the browser cannot play it directly.

#### Scenario: An attached source completes without a proxy (AC 1)

- **WHEN** the proxy connection is lost after the selected file's web-seed address is attached and before playback starts, and no proxy comes for 400 s
- **THEN** the file plays as soon as the web seed gives it and the connection-lost screen does not appear

#### Scenario: A pending direct opening starts again (AC 1)

- **WHEN** the proxy connection is lost while the selected file's web-seed probe is pending
- **THEN** the page starts the same file directly without waiting for a proxy, even if the element holds the previous file's address

#### Scenario: A proxy comes during direct recovery (AC 2)

- **WHEN** a proxy comes 30 s after the loss
- **THEN** one media association and one control association are connected in the background and no reconnect or error screen comes

#### Scenario: The direct source fails (AC 3)

- **WHEN** the direct source fails during the opening after loss
- **THEN** the page opens the file through a proxy when one is available, or shows the no-source text with Retry when no connection can be made
- **AND** Retry with a proxy available opens the file through it while the seed still fails

#### Scenario: The opening already requires a proxy (AC 4)

- **WHEN** the connection is lost during an opening without a web-seed address for that file, or after the browser could not play the file from its address
- **THEN** the automatic reconnect takes its usual path for that opening
