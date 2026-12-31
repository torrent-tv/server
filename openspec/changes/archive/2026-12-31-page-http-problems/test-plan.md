# Test plan: The page reads every error answer as a problem of RFC 9457 (page)

Issue torrent-tv/meta#574, AC 6.

## Scope and risk

In scope: every place where the page decides by an error answer. Risk: high, a decision that changes its meaning leaves the viewer on a proxy that refused, or shows an error where the page should wait; so each row of the table of `specs/page-http-problems` has its case, and what follows from it for the viewer is tested on the whole page over fakes. Out of scope: the body of a problem and the bounds of its strings (`contract/problem.js`, in the proxy repository), and the answers of the server (`server-http-problems`).

## Fixtures

`fixtures/problems.js` writes the answers out as they are on the wire, not with the contract's own function, so that a changed type fails here. `fixtures/viewing-network.js` sends the headers an answer states.

## Cases

New, `node --test test/http-problem-page.test.js`: `Response` objects made in the test, the real `TorrentSession`, `waitForHlsPlaylist` and loader.

| Case | AC |
|---|---|
| the one function: a named problem, a content type with a parameter, the status of the answer over that of the body, an answer of the data channel, a name by the type and not by the title | 6 |
| the one function: eight bodies that are no problem, for 413 and 502, and a body that ends with an error | 6 |
| plan, start, quality, soundtrack, playlist: `canRetry` true, false, absent, over the statuses that differ | 6 |
| the same readers with seven bodies that are no problem: the status decides (passes before the code too) | 6 |
| `output-unavailable` and `no-capacity` at the start, with 409 only; `output-unavailable` of a quality, with 409 only, and its other refusals; 404 of a soundtrack | 6 |
| a start answered 500 with the text that once decided: one request | 6 |
| the form before is not read | 6 |
| the loader: both outcomes, told to the page before the player; the reason told and kept for the log; a load aborted while its refusal is read (`hls-loader-cancellation`); other names, `canRetry` true, false, absent and of a wrong type, bodies that are no problem | 6 |

`test/transport-lost-by-code.test.js`, the whole page over fakes, and `test/webrtc-control-connection.test.js`, the real `WebRtcProxy`:

| Case | AC |
|---|---|
| the plan and the registration of the chosen file refused with a `detail` in the words of the page's own transport: the refusal's screen, no Retry (the registration passes before the code too: its error holds the status alone) | 6 |
| the plan and that registration over a channel that is closing (passes before the code too), or failing with `TRANSPORT_LOST`: the lost connection, with Retry | 6 |
| a request and a ping over a channel that is not open, at once and after the wait for a control connection: `TRANSPORT_LOST` | 6 |
| the plan and that registration failing with another code: the final screen; a session start failing with `TRANSPORT_LOST` for a file the browser cannot play from its address: asked for once | 6 |
| an attempt at the control connection that closed before it opened, ran out of time, lost its peer, was ended by the server, met a proxy without a place or was answered again by a restarted one, while a registration waits for it (of a chosen file, of a file the browser cannot play from its address, of a torrent being read): the lost connection, and Retry opens the film; while the plan waits (passes before the code too) | 6 |
| in `webrtc-control-connection`: a request that waits for a rebuilt control connection, for each end and each refusal of it: `TRANSPORT_LOST`; the first control connection refused: the connect fails with the code of the refusal (`PROXY_FULL`, `SERVER_FULL`, none) | 6 |
| the browser makes no peer connection or no socket for a rebuilt control connection while a registration waits: the lost connection, and Retry opens the film; in `webrtc-control-connection`, the same and no channel: `TRANSPORT_LOST`, nothing is left open and attempts go on 2 s later; of the first control connection: the connect fails with the browser's own error | 6 |
| the connection lost while the plan is asked for: no Retry is offered for that request; a seek that fails for another reason: Retry | 6 |
| a failed output whose reason is the page's text for a file the browser cannot play, and with another reason (passes before the code too): one session start | 6 |

`test/media-over-ending-connection.test.js`, the whole page over fakes; the fake player of `fixtures/viewing-page.js` gives a request without a connection to the page's own error controller, as hls.js does:

| Case | AC |
|---|---|
| a segment asked for over a closing channel, which then closes or whose peer fails: the film plays on over the next connection with the same player; without one, the lost connection with Retry | 6 |
| the playlist the page reads and the one the player reads, asked for over a closing channel, with and without a next connection, and over one that never says it closed | 6 |
| another file chosen, the film left or the connection lost while the player's playlist is under way, or waits for the answer to a seek: the start ends once, no error, the next file opens | 6 |

