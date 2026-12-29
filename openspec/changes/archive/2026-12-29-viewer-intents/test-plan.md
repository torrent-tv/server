# Test plan

## Scope and risk

- Highest risk: a wait for a seek that never ends, or ends without a film. Each row of the table of states and each end of a wait has a test on the whole page, and the store has its own.
- High risk: the viewer's place. A place read from an empty element, or a move of the page taken for a seek, puts the viewer somewhere else after the next reconnect.
- High risk: media asked for before the answer, a loss that nobody reports, a gate that no answer releases.
- Out of scope: the proxy's side and the contract's own checks (their repository), a real connection, a real decoder, a torrent. AC 3.3 is the field check after the release.

## Levels and commands

- The store alone: `viewing-store` over the contract's `createWriter` and `createReader`, with a fake clock and fake connections.
- The whole page: `viewer-intents-*` and most rewritten files run the production `Loading`, `TorrentTV`, `TorrentSession`, loader, `SeekPosition`, `WebRtcProxy` and `ControlConnection`. `test/fixtures/viewing-page.js`
  is the browser (element, hls.js, clock), `viewing-network.js` the peers and one proxy process, `viewing-proxy.js` its side of the two stores. They need no private name of the page.
- hls.js 1.7.5 itself: `soundtrack-change`, over a fake element and a fake media source.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`. AC 3.1 beside its tests: the search of the issue.

## Cases

File names are without `.test.js`. "page:" stands for `viewer-intents-`.

| Capability, requirement | Scenario | Test |
|---|---|---|
| viewer-intents, one store for each file | Seeks while disconnected | page:connection "three seeks made while disconnected…", "a seek to 0 s made while disconnected…"; viewing-store "three seeks made without a connection…" |
| | A new proxy process | page:connection "a seek with the proxy restarted during it…"; viewing-store "a process that never held the viewer…" |
| | Retry on the connection-lost screen; Retry after a seek no report names | page:connection "Retry on the connection-lost screen…", "a seek on the connection-lost screen…"; viewing-store "a seek after the reconnects gave up…" |
| | What closes the store | page:connection "… closes the store, and the wait under way ends superseded" (three ways), "an error screen leaves the store…"; the cancel of the loading: see "No test" |
| loading waits for the answer | Each start of the loading | page:loading: opening, seek, soundtrack, recovery, kept player, session made again |
| | The read of the media playlist goes on over a later seek | page:connection "a seek made while the playlist is read…" |
| | It ends when its connection is lost, also inside a reconnect | playlist-wait-state "a lost connection ends the wait…"; page:connection "the connection lost while the playlist of a session made…" (the kept player, a new one) |
| | A load that the player drops | page:loading "a load the player drops while it waits is never sent"; hls-loader-cancellation, the two tests of a dropped load |
| | A soundtrack or a quality chosen while a seek waits | page:loading, for each of the two: prepared after the answer at the seek's place; at the place of a later seek; the last of two choices; none after leaving; and where the film plays when no seek waits |
| | A seek while the soundtrack is stated again | page:loading, after a reconnect, on a second connection (an answer on the first one counts for nothing), for a session made again, and a seek while the start of that session is open.  |
| | Refused seek; at an opening; after a reconnect | page:loading, the three tests of a refusal |
| | A seek the store does not take | viewing-store "a seek the store leaves out…", "Retry after a seek that was left out…" |
| | An answer to the seek before | page:loading (adopted and refused); viewing-store |
| | Only the control connection was replaced | page:loading "media requests go on while only the control connection is away…"; viewing-store "an answered seek stays answered…" |
| | A change of soundtrack | soundtrack-change; page:loading "a change of soundtrack during the wait…" |
| every wait ends | Each row of the table | page:connection "a seek with … ends adopted, and the loading starts once at its place" (seven rows, and the two during an opening) |
| | Another seek, or the file is closed | page:connection "a seek during a reconnect…", "a seek made while a reconnect makes the player anew…", the closings; viewing-store "a second seek…", "closing the file…" |
| | A seek answered inside a reconnect | page:connection "a seek … answered inside a reconnect … loads once…": the session made again or found, the seek forwards, backwards, and backwards with an empty buffer |
| | No proxy comes back; the connection of an attempt is lost; no attempt gets an answer; a seek after the reconnects gave up | page:connection, one test each |
| | The start of a file resets the position | page:connection "a seek while the session is being made…"; seek-position "a reset during the wait…" |
| the viewer is told | A kept player whose buffer ends | page:connection "a kept player shows nothing while its buffer plays…", "the notice of a seek…", "the overlay names what a seek waits for…" |
| an unanswered connection is given up | Probes arrive, the answer does not; nothing arrives; the page slept; the store is refused | page:connection, one test each; viewing-store, the tests of the 60 s and of the refused store (the trial connection included) |
| only the viewer's decision is a seek | The four scenarios; browser controls; Back; the return to zero | page:own-moves |
| the report has the viewer's place | The scenarios but "A file played directly" and "A report above the bound" | page:report; net-report-request-demand, the place of a seek under each condition; page:reconnect, the place after each kind of reconnect |
| | A report above the bound | net-report-request-demand "a report the store leaves out…", "each list of samples…" |
| a progress answer names its seek | An answer that crossed a seek | page:loading "a progress answer that names an earlier seek…" |
| | An answer that names no seek or another one, or is no object; the forecast of the first frame it carries, over a seek, a replaced session and before a file is open; the reads during the wait for the playlist | progress-readiness-timing |
| each link sample once | Two reports after one transfer; no control connection | page:report, the two tests of a transfer; webrtc-control-connection "a link sample measured without a control channel…"; net-report-opening-probe and net-report-probe: the figure of the opening, measured again while the viewer waits, a stopped probe |
| | No figure of the link in the queries of `files` and `stats` (AC 3.1) | page:loading "the questions about the files and the state of a torrent…" |
| request-demand-telemetry | A cancelled request is closed in the step that cancels it | proxy-transport-request-demand, for the ledger behind its transport; page:report "the first report of a seek has the left place's loads…", picture and sound |
| | All scenarios of both requirements | seek-position, net-report-request-demand, page:report "a seek and its report arrive before any other request…", loading-wait-wiring for a failing report |
| transport-recovery | Judged by its silence | webrtc-silence; delivery-deadline; webrtc-proxy-contract |
| | A control connection is checked at the end of the 60 s only | webrtc-silence "a request waiting on a control connection that delivered probes…" |
| | The control association is built again | page:connection, the tests of the control connection: one that ends 50 ms, 1 s, 3 s or 10 s after it opened, with and without a waiting seek; a control request between two attempts in webrtc-control-connection, with a store message that cannot be sent and one that comes before the media channel |
| | The count of reconnects | page:connection "reconnects that each bring a seek without an answer…" |
| | A control end, a reported loss (AC-16) | control-end-during-loading, webrtc-control-connection |
| | A session the proxy lost; a rebuild from the live playhead | loading-reconnect-kept-player, loading-transport-lost-resume, source-registration-rebuild, torrent-session-start-again |
| | A reconnect that keeps the player | page:reconnect; page:connection "a second connection…" (answer, loss of its control association), "a reconnect that keeps the player sends file and seek…" |
| readiness-gate | The choice, the two gates, the early ask | subtitle-start, readiness-observation, readiness-observation-gates, prebuffer-supply-line |
| | The proxy is told each choice once | subtitle-follow-lifecycle, one-subtitle-track-showing |
| | The required report of a seek; the first-frame line | first-advancing-frame-page |
| player-ui | One click writes one seek and the marks of a restart | seek-restart-own-move |
| viewing-advice | A refusal of a place the viewer has left, or of a session since replaced | page:loading, polls of a stall after the first frame was seen, whose requests ask for no frame; progress-no-capacity for the session |
| | A reconnect probe is refused | page:loading, with and without a seek during the probe |
| | A `409` without an outcome, and with one | page:loading; page:reconnect; the other scenarios are unchanged in proxy-viewing-advice and progress-no-capacity |
| message-contract, data-channel-load-log | A reconnect; the four log scenarios | webrtc-proxy-contract; webrtc-control-connection |
| transport-recovery, viewer-intents, request-demand-telemetry | Added after the mutation pass: a control request held for the next attempt, sent at its start and failed at a loss; the one rebuild counted only for a waiting seek and not for the first association; the 2 s after a request's own failed attempt; a late opening and held messages still judged; a signal already aborted; one closing line; a 409 of a replaced attempt; a preparation whose element lost its media | webrtc-control-connection, webrtc-silence, proxy-transport-request-demand, progress-readiness-timing, page:loading |

No test: "A file played directly" of the report's place. The page plays a proxy's address only when `transport.isHttp`, and nothing builds such a transport (`ProxyTransport.fromHttp` has no caller).

The tests here read the line `proxy has no place for this video`, not the move itself.

No test: the viewer who cancels the loading ("What closes the store"). `#onCancelClick` in `loading.js` has no caller since its button went (`c65465ed`), so no act of the viewer reaches it.

