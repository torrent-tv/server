## ADDED Requirements

### Requirement: No path back to loading waits for a segment

After a reconnect that finds its session, after a session made again under the kept player, and on a second connection, the page SHALL let the player load as soon as the present seek is answered on that connection and the
session is known to be there: by its progress, or by the answer to its start. It SHALL wait for no segment, and SHALL send no `/warm`. The soundtrack reaches the proxy with the store, before the answer to the seek. A seek made meanwhile SHALL
start the loading itself, after its answer and at its place. The page SHALL NOT move to a second connection on which the present seek is unanswered.
A progress answer SHALL prove that the session is there whichever seek it names. The figures of one that names an earlier seek SHALL be used for nothing.

#### Scenario: The segment at the playhead is never made (AC 3.6)
- **GIVEN** a film played with track 1, and a proxy that never makes the segment at the playhead
- **WHEN** the connection is lost and the session is still there; in a second run the proxy was restarted; in a third a second connection is raised beside a silent one
- **THEN** no `/warm` is sent, the loading starts once in the first two runs, and the next media request leaves on the new connection

#### Scenario: A seek during a wait (AC 3.6)
- **GIVEN** each of the three paths, its progress or its session start unanswered
- **WHEN** the viewer seeks to 900 s, and that request is answered
- **THEN** no media request is sent before the seek is answered on that connection; then the loading starts once, at 900 s, and the first connection of the third path stays until that answer

#### Scenario: A reconnect whose progress answer names an earlier seek (AC 3.6)
- **GIVEN** a reconnect to a proxy that has the session, its progress request sent after seek `a` was answered
- **WHEN** the viewer seeks to 900 s (`b`), and the progress answer names `a`
- **THEN** no source is registered and no session is started; once `b` is answered the loading starts once, at 900 s, under the kept player, and no figure of that answer is shown or used

#### Scenario: A second connection whose progress answer names an earlier seek (AC 3.6)
- **GIVEN** a second connection beside a silent one, its progress request sent after seek `a` was answered on it
- **WHEN** the viewer seeks to 900 s (`b`), and the progress answer names `a`
- **THEN** that connection stays open and no other is raised; once `b` is answered on it the page moves to it, and the loading starts once, at 900 s

#### Scenario: The viewer leaves during a wait (AC 3.6)
- **WHEN** the viewer cancels during each wait of the first two paths, and, on the third, delivery resumes on the first connection
- **THEN** that wait ends at once, the progress request included, nothing is loaded for it, and the third path closes the second connection

### Requirement: Each wait before the loading is in the log

Each wait of these paths, for the connection, the answer to the seek, the progress, the registration of the source and the session start, SHALL write one line when it begins,
`loading: waits for= path= buffered=`, and one when it ends, `loading: wait for= path= ended= ms= buffered=`. `buffered` is the seconds held ahead of the playhead.
`path` SHALL be `second-connection` for a second connection, `restart` for every wait of the rebuild step, for the source and the session start, and for the connection to another proxy after a restarted one refused either for want of capacity, and `reconnect` for the other waits of an attempt at the same proxy, the progress that finds
no session included. `ended` SHALL be `done`, `failed` or `cancelled`, and for the progress also `no-session`, only when the proxy answers `404`. A progress answer SHALL be `done` whichever seek it names. An error status, a refusal for want of capacity and a
lost connection SHALL be `failed`. The pause between two attempts and the wait for the network SHALL write neither line.

#### Scenario: A wait that does not end (AC 3.6)
- **GIVEN** 30 s held ahead and a proxy that does not answer the progress
- **WHEN** the reconnect asks for it
- **THEN** the log has `loading: waits for=progress path=reconnect buffered=30.0s` and no end of it

#### Scenario: A wait that ends (AC 3.6)
- **WHEN** the progress is answered; in further runs for an earlier seek, with `404`, with `500`, with a refusal for want of capacity, not before the connection is lost, and not before the viewer cancels
- **THEN** one line each says `ended=done`, `done`, `no-session`, `failed`, `failed`, `failed` and `cancelled`

