# viewing-advice Specification

## Purpose
TBD - created by archiving change proxy-advice-replaces-keepalive. Update Purpose after archive.

## Requirements

### Requirement: The page sends no periodic progress request in playback or pause

While a session is held, the page SHALL NOT send a progress request on a timer. Progress requests are sent only by the start
wait, the seek hold, the buffering poll while a stall is shown, the playlist wait and the reconnect probes.

#### Scenario: Thirty seconds of playback

- **GIVEN** a held session and a playing video
- **WHEN** the clock advances past the former keepalive period
- **THEN** no request to `/progress` is made

### Requirement: The page holds no knowledge of the proxy's room

The page SHALL NOT read, store, show or explain a wait by the proxy's room: no code path reads `storageBytes`, `cushionBytes` or `sourceStorageBytes`,
no wait text names the proxy's disk, storage or room or what it can hold, and no line exists for the reason `cushion-exceeds-storage` or
`download-slower-than-playback`.

#### Scenario: The page's texts and code

- **WHEN** `public/` is scanned
- **THEN** none of the names above is found, and `formatWaitingText` gives the generic text for each of the two reasons

### Requirement: The page moves the viewer when the proxy refuses a wait

A `409` progress answer that is the problem `no-capacity` (`page-http-problems`) SHALL be raised as `NoCapacityError`. The poll of the session on screen SHALL drop one that answers a request made before the present seek or for a session since replaced: it speaks of a place the viewer has left, and the next poll answers for the present one. Every other `409` SHALL be
dropped, with one line `[progress] proxy refused a progress request (409)` for each seek. The start wait, the seek hold and the stall wait SHALL answer it by moving the viewer: the refusing proxy is excluded for the viewing, the
server is asked which proxies can serve (once per wait), the pool is restricted to them, and the file is opened again there at the captured position by the
page's recovery path, with the old session released. The reconnect probes SHALL read it as an answer. No poll and no request SHALL be added, and no Retry SHALL be shown.

#### Scenario: The seek hold is refused and another proxy can serve

- **GIVEN** a seek hold on a proxy that answers `409` with the problem `no-capacity` and a pool with another proxy that can serve the file
- **WHEN** the answer arrives
- **THEN** the hold ends, the viewer is moved by a re-open at the position, no further progress request goes to the refusing proxy and no Retry is shown

#### Scenario: The start wait is refused and another proxy can serve

- **WHEN** the start's progress answer is the refusal
- **THEN** the file is opened again on another proxy that can serve it, from the start position, as for the opening's refusal

#### Scenario: Two proxies refuse in turn

- **GIVEN** a viewer moved once because proxy A refused
- **WHEN** proxy B refuses too and the pool holds only A and B
- **THEN** A is not tried again in this viewing, and the page keeps waiting on B

#### Scenario: No other proxy can serve

- **WHEN** the server names no proxy that is not already refused
- **THEN** the wait goes on at its own cadence, the server is not asked again in that wait, and no Retry is shown

#### Scenario: A refusal of a place the viewer has left (AC 3.2)

- **GIVEN** a progress request of the session on screen, during which the viewer seeks
- **WHEN** it is answered `409` with the problem `no-capacity`
- **THEN** the viewer is not moved, and the answer of the next request, made under the new seek, decides

#### Scenario: A `409` without a name (AC-35, AC 3.2)

- **WHEN** two progress requests of one seek are answered `409` with a problem without a name
- **THEN** both answers are dropped, the wait goes on, and one line is logged

#### Scenario: A reconnect probe is refused

- **WHEN** the probe after a reconnect is answered with the refusal
- **THEN** it counts as an answer (the session exists) and the reconnect resumes

### Requirement: The page takes a torrent to the next proxy when one refuses it

A `409` answer to `POST /api/sources` that is the problem `no-capacity` SHALL be raised as `NoCapacityError`. An
opening SHALL then note the refuser for this viewing, leave it, ask the server for a proxy with every refuser named
as tried, and register the torrent with that one, until one takes it or none is left. With none left the viewer SHALL see the
existing text for no capacity, with a Retry that opens the same again.

#### Scenario: Another proxy takes it
- **GIVEN** two proxies, the first of which answers the registration `409` with the problem `no-capacity` and the reason `memory`
- **WHEN** a `.torrent` file or a magnet link is opened
- **THEN** the torrent is registered with the second, its files are asked there, the first connection is closed and no error is shown

#### Scenario: No other proxy
- **WHEN** every proxy of the pool refuses the registration
- **THEN** each was asked once, the viewer sees that the proxy has not enough capacity now, and Retry reads the torrent again

#### Scenario: A chosen file moves to a proxy that has not seen the torrent
- **WHEN** that proxy refuses the registration
- **THEN** the next one is asked in the same way, and with none left Retry opens the same file at its position

