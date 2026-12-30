# viewer-intents Specification

## Purpose

How the page states the viewer's intents to the proxy: one store for each opened file, the answer to the present seek that the loading waits for, the end of every such wait, and the place the report gives.

## Requirements

### Requirement: The page writes its intents into one store for each opened file

From the opening of a file to its closing, connected or not, the page SHALL write `file`, `seek`, `paused`, `picture`, `subtitles` and `report` into one `viewer.sync`
store, and SHALL give that store to each control connection it opens. Another file SHALL get another store. The page SHALL send no POST to `/seek`, `/net-report`,
`/viewer` of a source or `/api/subtitles`, no message `viewer`, and no number that orders seeks, reports or samples.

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

### Requirement: The loading waits for the answer to the present seek

The page SHALL send no media request and no session start before the replica of `viewing.sync`, synchronized on the present connection, has `seekAnswer` with the present
seek's id and `adopted: true`. An answer once seen SHALL count until the media connection is replaced. An answer with another id, and one with
`adopted: false`, SHALL open nothing. This SHALL hold for every start of the loading.
The question that prepares a soundtrack or a quality (`.../warm?position=`) SHALL count as a media request, because it names a place: it SHALL wait until the seek that is then the present one is adopted, name that place, and
end without being sent when the viewer chooses again or leaves the file. The same holds when the soundtrack is stated again after a reconnect, on a second connection and for a session made again: a seek
made meanwhile SHALL be adopted, on the connection the question goes over, before it is sent, and the question names that seek's place. With no seek made meanwhile it SHALL name the place it was made for: where the reconnect
resumes, where the session made again starts, or where the player is on a second connection. When it has to wait, the log SHALL say so in one line that begins with `soundtrack: waits`. The read of the media playlist that ends a session start already sent belongs to that session and not to a seek: it SHALL go
on over a later seek, and SHALL end when its connection is lost. A reconnect that keeps the player SHALL keep an open seek with it: the loss SHALL NOT make the page forget that the seek has still to start the loading.

#### Scenario: Each start of the loading (AC 3.2)
- **GIVEN** a present seek without an answer
- **WHEN** loading is started by a seek, a reconnect that keeps the player, a session made again, a change of soundtrack, and the recovery from an error (each run separately)
- **THEN** no media request and no session start is sent; after `adopted: true` they are

#### Scenario: A soundtrack chosen while a seek waits (AC 3.2)
- **GIVEN** a seek to 900 s without an answer
- **WHEN** the viewer chooses another soundtrack, and, in a second run, the proxy's advice asks for another quality
- **THEN** no `/warm` request is sent; after `adopted: true` one is, with the position 900

#### Scenario: A seek while the soundtrack is stated again (AC 3.2)
- **GIVEN** a chosen soundtrack and a reconnect whose first seek is answered, with its progress request still open
- **WHEN** the viewer seeks to 900 s, and the progress request is answered (in a second run on a second connection, in a third for a session made again)
- **THEN** no `/warm` request is sent; after `adopted: true` one is, with the position 900

#### Scenario: The soundtrack stated again without a seek meanwhile (AC 3.2)
- **GIVEN** a chosen soundtrack, a place of the player that differs from the place of the last seek, and no seek after the reconnect began
- **WHEN** the soundtrack is stated again after a reconnect, on a second connection and for a session made again (each run separately)
- **THEN** `/warm` names the place it was made for, not that of the last seek; `soundtrack: waits` is logged once when a seek is unanswered, and not when it is answered on that connection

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

### Requirement: Every wait for a seek ends

The start of a wait SHALL write `[seek] waits id=<id> position=<s> for=answer` with a connection open and `for=connection` without one. A wait SHALL end by `adopted`, `failed`, `superseded` or
`connection-lost`, and by nothing else, with one line `[seek] wait id=<id> ended=<end> ms=<n>`. `superseded` and `connection-lost` SHALL start no loading and raise no failure of their own, and
the hold of the picture SHALL end with them.

A session start and an attempt of a reconnect that wait for the answer SHALL fail when the connection they wait on is lost, with an error that is not an abort, and when the seek is refused. A media
request of the player SHALL go on waiting over both.

#### Scenario: Each row of the table of states (AC 3.2)
- **WHEN** a seek is made with the file just opened, a session being allocated, the film playing, the session lost, the control connection lost, the media connection lost, both lost, and the proxy
  restarted during the seek (each run separately)
- **THEN** the wait ends `adopted` once a connection to a proxy that answers is there, and the loading starts once

#### Scenario: Another seek, or the file is closed (AC 3.2)
- **WHEN** a second seek is made, or the file is closed, during a wait
- **THEN** the first wait ends `superseded`