#### Scenario: The paths of a restarted proxy (AC 3.6)
- **GIVEN** a proxy that restarted without the session
- **WHEN** the first attempt reaches it, and, in a second run, only the rebuild step does
- **THEN** the first run has `path=reconnect` up to the progress with `ended=no-session` and `path=restart` for the source and the session start; in the second run every wait of the rebuild step has `path=restart`

#### Scenario: A restarted proxy that refuses for want of capacity (AC 3.6)
- **GIVEN** a proxy that restarted without the session, and answers the registration of the source or the session start with a refusal for want of capacity
- **WHEN** the page connects to another proxy; in a second run none can be connected, and in a third the viewer cancels meanwhile
- **THEN** the refused wait ends `failed`, then `loading: waits for=connection path=restart` is logged, and its end says `done`, `failed` and `cancelled`

### Requirement: Nothing is loaded before the answer to the present seek

The page SHALL send no media request and no session start before the replica of `viewing.sync`, synchronized on the present connection, has `seekAnswer` with the present
seek's id and `adopted: true`. An answer once seen SHALL count until the media connection is replaced. An answer with another id, and one with
`adopted: false`, SHALL open nothing. This SHALL hold for every start of the loading.
The question that prepares a soundtrack or a quality (`.../warm?position=`) SHALL count as a media request, because it names a place: it SHALL wait until the seek that is then the present one is adopted, name that place, and
end without being sent when the viewer chooses again or leaves the file. The read of the media playlist that ends a session start already sent belongs to that session and not to a seek: it SHALL go
on over a later seek, and SHALL end when its connection is lost. A reconnect that keeps the player SHALL keep an open seek with it: the loss SHALL NOT make the page forget that the seek has still to start the loading.

#### Scenario: Each start of the loading (AC 3.2)
- **GIVEN** a present seek without an answer
- **WHEN** loading is started by a seek, a reconnect that keeps the player, a session made again, a change of soundtrack, and the recovery from an error (each run separately)
- **THEN** no media request and no session start is sent; after `adopted: true` they are

#### Scenario: A soundtrack chosen while a seek waits (AC 3.2)
- **GIVEN** a seek to 900 s without an answer
- **WHEN** the viewer chooses another soundtrack, and, in a second run, the proxy's advice asks for another quality
- **THEN** no `/warm` request is sent; after `adopted: true` one is, with the position 900

#### Scenario: A load that the player drops while it waits (AC 3.2)
- **WHEN** hls.js aborts a load before the answer
- **THEN** that request is never sent

#### Scenario: A refused seek (AC 3.2)
- **WHEN** `seekAnswer` has the present id with `adopted: false`
- **THEN** the page offers Retry, and no media request is sent until Retry has written a new seek and that one is answered

#### Scenario: A refusal at an opening (AC 3.2)
- **GIVEN** a file being opened, its session start waiting for the answer to the first seek
- **WHEN** `seekAnswer` has that id with `adopted: false`
- **THEN** the opening ends with the message of a failed seek and Retry, and no session start is sent; Retry opens the same file and writes a new seek to the same position, and its answer starts the session

#### Scenario: A refusal after a reconnect (AC 3.2)
- **GIVEN** a seek that was answered before the connection was lost
- **WHEN** the proxy of the reconnect answers the same id with `adopted: false`
- **THEN** the reconnect ends with Retry, with no further attempt, and the connection-lost screen is not shown

#### Scenario: A seek the store does not take (AC 3.2)
- **WHEN** `set("seek")` returns false
- **THEN** the wait ends `failed` with `reason=left-out` at once, Retry is offered, and nothing is loaded for the seek before it

#### Scenario: An answer to the seek before (AC 3.2)
- **GIVEN** seek `b` written while `a` was unanswered
- **WHEN** the answer to `a` arrives, adopted or refused
- **THEN** nothing is loaded, and no failure is shown

