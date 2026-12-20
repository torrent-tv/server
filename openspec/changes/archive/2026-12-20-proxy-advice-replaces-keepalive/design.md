# Design: the page receives the proxy's advice

## Facts (each with its anchor, `origin/main` bf8d405)

1. The keepalive: `#keepSessionsAlive` is started by `startSession` (`torrent-session.js:1265`), polls every
   `SESSION_KEEPALIVE_MS` for each id in `activeTranscodeSessions` without waiting for the earlier request, dispatches
   `SESSION_EVENTS.PROGRESS` with the answer (`:526`), warns once per run of failures (`#pingFailing`, `:535-567`), and on
   `404` deletes the session and dispatches `SESSION_EVENTS.GONE` (`:548-559`). It is stopped in
   `releaseActiveTranscodeSessions` (`:599`).
2. `SESSION_EVENTS.PROGRESS` has one listener (`loading.js:821-824`): `#noteEffectiveQuality(detail)`. `GONE` has one
   (`loading.js:820`): `#rebuildGoneSession`. (`grep -n "SESSION_EVENTS" public -r`.)
3. `#noteEffectiveQuality` (`loading.js:6378-6383`) reads `servingVerdict`, `minimumBufferSeconds`, `requestedHeight`,
   `requestedUrgent`. It is also called from the buffering poll (`:1152`) with a full progress answer.
4. Unsolicited proxy messages are received in `WebRtcProxy` (`webrtc-proxy.js:975-1011`) before the `requestId` lookup:
   `chapters-changed` and `subtitle-cues`, each through an `on...` callback assigned by `loading.js:4152-4153`. A message
   of another type with no `requestId` is ignored (`:1040`).
5. Production uses the WebRTC transport only: `ProxyTransport.fromHttp` has no caller in `public/`.

## The change

- `WebRtcProxy`: `onViewingAdvice = null` and `onSessionGone = null` beside `onChaptersChanged`; `#handleMessage` dispatches
  `{ type: "viewing-advice", sessionId, requestedHeight, requestedUrgent, minimumBufferSeconds, servingVerdict }` and
  `{ type: "session-gone", sessionId }` before the `requestId` lookup, each in a `try`/`catch` that warns as the chapters
  branch does.
- `loading.js` assigns `proxy.onViewingAdvice` and `proxy.onSessionGone` next to `:4152-4153`, in the same method, so every
  adopted connection has them (`#adoptProxy`, a reconnect or a second connection). The advice handler ignores a
  `sessionId` the page does not hold in `activeTranscodeSessions` and otherwise calls `#noteEffectiveQuality(advice)`
  and logs once per change (`#logEvt("proxy advice: ...")`). The gone handler runs what the `404` branch ran: delete the
  session from `activeTranscodeSessions`, forget its complaints, `console.debug` the `[evt]` line, dispatch
  `SESSION_EVENTS.GONE`.
- The advice values are state: a repeated message changes nothing (`#followQualityRequest` already compares with what it
  is preparing), and the proxy sends the current state when a connection names the viewer, so a reconnect restores it.
- Removed: the keepalive, its constant, the timer field, `#pingFailing` and its two warnings (nothing else reads it,
  `grep`), `SESSION_EVENTS.PROGRESS`, the comments naming them. `#unreadableProgress` is kept if a remaining reader needs
  it (`grep`), otherwise removed with the poll that wrote it.

### No proxy room knowledge in the page

