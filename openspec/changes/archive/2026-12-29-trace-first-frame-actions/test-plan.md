# Browser actual-action evidence test plan

## Scope and risk

Torrent input owns the original input mark, Loading owns the existing frame action and its revision, WaitingOverlay owns the overlay sequence, the player owns presented frame samples, and the logger owns pre-sink retention. Crossing these asynchronous boundaries can charge time to the wrong action. Check original opens, playlist choice, repeated and replacement seeks, recovery, stopped and continuous switches, cancellation and a late reply. The peer network, prediction values, server routing and encode strategy are outside this change. No browser test starts a proxy or reaches the network.

## Levels and commands

Use `node --test --test-concurrency=1 --test-name-pattern="actual evidence" test/first-advancing-frame-page.test.js test/client-logger-proxy-sink.test.js test/no-torrent/progress-snapshot-age.test.js`. The existing page fixture loads the production frame owner, player and overlay with fake media, clock and transport. Clock unit cases supply independently shifted monotonic intervals, identity and chronology. Logger checks use the installed proxy sink and serialized bodies. Full Required checks run the repository's pass/fail command in CI. Collect end-to-end paired Home Assistant logs with the published contract after installation.

## Cases and observable contract

Use the version 2 wait-trace records and public contract in the proxy change of the same name. Each record has event, at, producer, incarnation and sequence. Action records expose page, the canonical frame action id as action, its revision and originAt. Link input marks to the later action by opaque input id. Link a clock reading to its page action, consumer, generation and request. Record only a blocking switch as a new wait. Capture the terminal outcome at the first confirmed advancing frame's presentation time. Record cancelled, superseded and failure outcomes separately. On request, preserve the x-ttv-actual-context header's bounded JSON (page, action, revision, consumer, generation, request) alongside existing wait headers. Use the same package validator as the proxy.

Exercise unshifted and shifted clocks, asymmetric request/response transit, reordered capture, request mismatch, unknown/restarted epoch, stale revision and missing worker brackets. The scoped age reader at the existing progress-snapshot-age.js boundary, actualSnapshotAge(input), returns {minimumAgeMs, maximumAgeMs, measuredAtBrowser} or {reason}. A missing event is never a completed wait. Reconnect and retry carry original marks and fresh revisions. Duplicate callbacks and an obsolete response cannot complete a replacement action. Compare frame events and visible stall events against the same scene with tracing disabled.

Write actual events before the log sink exists, exceed its configured queue capacity by one, replay via its real serializer, and parse the lines delivered to the proxy. Expect explicit loss, intact records, bounded opaque ids and redaction before buffering. Schema validation accepts each emitted browser row. Do not serialize a filename, credential, private media address or raw query.

## Rules and exit

Every added behavior must initially fail on its named evidence assertion. Wait for the actual event or pending fake and use the fixture's existing backstop. The live operator compares installed revisions, observed emit time and bytes, playback decisions and visible interruptions, and reports an absent interval explicitly.

### Browser test inventory and red evidence

The same command above runs eleven todo cases: 6 action/identity cases (AC-1), 3 age/loss cases (AC-3), and 2 off/on/serialization cases (AC-4). The real Loading owner fixture exercises open, retaining the first mark after attempts, a selected playlist file, repeat seek after a completed gesture, late old callback on replacement, source rebuild on reconnect, and the real ProxyTransport request wrapper. Scope header contexts preserve the original action and request identity; legacy operation headers remain present. The page action uses the first presented advancing frame, not its later confirmation. The scope of asymmetric transit checks varies browser and proxy origins independently and rejects a wrong request, revision, clock epoch, reordered capture, and impossible transit. The explicit-age consumer accepts fields requestId/snapshotRequestId and revision/snapshotRevision along with the existing requestSnapshotAgeRange clock fields. The disabled comparison holds the frame result and overlay constant across equal scenes.