#### Scenario: A seek answered inside a reconnect (AC 3.2)
- **GIVEN** a seek whose picture has not come, the connection then lost, and a reconnect to a restarted proxy that keeps the player
- **WHEN** the seek is answered before the session is made again
- **THEN** no media request is sent before the session is there, and the loading is then started once, at the seek's position, and not at the place the player had before it

#### Scenario: No proxy comes back (AC 3.2)
- **WHEN** the reconnects give up
- **THEN** the wait ends `connection-lost`, and the connection-lost screen offers Retry

#### Scenario: The connection of an attempt is lost during the wait (AC 3.2)
- **GIVEN** a reconnect whose first attempt waits for the answer
- **WHEN** its connection is lost
- **THEN** that attempt has failed, the second begins, and the reconnect is not reported as abandoned

#### Scenario: No attempt gets an answer (AC 3.2)
- **GIVEN** a seek and a proxy that opens every connection and never answers the seek
- **WHEN** each attempt has waited 60 s
- **THEN** the three attempts follow one another, and then the wait ends `connection-lost` with the connection-lost screen

#### Scenario: A seek during a reconnect (AC 3.2)
- **GIVEN** a reconnect with seek `a` waiting
- **WHEN** the viewer makes seek `b`
- **THEN** the wait of `a` ends `superseded`, the attempt goes on and no other reconnect starts, and the next connection gets `b` alone

#### Scenario: A seek after the reconnects gave up (AC 3.2)
- **GIVEN** the connection-lost screen
- **WHEN** a seek is made
- **THEN** the screen stays, nothing is sent, and after Retry the page waits for that seek

#### Scenario: The start of a file resets the position during a wait (AC 3.2)
- **GIVEN** a move that waits for its answer
- **WHEN** `SeekPosition.reset` runs and the answer arrives after it
- **THEN** the move calls neither `restated` nor `startLoad`, and a media request the player makes is sent

### Requirement: The viewer is told what a wait is for

While the picture stands and the present seek is unanswered, the page SHALL show "Reconnecting..." when no connection is open and "Waiting for the video source to answer..." when one is, also in
the attempts of a reconnect that keeps the player. While the buffer plays it SHALL show nothing.

#### Scenario: A kept player whose buffer ends (AC 3.2)
- **GIVEN** a reconnect in its first attempt with the player kept and the film playing from its buffer
- **WHEN** the buffer ends before the connection opens, and the connection then opens without an answer to the seek
- **THEN** nothing is shown until the buffer ends, then "Reconnecting...", then "Waiting for the video source to answer..."

### Requirement: A connection that never answers the seek is given up

When the present seek has no answer 60 s (`SEEK_ANSWER_WINDOW_MS`, chosen equal to the time for silence) after it was made, or after the connection opened if that was later, the whole connection
SHALL be lost, whatever else arrives on it, with the lines `[seek] unanswered id=<id> ms=<n>` and `[dc] connection lost: the seek was not answered`. A control association built again
beside the same media association SHALL NOT renew the 60 s. While the transport holds messages the page has not handled, the page SHALL handle them first and judge again.

#### Scenario: Probes and other answers arrive, the answer does not (AC 3.2)
- **GIVEN** a control connection that delivers a probe every 500 ms and answers progress requests
- **WHEN** 60 s pass without an answer to the seek, on it and on each connection after it
- **THEN** the reconnects begin at once, with no control association built again before them, and the wait ends `connection-lost` after three attempts

#### Scenario: A control connection that opens and delivers nothing (AC 3.2)
- **GIVEN** a seek waiting on a connection whose control association opened
- **WHEN** nothing arrives on it for 60 s, not even a probe
- **THEN** the connection is lost, the reconnects begin, and the wait ends by the next answer or `connection-lost`

#### Scenario: The page slept (AC 3.2)
- **GIVEN** a seek made just before the page's timers and messages stop for 5 minutes, and an answer the transport received meanwhile
- **WHEN** the timer runs before that answer is handled
- **THEN** the connection is kept, and the wait ends `adopted`

#### Scenario: The proxy's store is refused (AC 3.2)
- **WHEN** a fact of `viewing.sync` is refused
- **THEN** the whole connection is lost once, and so is a second connection the page has not moved to yet, each with `[dc] connection lost: the proxy's store was refused`, no control association is built again beside it, and the reconnects run

### Requirement: Only the viewer's decision is a seek