- `public/domain/waiting-text.js`: the entry `cushion-exceeds-storage` and its comment (`:280-281`) are removed. No entry replaces it: the proxy
  sends neither that reason nor `download-slower-than-playback` (proxy `forecast-state` design, "The start the proxy cannot hold is refused as
  `no-capacity`", item 7).
- `test/waiting-text.test.js:73-77` (the case for the removed reason) is removed with the unmark patch; the cases added in `11713d2` for a speed-only text
  are removed (the list is in tasks, "Tests of the committed test commit that this change makes wrong"); a source scan of `public/` finds none of
  `cushion-exceeds-storage`, `download-slower-than-playback`, `storageBytes`, `cushionBytes`, `sourceStorageBytes` and no text that names the proxy's
  disk or room.

### The refusal on the progress path

Anchors: `origin/main` bf8d405; branch `ttv-539-impl` (09f7058) moved `torrent-session.js` (`fetchTranscodeProgress` `:1379-1389`, `NoCapacityError` `:979`)
and left `loading.js` within a few lines of the numbers below.

- Facts. The opening's `409` with `outcome: "no-capacity"` becomes `NoCapacityError` (`proxy-outcome.js:182-199`) and `loading.js:5434-5446` handles it around the
  opening: the proxy is noted in `#refusedProxiesForThisOpen`, `#proxiesThatCanServe` is asked (`/api/proxy-clients/can-serve`, which excludes the current
  proxy and answers by arithmetic on the proxies' benchmarks: it does not know the room), the pool is restricted (`#restrictProxiesToPool`: closes `#proxy`
  and clears the transport) and `#playVideoFile` is called again; with no other proxy the retryable stall is armed. The playlist wait
  (`torrent-session.js:1316`) runs inside the opening's `try`, so a refusal thrown there reaches that `catch`. The progress path does not handle the
  refusal: `fetchTranscodeProgress` returns `null` for every `409` (the proxy uses `409` for a superseded generation) and for every non-2xx. The consumers of progress:
  the start's `#startTranscodeProgressPoll` (stops only for `output-failed`) and `#waitForPrebuffer` (swallows every error of its read and warns), the seek hold
  `#holdSeekUntilReady` (`:1322`, a failed read is `unread`: warn once, ask again after 1.5 s), the buffering poll of `#showBuffering` (`:1122`, a failed read
  warns once), the reconnect probes (`#autoReconnect` `:4947`, the second connection `:5115`) and the playlist wait.
- The path that moves a viewer at a position exists: the recovery ladder, Level 2 (`#autoReconnect` comment `:4842-4848`; `#acquireTransport` then
  `#resumePlayback`, `:5165-5173`: it restores the session snapshot, sets `#pendingCurrentTime` and calls `#switchToVideoFile`, which clears the player, releases
  the old session (`releaseActiveTranscodeSessions({ reason: "switch-file" })`, `:3263`) and opens the file at that position on the proxy the pool allows). A
  second such path serves a vanished session: `#rebuildGoneSession` (`:2807`: position from the video element, `#runPlaybackTask`, `#switchToVideoFile`).
- Change (small, a trigger). 1. `fetchTranscodeProgress` reads the body of a `409`: `outcome: "no-capacity"` throws `NoCapacityError`, anything else stays `null`.
  2. One method `#moveToAnotherProxy(refusal, { outsideTask })` holds what the opening's `catch` does now (note the refuser, ask which proxies can serve, drop those
  already refused for this viewing) and, when another proxy can serve, releases the session on the refuser and restricts the pool. It re-opens nothing: it answers
  `"moved"`, `"no other proxy"` (it also sets the flag that makes the waits ask again at their cadence) or `"moved on"` (the viewer or the connection changed while
  the server was asked, or, with `outsideTask`, the file cannot be opened again now: nothing is released or closed), and its caller re-opens on `"moved"`: the
  opening and the start wait, inside the task, re-enter `#playVideoFile`; a seek hold or a stall wait (`outsideTask`) starts, outside a task, the rebuild of
  `#rebuildGoneSession`'s kind at the captured position (`#rebuildAtPosition`) through `#runPlaybackTask` with `#restrictProxiesTo` set. A start wait whose move
  answers `"moved on"` ends silently as an abort: the viewer left or the opening was replaced while the server was asked, and no Retry is shown. 3. Callers: the opening's `catch` (as now), the start's poll and `#waitForPrebuffer`
  (they rethrow it), `#holdSeekUntilReady`, the buffering poll. 4. The reconnect probes read a `NoCapacityError` as an answer (the session exists), so the
  attempt goes on and the next wait meets the refusal. 5. `#refusedProxiesForThisOpen` must outlive the task a move starts: `#beginPlaybackAttempt`
  clears it (`:1954`), which would let two proxies send the viewer to each other; a move passes an option so the task keeps the set, and any other
  task (the viewer opens a file) clears it as now. 6. The server is asked which proxies can serve once per wait; a second refusal in the same wait does not ask again.
- When no other proxy can serve. The page does what its waits do with an answer they cannot read: the seek hold marks the read `unread` and asks again after
  1.5 s, the start's `#waitForPrebuffer` and the buffering poll warn once and ask again at their cadence; the overlay keeps its last text, or «Playback measurements have
  not arrived» (`waiting-text.js:262`) if it had none. The proxy keeps the viewer and refuses again (proxy design, item 8 and 11), and the wait ends when
  an answer fits. The visible Retry stall (`proxyCannotKeepUp`) is the opening's own ending and is not used here.
- The viewer sees: the existing «switching» overlay of a re-open (`Loading.MESSAGES.switchingToSelectedFile`), the picture resuming at its position. No Retry.
  It is a re-open, not a seamless swap: the player's buffer is cleared by `#switchToVideoFile`.
- The page shows nothing of the refusal's `reason` and `figures` beyond logging them as it does at `loading.js:5435`; it reads no figure of the room.

## Rejected

1. Keep the 30 s request and make it cheap: the owner's decision is no needless request.
2. Poll on another period: no measured period exists; the proxy knows when the facts change.
3. A fallback poll when no message arrives: «no compatibility for earlier contracts».

## Tests (how the server's tests run)

`npm test` runs `biome lint .` and `node --test` (`AGENTS.md`, "Checks and release path"); the page's logic is pure where it
can be. `test/webrtc-control-connection.test.js` already feeds `chapters-changed` and `subtitle-cues` messages into a
`WebRtcProxy`: the new cases follow it.
