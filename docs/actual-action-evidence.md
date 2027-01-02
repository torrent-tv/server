# Browser actual-action log fields

The optional `?waitTrace=1` stream supplements version 1 wait diagnostics. The shared `@torrent-tv/contract/envelope.js` validator defines version 2 record and header limits; the page's client logger rejects invalid fields before the JSON enters either queue. The record prefix is `[wait-trace]`; one record fits within the 2,000-character receiver limit. Sequence and incarnation, not adjacent log time, identify records. For cross-process reconstruction use the package's contract. No raw source key, infohash, media path or error string is in these version 2 records. The fallback server accepts only validated browser records and reserializes them; an invalid, embedded or truncated trace line is replaced by a bounded loss marker.

| Fields | Owner / occurrence | Meaning |
| --- | --- | --- |
| `version, producer, incarnation, sequence, at, observedAt` | Browser emitter; every record | Schema version, producer, its opaque lifetime, safe integer sequence, monotonic milliseconds in that producer's clock. The end of a successfully observed action carries its canonical presentation timestamp; later observation is separately recorded as `observedAt` on the same clock. |
| `stream, phase, highWater` | Emitter; first event or page termination | Sequence start/end; absence or gaps are not complete streams. |
| `input, kind, originAt, phase, outcome, endedAt` | Picker/loading intent before file identity | Opaque pre-file mark, original intent or choice time, input lifecycle. Playlist time outside the subsequent selected file's wait is not charged to the frame action. |
| `page, action, revision, originAt, kind, phase, outcome, endedAt` | Loading's frame owner | Existing frame id scoped by page lifetime; action/revision, original browser mark, begin/revise/end. End is success, failed, cancelled, superseded, timeout or no-frame, never guessed from a nearby line. A viewer choosing Retry after a failed, timed-out or no-frame attempt explicitly reopens that same action at a higher revision with kind `retry` and the original origin; the previous terminal is retained. A callback alone cannot reopen it. |
| `identity, input, wait, attempt, overlaySequence, source, file, consumer, seekId, request, transport, frameScope` | Existing owners at the point of binding | Explicit join edges, not inferred order. The request header `x-ttv-actual-context` captures page, action, revision, consumer, the id of the present seek (`seekId`, null while no file is open) and opaque request id at dispatch, and a media request captures them after the wait for the seek's answer; input may supply a provisional action before the actual frame scope is known. The existing CloudEvents request id is bound as `transport` at send; a forecast-scope query is bound by the same request identity even if its estimate is null. The browser binds its current selected source through a page-scoped random alias. The proxy binds its own authoritative opaque source resource to the same request; the page never includes the torrent source key or infohash in version 2. |
| `job, process, resource, phase, outcome`; `dependency, jobOwner, page, action, revision, job, phase` | Request wrapper | One browser transport request job; its demand and resolution refer to the captured owner. An abort or retired transport detaches the demand; a reply can only satisfy that same request. On permanent page departure, each outstanding browser observation ends as cancelled and detaches its demand before the stream ends. A late response cannot settle it again; these are browser observation terminals, not claims about proxy work. |
| `clock, page, action, revision, consumer, seekId, request, epoch, owner, sentAt, receiptAt, receivedAt, captureStart, captureEnd, preparedAt, ageMinMs, ageMaxMs, reason` | Response consumer | Browser send/receipt and proxy request/capture/preparation marks, with age interval derived from their same-clock differences; the full captured context must match the proxy's validated trace-only `traceClock` reply. The `owner` names the native proxy stream incarnation, not an alias. A missing, mismatched or stale observation carries an explicit reason rather than a numeric age. |
| `clock-witness, page, action, revision, consumer, seekId, request, phase, owner, epoch, boundaryAt` | Browser and proxy request timing owners | Dedicated exact request-clock boundaries: browser `send` and `receipt`, proxy `accept` and `prepare`. The captured boundary on its own producer clock is `boundaryAt`; `at` is when this evidence was published. Browser markers are published once on the received reply, before its clock record. They are distinct from ordinary opening witnesses and are not evidence available at an earlier forecast cut. |
| `subtitle-observation`, `phase`, `selection`, `fileIndex`, `track`, `cueCount`, `changedCues`, `records`, `unlinkedCues`, `truncated` | Selected browser track | Installation counts only successful changes to the actual DOM track. Each linked tuple is the material store UUID, native cue row and immutable cell stamp of the effective winning record. Local removals or changes without a winning stamp remain unlinked; omission beyond the shared `SUBTITLE_MAX_INSTALLATION_RECORDS` limit is explicit. No cue text is logged. An inherited selection at gate entry observes the existing local choice and does not issue another selection write. |
| `loss, reason, count` | Emitter or client logger | Invalid context/record or pre-sink eviction. Loss is distinct from a terminal action; neither replay nor record reordering creates work. |

