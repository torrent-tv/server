# Test plan

## Scope and risk

- High: the measured file's marker and duration across `public/components/media-info/media-info.js`, `public/domain/media-info.js`, `routes/api/metadata/identify/post.js`, the metadata registry/container evidence, TMDB adapter, service and scorer. Cover the actual wrong-card transition before a fingerprint, the real quiz, work-year provenance, exact-scope input and bounded provider reads.
- High: work commitment and the late season response in the controller. Check that card, still, episode address and the privacy-safe switch trace refer to the committed work.
- Low: route and URL presentation plumbing, checked through actual episode matching, artwork, title and URL serialization rather than re-testing the serializer. The previously accepted descriptor-date and first-advancing-frame fixtures remain independent controls. No changes to transport, playback, proxy contract or torrent startup.

## Types and levels

- AC1–AC3 integration: `node --test --test-reporter=spec test/metadata-episode-runtime.test.js`. Drive the actual controller using page events and facts, pass requests to the actual Fastify-injected handlers and their real registry, service, and TMDB adapter, and answer the provider's HTTP calls from controlled fixtures. No sockets or real torrent processes.
- AC3 pure artwork identity: the same test file, applying the exported domain rules to different catalogue records with identical display fields and to same-ID enrichment.
- AC4 deployment is separate and authorization-gated. Replay frozen responses against the release artifact, then, only if authorized, make metadata-only deployed requests. Compare accepted IDs, seconds, scope and reason. No live playback in this test lane.

## Cases

- A single-file LostFilm S01E01 request and a yearless container initially select 224377. With a real PROBED event of 3698.720 seconds, only exact numbered provider episode runtimes distinguish the works correctly. TMDB episode minutes 62 and 44 are from the agreed specification; the show-level aggregates and artwork are synthetic and not historical provider evidence. Before any fingerprint, expected 224377 remains selected; the base is expected to return 133723. Check matching title, artwork and serialized S1 E1 address, no measured scope before the probe, and no fingerprint at the critical checkpoint. Genuine 44-minute quiz still wins even if its show aggregate does not describe this episode.
- With competing premieres, explicit validated container work year ranks; unscoped filename year and numbered item year do not promote the matching premiere. Descriptor time breaks a tie in favor of a feasible premiere but is not an exact release year, never excludes a later premiere and does not displace better work evidence. Preserve the existing #225 Drifters and movie controls.
- Without measured duration there are no new season reads. A multipart marker contributes no exact scope. The malformed input check covers invalid shape, zero, fractional, and over-limit numbers and scope without duration. An exact episode with invalid runtime, or a valid runtime on a different row, cannot replace the aggregate fallback; the check observes the limited number of distinct HTTP reads and cache reuse. Presentation does not expose the scoring runtime. External provider rate/timeout and multipart season-title matching are covered by existing tests; this change adds no retry contract.
- On a legitimate wrong-to-right exact lookup, hold an old series' episode HTTP response after the real route, let the new one match, then release the old season and the weaker request made from the raw fingerprint. Title, still and URL must not change. Check one bounded switch record for the accepted IDs, phase, evidence and reason, with no supplied descriptor, source identifier, path, title or hash. A nonmatching hash lookup may return the same card by name but must not pin it or preclude a later confirmed exact identity. Keep existing replaced-selection and independently advancing playback controls.

## Rules and exit

- The protected tests run marked todo for their AC. On the old base the directionally opposed runtime replays pick the wrong IDs, typed work-year evidence fails to rank, malformed scope returns 200, no exact season data is fetched to validate fallback, late same-selection metadata overrides presentation, raw catalogue identities collapse into display labels, and name fallback incorrectly pins the card. Use fake HTTP only, events/deferred completion, no wall-clock waits, no cross-test resources. Per-test timeout is a backstop. Verify malformed requests at the real route.
- The independent test commit contains no production change. Preserve a marker-only patch. Official full exit is `npm test` under server Required checks on the folded product candidate; no duplicate local full run.

## Review correction: protected test-plan amendment

### Scope and risk

- High: direct catalogue compatibility in the identify route, registry and TMDB service; authority at the controller's work-commit boundary; and container-date provenance across the evidence and scorer. Cover these through `test/metadata-episode-runtime.test.js`.
- Exclude transport, playback, container producers, candidate-weight changes, and other metadata behavior. The original cases stay unchanged as controls.

