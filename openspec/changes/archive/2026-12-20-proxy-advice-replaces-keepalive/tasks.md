# Tasks: proxy-advice-replaces-keepalive (torrent-tv/meta#539)

Parent: torrent-tv/meta#539; the proxy part is `torrent-tv/proxy` `openspec/changes/forecast-state`. Branch `ttv-539`.
Merges after the add-on release carrying the proxy part (`../AGENTS.md`, "Process" rule 3).

## Pass/fail command

`npm test` runs `biome lint .` and `node --test`, the repository's own command; the test files of this change are run on their
own under `timeout`:

```
npx biome lint . && node --test test/proxy-viewing-advice.test.js test/webrtc-control-connection.test.js test/waiting-text.test.js test/page-holds-no-proxy-disk.test.js test/progress-no-capacity.test.js
```

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-S1 | The server documents the two messages. | `grep -n "viewing-advice\|session-gone" README.md docs/layout.md` finds each, with a link to the proxy contract. |
| AC-S2 | The page gives `viewing-advice` to `#noteEffectiveQuality` and ignores a session it does not hold. | `test/proxy-viewing-advice.test.js`: a `WebRtcProxy` fed the message (as `webrtc-control-connection.test.js` feeds `chapters-changed`), a handler assigned as `loading.js` assigns it; the four fields arrive; a message for another session does nothing. |
| AC-S3 | `session-gone` runs what the `404` branch ran. | the same file: `activeTranscodeSessions` loses the session and `SESSION_EVENTS.GONE` is dispatched once. |
| AC-S4 | The page has no keepalive timer. | `grep -rn "SESSION_KEEPALIVE_MS\|keepAliveTimer\|#keepSessionsAlive\|SESSION_EVENTS.PROGRESS" public test` finds nothing; a test with fake timers holds a session, advances the clock, and counts the transport's fetches to `/progress`: 0. |
| AC-S5 | Home Assistant: during ten minutes of playback and ten of pause no progress request leaves the page, the proxy's advice reaches the page, and the page logs no `no reading from the proxy` line. | proxy tasks 3.2, steps 5 and 6, with this change installed. |
| AC-S6 | Published. | `npm test` exits 0; CI green; a plain-text changeset (`changeset-format`); released; installed through infra; AC-S5 recorded on the issue. |
| AC-S8 (new) | The page moves the viewer when the proxy refuses a wait on the progress path: `fetchTranscodeProgress` throws `NoCapacityError` for a `409` whose body says `outcome: "no-capacity"` and returns `null` for any other `409`; the start wait, the seek hold and the stall wait move the viewer by the recovery path (refuser excluded for the viewing, the server asked once per wait, pool restricted, the file opened at the captured position, old session released, no Retry); with no other proxy they go on at their cadence; the reconnect probes read the refusal as an answer; no new request, no timer. | `test/progress-no-capacity.test.js` (new). Fixtures that exist: `test/transcode-progress-stale-answer.test.js` (a `TorrentSession` with `activeProgressPoll = { progressUrl, fetchFn }` and a fake `fetchFn`: the `409`, `200` and `404` cases of `fetchActiveTranscodeProgress`), and `test/readiness-gate-callers.test.js` and `test/prebuffer-asks-on-arrival.test.js` (the production methods `#waitForPrebuffer` and `#holdSeekUntilReady` cut from `loading.js` by `method(...)` and run with a fake clock, video element and `#session`: here the fake `fetchActiveTranscodeProgress` rejects with a `NoCapacityError`, and a fake `#moveToAnotherProxy` records its calls). The cases: a seek hold refused calls the move once and asks no more; a start wait refused calls it; a stall poll refused calls it; with no candidate the fake `#proxiesThatCanServe` is asked once for three refusals and the hold goes on asking; a reconnect probe with the refusal resumes. |
| AC-S7 (changed) | The page holds no knowledge of the proxy's room and does no handling of it: no text, line or code of `public/` names `cushion-exceeds-storage`, `download-slower-than-playback`, `storageBytes`, `cushionBytes`, `sourceStorageBytes` or the proxy's disk or room; both reasons give the generic text. | `test/waiting-text.test.js` (changed) and `test/page-holds-no-proxy-disk.test.js` (the two committed tests stay; a case for the two reasons is added): `formatWaitingText({ readinessReason })` for each reason matches `Required playback measurements are unavailable`; a source scan of `public/` for the names finds none. |

