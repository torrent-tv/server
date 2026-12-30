# Browser delivery evidence: test plan

## Scope and risk

| Browser owners | Coverage |
| --- | --- |
| `torrent-session.js`, `viewing-store.js`, and `loading.js` | Fake proxy, real page and viewing-store exchange: allocation, adopted position, progress and playlist polls, retry, metadata, current selection, and cancellation. |
| `proxy-transport.js`, `webrtc-proxy.js`, `webrtc-hls-loader.js`, `request-demand.js` | Fake RTC endpoint and real request receipt; deferred load, response validation, cancellation and replacement; exact request and channel, byte-layer distinction. |
| `net-report.js` and the viewer replica | Report capture/publication and wire witness; preserve reduction, coalescing and #264 product facts. |
| `actual-action-trace.js`, possible dedicated delivery observer, `wait-trace.js` | Shared opt-in tape, action and cut, legacy preservation, long task publication; no observer work changes decisions. |
| `hls-player.js`, served `hls.js` adapter in `utils/hls-js-file.js`, and the server's vendor path | Real pinned controller and queue under a fake browser, actual cache/clock consumption, parse dispatch, SourceBuffer lifetime, queue, native call, success/error and per-track range. |

Lifecycle, wire, clock and buffer identity are high risk; the hostile cases below
vary clocks, status/body, track, player, buffer, generation, part and request
independently. Long task and metadata are diagnostic-only and checked at the
actual available/unavailable and ready/not-ready edges. Contract package
decoding/replay, proxy init alternatives and native admission, #259/#260/#262
arithmetic and paired evidence assembly belong to the paired proxy checks.
Live seek release/presentation (#601), #591 delivery optimization, #264
forecast, #265/#266 forecasting evaluation and playback policy are not changed.
Existing #596–598 evidence remains a preservation control.

## Levels and commands

- Unit and fake-backed browser integration (AC1–4 and AC5 producer evidence):
  `node --test test/delivery-trace.test.js test/delivery-trace-session.test.js test/hls-delivery-observation.test.js test/webrtc-proxy-request-demand.test.js`.
  Served closure (AC5): `node --test test/contract-served.test.js`; the application module graph must include exactly the two delivery modules and the previously served contract modules.
  Retain `test/opening-trace-observation.test.js` and the existing wait, service
  and demand suites as regression controls.
  Use an independent fake host clock, native RTC message callbacks, the viewing
  replica peer, and actual pinned asset controller/native-buffer handoffs. Test
  historical replay arithmetic in the proxy, not a second browser calculator.
- AC5 end-to-end is the paired field protocol in the approved acceptance
  plan. With the exact paired releases installed, use the HA-only test source
  and the approved observer browser for trace-off/trace-on open and unbuffered
  seek. Inspect the complete matched windows, require current selected audio
  and picture item-to-buffer paths or named terminal failures, compare normal
  route and playback decisions, frame arrival and stalls/drops, and remove
  only task test resources. No real torrent on this Mac.

## Cases and falsifiers

| Checks | Scene and oracle |
| --- | --- |
| AC1 B1/B3/B4.alloc and retry | Hold the allocation answer across a second real seek adoption. Read the actual proxy viewer store and play start, not the diagnostic. Require current position and no restored seek POST. An incomplete/pending playlist is not ready; timer arm/due does not prove wake until the host invokes it, and the exact later poll is a new request. Abort schedules no successor. |
| AC1 B5/B6.a.p/B7 and selections | Feed the actual loader a master, selected level and audio requests at the same sequence with separate/muxed/absent audio, and same-SN old/new track/quality attempts. Callback/result and accepted scope follow the true invocation, not the latest closure or URL. Do not equate pending empty inventory with absent. |
| AC2 accepted vs arrival and reporting | Distinguish header, partial frame, final marker and syntactic body acceptance; a 503 or invalid body may arrive without being useful. Post-cancel physical receive belongs to the old attempt. Open media and progress/control compete without duplicate useful bytes. An HLS init cache hit requires current page owner proof distinct from proxy retention. Report capture/publication is not same as an independent request or remote adoption. |
| AC3 AudioClock and parser | Buffer actual audio with no matching clock, send wrong-CC, foreign-player or unrelated timing, then announce the matching MAIN clock. Keep pending until the exact cache-consuming branch hands the same current audio to transmux. Before pipe dispatch no parse; while parse is unfinished no measured residual. Repeat with genuinely consumed retained current clock. |
| AC3/4 B9–B12 and R6 | Queue an init with numeric SN and a same-SN media chunk. Distinguish synchronous reentry, queued media, native execute and acknowledgement with exact operation/attempt and actual buffer range. A preceding video/append, stale/removed range, old part, level or audio track cannot satisfy current proof; error then updateend cannot become a success. Measure overlapping long-task intervals as contention only. |
| AC5 and opt-out | Observe accepted/open and pending cuts using emitted tape, not hand-written producer records. Origin remains the same action time. In deterministic opt-out parity record no delivery events and compare current seek, network calls, callbacks and native append outcomes. Missing/unavailable information has a reason; private paths and payload do not appear on tape. |

Zero remaining observed link bytes, unknown native internals and zero measured
ranges are different outcomes. No arbitrary native service estimate is tested:
the browser has no independent CPU or per-request native airtime oracle.

## Independent owner boundaries

| Checks | Scene and oracle |
| --- | --- |
| AC1 allocation, retry and playlist | Hold the media poll separately from the allocation reply. At that prefix require the accepted allocation cut and exact adopted-seek citation, no validated playlist. A rejected poll cites its real response at timer arm, with distinct pending, retryable and incomplete reasons. Run the pinned playlist loader through manifest, level and selected audio parse callbacks; the exact stats object and validated attempt link them. |
| AC1 selection and progress | An actual requested height and an applied level are separate edges. Hold the level callback, then deliver the matching applied callback; retain the clock of each audio and picture choice. Hold one progress reply across real viewing-store seek adoption and distinguish old receipt from current usable progress. Vary same item replacement by seek separately from changed item. |
| AC2 wire and publication | Use two fake native channels. Vary attributed header, wrong channel, absent header, malformed complete media and a valid control. Independently rebuild the control channel with the same label and reject old-wire header and body attribution while proving a current receipt; retain the retired original transport’s final post-cancel physical body with its original identity. Count UTF-8 response header and frame overhead separately from payload. Assert nonrecursive trace upload with a witnessed scope. Distinguish actual compact publication and all-local refusal at the viewing reporter. |
| AC2/3 parser and append | Use separate MAIN timing objects for discontinuity and foreign-player witnesses, and a retained-current clock that never waits. Connect exact accepted body, clock consumption, worker dispatch/result intervals and queue; then actual release/native dispatch and acknowledgement. Keep the physical buffer alive across a new generation and, independently, current level change. An eviction samples the actual removed range, not append success; retirement names only the physical lifetime being retired. |
| AC5 origin, loss and bounds | Exercise a real null-seek input cut and different accepted canonical revisions; agree with the emitted input/action marks even when the observation runs later. Deliberately mismatch wire and scope seek. Make the shared writer refuse malformed, closed or sink-failed records; none yield a usable reference. Observe exactly 33/128 actual ranges as complete bounded snapshots, with overbound/inaccessible explicit gaps. Trace-off leaves normal outcomes unchanged and performs no trace-only allocations. |

## Rules and exit

The focused command runs each new test with its AC `todo`. On baseline the
product-side oracle must run before the missing/incorrect typed evidence
assertion; missing imports, timeout, syntax and fixture failure are not red
evidence. No real networking, torrent startup, sleeps or incidental timers in
the focused scenes. Use bounded tests; advance the host clock when absence
must be proved. Compare the existing owner output when tracing is disabled.
After implementation, kill the per-AC falsifiers in a separate mutation pass.
The required complete pass/fail command is `npm test` in CI (lint plus
`node --test`).

- [Frozen review acceptance](review-closure-plan.md) and [exact shared ABI amendment](review-closure-plan-proxy-amendment.md).
- [HLS regression plan](tasks-hls-r4.md) and [browser owner regression plan](tasks-owners-r4.md).

- [Paired producer/replay acceptance](review-closure-r5-paired-tape.md), [HLS tape tests](tasks-hls-r5.md), [browser owner tape tests](tasks-owners-r5.md).

## Browser review-closure deliverables

- [x] Validate scoped browser owners and trace-off controls against the staged shared ABI.
- [x] Replay the actual R5 warm/cached clock, soundtrack replacement, muxed membership, demand and allocation cuts.
- [x] Synchronize the canonical log-lines specification with the browser delivery requirements.

### Existing capture-owner regression

The unchanged `test/actual-action-evidence.test.js` reissue cases at lines 235
and 279 guard the first dispatch's captured action, revision and seek, including
an originally unobserved action. The unchanged replacement test at
`test/webrtc-proxy-request-demand.test.js:504` guards the different physical
occurrence. A replacement repeats the real seek gate; an actually answered
new seek with a known original typed scope authorizes the physical delivery
scope and its wire locator/generation, keeping the same logical item and a
new request occurrence. Without that proof the original scope remains or is
unknown. The legacy logical action and request dependency are not recaptured.