#### Scenario: Only the control connection was replaced (AC 3.2)
- **GIVEN** an answered seek
- **WHEN** the control connection is lost and cannot be built again
- **THEN** media requests go on

#### Scenario: A change of soundtrack (AC 3.2)
- **GIVEN** playback at 900 s
- **WHEN** the viewer changes the soundtrack
- **THEN** the first segment asked for of the new track is the one at 900 s, and segment 0 is never asked for

## MODIFIED Requirements

### Requirement: The page writes its intents into one store for each opened file

From the opening of a file to its closing, connected or not, the page SHALL write `file`, `seek`, `paused`, `picture`, `subtitles`, `soundtrack` and `report` into one `viewer.sync`
store, and SHALL give that store to each control connection it opens. Another file SHALL get another store. The page SHALL send no POST to `/seek`, `/net-report`,
`/viewer` of a source or `/api/subtitles`, no message `viewer`, and no number that orders seeks, reports or samples.
`soundtrack` SHALL be the track the viewer listens to and whether this browser plays it as it is. It SHALL be written before each session start is sent, with what that start asks for, and when the player has switched to another track in place.
It SHALL stay as it is when a choice is given up, replaced or fails. The page SHALL keep no other copy of it, and SHALL send no request to state it.

#### Scenario: Seeks while disconnected (AC 3.2)
- **GIVEN** a file open and no connection
- **WHEN** the viewer seeks three times and the page then connects
- **THEN** the proxy's replica has the last seek and the last report, and no other

#### Scenario: A new proxy process (AC 3.2)
- **GIVEN** a seek to 600 s and a report at 2 700 s
- **WHEN** the page connects to a process that never held it
- **THEN** that process gets both in its first synchronization, with no new seek

#### Scenario: Retry on the connection-lost screen (AC 3.2)
- **GIVEN** a connection lost at 9 s, a player that played on to 43 s, and reconnects that have given up
- **WHEN** the viewer presses Retry and a connection opens
- **THEN** the store and the seek's id are those from before, the player starts at 43 s, and no report says 9 s

#### Scenario: Retry after a seek that no report names yet (AC 3.2)
- **GIVEN** a report at 43 s that names seek `a`, and a later seek `b` to 900 s
- **WHEN** the viewer presses Retry
- **THEN** the player starts at 900 s

#### Scenario: What closes the store (AC 3.2)
- **GIVEN** a file open at 2 700 s
- **WHEN** an error screen is shown, and, in further runs, the viewer goes back to the choice of a source, the page ends, or another file is opened
- **THEN** the error screen leaves store, seek and reports going on, the reports without a session once it is released; each of the others closes the store, and a wait under way ends `superseded`

#### Scenario: A change of soundtrack in place (AC 3.6)
- **GIVEN** a film played with track 0
- **WHEN** the viewer chooses track 1, which this browser cannot play as it is, and the player has switched to it
- **THEN** the store has `{ trackIndex: 1, browserPlays: false }`, and had track 0 until the switch

#### Scenario: A choice that fails (AC 3.6)
- **WHEN** the proxy refuses to prepare track 1, and, in a second run, the viewer chooses track 0 again before track 1 is ready
- **THEN** the store has track 0 all the time

#### Scenario: The soundtrack of an opening (AC 3.6)
- **WHEN** a file is opened whose first track this browser plays as it is, and, in a second run, one whose first track it does not
- **THEN** before the session start is sent the store has track 0 with `browserPlays: true`, and in the second run with `browserPlays: false`

## REMOVED Requirements

### Requirement: The loading waits for the answer to the present seek

**Reason**: The page no longer states the soundtrack by a request, so the sentences and the two scenarios about that request go. Everything else stands unchanged in
"Nothing is loaded before the answer to the present seek". It has another name because a MODIFIED requirement cannot drop a scenario.

**Migration**: None. The soundtrack reaches the proxy as the fact `soundtrack` of `viewer.sync`.
