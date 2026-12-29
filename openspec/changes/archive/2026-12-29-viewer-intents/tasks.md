# Tasks: The page writes its intents (page)

Issue torrent-tv/meta#574, stage 3. One commit, "page writes its intents" (changeset `minor`); it builds, runs and passes `bash scripts/check.sh all`.
Merged once npm serves the contract of the proxy's commit "report and choices from the viewer's store" and the add-on release with that proxy exists.
It cannot be split: the new proxy takes seek, report and choice only from the store. "Design" is `design.md` of this change. No test reaches a torrent: peers, channels, timers and hls.js are fakes.

- [x] 1. `package.json` and lock: `@torrent-tv/contract`, the exact version read from npm. The import map serves `replica.js` and TinyBase already. The commit pins the published exact version.
- [x] 2. `public/domain/viewing-store.js` (new), as in Design: both ways to ask, every row of the table of states, `SeekRefusedError`, the timer of the unanswered seek with `messagesWaiting`, with the lines `[seek] waits`,
      `[seek] wait` and `[seek] unanswered`. It is handed on as `viewing`, in the calls of Design's table. AC 3.2.
- [x] 3. `public/domain/transport/delivery-deadline.js`: `silenceVerdict` gives `lost` for 60 s of silence whatever waits; `RECONNECT_BACKOFF_MS` moves here.
      `control-connection.js` and `webrtc-proxy.js` (`#armDeliveryCheck`, `#checkDelivery`): the check is armed at the opening and after each message for the end of the 60 s; `webrtc-proxy.js` alone arms it for the end of
      the rhythm if a request waits and it is known, because there it raises the second connection. `ControlConnection` keeps no rhythm and no `stalled`. AC 3.2.
- [x] 4. `webrtc-proxy.js`: `viewer.sync`, `viewing.sync` in `PROXY_EVENTS`; one connection object for each control channel, given to the store after the opening and taken back at its end; the control
      connection built again as in Design, "When a connection is lost" (the fourth argument `{ viewing, insideAttempt, beside }`, through `ProxySelector`; `viewingConnection`; `lose` for `onConnectionFailed`); `sendLinkSample`; `identifyViewer`, `#announceViewer` go; `progress|seek` in `HELD_ANSWER_PATH` loses `seek`. AC 3.2.
- [x] 4a. `public/domain/hls-player.js`, `loading.js`: the moves of the page itself, as in Design, "Which move is a seek". AC 3.2.
- [x] 5. `public/domain/seek-position.js`: `reportSeek` gives `{ id, ended }`; `#revision` and `#restatingRevision` go, the present move is known by its seek's id, and
      `reset` forgets it; `restated` and `startLoad` only after `adopted`. AC 3.2.
- [x] 6. `public/domain/torrent-session.js`: `viewGeneration`, `reportSeek`, `#sendSeek`, `#noteGenerationRefused`, `restateFile`, `reportPath` and the loop after the allocation go; `tryCreateTranscodeSession`
      waits for the answer and sends no position, generation or link sample; `prepareProxyPlaybackPlan` without `positionSeconds`, `wantsToPlay`; `fetchTranscodeProgress` and `fetchActiveTranscodeProgress` drop an answer by
      `seekId`; the reporter starts at the opening of the file, with or without a session, and `releaseActiveTranscodeSessions` stops it no more; `waitForHlsPlaylist` goes on over a later seek and ends with `TRANSPORT_LOST`
      (Design, "Who asks", item 2). The option is `{ viewing }`. AC 3.1, 3.2.
- [x] 7. `public/domain/webrtc-hls-loader.js`: `untilAnswered` before `transport.fetch`, remembers the seek's id, no `generation` in the path. `proxy-outcome.js`: `outcomeOf(parsed, path, seekId)`,
      `outcomeBelongsTo(outcome, { sessionId, seekId })` by it; `viewingOfPath` gives the output only. `request-demand.js`: paths without `generation`. AC 3.1, 3.2.
- [x] 8. `public/domain/net-report.js`: writes `report` and `picture` through the store; the pinned position, its release, and the last position while `readyState` is 0; the smaller report after a refusal; `link.sample` in `recordNetSample`; `getEarlyLinkEstimate` goes, and with it `linkMbps` and `linkSampleAgeMs` in the queries of `files` and `stats` (`loading.js`); the revisions and
      capture epochs go. AC 3.1, 3.2.
- [x] 9. `public/components/loading/SubtitlePlayback.js`: writes `subtitles`; `#sendSelection`, `restateChoice` and the four states go. `subtitle-start.js` (`subtitleStartHold`), `readiness-gate.js`,
      `readiness-observation.js`: the choice is weighed by the answer that names it. GET `/api/subtitles` stays. AC 3.2.
