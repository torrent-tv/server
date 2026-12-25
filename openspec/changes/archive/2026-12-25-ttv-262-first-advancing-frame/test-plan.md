# Test plan

## Scope and risk

- High risk: action identity and canonical presentation in `public/domain/first-advancing-frame.js`, player, loading, HLS range owner and wait trace: cover audio coverage, current decoder evidence, eligible progression, paused target, action replacement, invalidation and original observation time.
- High risk: the domain completion join and loading's start/seek observation: cover concurrent and serial work, required/optional operations, actual holds, prepared vs unprepared target, report scheduling, missing and external prerequisites.
- High risk: `public/shared/events.js`, waiting component and `public/domain/waiting-model.js`: current observed versus pending/external endpoint and its time, separate readiness, trace independence.
- Out of scope: proxy continuity or wire contract, torrent startup, transport, HLS delivery and decode implementation, FFmpeg and release scripts do not change; their existing CI coverage remains. Real decoder support and integration with the deployed media pipeline cannot be established by synthetic unit inputs.

## Levels and commands

- Unit: `node --test test/first-advancing-frame.test.js` covers AC1–4 with deterministic action, frame, range and completion marks.
- Browser event-consumer integration: `node --test test/first-advancing-frame-page.test.js` exercises production browser event consumers with fake media and document, no browser or proxy process.
- HA field: coordinator verifies released versions, opens known cold audio media through the HA proxy (never on Mac), performs prepared forward and backward native seeks, unprepared seek near a buffer boundary, and paused seek followed by resume. Compare required ranges at frame PTS, decoder evidence, gate/hold, permission, report times, original frame and confirmation marks; trace C6 envelopes and applicable C6a tails end at the canonical mark. Prepared seeks must not wait for report debounce. The pending endpoint names outstanding work without full numeric ETA where unsupported. Waiting overlay continues readiness/cushion text. Clean field test material. The field checks are not part of local red tests.

## Cases

- AC1: half-open audio coverage (empty, beginning, end), video coverage, pending track inventory, missing or old source decoder evidence, duplicate/non-finite frames, paused/seeking/held frames, progression and confirmation, cancellation/replacement, trace on/off. A no-audio-required action requires only video and progressing frame evidence.
- AC2: prepared hold-free seek with report in 300 ms, unprepared target 120 ms later with report in 180 ms, held seek with independent readiness prerequisite; report is measured separately.
- AC3: independent 70, 110, 140, 120 ms + permission 20 + presentation 15 yields 175; 90 ms gate yields 155; prepared seek with 40 ms tail finishes at 40, held release at 200 with same tail finishes at 240. Satisfied/inapplicable prerequisites add no work; unknown/unsupported/invalid marks do not become zero. C6 envelope excluded and C6a is never negative or duplicated.
- AC4: measured gate and actual media with unknown presentation service, blocked permission/stopped viewer, updated target/attempt, observed endpoint replacing pending status using the original frame timestamp, unchanged readiness/cushion.
- Do not assert physical audio output using a fake decoder or muted video; that is a field observation, not an inferred browser fact.

## Rules and exit

Fake clocks and explicit callbacks only, no real timer waits, no network/torrent startup. Bounded runs after static import inspection; the red tests must fail for their named AC and not on syntax or missing imports. The focused red command is `timeout 15s node --test test/first-advancing-frame.test.js test/first-advancing-frame-page.test.js test/wait-trace.test.js`. Expected red: missing canonical observation, no current full-frame join, no player sample before playing, no endpoint event at real seek or permission rejection, no waiting consumer. Existing trace protocol tests still pass. The previous two trace-only callback tests are replaced by the canonical production replay and domain cases. TODO markings are temporary and removed by the coordinator's handoff patch. Full command is `npm test` in CI; no local full suite.

## Additional regression coverage

The browser component replay calls the same production loading action/attempt lifecycle, native media events and selected-audio handler over a fake already-open playback; constructor network acquisition is omitted and every fetch is rejected. The following regression cases retain the exact endpoint contract and previously accepted behavior:

- AC1: the proxy's anchored, historical first-frame-observation line remains a single canonical record, including the original open elapsed and cold presentation tail, not receipt time. The parser is the anchored contract in proxy origin/main `routes/api/client-logs/post.js`.
- AC1: the real playback-attempt boundary invalidates a prior candidate immediately; open retry retains action identity and start, internal HLS move does not start a new viewer action, source-empty events revoke previous callback and cumulative decoder evidence, and a requested asynchronous audio rendition cannot complete with old aggregate audio coverage.
- AC2: report state and remaining time stay visible with unknown track/gate work; initial unprepared report remains required until actual submission/settlement, while genuinely prepared native seek exposes only background report time.
- AC3: trace enclosing outcome's original frame mark and original action elapsed are not confirmation time; separately retain confirmation.
- AC4: actual waiting event consumer retains accepted endpoint before FILE_CHOSEN and through ADVANCING before canonical completion; obsolete observed events and later same-action forecasts cannot overwrite it.

Focused red: `timeout 15s node --test --test-name-pattern='canonical open observation|replacement playback attempt|internal HLS jump|source emptied|requested asynchronous soundtrack|required seek report|truly prepared seek|retains the owner endpoint|trace enclosing outcome' test/first-advancing-frame-page.test.js`. Expected failures respectively: absent legacy parser-compatible line; old attempt, jump, source or soundtrack candidate completes; report payload missing; accepted endpoint erased by file choice; trace uses notification mark rather than actual frame.

## Recovery regressions (AC1, AC2)

Use the existing production loading fixture, with actual reconnect ladder, resume-file and HLS option callbacks over fake transport, process and media. The fixture executes the rebuilt file's real action-setting prefix; the rest of remote file preparation is replaced by the fake output edge. The fake gate releases at the media process boundary, and no real reconnect timer or network runs. Keep the existing seek target and original origin through rebuilding, rearm the existing action without a new metadata event on warm retained-player reconnect, accept its original selected-track application callback with fresh decoder/range evidence, and settle an in-flight report only from the current recovery's successful position evidence. A superseded response may not settle the current action.

Focused red: `timeout 15s node --test --test-name-pattern='rebuilding the player after connection loss|seamless reconnect rearms|retained HLS player|pending seek report across reconnect' test/first-advancing-frame-page.test.js`. Expected failures respectively: replaced seek becomes a distinct open action; retained observer is not renewed; retained player's actual new track never completes; the current recovery revision/report never settles.

## Background and issued-position report regression (AC2)

Advance the production native-seek debounce with the explicit fake 300 ms timer. A prepared native seek with valid ranges but no new audio decode is still pending when its background report sends from the element's advanced playhead. The report stays non-required while in flight and on actual acceptance; subsequent fresh audio decode and progression establish the original action's first advancing frame. For an unprepared seek, send a required report and supersede its target before the response; the older successful answer cannot settle the current revision, but acceptance of the actual issued position of the current seek can. Do not equate issued position with the earlier intent PTS.

Focused red: `timeout 15s node --test --test-name-pattern='prepared seek report at the advanced|report settlement follows the issued' test/first-advancing-frame-page.test.js`. Expected failures: report incorrectly becomes required in the prepared path; a current accepted issued-position report incorrectly remains unsettled in the required path.