`startLoad(-1)` of the fake hls.js does as the library does, measured with hls.js 1.7.5 over a fake media source (opened at 100 s, stopped, moved, started with -1): to 900 s, to 0 s and to 30 s it loads first the segment
of the new place; to 30 s with an empty buffer first the one of 100 s and then those of 30 s. So with media held the wrong start shows only in the arguments of `startLoad`, which the tests read.

Changes of the code no test can tell apart, found by the mutation pass: a wait whose signal aborted that stays among the waits (its promise has ended); the guards against a reader of an ended channel and against an
answer before the synchronization is complete (such a reader gets nothing more, and the answer comes with the last reply of the synchronization); clearing the answers of the connections when a file is closed (the next seek has
another id and clears the refusals); "no position waits to be set" in the report's place (one waits only while the element is empty); the check that the element has media before the mark of the resume (it has a duration there).

`media` of `ProxyProcess` counts `/warm` too: the question names a place, so every test that says "nothing of the film is asked for" covers it.


## The trace of the first frame (AC 3.2)

File names are without `.test.js`; "evidence:" stands for `actual-action-evidence`, "frame page:" for `first-advancing-frame-page`.

| Scenario or part of the design | New test |
|---|---|
| Requests on both sides of a seek | frame page "states the present seek of the page in each request", over the page's own wiring, with a waiting and a refused seek and an address that names one; evidence "before the page has given its viewer", the default |
| A media request waits for the answer | evidence "a media request that waited for the seek's answer", with an `untilAnswered` the test ends and the action revised before that |
| A media request is sent again on another connection | evidence "HLS reissued demand" (the reissue, under the table below); evidence "a media request sent with no observed action", a request sent with no observed action stays without one |
| A response that names another seek, null included | evidence "request scope or forecast has another seek"; evidence "sent before the first seek", null on all three sides states an age; evidence "a dropped progress answer", a progress answer that is dropped, for an earlier seek and for a seek written while it was under way |
| The record at the server's fallback route | log-line-values "whose seek is null", a record with null; log-line-values "a number as the viewer seek" and "a viewing number beside the viewer seek", a number as `seekId` and `generation` beside it are refused |
| The answer of the file list and of the source statistics to a request that was left, and the bracket of the statistics | frame page "the file list's answer to a request that was left", the file list; frame page "the source statistics' answer", the statistics, one run with the bracket of the seek and one for a request that was left |
| A progress answer that arrives after a seek or after the frame action was revised | evidence "as stale and with no age", one run that names the new seek with no frame waited for, one with a revised action |
| A second connection that waits to state the soundtrack is given up when delivery resumes | page:loading "closed when delivery resumes on the first" |
| The soundtrack stated again without a seek meanwhile | page:loading "names the place it was made for", a run for each of the three ways |
| `soundtrack: waits` under an answered seek | page:loading "under an answered seek says nothing of waiting", the same three runs; on a second connection too no line is written once that connection has adopted the seek |