The ordinary client logger already accounts for failed sends and its main queue's dropped lines. In addition, replay of the bounded 5,000-row pre-sink queue reports lost actual records. If no proxy opened, page departure sends pending rows through the existing server log fallback. A disconnected or truncated stream does not prove completion.

Tracing is observational. The first advancing audio-ready frame, the continuity gate, its holds and the actual transport determine playback in both modes. The field acceptance compares browser/proxy/worker evidence on the same installed release of the contract and records observations, missing paths, capture and logging overhead.

## Browser forecast predictions

The optional version 2 trace records a prediction only when Loading publishes
a changed first-advancing-frame endpoint. The eight component facts are
projected from the existing estimator before synchronous `FRAME_ENDPOINT`
dispatch, not from its later actuals. The ordinary endpoint diagnostic still
decides whether to publish: an unchanged tick or retained answer creates no
new cut, and a cancelled or observed endpoint is a disposition, not a
prediction. Tracing makes no product decision and adds neither a timer nor a
request.

| Record | Meaning |
| --- | --- |
| `prediction-cut`, `phase: begin` | `kind: browser-frame`, opaque `cut`, exact action scope, browser native monotonic epoch, original action time (`actionOriginAt`), calculation time (`originAt` and `captureAt`), `forecastRevision`, eight expected atoms, report state and endpoint bounds. A point exists only when the model published it, using the original publication mark plus its finite point duration. Empirical support retains summarized sample count, origin, immediate probability, minimum and maximum durations, never its raw samples. |
| `prediction-atom` | Eight ordered facts: video, audio, metadata, gate, report, holds, permission and presentation. The presentation envelope names the seven existing prerequisites. Observed completion, forecast bounds, unknown, not required and external pause are distinct; a completed prerequisite is not new work, and local facts do not claim a native physical-operation binding or replayable service. |
| `prediction-cut`, `phase: seal` | Counts records accepted by the emitter's synchronous submission boundary; a complete seal has eight distinct atoms. A rejected submission attempts a scoped `loss` and incomplete seal with the count actually submitted. This acknowledgement is not proof of persistence; replay still checks stream continuity and whole-record validation. |

Each record uses the shared contract's 1,900-byte version 2 limit. Reasons
come from a closed dictionary: only recognized startup code prefixes may
lose a private suffix, and an unlisted model reason becomes
`model-unavailable`. Raw ranges, native buffer handles, source keys,
addresses and arbitrary response objects do not enter these records.

Scope always preserves the page, action and action revision. The optional
consumer and seek fields require an exact current-viewer typed request claim
for that same action and revision. An initial new or revised seek omits the
old store seek until the owner's exact `report-dispatched` observation and
matching typed custody. The opening generation and attempt additionally
require an applicable same-revision qualified native transport send; a local
opening state, attachment, Webseed adoption, earlier revision or direct Fetch
handoff marked `not-observed` is not that evidence. The actual opening and
frame observations retain their own genuine coordinates; no request is
invented for a local path. Without typed custody the prediction claims only
page, action and revision, which may replay an unambiguous local disposition.
A `request` identifies the original six-field transport context of a
matched current response admitted by the forecast reader. It is not the
forecast reader's separate request revision. A stale, mismatched or
foreign-viewer response contributes no request; unavailable numeric age
does not erase an independently valid admitted request or create timing
evidence. Later responses do not rewrite earlier cuts.

The released shared contract's `replayForecastPredictions` reads these rows
with the existing action, frame and display observations. It uses the
canonical `frameAt` of the exact later confirmed frame, keeping
`confirmedAt` separate; an unobserved, aborted or unknown result is not a
duration. Display evidence has the exact action revision, forecast revision
and overlay sequence, including the original expiry/clear reason; DOM
insertion is not proof of paint. Forecast revision numbers can repeat in
different action revisions. These browser records are not a substitute for
typed native proxy/worker bindings or cross-owner clock brackets.

## Opening-work records

The picker marks the original intent, including the URL entry for a shared magnet. A real playlist choice has its own origin linked to the source input. The first file chosen automatically is not another gesture. The browser binds each observation to a captured demand (page, action, revision, viewer, generation and browser attempt); a transport request supplies the existing opaque request identity. Retries and reassignments can change the attempt without changing the viewer's origin.

The browser captures the actual viewer-store seek (`seekId`, or null before a file is opened) separately from the local playback-attempt generation. The unchanged `x-ttv-actual-context` has exactly its six viewer-intent fields. Only a compatible traced proxy request receives `x-ttv-opening-generation`, a canonical JSON value of the captured generation; a missing or invalid value authorizes no typed remote evidence. The generation neither determines the seek nor changes product routing. Generic registry and external Webseed requests do not receive this diagnostic header.

