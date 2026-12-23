# transport-recovery — delta spec (server), the end of either association during loading reaches its recovery

## ADDED Requirements

### Requirement: A control association that ends is reported apart from a loss of the connection

When the control association of an established connection to a proxy ends after it opened, by an `error` or a `close` of its
channel, by its peer failing, or by a silence the connection declares lost, while the media association is open, the
connection SHALL report it once through `onControlEnded`, with the error of the end, before the requests that end rejects are
handled. It SHALL write `[dc] control association ended: <message>; rebuilding it beside the open media association`, reject the
requests pending on that control channel with an `Error` carrying that message and `code` `CONTROL_ENDED`, and rebuild the
control association alone. The connection SHALL be kept: it SHALL report no loss, and the media association, its peer and the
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
the delivery silence verdict) or its control association ended while the media association is not open, the connection SHALL
write `[dc] connection lost: <reason>` once (`media channel closed`, `media peer failed`, `media delivery lost: <verdict>` or
`control association ended: <message>`), reject every pending request with `code` `TRANSPORT_LOST`, close every channel and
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

## MODIFIED Requirements

### Requirement: A transport lost while a file is opening is recovered like one lost while it plays

When the page's proxy transport is lost, or the control association of its connection ends, while a file is being opened, the
page SHALL end the opening's running wait and run the automatic reconnect for that opening, with the opening's file index, its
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
ends without error, and a Retry SHALL reset it too.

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
