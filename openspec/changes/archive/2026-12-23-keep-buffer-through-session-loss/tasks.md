# Tasks: keep-buffer-through-session-loss (torrent-tv/meta#247, item 11 step 2, server)

Branch `fix/ttv-247-keep-buffer-through-reconnect`, worktree `server-ttv-247-keep`, from `origin/main` 70bd78e, after the
commit of `resume-from-live-playhead`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-41 | Same proxy, session gone, recreated with the same id: no `clear()`, no `switch-file` release, no overlay, one `startLoad()`; the start body carries the buffered edge and the current generation; the soundtrack is restated; the line `recreated under the kept player` is logged. | page level, `test/loading-reconnect-kept-player.test.js` |
| AC-42 | At the rebuild step with the player kept, the loader's transport object is the same object before and after, and AC-41's path runs; without a kept player the rebuild step rebuilds as before. | page level, same file |
| AC-43 | A recreated session with a different id is released and the player rebuilds from the live playhead with the overlay; a failed recreate rebuilds; an abort ends the reconnect as today. | page level, same file |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-41 to AC-43 cases marked `todo`,
       each shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `public/components/loading/loading.js` as in the proposal; one atomic
       commit with the applied unmark patch, this change archived and its changeset (`fix`).
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

Written by the test writer from the issue (item 11, AC-41 to AC-43) and the plan comment (issuecomment-7990037960) only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `public/components/loading/loading.js` (`#autoReconnect`'s session-gone branch and rebuild step, the new recreate
     step): `test/loading-reconnect-kept-player.test.js`, the harness of change `resume-from-live-playhead`, over the
     production `TorrentSession` (`registerSourceOnProxy`, `tryCreateTranscodeSession`, `restateSoundtrack`,
     `releaseActiveTranscodeSessions`) and `ProxyTransport` (`replaceWebRtcProxy`).
   - `public/domain/torrent-session.js`: used, not changed; its own tests stay in `test/session-start-generation.test.js`.
2. Files out of scope: `#switchToVideoFile` and `#playVideoFile` (the harness's file-switch edge, as in step 1); the real
   `#acquireTransport` connect (`#connectTransport`, the permission UI): the harness's acquisition keeps a transport whose
   connection is open, as the page's first line does, and otherwise adopts a fake connection through the page's adoption
   rule; hls.js (`getBufferedRanges` is faked from the element's ranges); the proxy's plan for a start at the edge
   (assumption A1, proxy side).
3. Depth per risk area. The reconnect ladder (which branch keeps the player, the transport object, abort and failure
   paths): high, every case of part 3. Session lifecycle at the proxy (start body, release, soundtrack restatement): high
   for the requests the page sends. HLS delivery, WebRTC signalling, disk, the waiting model, release scripts: not touched.
   Torrent startup: not touched; the imports are those of step 1 and every connection is a fake answering from memory.

### 2. Types and levels

1. Page level, AC-41 to AC-43: `node --test test/loading-reconnect-kept-player.test.js`. The playing scene of step 1: the
   session on screen `e79bbd3ac3a5bcba`, made through the production start over a first connection, generation 2 after two
   seeks, the element at 9 s holding 0-132 s; the transport lost, the element reaching 43 s while the page reconnects. The
   restarted proxy is a fake process that answers the start with a chosen id, refuses the first start, or holds it until
   it is aborted.
2. Exit: `npm test` (lint and every test).
3. End to end: AC-47 on the Home Assistant host after the proxy changes and the add-on release (not in this change).

### 3. Case coverage

Cases 1-10 are those of `resume-from-live-playhead`.

| # | case | kind | marker | fails on 70bd78e because |
|---|---|---|---|---|
| 11 | same proxy, session gone, same id: the player is not cleared | positive | `todo: AC-41` | the ladder rebuilds: `1 !== 0` |
| 12 | same: no release with reason `switch-file` reaches the proxy | positive | `todo: AC-41` | the rebuild releases `e79bbd3ac3a5bcba` with `switch-file` |
| 13 | same: no overlay | positive | `todo: AC-41` | the overlay is shown: `1 !== 0` |
| 14 | same: `startLoad()` once | positive | `todo: AC-41` | `0 !== 1` |
| 15 | same: the one session start carries `startPositionSeconds` 43 (the live playhead; amended after review round 1 of server#76) and `generation` 2 | positive | `todo: AC-41` | on 058bcc4 the start is at the buffered edge: `132 !== 43` |
| 16 | same: the soundtrack (track 1) of `e79bbd3ac3a5bcba` is restated once | positive | `todo: AC-41` | no restatement: `[]` |
| 17 | same: `recreated under the kept player` is logged once | positive | `todo: AC-41` | `0 !== 1` |
| 18 | rebuild step (both same-proxy attempts time out), player kept: the page's transport is the loader's object, over the new connection | positive | `todo: AC-42` | the step sets the transport to null and makes a new object |
| 19 | same: no rebuild, `startLoad()` once | positive | `todo: AC-42` | `{ switches: 1, startLoads: 0 }` |
| 20 | no kept player (player not active): one rebuild of file 2 with the overlay | negative | none | passes today; guards the rebuild step without a kept player |
| 21 | another id: a release of the new session reaches the proxy before the rebuild | negative | `todo: AC-43` | no session is started before the rebuild, so none is released |
| 22 | another id: a line with `differs` and `rebuilding from 43s` | negative | `todo: AC-43` | `0 !== 1` |
| 23 | another id: two starts (recreate, rebuild), one rebuild from 43 s, one overlay | negative | `todo: AC-43` | one start, the rebuild from 9 s |
| 24 | the proxy refuses the first start (500, not retryable): two starts, one rebuild from 43 s, one overlay, no failure | negative (failing dependency) | `todo: AC-43` | the rebuild's own start takes the refusal and the playback fails |
| 25 | the start is held and the viewer cancels: `reconnect abandoned`, no rebuild, no connection-lost screen, no failure | negative (abort) | `todo: AC-43` | the held start is the rebuild's: `switches 1 !== 0` |
| 26 | review round 1 of server#76: attempt 1 adopts an open connection whose progress probe rejects, attempt 2 times out: the rebuild step's connection is not the one adopted at attempt 1 | negative (failing dependency) | `todo: AC-48` | on 058bcc4 the rebuild step reuses the adopted connection |
| 27 | another id at attempt 1; its rebuild clears the player and fails: the next rebuild runs over another transport object | negative | `todo: AC-48` | on 058bcc4 the player counts as kept for the whole ladder, so the second rebuild runs over the cleared player's object |
| 28 | session ids holding a line break, same id: the `recreated under the kept player` line is one line | negative (untrusted input) | `todo: AC-49` | on 058bcc4 the id is written raw: the line holds `\n` |
| 29 | same, another id: the `differs` line is one line | negative (untrusted input) | `todo: AC-49` | as case 28 |

Not covered, with the reason: a recreate over an HTTP transport (no kept transport object to swap into; the ladder
rebuilds at attempt 1 there); an element whose playhead lies outside every buffered range (the plan names only the range
holding the playhead; the start position then is the implementer's reading of the plan, not an AC); the proxy's encoder
plan for a start at the edge (A1, proxy).

### 4. Rules and exit

1. Command: `timeout 120 node --test test/loading-reconnect-kept-player.test.js`. On 70bd78e: 25 tests, 6 pass, 19 `todo`
   listed under "failing tests" with the reasons of part 3 of both changes.
2. Deterministic: no real timers, no network, no order dependence; each test has a 10 s bound as a backstop only.
3. Exit: `npm test` exits 0.