## S.1 Tests (test writer)

- [x] S.1.1 `test/proxy-viewing-advice.test.js`: AC-S2 to AC-S4, new tests marked `t.todo('<AC id>')`, each failing on
  `origin/main` for its reason; mutation testing by the test writer only; one commit, header
  `test(session): check the page follows the proxy's advice and sends no keepalive #ttv-539`.

- [x] S.1.2 `test/waiting-text.test.js` (the case at `:73-77` removed by the unmark patch; a case for the two reasons added) and
  `test/page-holds-no-proxy-disk.test.js`: AC-S7, same rules as S.1.1; header `test(waiting): check the page names no proxy room #ttv-539`.
- [x] S.1.3 `test/progress-no-capacity.test.js`: AC-S8, same rules as S.1.1, on the fixtures named in AC-S8; header
  `test(session): check the page moves the viewer when the progress answer refuses #ttv-539`.

## Tests of the committed test commit that this change makes wrong (2026-12-20)

`11713d2`, `test/waiting-text.test.js`: "a wait the proxy states by the download speed reads by the speed alone, with no time" and "the text of a wait
by the download speed names no disk, storage or free space" need the reason `download-slower-than-playback` to have a line: wrong, to be removed
(the page has none and the proxy sends none). "the page has no line of its own for a start the proxy cannot hold on its disk" stays. `test/page-holds-no-proxy-disk.test.js`:
both tests stay right (the second pattern `free disk|free space|hold enough|cannot hold` must hold for the new code too: the refusal's handling names no
such text). `test/proxy-viewing-advice.test.js`: unaffected.

## S.2 Code (implementer, one commit)

- [x] S.2.1 `public/domain/webrtc-proxy.js`: `onViewingAdvice`, `onSessionGone`, the two branches of `#handleMessage`.
- [x] S.2.2 `public/components/loading/loading.js`: the two assignments next to `:4152-4153` and their handlers.
- [x] S.2.3 `public/domain/torrent-session.js`: remove the keepalive and what only it used (design, "The change");
  `public/shared/events.js`: remove `SESSION_EVENTS.PROGRESS`; the comments naming them, and the one at `:13-16`.
- [x] S.2.4 `README.md` and `docs/layout.md`; `.changeset/fix-ttv-539-proxy-advice.md`: plain text
  in one paragraph, no list marker or label (`scripts/check.sh changeset-format`), saying that the picture quality follows the proxy without the page
  asking it every half minute.
- [x] S.2.4a `public/domain/waiting-text.js`: the entry `cushion-exceeds-storage` and its comment removed; the changeset says the wait text no longer
  names the proxy's disk, and that a proxy that cannot take a wait moves the viewer to another proxy at the same position.
- [x] S.2.4b `public/domain/torrent-session.js`: `fetchTranscodeProgress` raises `NoCapacityError` for a `409` whose JSON body has `outcome: "no-capacity"`
  (the body read before the generation check; every other `409` stays `null`). `public/components/loading/loading.js`: `#moveToAnotherProxy(refusal, { outsideTask })` (the
  opening's branch, `:5434-5446`, made a method: it notes the refuser, asks the server, and when another proxy can serve releases the session and restricts the
  pool; it re-opens nothing and returns `"moved"`, `"no other proxy"` or `"moved on"`; callers: the opening's `catch` and the start wait (in the task: on `"moved"`
  they re-enter `#playVideoFile`; `#startTranscodeProgressPoll` and `#waitForPrebuffer` rethrow the refusal to them; on `"moved on"` the start ends as an abort),
  `#holdSeekUntilReady` and the buffering poll (with `outsideTask`; on `"moved"` they start `#rebuildAtPosition`, the rebuild of `#rebuildGoneSession`'s kind at the
  captured position with `#restrictProxiesTo` set and the refused set kept through `#runPlaybackTask`); the buffering poll that the timer runs is the latest call's); the reconnect probes (`:4947`, `:5115`) read the refusal as an answer; the server is asked
  once per wait.