`test/hls-player-start.test.js`, the hls.js wrapper over a fake hls.js that loads nothing:

| Case | AC |
|---|---|
| a start ended by a fatal error, a lost connection or a cleared player: its error, no player and no watch of long tasks is left; one that another start replaces: the new player stays | 6 |
| a start ended by its manifest: the film read again later loads once, from the place it is given | 6 |
| a playlist refused for now: two refusals start one wait and one request; the film read again anew during a wait ends it, and the next refusal has a wait of its own; before the first manifest no wait starts | 6 |
| a segment refused for now: the loading goes on where the element stands, or, when it is empty, at the place last chosen (passes before the code too) | 6 |

`hls-player-request-streams`: its fake element and window have what a start reads, so the player that the two tests ask is one whose start is under way, not one left by a failed start.

`test/reconnect-rebuild-fails.test.js`, the whole page over fakes:

| Case | AC |
|---|---|
| a film's player built again by a reconnect: its playlist over a closing channel that closes 1, 1.9 and 2.5 s later or never, and a fatal error for its playlist: the film goes on | 6 |

`test/connection-end-places.test.js`, the whole page over fakes; the fake player drops its levels, its place and what the element holds when it is asked for its film again, as hls.js 1.7.5 does (`hls-js-player` holds the library itself to the first of these):

| Case | AC |
|---|---|
| one row for each place where the connection can end, with a closing channel and a lost connection, with and without a next connection: the plan, the two playlists of an opening, a seek, a change of sound, a change of quality, a player built again for another session, the film read again after `assignment-lost`, the session started again under the player. The rows other files hold are named in the table of the test | 6 |

Only the two rows of the film read again whose connection comes back fail without the code; the other rows pass before it.

`test/playlist-read-again.test.js`, the whole page over fakes; the fake player reports a refused first playlist as hls.js 1.7.5 does, fatal at once and without asking again (`hls-js-player` holds the library itself to it):

| Case | AC |
|---|---|
| the film read again after `assignment-lost` over a connection that stays, its playlist answered 500, or 503 with `canRetry` false: the film plays on, by itself or after Retry (passes before the code too) | 6 |
| the same with 503 and `Retry-After`, and 503 and 500 with `canRetry` true | 6 |
| the viewer seeks, forwards and backwards, while that playlist is under way, which is refused for now and then answered: the loading starts at the viewer's place, and the film plays on from there | 6 |
| the same two seeks, the playlist answered at once | 6 |
| the part is lost 200 s after the place the viewer last chose, the playlist answered at once, or refused for now and then answered: the loading and the film go on where the film stands | 6 |
| the playlist refused 3 times with `Retry-After: 2` and with 3600, and 12 times without the header: the times between the requests, then the film plays on with the same player; the film read again a second time: the waits start anew | 6 |
| during such a wait: the viewer leaves, chooses another file, the connection ends with and without a next one: no request of the player that waited; the viewer seeks backwards: the wait goes on, and the film plays on from there | 6 |
| during such a wait a notice tells the viewer that the page waits; it is gone once the film plays, and when the viewer leaves; it is begun once, however often the playlist is refused; another file chosen before the refusal arrives: no notice and no request | 6 |

Changed to the new form, what follows for the viewer: `delivery-trace`, `hls-loader-cancellation`, `loading-reconnect-kept-player`, `loading-waits-for-no-segment`, `opening-trace-observation`, `plan-refusal`, `playlist-wait-state`, `progress-no-capacity`, `progress-readiness-timing`, `provider-discovery` (410 of a subtitle file), `proxy-outcome`, `server-full-page`, `soundtrack-fact`, `source-registration-contract`, `viewer-intents-loading`, `webrtc-proxy-request-demand`, `first-advancing-frame-page`.

`contract-served` lists `problem.js` among the modules of the contract that the page loads.

Without the code the tests of the one function fail with `ERR_MODULE_NOT_FOUND` for `http-problem.js`; the others because the page finds no `outcome`, no `error` and no `retryable` in the answer.

## Removed

Two tests of the retry of a session start after the text "HLS playlist is still warming up" (`delivery-trace`, `playlist-wait-state`) go with it; a third (`delivery-trace`) now tests that such an answer is terminal at once. The growth of the waits up to 3000 ms, which the one in `playlist-wait-state` covered, is tested on the wait for the playlist.

## Gaps

- The list of the torrent's files, the choice of a proxy and the search for subtitles decide by the status alone, as before, and their tests are unchanged.