#### Scenario: The viewer leaves meanwhile
- **WHEN** the opening is cancelled while the server is asked for another proxy
- **THEN** no further proxy is asked and no error is shown

#### Scenario: A newer opening
- **WHEN** another opening replaces this one while it connects, registers or asks for another proxy
- **THEN** it ends with no error shown, and the proxies, the restriction and the Retry of the newer one are unchanged

#### Scenario: No other proxy can be connected to
- **WHEN** a proxy refuses the registration and none of the others can be connected to
- **THEN** the viewer sees that there is not enough capacity now, with Retry
- **AND** the same connection failure with no refusal before it is shown as before

#### Scenario: The next proxy cannot be connected to
- **GIVEN** three proxies, of which the server prefers the second for this film, and the second not on the viewer's own network
- **WHEN** the first refuses the registration and the second cannot be connected to
- **THEN** the torrent is registered with the third

#### Scenario: A restriction to proxies that can serve a described file
- **WHEN** a registration is refused while the page is restricted to them
- **THEN** no proxy outside them is asked
- **AND** the restriction holds for this viewing only: a later film or a Retry does not inherit it, while a move to another proxy keeps it

#### Scenario: A chosen file that moved
- **WHEN** its registration moved to another proxy
- **THEN** the status after it says that the file's metadata is fetched, not that a proxy is being connected to

#### Scenario: Another failure
- **WHEN** a registration fails in any other way
- **THEN** no other proxy is asked, and the failure is handled as before

### Requirement: A proxy that refused a film is not chosen for it again

During one viewing the page SHALL NOT go back to a proxy that refused its film because the file's name suggests that proxy.
A name SHALL NOT replace a limit that comes from what the file was found to be. When none of the proxies a name suggests takes
the torrent or can be reached, the page SHALL choose among all the others.

#### Scenario: The name suggests the refuser
- **WHEN** a proxy refused the file and another one, which takes it, is not among those the name suggests
- **THEN** the file plays on the other one, and the refuser is not opened again

#### Scenario: The name suggests only a proxy that does not take the film
- **WHEN** the page left a proxy for the one that the name suggests, and that one refuses the torrent or cannot be reached
- **THEN** the film opens on another one, the proxy it left included

#### Scenario: A proxy that could not be reached
- **WHEN** one proxy refuses the torrent, the next cannot be connected to and a third refuses it
- **THEN** the fourth is asked, and the second is not tried again for this registration

#### Scenario: The opening ends while the server is asked
- **WHEN** an opening is cancelled while the server is asked whether to leave the proxy in hand
- **THEN** the connection in hand stays open

### Requirement: The page acts on a playback plan that refuses the file

The page SHALL keep from the playback plan `cannotServe`, when it is a text that is not empty, and `mediaInfoForOffer`, when it is an object;
any other value of either SHALL count as absent. When the plan has `cannotServe`, the page SHALL start no session on that proxy, SHALL exclude it
for the viewing, and SHALL ask the server once which proxies can serve the file, with that `mediaInfoForOffer`. It SHALL open the file on one of them that has not refused;
with none, or when none of those can be connected, it SHALL show the text for no capacity, with Retry. A refusal is an answer of the proxy and no lost connection: this SHALL hold also when the file is opened again by a reconnect, which SHALL then end
without a further attempt, and for a torrent that no proxy takes there. The requirement "A proxy that refused a film is not chosen for it again" holds for a refusal in a plan too. When the viewer has left the file before the server has answered, the refusal SHALL have no further effect: the connection stays and nothing is opened or shown. The same SHALL hold when the viewer leaves while the next proxy is being connected, after a refusal or by a reconnect after a lost connection. The `mediaInfoForOffer` of a plan that serves SHALL be what the page asks the pool with when the
proxy refuses later.

#### Scenario: Another proxy can serve the file (AC 3.4)
- **GIVEN** two proxies, and a plan of the first with `cannotServe` and `mediaInfoForOffer`
- **WHEN** the viewer opens the file
- **THEN** `POST /api/proxy-clients/can-serve` is sent once with that description, no session starts on the first proxy, and the file opens on the second

#### Scenario: No other proxy can serve it (AC 3.4)
- **GIVEN** the same plan and a pool that names no other proxy
- **WHEN** the viewer opens the file
- **THEN** the text for no capacity is shown with Retry, and no session starts

#### Scenario: A refusal during playback (AC 3.4)
- **GIVEN** a plan that serves the file, with `mediaInfoForOffer`, and a second proxy that can serve it
- **WHEN** a progress answer is `409` with the problem `no-capacity`
- **THEN** the pool is asked with that description and the viewer is moved to the second proxy at their place

