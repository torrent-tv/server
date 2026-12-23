# Tasks: state-generation-at-session-start (torrent-tv/meta#247, item 10, server)

Branch `fix/ttv-247-state-generation-at-session-start`, worktree `server-ttv-247-gen`, from `origin/main` 69caf41. The proxy
change of the same name follows this one.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-32 | After three `reportSeek` calls with no session, the `POST /api/transcode-sessions` body carries `generation: 3`; after a transport loss and rebuild it carries the then-current number. | unit, `test/session-start-generation.test.js`, fake transports |
| AC-33 | A seek with no proxy session logs `no proxy session to tell; generation <n> is stated at the next session start`, never `sent with the /seek`; with sessions it names the count of those that answered with success, the source report counted only on success; when sessions existed but none answered with success, `/seek reached none of <k> proxy session(s); generation <n> not yet held by the proxy` (amended after review round 1 of server#75). | page level, `test/seek-log-lines.test.js`, fakes |
| AC-34 | The `seek intent` line names `player-seek-request <element>` or `native-seeking-event`. | page level, `test/seek-log-lines.test.js`, each event dispatched |
| AC-38 | A seek to the allocation position while `POST /api/transcode-sessions` is out is followed, once the start answers, by one `/seek` stating n+1 to that session; with no seek during the start, none. | unit, `test/session-start-generation.test.js`, a fake transport holding the start answer |
| AC-35 | A `409` progress answer that is not `no-capacity` for the current generation logs `[progress] proxy refused generation <n> of the current viewing (409)` once per generation. | unit, `test/session-start-generation.test.js`, fake fetch |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-32 to AC-35 cases marked `todo`, each
       shown failing for its reason.
2. [x] Implementer (fresh, from the test commit): `public/domain/torrent-session.js` and
       `public/components/loading/loading.js` as in the proposal; one atomic commit with the applied unmark patch, this change
       archived (`openspec archive state-generation-at-session-start`) and its changeset (`fix`).
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes; infra installs the release; then the proxy change.

## Test plan

Written by the test writer from the issue (item 10, AC-32 to AC-35) only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `public/domain/torrent-session.js` (`tryCreateTranscodeSession` body, `reportSeek` result, `fetchTranscodeProgress`
     `409` branch): `test/session-start-generation.test.js` (AC-32, AC-35) over the production `TorrentSession`, and
     `test/seek-log-lines.test.js` (AC-33) through the page.
   - `public/components/loading/loading.js` (`#moveToPosition` announcement and `seek intent` lines, `#onMediaSeekRequest`,
     `#reportSeekIntent`): `test/seek-log-lines.test.js` (AC-33, AC-34), the methods cut out of the page over the production
     `SeekPosition` and `TorrentSession`.
   - Existing tests whose assertions name the old wording, changed in the test commit and passing before and after:
     `test/loading-wait-wiring.test.js` (one announcement line, none when the report with the seek fails; its fake
     `reportSeek` resolves to a count) and `test/seek-restart-own-move.test.js` (one `seek intent` line naming the target).
2. Files out of scope: the proxy (its own change); `public/domain/seek-position.js` (unchanged); the net reporter (unchanged,
   covered by `test/torrent-session-report-seek.test.js`); the real `mediaseekrequest` path through the shadow DOM of the
   player's controls (a browser; the fake event carries `composedPath` and `target`, both naming the origin element).
3. Depth per risk area. The generation contract (session start, refusal line): high, every case of part 3. The log lines of
   the seek: main positive and negative cases. HLS delivery, disk, the waiting model, release scripts: not touched. Torrent
   startup: not touched; checked statically, both new files import only `node:` modules and `public/domain/` modules
   (`net-report.js`, `proxy-outcome.js`, `torrent-session.js`, `playback-intent.js`, `seek-position.js`) and every transport
   is a fake answering from memory.

### 2. Types and levels

1. Unit, AC-32 and AC-35: `node --test test/session-start-generation.test.js`. The production `TorrentSession` over fake
   transports that record each start body (and answer the start with a session and its playlist with a segment, or refuse it
   `409 no-capacity`), and over `activeProgressPoll.fetchFn` answering `409`.
2. Page level, AC-33 and AC-34: `node --test test/seek-log-lines.test.js`. `#onMediaSeekRequest`, `#reportSeekIntent`,
   `#beginSeekWaitTrace` and `#moveToPosition` cut out of `loading.js`; any other page member they name is a no-op.
   Fakes: the transports, the player, the clock of the debounce, `document.getElementById` for the controller, `waitTrace`
   (disabled).
3. End to end: AC-36 on the Home Assistant host after the proxy change and the add-on release (not in this change).
4. Local pass/fail: `npm test` (`biome lint .` and `node --test`) is the repository's command; locally only the files of this
   change and the test files of the shared files it changes (`git grep -l -e torrent-session -e loading/loading.js -- test/`
   of 2026-12-23) run, under `timeout 120`:
   ```
   node_modules/.bin/biome lint . && node --test test/session-start-generation.test.js test/seek-log-lines.test.js \
     test/control-end-during-loading.test.js test/direct-playback-intent.test.js test/early-wait-estimate.test.js \
     test/loading-attempt-failure.test.js test/loading-transport-lost-resume.test.js test/loading-transport-lost.test.js \
     test/loading-wait-wiring.test.js test/playlist-wait-state.test.js test/prebuffer-asks-on-arrival.test.js \
     test/prebuffer-supply-line.test.js test/progress-no-capacity.test.js test/proxy-viewing-advice.test.js \
     test/readiness-gate-callers.test.js test/seek-hold-paused.test.js test/seek-hold-progress-reader.test.js \
     test/seek-readiness.test.js test/seek-restart-own-move.test.js test/soundtrack-restated.test.js \
     test/source-registration-contract.test.js test/source-registration-page-log.test.js \
     test/source-registration-rebuild.test.js test/torrent-session-report-seek.test.js \
     test/transcode-progress-stale-answer.test.js test/tunnel-watch.test.js
   ```
   On 69caf41 with the tests: 404 tests, 393 pass, 11 todo, 0 fail.

### 3. Case coverage

`test/session-start-generation.test.js`

| # | case | AC | marker |
|---|---|---|---|
| 1 | three `reportSeek` with no session, then a start (refused `no-capacity`): body `generation: 3` | AC-32 | `todo` |
| 2 | boundary: a start with no seek: body `generation: 0` | AC-32 | `todo` |
| 3 | start on a first transport after three seeks (body 3), the connection lost, a seek whose `/seek` fails, a rebuild on a second transport: body `generation: 4` | AC-32 | `todo` |
| 4 | two `409 {}` answers at generation 2: both dropped, one refusal line for 2 | AC-35 | `todo` |
| 5 | a `409` at generation 6, a seek, a `409` at 7: one line for each | AC-35 | `todo` |
| 6 | boundary: a `409` with no JSON body at the current generation: one line | AC-35 | `todo` |
| 7 | negative: the fetch raises the generation before answering `409`: dropped, no refusal line | AC-35 | none (passes on 69caf41) |
| 8 | negative: `409 no-capacity` raises `NoCapacityError`, no refusal line | AC-35 | none (passes on 69caf41) |
| 15 | a seek to the allocation position while the start (generation 2) is held: one `/seek` to the new session with generation 3 and position 300 | AC-38 | `todo` |
| 16 | negative: no seek while the start is held: no `/seek` | AC-38 | none (passes on a2f2e23) |

`test/seek-log-lines.test.js`

| # | case | AC | marker |
|---|---|---|---|
| 9 | a seek with no session and no source playback: one `no proxy session to tell; generation 1 is stated at the next session start` line, no `sent with the /seek`, no `/seek sent to` | AC-33 | `todo` |
| 10 | two sessions: both get the `/seek`, one `/seek sent to 2 proxy session(s), generation 1` line | AC-33 | `todo` |
| 11 | a source playback only: the report path gets the seek, one `/seek sent to 1 proxy session(s), generation 1` line | AC-33 | `todo` |
| 12 | a `mediaseekrequest` from `media-time-range` in the controller: one `seek intent` line naming `player-seek-request media-time-range` | AC-34 | `todo` |
| 13 | the element's `seeking`, debounce passed: one `seek intent` line naming `native-seeking-event` | AC-34 | `todo` |
| 14 | negative: a `mediaseekrequest` from outside the controller: no `seek intent` line | AC-34 | none (passes on 69caf41) |
| 17 | two sessions not on screen both answer the `/seek` `500`: one `/seek reached none of 2 proxy session(s); generation 1 not yet held by the proxy` line, no `no proxy session to tell`, no `/seek sent to` | AC-33 | `todo` |
| 18 | one of two sessions answers `500`: one `/seek sent to 1 proxy session(s), generation 1` line | AC-33 | none (passes on a2f2e23) |
| 19 | a source playback whose report answers `500`: no `/seek sent to` line; one line of the none-reached or no-session wording | AC-33 | `todo` |

Not covered: an aborted session start (the start's abort path is unchanged by this change); the element name of a request
whose origin has no `localName` (the controller's children are custom elements, each with a name).

### 4. Rules and exit

Every `todo` case fails on 69caf41 for its AC's reason: cases 1 to 3 read `generation` as `undefined`; cases 4 to 6 find no
refusal line; cases 9 to 11 find no line of the new wording (the page logs `seek announced: net report sent with the /seek`);
cases 12 and 13 read `seek intent → <s>s` with no input named. Mutants run against the unmarked and changed cases on 69caf41,
each killed: an unconditional refusal line before the `no-capacity` check (cases 7, 8), a second announcement line
(`loading-wait-wiring`), a second `seek intent` line (`seek-restart-own-move`), no controller check in `#onMediaSeekRequest`
(case 14). Round 2 (after review round 1 of server#75): cases 15, 17 and 19 fail on a2f2e23 for their AC's reason: case 15 finds no `/seek`
after the start answers; case 17 finds `no proxy session to tell` in place of the none-reached line; case 19 finds `/seek sent to
1 proxy session(s)` for a refused report. `test/loading-wait-wiring.test.js` no longer accepts the removed `seek announced`
wording. No real timer, network, browser or torrent. Exit: `npm test` exits 0 in CI.
