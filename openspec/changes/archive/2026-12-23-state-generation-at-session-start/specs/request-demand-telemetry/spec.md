# request-demand-telemetry — delta spec (server), the session start states the viewing's generation

## MODIFIED Requirements

### Requirement: The page states its demand in the step that announces a new viewing

`SeekPosition.move` SHALL call `reportSeek` and then its optional `announced` callback in one synchronous step, before it
awaits the answer, and the page SHALL pass a callback that sends a net report at once. The control channel SHALL then carry
the `/seek` of the new generation, the net report of it, then any request of it, on both branches of
`TorrentSession.reportSeek`. The report at the answer (`restated`) SHALL stay. `reportSeek` SHALL resolve to `{ told, addressed }`: `told`
is one per proxy session that answered the `/seek` with success, plus one for a source playback whose report answered
with success; `addressed` is the number of proxy sessions held, or one for a source playback. The page SHALL log one announcement line per announced seek: `/seek sent to <k> proxy session(s),
generation <n>` when `k` is above 0; `/seek reached none of <m> proxy session(s); generation <n> not yet held by the proxy`
when `m` sessions existed and none answered with success; `no proxy session to tell; generation <n> is stated at the next
session start` when there was none. No line SHALL say `sent with the /seek`.

#### Scenario: The order of a seek's messages (AC-53)
- **GIVEN** a net reporter started with a fake transport that records every `fetch` in order, a `getGeneration` that
  `reportSeek` raises, and a `getRequestStreams` that reads a fake hls whose streams are `STOPPED` through `inFlightStreamsOf`
  with the reason given by `SeekPosition.restating`; a `reportSeek` that raises the generation and hands its `/seek` to the
  fake transport before its first `await`; and a `SeekPosition` whose `move` is given `announced: reportNow`
- **WHEN** a move is made and a progress read of the new generation is requested in the next microtask
- **THEN** the transport's list is `/seek(N)`, `net-report(N)`, `progress(N)`; the net report's generation is N and each
  `STOPPED` stream in its `requestDemand.streams` carries `stoppedFor: "seek-restatement"`, and when the answer arrives a
  second net report precedes `startLoad`

#### Scenario: Both branches of `reportSeek` hand their request over first (AC-53)
- **GIVEN** the production `TorrentSession.reportSeek` over a fake transport, once with one entry in
  `activeTranscodeSessions` and once with no session and a source playback (`reportPath`), each with a net reporter started on
  the same fake transport
- **WHEN** `SeekPosition.move` is run with the session's `reportSeek` and `announced: reportNow`
- **THEN** in both cases the transport's list is the seek request (`/seek` with the new `generation`, or the POST to
  `reportPath` with `seek: true`), then one net report carrying that generation, before any answer is given

#### Scenario: A superseded move has sent its own report (AC-53)
- **GIVEN** two moves whose answers arrive second, then first
- **WHEN** both have settled
- **THEN** `announced` was called twice, once per move, each report carrying its own move's generation; `restated` and
  `startLoad` were called once, for the second

#### Scenario: A failed seek has announced (AC-53)
- **GIVEN** a move whose `reportSeek` rejects
- **WHEN** the move settles
- **THEN** `announced` was called once before the rejection, the move rejects with that error, and `restating` is false

#### Scenario: A throwing `announced` ends the window (AC-53)
- **GIVEN** a move whose `announced` throws and whose `reportSeek` rejects later
- **WHEN** the move settles
- **THEN** the move rejects with the error of `announced`, `restating` is false, and the later rejection of `reportSeek` is
  not an unhandled rejection

#### Scenario: The page announces with the seek and survives a failing report (AC-53)
- **GIVEN** the page's `#moveToPosition` cut out of `public/components/loading/loading.js` over fakes with the production
  `SeekPosition`, once with a `reportNow` that records and once with one that throws
- **WHEN** a seek is made
- **THEN** the calls are `stopLoad`, `reportSeek`, `reportNow` (announced), then after the answer `reportNow` (restated) and
  `startLoad`; one announcement line is logged; with the throwing `reportNow` one `[torrent-tv][seek] report with
  the seek failed` line is logged for the announcement, no announcement line is logged, and loading still restarts

#### Scenario: A move without `announced` is as before (AC-53)
- **GIVEN** a `move` given no `announced`
- **WHEN** it runs
- **THEN** the calls are `stopLoad`, `reportSeek`, `startLoad` (with `restated` as in `demand-reported-at-seek-answer`), and
  `restating` is true between the first and the last