Existing tests:

| Test | Now |
|---|---|
| evidence: `scene` | `setViewer` gives `{ consumer, seekId }`; `setGeneration` is `setSeek`; the numbers are ids. No address has `&generation=` |
| evidence: "joins plain transport identity to one job …" | the second address names `viewer-b` and no seek: the consumer is the address's, the seek the present one |
| "records same-request clock brackets …", "marks a late receipt stale …", "records scope mismatch …", "labels unrepresentable proxy clock epochs …" | `seekId` in the request's scope, in the forecast and in the record; `timing()` has no `generation`; the expectations stay |
| "keeps reused frame-query names …", "refuses a foreign requested seek …" | another id in place of another number; null against an id is in evidence "request scope or forecast has another seek" |
| "records cancelled and failed request jobs …", "page closure retires outstanding requests …" | no change of their own: they read contexts made through `scene`; the second states that each request has one |
| "uses the active progress producer's own accepted request …" | the session gets `{ viewing }` with a present seek; the answer and its `frameForecast` name it |
| "retains HLS reissued demand's captured action …" | the loader gets a store (`present`, `untilAnswered`) in place of `() => 7`, so the first attempt is awaited. The present seek changes with the action: both contexts have the first action and the first seek |
| frame page: "binds a real transport request …" | over the page's own `setViewer`; `seekId` is null |
| frame page: "binds the real loading owner …", "records the real file-list producer's response bracket …" | each runs without a seek and under one: the context, the forecast and the clock have it |
| frame page: "new explicit same-target overlapping seek …" | the seek is written into a store given to the page (`edge.viewing`): each gesture writes its own, the earlier one ends superseded |
| log-line-values: `validClockTrace` | `seekId` in place of `generation: 7` |
| log-line-values: "missing complete clock scope", "missing viewer seek" | `seekId: undefined` is refused |

