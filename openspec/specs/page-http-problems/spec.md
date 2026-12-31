# page-http-problems Specification

## Purpose

How the page reads an error answer of a proxy or of the server, and what each of its requests decides by it.

## Requirements

### Requirement: One function reads an error answer

The page SHALL read the body of an answer with an error status with `readHttpProblem(response)` of `public/domain/http-problem.js` alone. It SHALL resolve with a problem of RFC 9457 whose `status` is the status of the answer, and SHALL NOT reject. A body that is no problem, and one that cannot be read to its end, SHALL be read as a problem of the type `about:blank`; no member of such a body is taken over.

#### Scenario: A named problem (AC 6)
- **WHEN** an answer is `application/problem+json` with the type `tag:webauth.courses,2026:no-capacity`
- **THEN** its type, `detail`, `canRetry`, `reason` and `figures` are given

#### Scenario: Another body (AC 6)
- **WHEN** the body is nginx's page for 502 or 413, is empty, is broken JSON, is JSON that is no object, is the form before RFC 9457, or ends with an error
- **THEN** the result is a problem of that status without a name

### Requirement: The page decides by the name, by canRetry or by the status

No text of an error answer and none of the page's own errors SHALL decide anything. One text of another program does: `public/domain/hls-player.js` knows an append refused by an ended media source by the message of hls.js, whose version is pinned and which gives no code for it. The names the page reads are `no-capacity`, `output-unavailable` and `assignment-lost`.

| Request | What decides | What the page does |
|---|---|---|
| registration, session start, progress | 409 and `no-capacity` | `NoCapacityError`: the viewer is moved to another proxy |
| session start, preparation of a quality | 409 and `output-unavailable` | `OutputUnavailableError`, with `reason` and `figures` |
| playlist or segment, through the loader | `output-unavailable`, `assignment-lost` | the page is told by `onProxyOutcome` before the player hears of the failure |
| session start, otherwise | `canRetry` false, or a status other than 503 | the failure cannot be tried again |
| playback plan | `canRetry` false | the failure cannot be tried again; without `canRetry` it can |
| preparation of a quality or a soundtrack | `canRetry` true | the failure can be tried again; without `canRetry` it cannot |
| preparation of a soundtrack | 404 | the session has no such track |
| wait for the playlist | 503 or 404, unless `canRetry` is false | it is asked again; any other status ends the wait |
| playlist or segment, through the loader | `canRetry`; without it, whether the status is 503 | the player may or may not ask again |
| progress | 404; any other 409 | the session is gone; the answer is dropped |
| subtitle file | 410 | the search is made once more and the file asked for with its new permit |

A connection that ends while a file opens SHALL be known by the `code` `TRANSPORT_LOST` of the transport's error, which a request or a ping over a channel that is not open carries too; the page then shows the lost connection with Retry. A file the browser cannot play SHALL be known by the page's own mark on the error of its video element, not by the text for the viewer.

A reconnect SHALL keep the viewer's player only if that player has its manifest; otherwise the player SHALL be built again at the viewer's place. Whatever the page does when the connection ends, it SHALL come to the film playing on or to the lost connection with Retry.

#### Scenario: canRetry true, false and absent (AC 6)
- **WHEN** each request of the table is answered with each of the three
- **THEN** the page decides as the table says

#### Scenario: A text that once decided (AC 6)
- **WHEN** a session start is answered 500 with the text "HLS playlist is still warming up"
- **THEN** the start ends with a failure that cannot be tried again, after one request

#### Scenario: A refusal in the words of a lost connection (AC 6)
- **WHEN** the plan is answered 500 with `canRetry` false and a `detail` that ends with "the channel closed."
- **THEN** the page shows that the video cannot be played, without Retry; the same for the registration of the chosen file

#### Scenario: A connection that ends as the plan or the registration is asked for (AC 6)
- **WHEN** the media channel is no longer open, or the request fails with `code` `TRANSPORT_LOST`
- **THEN** the page shows the lost connection with Retry