- [x] 10. `public/components/loading/loading.js`: opens the store; closes it, and ends the reporter, in `#onAppReset`, `#onPageHide`, `#onBeforeUnload` and by another file, not in `#stopPlayback` or `#onErrorShow`; `#moveToPosition` (with the release of the hold), `#reportSeekIntent`, `#recoverLostAssignment` over it; `#autoReconnect` waits once in each attempt, `#rotateTransport` on the trial's connection,
      as in Design, "Who asks", and `SeekRefusedError` ends the reconnect; `#recreateSessionUnderPlayer` rethrows it and a loss of the connection in place of a rebuild; the text of the buffering notice while the seek is unanswered; a seek answered inside a reconnect loads after it, in place of `startLoad(-1)`; `#beginPlaybackAttempt` does not reset `#seekPosition` for a reconnect that keeps the player (Design, "Who asks", item 1); `#seekEventPosition` in `#moveToPosition` only for `player-seek-request`; `#onControlEnded`; `#armStabilityTimer`; `#dispatchConnectionLost` calls `giveUp`; `#onRetryPlayback` keeps the store; `#livePlayhead`
      falls back to the store's `place`; a refused seek arms Retry, at a first opening too;
      `#onMediaRebuild` pins the position; `#restateFileAndSubtitles` goes; the frame endpoint by the seek's id, `reconnect-seek-restatement` goes, `seek=<id> waitId=<source>:<file>:<seek id>` in `[first-frame-observation]`. AC 3.1, 3.2.
- [x] 10a. The trace of torrent-tv/meta#596, as in Design, "The trace of the first frame": `public/domain/actual-action-trace.js` (default viewer, `request`, `clock`), `public/domain/webrtc-hls-loader.js` (the scope after the wait),
      `public/domain/torrent-session.js` (`fetchTranscodeProgress`), `public/components/loading/loading.js` (`setViewer`, the clocks of `files` and `stats`), `docs/actual-action-evidence.md` (rows `identity` and `clock`: `seekId`, the id of the
      present seek or null, in place of `generation`; a media request captures its context after the wait for the seek's answer). Needs the contract of task 1. AC 3.1, 3.2.
- [x] 11. `docs/layout.md`, `README.md` (sequence diagrams, wire table), comments. Open changes that name the old form: `viewer-net-report` is removed, as this change replaces the POST it describes; `request-demand-report` is amended;
      `one-way-per-task` and `track-selection-ui` do not name it.
- [x] 12. The search of AC 3.1 returns only `chapters.js` and `chapter-metadata.js`. This change is archived.

The field check of AC 3.3 follows the release and is tracked in torrent-tv/meta#574.

## Acceptance criteria

| AC | Check |
|---|---|
| 3.1 | the search of the issue; today 92 lines here (the issue says 86) |
| 3.2 | `npm test`: the scenarios marked AC 3.2, on the real `ViewingStore`, `SeekPosition`, `WebRtcProxy`, `ControlConnection`, `TorrentSession` and loader with fake channels and a fake clock; the page's replica is fed by the contract's own `createWriter`. The change of soundtrack runs on hls.js 1.7.5 with a fake media element |
| 3.3 | Field: ten seeks in a row, a change of soundtrack, then a minute of playback with an add-on restart in it. The proxy's last `[viewing] seek adopted` has the id of the page's last seek, and has it again after the restart with `from=report` and the place of the page's last report; its log has no request for segment 0 after the change of soundtrack; every `[seek] waits` line is followed by a `[seek] wait … ended=` of its id |

## Existing tests that hold the old form (for the test writer)

`session-start-generation`, `torrent-session-report-seek`, `torrent-session-restate-file`, `torrent-session-start-again`, `transcode-progress-stale-answer`, `progress-no-capacity`, `progress-readiness-timing`,
`net-report-*`, `request-demand`, `proxy-transport-request-demand`, `proxy-outcome`, `seek-position`, `seek-hold-paused`, `seek-log-lines`, `seek-restart-own-move`, `reconnect-restates-choice`,
`loading-reconnect-kept-player`, `loading-wait-wiring`, `first-advancing-frame-page`, `webrtc-control-connection`, `proxy-viewing-advice`, `source-registration-*`, `session-id-log-line`, `page-timings`, `wait-trace`,
`fixtures/subtitle-playback.js`. Found by a search for the old names; some match only by chance (`chapter-metadata`, `chapter-navigation`, `provider-discovery`, `fixtures/page-before-linear.js`).
