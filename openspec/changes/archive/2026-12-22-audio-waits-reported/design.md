# Design: audio-waits-reported (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Code anchors are server `origin/main` 5fb8a0d; re-locate by name.

## 1. Facts

1. `public/domain/request-demand.js:17` `WIRE_STATES`; `streamOf` (`:169-180`): `state = WIRE_STATES.has(entry.state) ?
   entry.state : "OTHER"`; `stoppedFor` only on `STOPPED`.
2. `test/hls-request-streams.test.js:23` lists the eight names that are sent as they are; `:31-37` expects
   `KEY_LOADING`, `WAITING_TRACK`, `WAITING_INIT_PTS`, `FRAG_LOADING_WAITING_RETRY` and `NOT_A_STATE` as `OTHER`.
3. hls.js 1.7.5 (`package.json:31`), `src/controller/base-stream-controller.ts:80-93` `State`; `inFlightFrag` is
   `{ frag: this.fragCurrent, state }` (`:255-257`), and `fragCurrent` is cleared only at `:194`, `:2364`, `:2398`, `:2777`, so
   in `WAITING_INIT_PTS` the entry keeps `frag.sn`.
4. The proxy keeps a name only when its `STATES` lists it (`services/viewer/request-demand.js:31`); proxy change
   `audio-waits-placed` adds these two.

## 2. Decisions

1. `WIRE_STATES` gains `"WAITING_INIT_PTS"` and `"WAITING_TRACK"`; the comment above it ("the hls.js stream states the wire
   names") says they are the audio stream's waits.
2. The sent entry is unchanged otherwise: `sn` from `frag.sn`, `releasedAgeMs` from `frag.stats.loading.start`; no new field.
3. The existing test of fact 2 changes: `WAITING_TRACK` and `WAITING_INIT_PTS` move to the list sent as they are (AC-37);
   `KEY_LOADING`, `FRAG_LOADING_WAITING_RETRY` and `NOT_A_STATE` stay `OTHER`.

## 3. Order and pairing

Second server commit. Merges after the add-on release that carries proxy `audio-waits-placed` (`AGENTS.md`, "Process" rule 3):
until then the proxy reads the new names as `OTHER`, so nothing breaks, nothing improves.

## 4. Docs and log

1. `docs/layout.md:32-37`: add the two names to the stream states the page sends.
2. Log: the proxy's `playback readiness` stream facts print `state`; the field reading of AC-35 (1) is the audio stream fact
   of the first readiness line after the audio fragment, with its state named.