#### Scenario: A segment asked for over a channel that is no longer open (AC 6)
- **WHEN** the player asks for a segment over a media channel that is closing, and the connection then ends
- **THEN** the player asks for nothing until the page has a connection again, and the film plays on with the same player; with no connection the page shows the lost connection with Retry

#### Scenario: An attempt at the control connection that does not succeed (AC 6)
- **WHEN** the plan or a registration waits for the control connection to be built again, and that attempt closes before it opened, runs out of time, loses its peer, is ended by the server, meets a proxy without a place, is answered again by a restarted proxy, or cannot be made because the browser refuses its peer connection, its channel or its socket
- **THEN** the page shows the lost connection with Retry, and Retry opens the film

#### Scenario: A playlist asked for as the connection ends (AC 6)
- **WHEN** a file opens, and its playlist is asked for over a media channel that is closing, or the connection is lost before the answer, by the page itself or by the player
- **THEN** the file opens over the next connection, by itself or after Retry on the screen of the lost connection; without a next connection that screen is shown

#### Scenario: A file left before its player has its playlist (AC 6)
- **WHEN** the viewer chooses another file or leaves the film, or the connection is lost, while the player's playlist is under way or waits for the answer to a seek
- **THEN** the start of that player ends without an error on screen, and the next file opens

#### Scenario: A player built again by a reconnect that gets no playlist (AC 6)
- **WHEN** a film's connection is lost, the next proxy makes another session, and the playlist of the player built for it is asked for over a channel that is closing or ends in a fatal error of the player
- **THEN** the film plays on, by itself or after Retry on the screen of the lost connection

#### Scenario: A player that reads its film again as the connection ends (AC 6)
- **WHEN** a segment of a playing film is answered `assignment-lost`, the player asks for its playlist again, and that request meets a channel that is closing or a lost connection
- **THEN** the film plays on from the viewer's place, by itself or after Retry on the screen of the lost connection

#### Scenario: A player that reads its film again and is refused its playlist (AC 6)
- **WHEN** the player asks for its playlist again after `assignment-lost`, the connection stays, and the answer is an error, whether it may be asked again or not
- **THEN** the film plays on from the viewer's place, by itself or after Retry

#### Scenario: The waits before a refused playlist is asked for again (AC 6)
- **WHEN** the playlist of a film read again is refused, once or several times, with an answer that may be asked again
- **THEN** it is asked for after the wait that every playlist of the page has: the seconds of `Retry-After`, without it 750 ms after the first refusal and 250 ms more after each next one, and never more than 3 s; an answered playlist starts the count anew
- **AND** a notice tells the viewer that the page waits, until the film plays; the film goes on where it stood

#### Scenario: A wait for a refused playlist that is no longer wanted (AC 6)
- **WHEN** the viewer leaves the film or chooses another file, or the connection ends, during that wait
- **THEN** the player that waited asks for nothing more; the other file opens, and after the end of the connection the film plays on or the page shows the lost connection with Retry

#### Scenario: A seek while the film is read again (AC 6)
- **WHEN** the viewer seeks, forwards or backwards, while that playlist is under way or waits to be asked for again
- **THEN** the loading starts at the viewer's place, and the film plays on from there

#### Scenario: The connection ends in any other place (AC 6)
- **WHEN** the connection closes or is lost while a file opens (its plan, the playlist the page reads, the playlist the player reads), a film plays, the viewer has sought, the sound or the quality changes, a player is built again for another session, or the session is started again under the player
- **THEN** with a next connection the film plays on, by itself or after Retry; without one the page shows the lost connection with Retry

#### Scenario: A failed output in the words for a file the browser cannot play (AC 6)
- **WHEN** a file is played through the proxy because the browser cannot play its address, and the progress says `failed` with the page's own text for such a file
- **THEN** no second session is started

#### Scenario: An answer that is no problem (AC 6)
- **WHEN** a request of the table is answered with nginx's page, an empty body or broken JSON
- **THEN** the row for its status without `canRetry` decides