The logging fixture delivers through its actual recordWaitTrace and proxy sink; test one past the 5000-row pre-sink limit with a loss row and intact tail; a malicious unknown private URL and oversized identity must not enter the stream raw. The previous fixtures all use v1 or the existing public playback facts, which are retained; new v2 fields are not required for their legacy fixtures. No field check on the Mac.

Red check against a1c27759: all eleven cases fail at the actual-evidence assertions (no v2 action, identity/context, age, loss or redaction), 0 unexpected failures, 11 todo. The single full command is npm test, to run through Required checks rather than recompute the entire suite locally.

The browser fixture substitutes the source/transport stage, and does not exercise actual torrent picker parsing, HLS rendition-change terminal states or same-target overlapping new gestures directly; those still require additional real-producer scenarios. Browser stream validation against the published shared package is a paired integration check, not a dependency of the initial red run.

### Second browser test-writer round: the missing producer boundaries

The picker is tested by dropping a minimal in-memory valid bencoded single-file .torrent, deferring File.arrayBuffer(), then releasing the bytes and allowing the actual parser and hash to complete. No swarm, proxy, tracker, socket or real media fixture is used. A v2 opaque input id exists before file details, at the first browser mark. The separate real Loading owner fixture proves an explicit identity edge from that input to the later action ID with its preserved origin.

The controller fixture sends two distinct `mediaseekrequest` events with the same target while the first gesture is still pending. The second receives its own origin and action, the first ends superseded, and the old presented callback cannot complete its replacement. The rendition fixture completes an open, chooses the already-playing audio (no picture hold), then picks another track. It observes the real SWITCH_REQUESTED state signal, defers actual preparation at the fake media process edge, and requires a new wait starting at actual hold time and ending at the first advancing frame after the new track's real applied callback.

Command: `node --test --test-concurrency=1 --test-name-pattern="actual evidence (records the picker|gives a new explicit|begins at the actual audio|explicitly joins)" test/torrent-picker-input-errors.test.js test/first-advancing-frame-page.test.js`. Red check on ac81c968: all 4 todo tests fail at missing v2 input, explicit identity, same-target gesture origins or audio-hold wait evidence, not at fixture setup. The non-blocking quality-rendition path still needs field/paired verification; no-op audio is covered here, and the ordinary quality path is unchanged. No repeat of the full local CI suite.

### Fixture correction and served package

A controller seek always submits a required report and takes the continuity hold. Supply two deferred successful answers at the fake session boundary, resolve the obsolete one first, and assert the latest report remains pending. Then resolve the latest answer and supply a version-one ready continuity response to the unmodified actual readiness gate. Await its SWITCH_FINISHED signal before asserting the current frame completes; the fixture no longer assumes the explicit controller request follows the native prepared-seek path. This retains the identity, supersession, late callback, and origin assertions and adds proof of the obsolete report not settling the new one.

The actual page imports the shared package's actual-trace module alongside the envelope and validators, neither TinyBase nor the replica. Assert exact transitive imports and the actual trace JavaScript response matches the pinned package on the local server's vendor route. Direct test command: `node --test --test-name-pattern="(including the actual trace contract|actual trace contract is served)" test/contract-served.test.js`. The corrected overlapping test fails on missing action evidence after its real report/hold/frame assertions pass on the unimplemented base. Both new vendor assertions fail on the expected missing route/dependency, not a broken fixture (2 todo, 0 unexpected failures). The test server is an isolated loopback registry process with a loopback fake peer; never a torrent or proxy.

### Mutation-driven supplemental scenarios