### Types and levels

- AC2/AC3 integration: `node --test --test-reporter=spec test/metadata-episode-runtime.test.js`. Drive the actual Fastify-injected identify/episodes routes and registry/service; use only fake TMDB HTTP. The authority cases also drive the actual controller with page events and hold delivery of completed route responses. No live or end-to-end lane is needed for these counterexamples.

### Cases

- AC2 direct IDs: at 3698.720 seconds, exact S1 E1 is 62 minutes for one record whose aggregate is 40, and 40 minutes for another whose aggregate is 62. TMDB and IMDb explicit addresses preserve the first as an exact match and reject the second; without measured runtime the addresses remain exact and no season read is added. Reuse the cached season across addressing methods; missing/invalid exact runtime fallback and numbered runtime boundaries retain the protected ranking control.
- AC2/AC3 current authority: hold a resolved hash response, then introduce a contrary explicit container ID and hold its own genuine direct response. Releasing the hash first must leave the old card intact without an accepted switch log; releasing the current container response must still commit its ID. Separately, a hash response requested while file 0 is active cannot replace the work or address after file 1 becomes active in the same source. Existing same-file correction, unmatched identity, and confirmed-address checks are not weakened.
- AC2 date provenance: equal-title premieres start in provider order. Bare `year` plus a numbered filename must leave the matching premiere's year share zero and the order unchanged; the same date with a container-owned series title, valid own season/episode, and separate item year may move that premiere to first. Movie and descriptor-date cases are unchanged.

### Rules and exit

- Keep new assertions marked todo for AC2/AC3 on candidate `f4845e4`. Its expected failures are opposite direct-address results, a stale hash work/log and blocked later container commit, a stale hash work/address after a file change, and the untyped date incorrectly earning a premiere-year point. Original controls remain green.
- Defer by explicit request completion and release, not sleeps; use the focused runner under a timeout and retain a marker-only patch. Official full exit remains `npm test` in server Required checks on the final folded head. No provider network, local torrents or production checks.

## Year presentation parity: protected test-plan amendment

### Scope and risk

- AC2: protect server work normalization (`ContainerMetadata.js` through the identify route), browser fallback (`workFor`), and the work-year-disagreement diagnostic (media-info controller) from turning a generic file date into a TV premiere. The earlier ranking, movie, and filename controls stay in place. Transport, playback, torrent startup, and provider changes are out of scope.

### Types and levels

- Use the existing injected route, fake TMDB HTTP, browser domain helper and page-event harness in `test/metadata-episode-runtime.test.js`. Focused command: `node --test --test-reporter=spec --test-name-pattern='a bare container date cannot become a premiere' test/metadata-episode-runtime.test.js`. No browser process, provider network, or listening socket.

### Cases

- A numbered S01E01 release matches a TV catalogue entry without a premiere year. A bare container date stays in the returned raw evidence but supplies neither normalized year nor provenance. The browser independently receives a yearless catalogue entry and must not fill in a premiere from the same raw date. With its own series title, season, episode, and distinct item year, the container supplies the year at both boundaries. For a known catalogue premiere, the controller must not report a disagreement after a differing bare date reaches it. The existing provider fallback fixture uses a typed container to continue testing normalized source precedence.

### Rules and exit

- Candidate `004f182b` should fail the protected test marked todo for AC2: both boundaries show the bare year and the controller reports a false disagreement. Fake responses and event completion provide deterministic ordering; use the existing bounded timeout. Retain the original tests and a marker-only patch. Official full exit remains `npm test` in server Required checks on the folded product candidate.

## Completion

- [x] Carry an exact scope with a validated file duration and keep it separate from release episode numbers.
- [x] Retain numbered runtime in the cached TMDB season, reuse it across checks, and report actual ranking scope.
- [x] Separate explicit work year, episode/filename year and descriptor date.
- [x] Guard work commitment and episode answers, key artwork on the raw record, and log accepted switches.
- [x] Run focused fake-provider and directly affected checks without torrents.
- [ ] Verify Required checks and independent review on the folded product candidate.
- [ ] Replay the release artifact and verify the deployed metadata route only after authorization.