#### Scenario: A seek with no proxy session says the generation goes with the next start (AC-33)
- **GIVEN** the page's `#moveToPosition` cut out of `public/components/loading/loading.js` over the production `SeekPosition`
  and a production `TorrentSession` that holds no transcode session and no source playback
- **WHEN** a seek is made
- **THEN** one line `no proxy session to tell; generation 1 is stated at the next session start` is logged, and no line says
  `sent with the /seek` or `/seek sent to`

#### Scenario: A seek with proxy sessions names their count (AC-33)
- **GIVEN** the same page over a production `TorrentSession` holding two transcode sessions over fake transports, or a source
  playback only
- **WHEN** a seek is made
- **THEN** the `/seek` reaches each session (or the playback's report path), and one line `/seek sent to 2 proxy session(s),
  generation 1` (or `/seek sent to 1 proxy session(s), generation 1`) is logged

#### Scenario: Sessions existed but none was told (AC-33)
- **GIVEN** the same page over a production `TorrentSession` holding two transcode sessions, not on screen, whose fake
  transports answer the `/seek` with `500`
- **WHEN** a seek is made
- **THEN** one line `/seek reached none of 2 proxy session(s); generation 1 not yet held by the proxy` is logged, and no line
  says `no proxy session to tell` or `/seek sent to`; with one of the two answering with success the line is `/seek sent to 1
  proxy session(s), generation 1`

#### Scenario: A refused source report is not counted (AC-33)
- **GIVEN** the same page over a source playback whose report path answers `500`
- **WHEN** a seek is made
- **THEN** no line says `/seek sent to`

## ADDED Requirements

### Requirement: A session start states the viewing's generation

The body of `POST /api/transcode-sessions` SHALL carry `generation`, the page's current view generation read when the request
is sent, so a proxy that has not seen the viewer's seeks (the first session after seeks, a restarted proxy, another proxy of
the pool) starts at the page's generation. When the page's generation or position differs, once the start answers, from what
the start stated, the page SHALL send that session one `/seek` with the current generation and position.

#### Scenario: Three seeks before the first session (AC-32)
- **GIVEN** a production `TorrentSession` with no transcode session and no source playback
- **WHEN** `reportSeek` is called three times and a session is then started over a fake transport
- **THEN** the start's body carries `generation: 3`

#### Scenario: No seek before the first session (AC-32)
- **WHEN** a session is started with no seek before it
- **THEN** the start's body carries `generation: 0`

#### Scenario: A rebuild after a transport loss (AC-32)
- **GIVEN** a session started over a first fake transport after three seeks, whose connection is then lost, and a seek made
  while it is lost (its `/seek` fails)
- **WHEN** the session is started again over a second fake transport
- **THEN** the first start carried `generation: 3` and the rebuild's start carries `generation: 4`

#### Scenario: A seek while the start is out (AC-38)
- **GIVEN** a production `TorrentSession` at generation 2 streaming a file from position 300 over a fake transport that holds
  its answer to `POST /api/transcode-sessions`
- **WHEN** `reportSeek(300)` runs while the start is held, and the start then answers
- **THEN** the start stated `generation: 2`, and one `/seek` stating `generation: 3` and position 300 reaches the new session;
  with no seek while the start is held, no `/seek` follows

### Requirement: The seek intent line names its input

The page's `seek intent` line SHALL name the input that made the seek: `player-seek-request <element>` for a
`mediaseekrequest` from the player's controller, `<element>` being the element the request came from, or
`native-seeking-event` for the video element's own `seeking` after its debounce.

#### Scenario: A time bar request (AC-34)
- **GIVEN** the page's `#onMediaSeekRequest`, `#reportSeekIntent` and `#moveToPosition` cut out of
  `public/components/loading/loading.js` over fakes
- **WHEN** a `mediaseekrequest` from a `media-time-range` inside the player's controller is handled
- **THEN** one `seek intent` line is logged, naming `player-seek-request media-time-range`

#### Scenario: The element's own seeking (AC-34)
- **WHEN** the video element fires `seeking` and the debounce passes
- **THEN** one `seek intent` line is logged, naming `native-seeking-event`

#### Scenario: A request from outside the controller
- **WHEN** a `mediaseekrequest` whose path does not include the player's controller is handled
- **THEN** no `seek intent` line is logged
