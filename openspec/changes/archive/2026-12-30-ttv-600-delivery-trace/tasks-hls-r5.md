# Paired browser HLS delivery replay: corrective test plan

Acceptance: [R5 exact browser/replay clarification](https://github.com/torrent-tv/meta/issues/600#issuecomment-8230530687), the existing delivery dictionary and replay result specification. AC-1 (owner identity), AC-2 (physical accounting), AC-3 (causal delivery).

## Scope and risk

- High risk: the real pinned HLS MAIN/audio parser and track owners, browser delivery writer, and the shared `reconstructDeliveryCut` consumer must agree on the same actual records. Cover `test/hls-delivery-observation.test.js` with its existing deterministic HLS fixture.
- Outside this slice: WebRTC wire/ledger and allocation witnesses, player startup/seek policy, proxy work and field timing. Existing independent tests own those boundaries. The local check never starts a torrent or a browser.

## Level and commands

Fake-backed node:test integration: `node --test --test-reporter=tap --test-name-pattern='R5 HLS' test/hls-delivery-observation.test.js`. Run the pinned Node/npm, load the static torrent refusal guard with `--require`, and bound the process. Exercise the installed hls.js 1.7.5 and served adapter, actual HLS and custom-loader ownership, actual page trace records, and the exact staged shared contract for the pre-fix check. Fake only the DOM/media buffer, loader/worker boundary and clock. The repository exit remains `npm test` in CI, with no local full-suite or HA run for this slice.

## Cases and falsifiers

| AC | Scene and owner fact |
| --- | --- |
| AC-3, warm and cached audio | The pinned MAIN worker produces a clock on a real parsed fragment/part. Alternate audio uses distinct real selection, fragment number and part. Compare immediate handoff while the existing clock is retained, versus absence at load, actual cache insertion, availability alone, then a consuming controller tick. Use the real worker timestamp configuration and demux handoff as the oracle. Replay exact emitted cuts before and after consumption, checking the original ready/retained MAIN identities, own audio consume/terminal identities, and explicit predecessor chain, not a cross-stream equality check. |
| AC-3, invalid clock | Vary actual MAIN picture ownership and fragment part without changing CC, and vary CC on alternate audio. An old anchor can still be used internally by the library but must not turn into current proof. Reject a missing or mismatched actual clock predecessor in replay, without upgrading a related-looking selection, track, or time. Preserve pending work and the named missing evidence. |
| AC-1/AC-2/AC-3, muxing | A real MAIN load and parser output lead to a single native muxed append and matching range. Replay one physical transfer/item and both distinct logical memberships citing the original same-buffer observations. Removing one actual membership must not synthesize that track's completed range. Compare with an actual separate-audio selection and known absent audio, each with a MAIN-only picture range. Assert exact native byte count, physical operation count, and no rewritten MAIN stream. |
| AC-1/AC-3, rendition callback | A real A/0 audio switch acknowledgement is captured and delayed across actual selection of B/0; both may share a URL. It is delivered to the real listeners but must not certify the new selection. Native B's own acknowledgement on the same slot is admitted, and native callback count/payload and player behavior remain unchanged. |

## Rules and exit

Run exact folded R4 product plus its digest-verified staged shared dependency for red: only the targeted causal proof, callback ownership or muxed projection assertion may fail once the fixture establishes real owner behavior. Expected control behavior does not substitute for a failing acceptance assertion. Mark each added test by AC until implementation. Keep cut lookups and facts tied to the published tape, and do not create or relabel records; the explicit invalid-membership input changes only the witnessed child's predecessor to an unrelated actual body. Timers and native completions are deterministic and awaited at their actual boundaries. Mutate the final product in a fresh independent pass.
