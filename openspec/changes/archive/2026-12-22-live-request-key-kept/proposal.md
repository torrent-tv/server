# Proposal: a request keeps its number while it is in the report window

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9, round 3). Paired proxy change:
`proxy/openspec/changes/identity-cut-removed` (AC-43; it merges and ships FIRST, this change after the add-on release
carrying it). Diagnosis: meta `research/diagnosis-ttv239-ac9-round3-2026-12-22.md` (fact F2.4, analysis A2.4). Code
anchors are server `origin/main` 5fb8a0d.

## Why

Field check of 2026-12-22: two `playback readiness` lines (11:40:30.252, 11:40:31.724) say `delaySeconds: null`, reason
`request-demand-invalid`, detail `identity-cut`. Client log 2: 11:40:16.691 `closed list cut: dropped=1 kept=64
window=30000ms`, 11:40:29.478 `ids may repeat: a live key was dropped`.

The ledger numbers requests per `method path` key (`public/domain/request-demand.js` `#attempts`) and bounded the map at
`MAX_ENTRIES` = 64 keys (`:13`, `:67`). Segment file names are distinct keys, two per piece, so at a start more than 64
keys have a record in the 30 s window (`SAMPLE_WINDOW_MS`, `public/domain/fragment-service.js:5`). `#dropKey` (`:147-156`)
then drops a key that is live and sets `cut.identity`, because its next request could repeat an id; the proxy refuses such a
report (`services/viewer/request-demand.js:405`).

The cap is a chosen number (the file's own comment: "memory and wire bound only") below the window's own bound: the keys
that matter are the keys with a record in the window, and nothing else needs a number. A key with no record left in the
window can be forgotten without a trace (its next attempt cannot repeat an id that is reported); a key with a record must
not be.

## What changes

- `public/domain/request-demand.js`: `#attempts` is cleaned in `#forget`: a key with no record left (open or in the window)
  is removed; `open` no longer bounds the map and `#dropKey`, `#identityCut`, `said.identity` and the warning
  "ids may repeat" are removed.
- The snapshot's `cut` is `{ open, closed }`; `MAX_ENTRIES` still bounds the two lists (`cut` counts what each dropped).
- The open OpenSpec change `request-demand-report` (the identity cut: `specs/request-demand-telemetry/spec.md:58-67`, `:87`,
  `tasks.md:20`, `design.md:53`, `:66`, `:90`, `:174`) and every test that carries `cut.identity` are changed in the same
  commit.
- A changeset (`fix`).

## Order (differs from the diagnosis)

The diagnosis says the proxy's refusal is removed after this change. The proxy's `cutOf` requires `cut.identity` to be a
boolean and drops a report that lacks it (`services/viewer/request-demand.js:50-52`, `:115`), so a page that stops sending
the field is dropped whole by the proxy until `identity-cut-removed` is live. This change therefore merges after the add-on
release carrying that one.

## Out of scope

- The size bounds of the two lists (`MAX_ENTRIES`, `cut.open`, `cut.closed`): unchanged.