- [x] S.2.5 Header `fix(session): follow the proxy's advice by message and drop the half-minute request #ttv-539`.

## S.3 Verification

- [x] S.3.1 `npm test`'s two parts on this change's files (the whole suite is CI's).
- [ ] S.3.2 The Home Assistant check of the proxy change, steps 5 and 6, on the installed pair.

## Test plan

Written by the test writer from the issue and this change only.

### 1. Scope and risk

1. In scope, `test/proxy-viewing-advice.test.js` (AC-S2 to AC-S4), and for AC-S7 `test/waiting-text.test.js` (new cases appended) and
   `test/page-holds-no-proxy-disk.test.js`, and for AC-S8 `test/progress-no-capacity.test.js` (it covers `fetchTranscodeProgress` in
   `public/domain/torrent-session.js` and, in `loading.js`, the start's progress poll, `#waitForPrebuffer`, `#holdSeekUntilReady`, `#showBuffering`,
   `#rotateTransport` and the new `#moveToAnotherProxy`). The first file covers `public/domain/webrtc-proxy.js` (the two new branches of
   `#handleMessage`), `public/components/loading/loading.js` (the two callbacks assigned in `#adoptProxy` and what they
   call), `public/domain/torrent-session.js` (the held session and the removed timer), `public/shared/events.js`
   (`SESSION_EVENTS`); the others cover the wait text of `public/domain/waiting-text.js` and a scan of `public/`.
   `test/webrtc-control-connection.test.js` is run beside them and is not changed.
2. Out of scope: `README.md` and `docs/layout.md` (AC-S1: its own `grep` in S.3, text and not behaviour); the Home Assistant
   check (AC-S5, S.3.2); the release (AC-S6); `#followQualityRequest` and `#rebuildGoneSession` (existing behaviour, reached
   by the same calls as before, not changed by this change); the proxy's sending of the messages (the proxy change).
3. Depth: the two messages and the removed timer are the whole change, WebRTC signalling and the page's session state
   are the risk areas, each tested with every case of part 3. No test starts a torrent: fakes at every boundary (fake
   sockets, peers and channels under the real `WebRtcProxy`; a fake transport under the real `TorrentSession`).

### 2. Types, levels and the command

Integration level, `node:test` only: the real `WebRtcProxy` receives the message on a fake channel; the real `TorrentSession`
holds the sessions; the loading component, which cannot be constructed without a browser, is run as the neighbouring tests
run it (`readiness-gate-callers.test.js`): the test reads `loading.js`, takes the statements `proxy.onViewingAdvice = ...;`
and `proxy.onSessionGone = ...;` out of `#adoptProxy`, and runs them in a class that holds the page members they name (the
real `#noteEffectiveQuality` and `#logEvt`, any other private member the statements use, taken from `loading.js`; recorders in
place of `#followQualityRequest`, `#noteServingVerdict`). What the test needs from the code: both assignments are one
statement each, inside `#adoptProxy`; the page's sessions are `this.#session.activeTranscodeSessions` of a `TorrentSession`.

```
timeout 120 node --test test/proxy-viewing-advice.test.js test/webrtc-control-connection.test.js test/waiting-text.test.js test/page-holds-no-proxy-disk.test.js test/progress-no-capacity.test.js
timeout 120 npm run lint
```

Exit: `npm test` (lint and `node --test`); on this change's files the two commands above (S.3.1).

### 3. Cases, by acceptance criterion

On `origin/main` every case fails for the reason in the last column (run with the markers ignored).

| AC | test (all in `test/proxy-viewing-advice.test.js`) | asserts | fails on `origin/main` because |
|---|---|---|---|
| AC-S2 | a `viewing-advice` message on the media channel, and the same on the control channel, reaches `onViewingAdvice` with the four fields | one call; `sessionId`, `requestedHeight: 720`, `requestedUrgent: true`, `minimumBufferSeconds: 12`, `servingVerdict` equal to what was sent | the page ignores the message: 0 calls, expected 1 |
| AC-S2 | a callback that throws is reported by a warning and the next message still arrives | both callbacks throw; a `console.warn` carries each error, later advice and a `chapters-changed` still arrive | no callback is called: 0 calls, expected 2 |
| AC-S2 | the proxy asks for 720 and then drops the ask: the page follows the 720 and then the drop | the quality-following code gets `(720, urgent)` and then `(0, false)`, from the page's own `#noteEffectiveQuality` | `#adoptProxy` does not assign `proxy.onViewingAdvice` |
| AC-S2 | a message gives the page the serving verdict it carries | the verdict recorder gets the object sent | the same |
| AC-S2 | a message for a session the page does not hold changes nothing | no follow, no verdict, the held session kept | the same |
| AC-S2 | a repeated message is logged once, a changed one again | the lines containing `proxy advice`: 1 after two equal messages, 2 after a change | the same |
| AC-S3 | a `session-gone` message on the media channel, and on the control channel, reaches `onSessionGone` with the session id | one call with the id | the page ignores the message: 0 calls, expected 1 |
| AC-S3 | `session-gone` for a held session forgets it and dispatches `SESSION_EVENTS.GONE` once with its id | the other held session stays; one event, `detail` `{ sessionId }` | `#adoptProxy` does not assign `proxy.onSessionGone` |
| AC-S3 | a repeated `session-gone` dispatches `GONE` only once | one event for two messages | the same |
| AC-S3 | `session-gone` for a session the page does not hold dispatches nothing | no event; the held session kept | the same |
| AC-S3 | `session-gone` says in the log which session is gone | one `[evt] ... transcode-session gone id=<first 8 characters>` line, as the `404` branch printed | the same |
| AC-S4 | a held session sends no request to `/progress` while the clock runs twenty minutes | session created through `tryCreateTranscodeSession` with a fake transport and `mock.timers`; 40 ticks of 30 s (the former period; ten minutes of playback and ten of pause, AC-S5); `/progress` requests after the create: 0; `/net-report` requests rose, so the clock ran the page's other timers | the old timer sent one request per 30 s: 40 requests, expected 0 |
| AC-S4 | the page has no progress event of the half-minute request | `"PROGRESS" in SESSION_EVENTS` is false | the event exists |
| AC-S4 | nothing in `public/` names the half-minute request or its event | none of `SESSION_KEEPALIVE_MS`, `keepAliveTimer`, `#keepSessionsAlive`, `SESSION_EVENTS.PROGRESS` in any `public/**/*.js`; the names are put together in the test so the AC's `grep` over `public test` finds nothing | five places name them |

| AC-S7 | both reasons that stood for the proxy's room give the generic text and name no disk (`test/waiting-text.test.js`) | `formatWaitingText` for `cushion-exceeds-storage` and for `download-slower-than-playback`: the last line is `Required playback measurements are unavailable`; no `disk\|storage\|free space\|hold` | `cushion-exceeds-storage` still has an entry (its own sentence) |
| AC-S7 | the page has no line of its own for a start the proxy cannot hold on its disk (same file, committed in `11713d2`) | the old reason no longer gives `downloads slower than it plays` | the old entry still gives it |
| AC-S7 | nothing in the page names the proxy's disk figures or the reasons that stood for its room (`test/page-holds-no-proxy-disk.test.js`, the pattern of `11713d2` now also holds `download-slower-than-playback`) | no line of `public/**/*.js` matches `cushion-exceeds-storage\|download-slower-than-playback\|storageBytes\|cushionBytes\|sourceStorageBytes` | `public/domain/waiting-text.js:281` |
| AC-S7 | no text of the page says the proxy lacks free disk or room to hold the film (same file, `11713d2`) | no line of `public/**/*.js` matches `free disk\|free space\|hold enough\|cannot hold` (case-insensitive) | `public/domain/waiting-text.js:280-281` |
| AC-S8 | a `409` progress answer that says `no-capacity` is raised as `NoCapacityError`, on the page's connection and on a second one (`test/progress-no-capacity.test.js`; the real `TorrentSession` and a fake `fetchFn`) | `fetchActiveTranscodeProgress` and `fetchActiveTranscodeProgressVia` reject with a `NoCapacityError` carrying the body's reason; one request | both resolve `null` |
| AC-S8 | every other `409` is still dropped as a superseded generation (same file; passes on `origin/main` and must go on passing, not marked) | body missing, `{}`, another `outcome`, `null`, a string: `null` | passes now |
| AC-S8 | the start's progress poll hands the refusal to its failure callback and asks no more; the pre-buffer wait rethrows it and asks no more (same file; `#startTranscodeProgressPoll` and `#waitForPrebuffer` cut out of `loading.js` and run with fakes) | one failure, a `NoCapacityError`, one ask; the rejection is a `NoCapacityError` | the poll and the wait warn and ask again (the wait ends only on the test's cancel, an `AbortError`) |
| AC-S8 | the seek hold the proxy refuses calls `#moveToAnotherProxy` once with the refusal, asks no more, arms no Retry (same file; `#holdSeekUntilReady` cut out) | one call whose first argument is the `NoCapacityError`; one ask; no `#armRetryableStall`, no `#failWith` | the hold marks the read unread and asks again |
| AC-S8 | the stall wait the proxy refuses calls `#moveToAnotherProxy` once with the refusal and publishes no reading (same file; `#showBuffering` cut out) | one call; no `PROXY_EVENTS.MEASURED` | the poll warns and goes on |
| AC-S8 | `#moveToAnotherProxy` notes the refuser, leaves out every proxy that refused in this viewing, restricts the pool to the rest, and restricts nothing when none is left (same file; the method cut out, `#proxiesThatCanServe` and `#restrictProxiesToPool` recorders) | the refused set holds the refuser; `#restrictProxiesToPool` gets `["proxy-b"]` (server names B), `["proxy-c"]` (server names A, C, A refused earlier), no call (server names only refused proxies) | the method does not exist |
| AC-S8 | a refusal on the second connection's probe counts as an answer and that connection is adopted once (same file; `#rotateTransport` cut out) | one adoption, the trial not closed, one attempt | the refusal is a failed attempt: the page tries again and adopts nothing |
| AC-S8 | any other failed read changes nothing in the start poll, the pre-buffer wait, the seek hold, the stall wait or the probe (same file; not marked, pass on `origin/main`) | no failure callback, the wait asks again, no move, no adoption | passes now |
| AC-S2 | advice the proxy sends to a second connection after naming the viewer reaches the page before that connection is adopted (`test/progress-no-capacity.test.js`; `#rotateTransport` cut out, the proxy's push simulated during the probe) | `trial.onViewingAdvice` is a function by the time the probe's answer is awaited, and the page's `#onViewingAdvice` gets the message once | the callbacks are assigned only by `#adoptProxy`: the message reaches nobody |
| AC-S3 | a `session-gone` sent the same way reaches the page's `#onSessionGone` (same file) | one call with the message | the same |
| AC-S8 | a stall wait whose server ask is slower than the poll interval moves the viewer once and asks the server once (same file; `#showBuffering`, `#moveToAnotherProxy`, `#rebuildAtPosition` and any helper they call run as they are in `loading.js`, with the server, the pool, the playback task and the session as recorders; three ticks of the poll's callback while the ask is pending) | one ask, one restriction `["proxy-b"]`, one re-open | each tick starts its own move: two or three asks |
| AC-S8 | a stall wait, and a seek hold, whose viewer moved on or whose connection was replaced while the server was asked open nothing, release nothing and restrict nothing (same file; the seek hold's case is a guard that passes on the current code) | no re-open, no release, no restriction | the stall wait re-opens although the move did nothing |
| AC-S8 | a stall wait that finds no other proxy opens nothing and asks the server once however often it is refused (same file; a guard that passes on the current code) | one ask, no re-open, no restriction | passes now |
| AC-S8 | a stall wait, and a seek hold, refused while the file cannot be opened again (a session rebuild under way, a playback task running, no file index) release nothing and restrict nothing; the stall wait moves the viewer at its next refusal once the file can be opened (same file) | no release, no restriction, no re-open; after the blocker is gone one re-open and one restriction | the move releases the session and closes the connection first, and the re-open then returns without opening |
| AC-S8 | the seek hold and the stall wait the proxy refuses move the viewer once, ask the refusing proxy no more and show no Retry (same file; the two cases of the first round, now run on the real move and re-open; guards that pass on the current code) | one ask of the pool, one restriction, one re-open, one release, no `#armRetryableStall`; no reading published | passes now |
| AC-S8 | a stall wait entered twice (`#showBuffering()` called twice, as `#onMediaRebuild` does while a wait is shown) moves the viewer at a refusal on a later tick once, with one ask of the server (same file; the timers the wait installs are kept and a test fires the ones not cleared; reads good for the two entries, the refusal from the third read) | one ask, one restriction `["proxy-b"]`, one re-open, one release | the timer is installed only when none is set, so the live poll is the first call's, whose epoch is no longer current: it drops the refusal at its epoch check and nothing is asked |
| AC-S8 | the same wait, with the server slow to answer, three ticks while it is pending: one ask, one re-open, whichever poll runs (same file) | one ask, one restriction, one re-open | the same |
| AC-S8 | a stall wait entered twice that finds no other proxy opens nothing and restricts nothing (same file; a guard that passes on the current code) | no re-open, no restriction | passes now |
| AC-S8 | a start wait the proxy refuses, whose move answers "moved on" (the viewer or the connection changed while the server was asked), ends with no error and no Retry: the opening resolves or ends as a cancellation, and `#armRetryableStall` is not called (same file; `#playWithProxyTranscode` cut out, `#waitForStart`, `#moveToAnotherProxy` and the rest as recorders) | the outcome is none or an `AbortError`; no `#armRetryableStall` | the result falls to `throw error`: the retryable `NoCapacityError` ("Press Retry in a moment") ends the opening |
| AC-S8 | a start wait the proxy refuses with "no other proxy" waits for the start again; with "moved" the file is opened again once and the wait is not repeated (same file; guards that pass on the current code) | two calls of `#waitForStart`, no Retry; one `#playVideoFile(0)`, one wait | passes now |

The first round's two cases of the seek hold and the stall wait used a recorder in place of `#moveToAnotherProxy`; with a helper added to the
callers they would stop calling it for a reason no test names, so they now run the real move. The tests read what the callers do through the
collaborators (`#session.releaseActiveTranscodeSessions`, `#proxiesThatCanServe`, `#restrictProxiesToPool`, `#runPlaybackTask` with
`#switchToVideoFile`), not the return values of `#moveToAnotherProxy`, and link every other private method as it is in `loading.js`.
Not covered, by the specification: that a stall poll goes on after a move found the viewer gone on; that the page logs or warns in that case.
Not covered, by the specification: what the start wait does after a move that found the viewer gone on, beyond showing no error and no Retry (it may wait again, return or end as a cancellation; the reconnect ladder owns the move, so a test does not fix whether the file is opened again); a second `#showBuffering()` entered while the first call's first read is still in flight (the existing epoch guard on the timer's installation is not changed by this change).

The old case of `test/waiting-text.test.js`, "a start the proxy cannot hold on its disk says why it goes on waiting" (it asserts the
reason `cushion-exceeds-storage`), stays in the test commit and passes there. The change makes it wrong, so the unmark patch removes
it together with the markers: the implementer's commit applies the patch and edits no test.

For AC-S8 the tests name the methods the planner names (`#moveToAnotherProxy(refusal)`, `#proxiesThatCanServe`, `#restrictProxiesToPool`,
`#refusedProxiesForThisOpen`) and take every other page member a cut method uses from a recorder or a stand-in, so the way the move re-opens the
file (`#playVideoFile`, `#switchToVideoFile` or another) is not fixed by a test. The move's own contract, as the tests read it: it is called with
the `NoCapacityError` as its first argument; it adds `#proxy.proxyId` to `#refusedProxiesForThisOpen`; it asks `#proxiesThatCanServe` and drops
every id in that set; it calls `#restrictProxiesToPool` with the rest, and does not call it when none is left.

Not covered for AC-S8, with the reason (the specification does not fix what a test would have to name): that the server is asked once per wait for
several refusals (where the once-per-wait state lives and what the move returns are not stated); that the refused set survives
`#beginPlaybackAttempt` (the option a move passes is not named); that the file is opened again at the captured position by the recovery path (how the
move re-opens is not named); that the opening's own `catch` calls the same method (the opening, `#playVideoFile`, is too large to cut out and its
branch is the one the move replaces); that `#autoReconnect`'s own probe reads the refusal as an answer (the method is too large to cut out;
`#rotateTransport`, the second connection's probe, is tested); that no new poll or request is added beyond what each case counts (asks and requests
are counted in each case).

