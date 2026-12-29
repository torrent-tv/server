# viewing-advice Specification

## Purpose
TBD - created by archiving change proxy-advice-replaces-keepalive. Update Purpose after archive.

## Requirements

### Requirement: The page follows the proxy's advice from its messages

The page SHALL receive `{ type: "viewing-advice", sessionId, requestedHeight, requestedUrgent, minimumBufferSeconds,
servingVerdict }` on its proxy connection and SHALL give those fields to the code that follows the proxy's quality request
(`#noteEffectiveQuality`). It SHALL ignore the message for a session it does not hold.

#### Scenario: The proxy asks for a lower height

- **GIVEN** a playing session in automatic quality
- **WHEN** the connection delivers a `viewing-advice` message with `requestedHeight: 720` for that session
- **THEN** the page prepares the 720 variant as it did for the same value read from a progress answer
- **WHEN** a message arrives with `requestedHeight: 0`
- **THEN** the page drops the move it was preparing

#### Scenario: A message for another session

- **WHEN** a message names a session the page does not hold
- **THEN** nothing changes

### Requirement: The page rebuilds a session the proxy says is gone

The page SHALL, on `{ type: "session-gone", sessionId }` for a session it holds, forget the session and rebuild playback
at the same position, as it did on a `404` of the keepalive.

#### Scenario: The proxy disposes the session

- **WHEN** the connection delivers `session-gone` for the held session
- **THEN** `SESSION_EVENTS.GONE` is dispatched once and the held session is forgotten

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

A `409` progress answer whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`; every other `409` SHALL still be read as a superseded
generation and dropped. When such a `409` answers a request of the page's current generation, the page SHALL log
`[progress] proxy refused generation <n> of the current viewing (409)` once per generation. The start wait, the seek hold and the stall wait SHALL answer it by moving the viewer: the refusing proxy is excluded for the viewing, the
server is asked which proxies can serve (once per wait), the pool is restricted to them, and the file is opened again there at the captured position by the
page's recovery path, with the old session released. The reconnect probes SHALL read it as an answer. No poll and no request SHALL be added, and no Retry SHALL be shown.

#### Scenario: The seek hold is refused and another proxy can serve

- **GIVEN** a seek hold on a proxy that answers `409` `{outcome: "no-capacity", figures: null}` and a pool with another proxy that can serve the file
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

#### Scenario: A `409` for a superseded generation

- **WHEN** a progress request is answered `409` with no `outcome`
- **THEN** it is read as before: the answer is dropped and the wait goes on

#### Scenario: A `409` for the current generation is logged once per generation (AC-35)

- **GIVEN** a production `TorrentSession` at generation `n` whose progress requests a fake fetch answers `409` with no
  `outcome` (an empty object or no JSON body)
- **WHEN** two progress requests are answered, then a seek raises the generation and one more is answered
- **THEN** each answer is dropped, one line `[progress] proxy refused generation n of the current viewing (409)` is logged for
  the first two, and one for `n + 1`

#### Scenario: A `409` for a generation replaced while the request was out is not logged

- **GIVEN** a progress request whose fake fetch raises the generation by a seek before it answers `409` with no `outcome`
- **WHEN** the answer arrives
- **THEN** it is dropped and no `proxy refused generation` line is logged; a `409` with `outcome: "no-capacity"` is raised as
  `NoCapacityError` and logs no such line either

#### Scenario: A reconnect probe is refused

- **WHEN** the probe after a reconnect is answered with the refusal
- **THEN** it counts as an answer (the session exists) and the reconnect resumes

### Requirement: The page takes a torrent to the next proxy when one refuses it

A `409` answer to `POST /api/sources` whose body says `outcome: "no-capacity"` SHALL be raised as `NoCapacityError`. An
opening SHALL then note the refuser for this viewing, leave it, ask the server for a proxy with every refuser named
as tried, and register the torrent with that one, until one takes it or none is left. With none left the viewer SHALL see the
existing text for no capacity, with a Retry that opens the same again.

#### Scenario: Another proxy takes it
- **GIVEN** two proxies, the first of which answers the registration `409` `{outcome: "no-capacity", reason: "memory", figures: null}`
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
