# Test plan: the page joins the frames of a long store event (AC 4.1)

## Scope and risk

- In scope: `public/domain/framed-events.js` (new), `public/domain/webrtc-proxy.js`, and `public/domain/viewing-store.js`, which now gets events of a store nobody reads yet.
- Highest risk: `material.sync` given to the reader of `viewing.sync`, which would take it for a new store of the proxy and lose the answer to the seek, the advice and the sessions.
- High risk: an event that is joined from the frames of two, or without its beginning; an event that stays and makes the page drop every one after it; memory above the bound; a frame of an event that ends or fills a request.
- Out of scope: how the proxy cuts and orders the events (its change `framed-store-events`), and who reads them (`chapters-from-store`, `cues-from-stores`).

## Levels and commands

- Unit: `framed-events`, the joiner of one channel, its real track written by the contract's own `createWriter`; `webrtc-proxy-contract`, the connection over fake channels and a store that keeps what it is given.
- The whole page over fakes of the browser, the channels, the clock and the proxy: the last two tests of `framed-events`.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`. The tests need a `@torrent-tv/contract` whose `read` takes `framed`; 0.5.0 does not.
- Fixtures: `eventFrames` of `contract-events.js` cuts an event into frames of 65 536 bytes. The fake channels carry frames as they are.

## Cases

File names are without `.test.js`. "join:" stands for `framed-events`, "wire:" for `webrtc-proxy-contract`.

| Requirement or row of the acceptance | Test |
|---|---|
| 3 000 cues of 60 characters arrive whole | join: "a track of 3 000 cues …"; wire: "an event of a store of the file is given on …", 531 313 bytes between two short ones |
| The frames are one text | join: "the frames of an event are joined …", "an event of one frame …", "a last frame without bytes …", "a character cut by the end of a frame …" |
| A second framed event begun before the first ended | join: "an event that begins before …", "the rest of a dropped event that comes after the first has ended …"; wire: "a framed event that begins before …" |
| One above the limit | join: "an event of the bound's bytes …", "an event one byte above …" (the last frame alone goes above), "the frames that follow an event given up …", "the bound is of one event …"; wire: "the bytes of an event of the bound's length …" |
| A frame of the body of an answer between them | wire: "an answer whose body comes between …", "a frame of an event never reaches the request it names" |
| A `seekAnswer` between two frames | join: "a seek is answered between two frames …", on the whole page, and a seek after the store as well; wire: "a fact of the viewing between the frames …" |
| A frame without bytes that is not the last of its event is a bad frame, and its event goes with it: first, in the middle, many | join: "a first frame without bytes …", "a frame without bytes in the middle …", "frames of one event without bytes …"; wire: "frames of an event without bytes leave one line …". "a frame without bytes of another event leaves the unfinished one whole" and "a last frame without bytes ends its event" hold before the change |
| The channel ends in between | wire: "the end of the control channel lets go …"; join: "each channel has its own unfinished event" |
| Bit 1 on the media channel; flag 4 | wire: "a frame of an event is dropped as a frame on the … channel", the media and the probe channel; "a frame with … on the … channel …", three flags on two channels; the tests of a bad frame, as before |
| An event that arrives before the connection is ready | wire: "a store of the file that speaks before the connection is ready …" |
| What is joined is checked as any message | wire: "a framed event … leaves one line …", six |
| Nobody reads `material.sync` yet | join: the two tests of the whole page |

## Existing tests

- None is removed or made wrong. `webrtc-proxy-contract`, "a frame with bit 1 of its flags set …" stands: it is on the media channel.

## Not covered

- That the chunks of an event given up are let go of at once: nothing outside the joiner shows it.
- Three events mixed in one channel: the proxy sends one at a time, and the design keeps the id of one that is skipped.

## Rules

- Every marked test fails before the change for the reason of its row: there is no joiner, and each frame and each `material.sync` is dropped with a line.
- The clock and the order of events are the test's own; no port is opened and nothing can reach a torrent.
