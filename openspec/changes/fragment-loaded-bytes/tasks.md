# Tasks: fragment-loaded-bytes (torrent-tv/meta#260, parent #185)

Branch `fix/ttv-260-fragment-loaded-bytes`. Pass/fail command: `npm test` in the
server (lint plus `node --test`).

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| F-AC-1 | At `FRAG_LOADED`, `observeHlsFragmentService` takes a fragment sample's `bytes` from `data.frag.stats.loaded`, not from `data.payload`: an event whose payload is a zero-length buffer and whose `stats.loaded` is N records bytes N, and the snapshot returns N on the sample. | unit, `test/append-service.test.js` |
| F-AC-2 | A fragment whose `stats.loaded` is not a positive safe integer (0, missing, negative, non-integer, not a number, above the safe range, or no `stats` at all) is not recorded, whatever its payload holds. | unit, same file |
| F-AC-3 | Changeset present; `npm test` exits 0. | CI, review |

## Tasks

1. [ ] Test writer (fresh): test plan below, tests for F-AC-1, F-AC-2 marked `todo`, failing for their reason; commit `test(fragment): check F-AC-1 F-AC-2 fragment loaded bytes #ttv-260`.
2. [ ] Implementer (fresh): design; F-AC-3; `npm test` exits 0.
3. [ ] Reviewer approves; CI green; merge by rebase after the add-on with the paired proxy is released.

## Test plan

### 1. Scope and risk

1. Files in scope: `public/domain/fragment-service.js`
   (`observeHlsFragmentService` `onLoaded`), covered by
   `test/append-service.test.js` (the file already holds the fragment-service
   tests).
2. Out of scope: `append-service.js`, `hls-player.js` (wires the observer,
   unchanged), the net report that carries the snapshot (unchanged), and hls.js
   itself (the cause is recorded in the design).
3. Risk areas and depth:
   1. Fragment telemetry (high: with no sample the proxy's browser-processing
      forecast has no data). Every positive, negative and boundary case of
      part 3.
   2. Other sample fields (identity, event marks, parse time): low; the
      positive case asserts the whole sample.

### 2. Types and levels

All unit, `node:test`, the module with the fake hls.js event emitter (`Events`
of the test file) and an injected clock:
`node --test test/append-service.test.js`. No integration level: the value is
copied from an hls.js event; the field run on the Home Assistant host is the
end-to-end check (proxy change).

| AC | level | tests |
|---|---|---|
| F-AC-1 | unit | "a fragment loaded with a detached payload records the loader's byte count as its bytes"; "a fragment's bytes are the loader's byte count, not the payload's length" |
| F-AC-2 | unit | "a fragment whose loader byte count is zero records no sample"; "a fragment without a loader byte count records no sample"; "a fragment whose loader byte count is not a positive safe integer records no sample" |
| F-AC-3 | CI, review | not a test of this plan |

### 3. Case coverage

1. Positive: payload `new ArrayBuffer(0)` (a detached buffer reads the same),
   `stats.loaded` 64 gives bytes 64 and the sample is otherwise as today; a
   payload of 10 bytes with `stats.loaded` 64 gives 64.
2. Negative: `stats.loaded` 0 with a non-empty payload; `stats` absent;
   `stats` without `loaded`; -1, `NaN`, `Infinity`, 1.5, "64".
3. Boundary: `stats.loaded` 1 records; `Number.MAX_SAFE_INTEGER` records;
   `Number.MAX_SAFE_INTEGER + 1` does not.
4. Not covered: the snapshot window cut and the identity fields (unchanged,
   covered by the existing tests).

The three existing tests that emitted `payload` as the size (the first two
fragment tests and the one for parts of one fragment) also give
`frag.stats.loaded` equal to that size, with the payload unchanged, so they
pass before and after the fix.

### 4. Rules and exit

1. Before the code, every new test fails under `node --test
   test/append-service.test.js` (results recorded by the test writer in the
   test commit message).
2. Deterministic: injected clock (`now`, `snapshot(at)`); no timers, no network.
3. Nothing in these tests can block; no bound is needed.
4. Exit: `npm test` in the server (lint plus `node --test`).
