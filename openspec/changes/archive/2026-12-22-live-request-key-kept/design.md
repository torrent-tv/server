# Design: live-request-key-kept (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Code anchors are server `origin/main` 5fb8a0d; re-locate by name.

## 1. Facts

1. `public/domain/request-demand.js` `open` (`:60-76`): `#forget(now)`, then `attempt = (#attempts.get(key) ?? 0) + 1`,
   delete and re-set the key (insertion order), `if (#attempts.size > MAX_ENTRIES) #dropKey(key)`, then the record is pushed.
2. `#dropKey(newest)` (`:147-156`): drops the oldest key with no record (`!live.has(key)`); only when every key has a record,
   drops the oldest key and sets `#identityCut`.
3. `#forget(now)` (`:159-161`): removes closed records older than `SAMPLE_WINDOW_MS`; keys are not touched.
4. `snapshot` (`:103-127`): `cut = { open, closed, identity }`; `identity` is reported once and cleared; `#sayCut` logs
   the edges (`:130-143`), including `ids may repeat: a live key was dropped`.
5. Open records are not bounded by the window (an open request stays until closed); closed records live `SAMPLE_WINDOW_MS`.
6. Tests carrying the field: `test/request-demand.test.js` (`NO_CUT` at `:6`, the identity cases at `:191-221` and `:296-304`),
   `test/net-report-request-demand.test.js` (`LEDGER.cut`), `test/proxy-transport-request-demand.test.js` (`cut:`);
   `git grep -n 'identity' -- test public` finds the rest (several hits are other uses of the word).

## 2. Decisions

1. `#forget(now)` ends with: build `live = new Set(records.map(record => record.key))` and delete every `#attempts` key not in
   it. A key lives exactly as long as a record of it does, so the map is bounded by the records, which the window bounds;
   no number is chosen. `open` does not test the size of `#attempts`.
2. Remove `#dropKey`, `#identityCut`, `said.identity`, the `identity` member of `cut`, the line of `#sayCut` that warns
   "ids may repeat", and the `identity` parts of the JSDoc of `snapshot`. `cut` is `{ open, closed }`.
3. The re-insert-last comment ("so the oldest key is dropped first") goes with it: the insertion order no longer decides
   anything, so `open` does `#attempts.set(key, attempt)`.
4. Tests: every `cut` expectation drops `identity`; the case that expected `identity: true` becomes AC-42.
5. `openspec/changes/request-demand-report/`: replace the identity cut by this rule in the places of the proposal (the
   S-AC-4 row, `specs/request-demand-telemetry/spec.md` scenario "The identity cut" and the console line, `design.md`
   sections that describe `cut`).

## 3. Order and pairing

Third server commit. Merges after the add-on release carrying proxy `identity-cut-removed` (AC-43), which accepts a `cut`
with and without `identity`.

## 4. Docs and log

1. `docs/layout.md:32-37` does not list the field: no change. Proxy docs are changed in the proxy commit.
2. Log: the line `ids may repeat: a live key was dropped` ceases to exist; the field reading of AC-35 (1) is 0
   `request-demand-invalid` after the encode-rate line and 0 `ids may repeat` lines in the client log.
