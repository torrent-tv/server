# Browser delivery evidence: HLS corrective test plan

Covers RC2–RC4, RC6 and RC7 of the [review acceptance amendment](https://github.com/torrent-tv/meta/issues/600#issuecomment-8229855620) and uses the [shared retained/muxed record shapes](https://github.com/torrent-tv/meta/issues/600#issuecomment-8229937672).

## Scope and risk

| Owner boundary | Regression test coverage |
| --- | --- |
| Pinned hls.js audio and picture controllers, served adapter, browser HLS observer | High: actual rendition group change, stale native completion, MAIN clock source and audio consume, and worker flush result vs unavailable diagnostics. |
| HLS observer, native SourceBuffers, browser delivery writer | High: logical and physical muxed ownership, current retained seek and exact 128-range encoding. |
| Page readiness, native wire admission, demand ledger, reporting, release and replay | Outside this slice: separate owner tests or the paired release protocol already specified in the main plan. This slice does not change playback decisions or run a real torrent. |

## Levels and commands

- Fake-backed integration (AC1, AC2, AC3 and AC5): `node --test --test-name-pattern='R4 HLS' test/hls-delivery-observation.test.js`. Use the actual installed hls.js 1.7.5 build and served adapter where available, real parsed playlists, real library controller/queue and custom loader, with fake worker, media, SourceBuffer, network and clock boundaries. The multiple groups, declared codecs and low-latency parts are legal HLS but outside the proxy playlist allowlist (`public/domain/proxy-playlist.js`); for these inputs only, the fixture supplies playlists through the pinned HLS playlist loader boundary. The library still parses them and runs its own controllers; fragment reads still traverse the page loader.
- Run the full `node --test test/hls-delivery-observation.test.js` subset as a control. The complete required `npm test` runs in CI (lint and the complete node:test suite). AC5 field evidence stays in the paired HA-only protocol in the main plan.

## Cases and falsifiers

| AC | Scene and independent oracle |
| --- | --- |
| AC1/AC3 selection | Parse a master with distinct audio group A and B objects in slot zero, across two actual levels. Hold old audio native updateend across the switch; the same physical object remains live. A real old acknowledgement plus overlapping ranges must not prove current audio; B's own matching append proves it. No real selection is unknown, never audio absent or current as slot zero. |
| AC3 audio clock | Let old-variant MAIN LL-HLS parts expose the same CC and SN as the current variant; observe actual audio wait/cache and worker handoff. No physical cache handoff under a stale anchor may be used as current timing proof. A current exact anchor carries the positive cited proof; availability is not consumption. |
| AC1/AC2/AC3 muxed | Compare a pending inventory, known absent audio, separately selected audio, and a known muxed track. For intact muxed output a real single MAIN load and native acknowledgement can satisfy two logical tracks only when it cites the same producing body and buffer; no second physical load or byte charge. Video evidence alone cannot fulfill separately selected or unknown audio. |
| AC3/AC5 parse | Let the actual pinned fragment-to-worker interface issue a flush and complete at a fresh chunk ordinal; hold its worker reply until a separate clock cut. Identify this exact result and any resulting appends, not elapsed time after a body. Repeat with parser instrumentation unavailable; a downstream append proves only its own owner and must leave an explicit parser gap. |
| AC3/AC5 retained seek and range budget | In a current seek, prove a live unchanged SourceBuffer's already-held exact ranges without any new append (and never use the element's aggregate range as an alternative). Check both picture and audio. A second seek at the audio range’s excluded upper endpoint cannot show audio coverage. Use 0, 32, 33 and 128 valid disjoint ranges with long double representations and long opaque scope IDs, inspect the actual encoded line limit and validate each exact sample; do not silently round or drop endpoints. Existing tests cover 129 and inaccessible native ranges. |

## Rules and exit

Each new test is marked with its AC and red on the baseline at a diagnostic assertion after the observable owner scene has been established; syntax, import, fixture, timeout and network failures are not evidence. Deterministic clock and local fakes only. Use bounded tests and observe callbacks or explicitly advanced cut points without sleeps. Mutations against the candidate run in a fresh isolated test-writer pass. Cases for off-path policy, real network and HA behavior are deliberately excluded from this local test.