| Event | Meaning |
| --- | --- |
| `opening-op`, `opening-link` | Physical operation and the demand edge that attached, detached, was satisfied, or retained a currently usable result. A preconnect exists before a demand; media open, control open, both-open and the liveness reply are separate edges. |
| `opening-work`, `opening-state` | Owner-measured amount, scoped waiting reason or an established branch that did not need the work. Zero outstanding work on a retained connection is not a zero-duration handshake. The browser does not declare proxy cache hits, read ranges or remote readiness. |
| `opening-retry` | Actual arm, wake, dispatch, discard or outcome. The file-list retry reports the existing timer's scheduled mark and due mark, not a new wait. Viewer and network-event waits have no timer deadline. |
| `opening-witness` | Existing request dispatch, response body receipt and exact admission (or rejection), distinct from transport success. The id of an observed offer joins the relay's actual forward and matched answer to the browser's own accepted peer. |
| `opening-cut` | The intent marker anchors the original input time; it is not a snapshot of work. Observation cuts are early association, first request dispatch, first accepted progress, admitted plan, or successful playback that genuinely needed no plan. A late reply cannot be used at an earlier cut. |

The browser uses the existing client logger and unmodified batch ordering, line/byte bounds and fallback. An early cut can arrive in a later batch than the stream start. Collect the full matching log window, retain the original producer sequence and report capture gaps; do not infer missing activity or convert unknown work to zero. A relay record uses its server's monotonic clock and is printed as `[actual-action-trace]` plus validated JSON. Never subtract times belonging to different processes.

An opted-in WebRTC offer carries only `openingTrace: true` beside its fields. The relay writes `signal-forward` when it first puts the offer among those its proxy reads, and `signal-answer` when it first gives the page the answer of that proxy, both with the id of the offer as the link and a random id of the page's socket as the resource. The browser writes `signal-accept` with the id of its own offer once its peer has taken the answer. An answer to another offer, or of another proxy, reaches no peer and makes no row. No addresses, SDP or candidate text enter the typed evidence.

An opening cut can precede the creation of a frame action. Its input ID is then the provisional action at revision zero. Once a frame or playlist choice is actually made, the existing input association preserves the original source input and distinct choice origin. The picker hands its completed read/parse evidence to the exact accepted parsed object. The loader can retain that owner for the active source, or retain an already returned contents result only for its actual source and connection. The transport acquisition similarly owns the child choice, signalling, candidate, gathering and channel observations; a changed peer or route retires those associations. A retained browser registration refers to the same connection's actual registration entry, not to a proxy cache or readiness verdict.

For an early cut before holder selection, registration, contents or capacity work, observations describe the actual pending logical demand and its prerequisite with no physical work start. A local file genuinely bypasses address decoding; a usable public route genuinely bypasses the permission walkthrough. Both branches have an explicit owner mark. No received candidate or gathering callback is not a zero-work claim; the current acquisition remains a local unknown where events have not been observed. The plan cut describes the admitted body and retains only exact applicable work from the chosen source and connection; later codec calls remain unreleased at that cut.

Proxy selection also carries the existing torrent-memory size and capacity restrictions. These are product inputs, not evidence that a proxy can serve a film. If the current pool is already limited, the product bypasses the filename-only question and the browser observes that actual branch. When a filename-only limit is really abandoned, the observer retires that connection attempt and associates the existing unrestricted selection with a new attempt; a limit from a real refused plan is not abandoned by tracing.

A queued request means demand, not dispatch. A successful native control-channel request send marks WebRTC dispatch at that boundary; a successful HTTP Fetch invocation only marks handoff. Upload progress counts accepted data-channel payload frames, excluding frame metadata, and does not infer a complete upload from the known size. Transport completion does not admit an undecoded body. A malformed body retires the captured observation without changing the product failure or poll. An event-driven retry records its actual same-operation wake, not a fictional timer deadline. The direct no-plan cut points to the exact successful native playback witness, not the earlier probe.

For the proxy's native statistics GET (P1), route identity comes from the actual source path and literal `consumer` query parameter, not ignored aliases. Its intake can witness a dispatched attempt before the proxy has adopted the requested seek; first accepted progress requires the exact matching successful reply and browser adoption. This pair records the attempted lookup without proving that the proxy owned the seek or started file work. An exactly ordered, still-pending browser registration (A4), or the current pending plan request (A12) and its wait (PlanWait), can explain named unknowns at their applicable cut. These observations supply no remote work amounts or readiness; exact physical-owner evidence takes precedence.