Boundary cases: a repeated message (twice, equal), the ask dropped (`requestedHeight: 0`), a session id that is not held.
Not covered: that the page forgets the
session's complaints on `session-gone` (private to `TorrentSession`, no reading of it exists; the held-session map is what
shows the session forgotten); a reconnect that gets the advice again (the proxy's part); the `404` branch (removed).

### 4. Rules and exit

1. No real timer: `mock.timers` for the clock test, the channels and sockets are fakes, no network.
2. A test that throws on purpose has a `console.warn` mock; each test names one behaviour.
3. Mutation testing by the test writer on a throwaway reference implementation outside the repository: 63 mutants, 48 for AC-S2 to AC-S4 (callbacks
   absent, without `try`/`catch`, partial fields, one channel only, called twice; guard missing or inverted; height 0
   dropped; log always, never, once; gone without delete, with `clear`, without dispatch, twice, for an unheld session,
   wrong id or detail, wrong or full-length log id; the timer back at 30 s, one, ten and eighteen minutes; the event, the
   constant, the field and a comment left behind) and 15 for AC-S7 (the old text kept, a text naming disk, storage, free space or
   hold, the reason missing, the old reason kept too, a time line added, another sentence, a disk figure's name or a text about
   room left in a comment of `waiting-text.js`, `loading.js` or `hls-player.js`): 63 killed. For `test/progress-no-capacity.test.js` and the changed
   cases of `waiting-text.test.js` and `page-holds-no-proxy-disk.test.js`, a second round of 41 mutants on a second reference (the refusal never raised,
   raised for every `409` or for any `outcome`, not rethrown by the catch, raised as a plain `Error`, the request repeated; each caller ignoring,
   repeating or over-applying the refusal, moving twice, arming a Retry or passing no refusal; the move not noting the refuser, keeping earlier refusers,
   not restricting, restricting with none left, clearing the refused set; the probe failing, adopting nothing or swallowing every error; an entry or
   a comment for either reason, a generic text changed or naming disk): 40 killed; the survivor reads the body without `.catch`, which the outer
   `catch` of `fetchTranscodeProgress` turns into the same `null` (equivalent). A third round of 27 mutants on a third reference (the callbacks of the second connection assigned late, only one, swapped, without the message; the poll
   without its in-flight guard or never releasing it; the gate missing, inverted or ignoring one of its three conditions; the move returning the
   wrong result for a viewer that moved on or when no proxy is left, ignoring the epoch or a replaced connection, or releasing before it checks;
   the hold without the gate, opening on a moved-on result or after it ended): 23 killed. The survivors: the callbacks assigned after naming
   (no code runs between the two statements, equivalent), the hold's re-open without its `current()` check (the same, no await between),
   the poll's guard never released and a moved-on result that falls through to a warning (what happens then is not specified). A fourth round of 13 mutants on a fourth reference (the timer installed only when none is set, only for the first call or never; two live timers whose stale epoch is not checked; the start wait's moved-on result thrown, armed as a Retry, waited on twice, or the other results' branches dropped): 10 killed. The survivors: the old timer kept while a new one is installed (equivalent, the stale poll returns at its epoch check), the timer installed regardless of the epoch (equivalent without a read in flight when the second call starts), the poll's first in-flight check removed (the same check sits again in the refusal branch). Not run: a mutant that does not `return` after the new branches
   (equivalent: the request lookup finds nothing for a message with no `requestId`).
4. Exit: the pass/fail command of the top of this file; the new tests are marked `t.todo('<AC id>')` until S.2.