A move of the element that the page or hls.js makes SHALL write no seek and start no wait: the start of a file at a position, the resume of a file played from an address of its own (a webseed), the return to a place after a rebuild of the media
source or a restart of the loading, a step over a hole, and the return to zero before another file. A move by the time bar, the media keys, the browser's own controls, and its Back and Forward SHALL write one,
also while the seek before it is unanswered.

#### Scenario: A start above zero (AC 3.2)
- **GIVEN** a file opened at 300 s, whose first fragment begins at 300.1 s
- **WHEN** hls.js moves the element from 0 s to 300.1 s, and 1 s passes
- **THEN** the store has the seek of the opening alone, no second `[seek] waits` line is written, and the page logs that the move is not reported as a seek

#### Scenario: Retry starts above zero (AC 3.2)
- **GIVEN** Retry on the connection-lost screen, the place in the store 43 s
- **WHEN** the new player moves the element to 43 s, and 1 s passes
- **THEN** the seek's id is the one from before

#### Scenario: A file played from an address of its own and resumed (AC 3.2)
- **WHEN** the page sets the element of such a file to 300 s, and 1 s passes
- **THEN** no seek is written for it

#### Scenario: The viewer seeks before the picture plays (AC 3.2)
- **GIVEN** the start at 300 s, not playing yet
- **WHEN** the browser's own control moves the element to 900 s
- **THEN** one seek to 900 s is written

#### Scenario: Two moves by the browser's own control before an answer (AC 3.2)
- **GIVEN** a move to 900 s whose seek is written and not answered
- **WHEN** the browser's own control moves the element to 1 500 s
- **THEN** a second seek, to 1 500 s, is written

### Requirement: The report has the place of the viewer, not of an empty player

`report` SHALL have the position of the present seek from the write of that seek until the seek is answered, the loading was started for it and the element has a picture there (not
`seeking`, `readyState` 2 or more, no position still to be applied); after that `currentTime`. While the element has `readyState` 0 the last reported
position SHALL stay. A rebuild of the media source SHALL start this again at the position of the rebuild. `seekId` SHALL be the present seek's. When a
report is too large for the store the page SHALL write it without its samples and requests.

#### Scenario: A seek without a picture yet (AC 3.2)
- **GIVEN** an element at 0 s with `readyState` 0 after a seek to 900 s
- **WHEN** three reports are written
- **THEN** each has 900 s and the seek's id

#### Scenario: A rebuild of the media source (AC 3.2)
- **GIVEN** playback at 2 700 s after a seek to 600 s
- **WHEN** the media source is rebuilt at 2 700 s and the element reads 0 s
- **THEN** the reports have 2 700 s until a picture is there

#### Scenario: An error screen and Retry (AC 3.2)
- **GIVEN** a report at 2 700 s
- **WHEN** an error screen empties the element, three reports are due, and Retry connects to a process that never held the viewer
- **THEN** each report has 2 700 s, and so has the first synchronization of that process

#### Scenario: A report above the bound (AC 3.2)
- **WHEN** `set` refuses a report
- **THEN** a report with the same place, phase and buffer, without samples and requests, is written in the same step

### Requirement: A progress answer counts for the seek it names

The page SHALL drop a progress answer whose `seekId` is not the present seek's id. A progress request SHALL carry no number of a viewing.

#### Scenario: An answer that crossed a seek (AC 3.2)
- **GIVEN** a progress request sent under seek `a`
- **WHEN** seek `b` is made and the answer names `a`
- **THEN** no gate, notice or forecast uses it

### Requirement: Each link sample is sent once

Each measured transfer SHALL be sent as one `link.sample` on the control connection when it ends. Without a control connection it SHALL be left out.

#### Scenario: Two reports after one transfer (AC 3.2)
- **WHEN** one transfer is measured and two reports follow
- **THEN** one `link.sample` was sent, and neither report has a figure of the link

### Requirement: A chosen soundtrack is kept when the file is opened again

The page SHALL remember a chosen soundtrack by its language and releaser. At an opening it SHALL keep the selected track when that track matches the remembered choice, also when others match it too. When the selected track does
not match, it SHALL select the first track that does; when none does, the selection SHALL stay as it is.

#### Scenario: The second of two soundtracks of one language (AC 3.7)
- **GIVEN** a film with one Russian and two English soundtracks without a releaser, and a player that cannot switch between them in place
- **WHEN** the viewer chooses the second English one, and the session is opened again for it
- **THEN** the session is started with the second English soundtrack

#### Scenario: The choice in the next episode (AC 3.7)
- **GIVEN** a viewer who chose an English soundtrack
- **WHEN** the next episode is opened, whose selected track is Russian and whose second track is English
- **THEN** the session is started with the English one