## Existing tests that change or go

- Removed, their form is gone: `session-start-generation` (the number of a viewing), `torrent-session-report-seek` and `torrent-session-restate-file` (POST seek and file), `reconnect-restates-choice` (page:reconnect has what
  stands), `transcode-progress-stale-answer` (page:loading has it by the seek's id).
- Moved to the whole page, because they cut private methods out of `loading.js` that the change rewrites: `loading-reconnect-kept-player`, `loading-transport-lost-resume`, `source-registration-rebuild`, `seek-log-lines`, and
  parts of `control-end-during-loading`, `loading-wait-wiring`, `seek-restart-own-move`, `first-advancing-frame-page`, `seek-hold-paused`. `loading-attempt-failure` keeps its cut and gives fields it does not know an inert value.
- `net-report-opening-probe`, `net-report-probe`: `getEarlyLinkEstimate` goes, so the measured figure and its age are read from the `link.sample` the proxy gets from the whole page. The count of probes, one at a time and the
  cancel stay tests of the reporter alone.
- New form of the fact or the call: `net-report-*`, `proxy-outcome`, `seek-position`, the subtitle and gate files of the table, `progress-readiness-timing`, `torrent-session-start-again`, `webrtc-control-connection`, `proxy-viewing-advice`.
- `contract-served`: the page loads `replica.js` now. `webrtc-proxy-contract`: a silent connection is lost without a rhythm of probes too; two tests start their clock before the connection, whose check is armed at its opening.
- Old names in fakes only: `request-demand`, `proxy-transport-request-demand`, `progress-no-capacity`, `page-timings`, `wait-trace`, `source-registration-contract`, `source-registration-page-log`.

## Rules

- The clock and the order of events are the test's own; nothing sleeps, no port is opened by the new tests, and nothing can reach a torrent.
