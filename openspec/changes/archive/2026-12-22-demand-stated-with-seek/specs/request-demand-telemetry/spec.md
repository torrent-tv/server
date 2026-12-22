# request-demand-telemetry — delta spec (server), the demand stated with the seek

## ADDED Requirements

### Requirement: The page states its demand in the step that announces a new viewing

`SeekPosition.move` SHALL call `reportSeek` and then its optional `announced` callback in one synchronous step, before it
awaits the answer, and the page SHALL pass a callback that sends a net report at once. The control channel SHALL then carry
the `/seek` of the new generation, the net report of it, then any request of it, on both branches of
`TorrentSession.reportSeek`. The report at the answer (`restated`) SHALL stay.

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
  `startLoad`; one line `seek announced: net report sent with the /seek to <s>s, generation <g>` is logged; with the throwing
  `reportNow` one `[torrent-tv][seek] report with the seek failed` line is logged for the announcement and loading still
  restarts

#### Scenario: A move without `announced` is as before (AC-53)
- **GIVEN** a `move` given no `announced`
- **WHEN** it runs
- **THEN** the calls are `stopLoad`, `reportSeek`, `startLoad` (with `restated` as in `demand-reported-at-seek-answer`), and
  `restating` is true between the first and the last