The independent mutation pass found missing assertions in the real browser action/clock/transport producers. New tests cover a plain request and response with generation and consumer identities, job begin/end and demand attachment/satisfaction, failed/cancelled transport promises and detach, frame request resolution, same-request clock bracket, stale receipt and wrong revision, required missing worker bracket, input and chosen playlist marks with explicit relations, input failure/cancel and stream close, bounded repeated identity observations, HLS retry scope and transport IDs, real source/active-progress producers' clock brackets, finished action detachment, native pointer gesture revisions and genuine subsequent gesture, real Loading and overlay association, terminal no-frame, manual retry preserving the original action across timeout and fresh connection, and malformed embedded picker input. Loss rows also identify the affected producer. All process/network edges are deterministic fakes; the manual retry acquires a fake transport, as in the existing recovery fixture. The clock tests compare browser duration to proxy durations and never subtract independent absolute origins.

Command: `node --test --test-concurrency=1 --test-name-pattern="actual evidence" test/actual-action-evidence.test.js test/first-advancing-frame-page.test.js test/client-logger-proxy-sink.test.js test/no-torrent/progress-snapshot-age.test.js test/torrent-picker-input-errors.test.js`. Red against 3e22b140: 33 todo cases fail at the intended evidence assertions, 0 unexpected failures. Prior v1 and playback fixtures still supply the ordinary behavior; only the test fixture's fake session now supports aborting pending requests and real Retry can reacquire a fake transport. The full CI command remains unchanged.

### Remaining mutation boundaries

The second mutation check found only the duplicate input mark, same-action retry, separate seek input edge, actual Loading session binding, media-file choice before preparation, terminal cancellation before page close, both overlay transitions and the actual on-wire CloudEvents request identity needed stronger direct assertions. The added picker/gesture/overlay cases preserve the original test fixture boundaries, including the exact original Loading constructor's viewer-binding statements between fake session construction and performance timing setup. The fake channel runs the real WebRtcProxy sender and acknowledges the exact serialized request ID; it is never a real data channel.

Run the previous focused command with `test/webrtc-proxy-contract.test.js` appended. Red on the unimplemented base: all 36 todo cases fail only at missing actual evidence. Lint passes. Contract vendor route tests remain separately runnable as above.

### Review round one: browser serializer and registry fallback

The real browser owns its page identity: the synthetic pre-sink overflow and redaction fixtures now use the same opaque incarnation and page, with no other changes to their eviction, owner, retained-tail or redaction assertions. Through the installed logger, a valid row is sent to the registry fallback when the fake proxy is closed; a foreign producer, different page and raw private identity never reach the fallback, and loss is visible.

The real registry client-logs route keeps one valid v2 browser row intact (baseline parity). It rejects independently a foreign producer, mismatched page, raw URL carrying private identifiers, incomplete JSON and an unknown property, without echoing any forbidden raw content; the discarded record has bounded visible loss/invalidity evidence. Test command: `node --test --test-name-pattern="actual evidence" test/log-line-values.test.js test/client-logger-proxy-sink.test.js`. The unimplemented base reports 1 baseline parity pass, 8 intended todo failures, 0 unexpected failures. No real network, proxy, torrent or host.

The real Loading source uses a browser-local opaque alias rather than the raw source key, with the actual request linking it to the proxy-owned source. The fixture supplies a distinct private source key; the identity assertion requires a bounded opaque alias that differs from the private key, the same alias on the renewed revision of the same file, and no disclosure of the original key in any actual v2 record. Existing file, overlay and viewer-scope assertions remain. Against the unimplemented base the case fails at missing scoped association (1 todo, no unexpected failures).

### Review-one mutation follow-through

New checks cover independent opaque source alias rotation after source replacement and removal; unrepresentable browser-consumed proxy epochs and negative but ordered monotonic marks; the registry's oversized actual trace loss, unchanged legacy v1 route, complete and fractional-epoch clock parity, and rejection of forged bounds, unknown epoch with numeric age, numeric age beside an unavailable reason, and negative capture marks. These are public producer/receiver contracts, not internal algorithm assertions. Three parity cases pass on the old implementation (legacy and valid clock records); eight intended actual-evidence todo cases fail. On exact reviewed production c45b1cf7 with exact contract 22682f36 and these tests unmarked, the eleven added checks pass; each of the twelve surviving review mutations is killed by the supplemental assertions. The full focused command includes `legacy wait trace lines` alongside `actual evidence` and the vendor checks.