At successful native Webseed adoption on a revised opening, retain only the same actual source and previously accepted physical transport/control lifetime. Use the registration key captured before the product clears it and the exact earlier validated contents request. Associate held owner effects, preserving separate actually released competing work; do not carry inactive prerequisite guesses into a bypassed plan. Missing or foreign evidence is not replaced by a synthetic remote operation, and no new request is made.

The files retry remains an outstanding observation from its actual timer arm and wake through the replacement request's admission or terminal rejection. A native request-send exception after wake ends that retry without a dispatch. Reset after an accepted send retires that same retry at the reset; a later body cannot admit the old result, rewrite the historical send, or finish a different retry.

## Delivery and browser work

Delivery observations use the same opt-in version 2 stream. The contract's
delivery validator and offline reader own the event dictionary and its replay.
The page attaches its existing request locator to the actual CloudEvents
request when a native send was observed. Association and channel aliases are
local to their owner; matching labels or simultaneous clocks do not join two
sides. Direct Fetch handoff does not establish an RTC channel or incoming
payload counters. A physically received response remains on its original wire
and native channel after cancellation. Ordinary response frame witnesses use
the same sparse ordered body-frame checkpoints as the proxy: the first and
powers of two. They record the encoded frame size and cumulative receive
prefix, with the header and final marker observed independently. Native payload
acceptance needs a matching header, final frame and body validation for that attempt. A
connection replacement can retry the same logical HLS load after waiting on the
current seek, but the new request has its own operation, wire and channel.

| Event | Meaning |
| --- | --- |
| `delivery-edge` | An owner boundary in the delivery inventory. Allocation records the adopted seek used for the POST and the later position consumed by playback, never another seek POST. Retry arms and actual wakeups are distinct. Report capture, full/reduced publication, coalescence before send and the actual replica packet are separate facts. A sent packet is not remote adoption. A ledger release and disposition use the request's own attempt, independently of the loader's response judgement. |
| `delivery-counter` | Cumulative bytes in one layer, direction and local association/channel epoch. Encoded event/frame bytes, arriving body payload and validated payload are separate measures, not added together. Incoming body counters include the common frame checkpoints and terminal frame; an extra first post-cancel payload count does not assert a paired frame. Quantities between sampled boundaries are unknown. |
| `delivery-range` | Actual `SourceBuffer.buffered` read at creation, matched acknowledgement, removal, or a current seek retaining the same selection and native buffer. The observed target must be inside a half-open track range. A snapshot of up to 128 ranges is emitted in slices of at most 32 pairs that fit the exact encoded byte limit, or it remains unavailable. A read of the video's aggregate buffer is not a substitute. |
| `delivery-cut` | A concrete browser owner observation at one scoped instant, retaining the original input/action time. Future remote observations, timer dues and another rendition cannot improve that earlier cut. |

A terminal allocation refusal records a cut at the exact refused POST, not at
metadata or playback. A retryable answer keeps its own refusal and does not
produce a terminal cut. A later allocation, including a change of proxy,
belongs to its own operation and cannot turn the earlier refusal into readiness.

A source-only buffering statistics read has no viewer action claim. A late HLS
body still records its physical acceptance under the entered scope but does
not publish a cut after that scope changes. Before a current media buffer cut,
the HLS observer reads the actual selected audio inventory, once per scope and
inventory signature.

The pinned hls.js adapter observes the audio cache owner, the actual MAIN
fragment or part and chunk that produced a MAIN clock, the clock actually
taken by the audio cache or used directly by the audio parser, and independent
transmux push and flush dispatch/results. A warm use records the actual
MAIN retained-ready predecessor separately from the alternate audio
consumption; their independent item and fragment coordinates are not equated. It also observes buffer creation,
native execution and its exact queue operation. The owner of a remuxed init
append marks it before queue reentry; a numeric media sequence is not enough
to classify it. Quota eviction may retry one append with a new attempt.
An error followed by updateend, a retired buffer, or a change to the
operation's current generation or selection cannot produce a successful
current acknowledgement. The rendition used to fetch is distinct from the
one already playing, and alternate audio groups can have different tracks in
the same slot. The switched event supplies its own group and track identity
for diagnostic settlement; the existing playback callback still receives
its ordinary numeric slot. A native muxed A/V buffer has separate logical memberships on a
shared physical load and append, with no per-track byte estimate. An append with no observed loader or parser predecessor
can show its native operation and range, but cannot prove a complete body-to-
buffer path. If the pin no longer matches each adapter
anchor, the existing guarded library still plays and private observations
remain unavailable. None of these observations provides native CPU time.

Use the packet-specific request, operation and range evidence before pricing
any interval. Audio can be delivered while its picture clock is still
pending, or parsed while append is queued behind picture coverage. Neither
wait is remaining transfer work. Long tasks are contention, and transfer,
parse and append envelopes are not additive processor service. These records
do not feed the forecast, readiness decision or continuity gate.