#### Scenario: A file name that states a resolution (AC 3.4)
- **GIVEN** two proxies that the server names for the resolution in the file name, and a first one that refuses in its plan, or in a second run during playback
- **WHEN** the viewer opens the file
- **THEN** the first proxy is asked for one plan and the file opens on the second; when that one refuses too, the text for no capacity is shown with Retry

#### Scenario: The other proxy cannot be connected (AC 3.4)
- **GIVEN** a first proxy that refuses in its plan, and a second that the pool names and that has gone when the page connects
- **WHEN** the viewer opens the file
- **THEN** the text for no capacity is shown with Retry

#### Scenario: The viewer leaves while the pool is asked (AC 3.4)
- **GIVEN** a plan with `cannotServe`, and the question to the pool without an answer
- **WHEN** the viewer leaves the film, or in a second run picks another file, and the answer then names the second proxy
- **THEN** the connection to the first proxy is not closed for that answer, the file that was left is not opened, and no error is shown

#### Scenario: The viewer leaves while the next proxy is being connected (AC 3.4)
- **GIVEN** a first proxy that has refused, and a connection to the second under way
- **WHEN** the viewer leaves the film, and that connection then fails
- **THEN** no error is shown, and no Retry is armed for the file that was left

#### Scenario: Another file while the page reconnects (AC 3.4)
- **GIVEN** a connection lost while a file is opened, and the next connection under way
- **WHEN** the viewer picks another file, and that connection is then made
- **THEN** only the picked file is opened; no session of the one that was left is started

#### Scenario: A refusal while the page reconnects (AC 3.4)
- **GIVEN** a connection lost while a file is opened, or, in a second run, with a player that has to be rebuilt, and a proxy that then refuses in its plan
- **WHEN** the pool names no other proxy; in a further run it names one that cannot be connected; in a further run every proxy refuses the registration
- **THEN** the text for no capacity is shown with Retry, not the one for a lost connection; no proxy that has refused is asked again, and the reconnect makes no further attempt

#### Scenario: Values that are none (AC 3.4)
- **WHEN** the plan has `cannotServe: 5` or `""`, or `mediaInfoForOffer: "x"` or an array
- **THEN** the file opens on that proxy as without them, and a later refusal asks the pool nothing

### Requirement: The page follows the proxy's advice from its store

The page SHALL read `advice` from the `viewing.sync` replica of the connection in use, once that replica is synchronized and names the open file's store, and SHALL give a changed one to the code that follows the proxy's quality request
(`#noteEffectiveQuality`). It SHALL ignore the advice for a session it does not hold.

#### Scenario: The proxy asks for a lower height (AC 4.1)
- **GIVEN** a playing session in automatic quality
- **WHEN** `advice` for that session has `requestedHeight: 720`
- **THEN** the page prepares the 720 variant as it does for the same value read from a progress answer
- **WHEN** `advice` has `requestedHeight: 0`
- **THEN** the page drops the move it was preparing

#### Scenario: The advice changes while the page is away (AC 4.1)
- **WHEN** the control connection is lost, `advice` changes, and the connection is made again
- **THEN** the page follows the present advice, with no request of its own for it

#### Scenario: Another session (AC 4.1)
- **WHEN** `advice` names a session the page does not hold
- **THEN** nothing changes

### Requirement: The page rebuilds a session that has left the proxy's store

The page SHALL take a session for ended when one value of `sessions` has its id and a later value of the same store has not. For a session it holds it SHALL then forget it and rebuild playback at the same position. A store with another id SHALL
conclude nothing about the sessions of the one before. A session the page released itself SHALL not be taken for ended.

#### Scenario: The proxy disposes the session (AC 4.1)
- **WHEN** the held session leaves `sessions`
- **THEN** `SESSION_EVENTS.GONE` is dispatched once and the held session is forgotten

#### Scenario: It ends while the page is away (AC 4.1)
- **WHEN** the control connection is lost, the proxy disposes the session, and the connection is made again
- **THEN** the same happens at the synchronization

#### Scenario: A restarted proxy (AC 4.1)
- **WHEN** a new store has `sessions` without the held one
- **THEN** nothing is concluded from it, and the page's request for the session's progress decides

#### Scenario: Released and started again (AC 4.1)
- **WHEN** the page releases a session and starts one that gets the same id
- **THEN** a value of `sessions` without the id that arrives late ends nothing

#### Scenario: An unchanged value after a release (AC 4.1)
- **WHEN** the page releases a session, and `sessions` is read again unchanged, after another fact changed or the control connection was made again
- **THEN** the released id is not held again by what the page reads, and its later absence ends nothing

#### Scenario: Limit, started again with no value between
- **WHEN** an id is released and started again with no value of `sessions` between, and then ends
- **THEN** `sessions` does not tell it; the 404 of its next piece finds it