### Review-two scoped receipt and embedded-marker ingress

The real browser transport emits two requests with the same frame-query number in the same action but different frame revisions and generations; the old response arrives after the revision changes. The actual clock observations retain the exact issued `[page, action, revision, generation, request]` tuples. The old one is stale without age, the current one retains its measured interval, and a reply with a foreign forecast generation cannot acquire numeric age or change its issued scope. Existing actual clock producer tests now assert their own full captured scope, and registry test records include mandatory revision/generation.

At the actual registry POST route, a clock without both scope fields, or without either single required field, is rejected; an embedded `[wait-trace]` marker in an ordinary log line cannot inject a record or raw private content and leaves loss evidence. On the unimplemented base the five new cases fail at the target assertions, no unexpected failures. On exact R1, three fail at the actual missing full scoped receipt, missing complete clock identity, and embedded marker ingress; the two single-scope omissions already fail validation under the old allowlist because the remaining newly required field is foreign there, i.e. those old passes are only structural negative controls.

Review-two mutation supplement: an actual transport response and forecast matching its generation still cannot price a mismatched forecast-request generation. The receipt keeps its issued generation and an invalid reason. A legacy trace with a valid leading marker but a second embedded marker is rejected by the registry fallback so its raw payload cannot escape validation. The two cases fail at the intended assertions on the unimplemented base and pass on b43f1751 with exact contract 6983d427. They challenge the individual requested-generation guard and duplicate-marker guard that survived the initial narrow reviewed mutation pass.

### Retry lifecycle cross-contract review

The real manual Retry fixture now also retains an outstanding presentation callback from the timed-out attempt and delivers it after the retry opens; it cannot finish the reopened action. The real emitter closes via its published normal close boundary and every emitted v2 row passes through JSON serialization and shared reconstruction without filtering action, identity or job rows. The same action ID has one original origin, an explicit higher-revision retry transition, timeout and success terminal outcomes preserved on their revisions, no conflicting terminal, and a complete stream. The prior base fails on actual timeout evidence; exact browser b43f1751 with contract 6983d427 reproduces the integration defect precisely: reconstruction returns only `["conflicting-terminal"]` for the real retry. The scope and all prior playback assertions are unchanged.

The emitter-level negative controls independently reject a missing manual Retry, foreign action ID, foreign revision, wrong origin, and non-retryable terminal outcomes (success, cancelled, superseded); even an authorized retry does not allow a stale revision or a changed origin. For each retryable terminal outcome, a subsequent exact higher revision opens the same origin and retains both terminal outcomes. These controls do not alter the real manual-Retry fixture or its replay assertion.

### Field closure correction (AC-1, AC-4)

The installed page ends its diagnostic stream on a non-persisted page hide.
Three transport jobs in the HA field trace remained attached after that
boundary. Test the actual request producer, captured action and stream-close
boundary in `test/actual-action-evidence.test.js`. Observation lifecycle is high
risk because a late response must not complete a retired job or create a new
stream, while the actual request promises remain unchanged. Playback, proxy,
network and media delivery are out of scope; the fake transport never opens a
socket or torrent.

Focused command:
`node --test --test-name-pattern='page closure' test/actual-action-evidence.test.js`.
Use a deterministic clock; exercise one completed request and three pending
requests, including a late fulfilled response, AbortError and failed response,
then a repeated close. Check one terminal per job, one satisfaction for the
completed request, cancellation and detach for each pending job before stream
end, no late records, and round-trip replay of the serialized stream. The
positive collection and empty disabled collection cover the page closure
boundary; the disabled transport request must retain its actual result. The
field correction must not alter playback decisions. Existing separate fake
boundary tests cover ordinary failure and success; no real media/torrent is
needed. The old implementation should fail the cancellation and detach
assertions on page closure. Full Required checks: `npm test`.
