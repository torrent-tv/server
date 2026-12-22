# Proposal: the page names the audio stream's waits

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9, round 3). Paired proxy change:
`proxy/openspec/changes/audio-waits-placed` (AC-36; this change merges after the add-on release carrying it). Diagnosis:
meta `research/diagnosis-ttv239-ac9-round3-2026-12-22.md` (fact F2.1, analysis A2.1). Code anchors are server
`origin/main` 5fb8a0d.

## Why

Field check of 2026-12-22: the forecast said `delaySeconds: null`, reason `request-release-unavailable`, at 11:32:07.383 with
the stream state `OTHER` (`{state:"OTHER", segment:0, sn:0, openIndex:null, heldTestIndex:0}`), and the page showed
"Required playback measurements are unavailable".

`inFlightStreamsOf` sends the hls.js stream state by name only when it is in `WIRE_STATES`
(`public/domain/request-demand.js:17`: STOPPED, IDLE, FRAG_LOADING, PARSING, PARSED, ENDED, ERROR, WAITING_LEVEL); any other
is sent as `OTHER`. The set was written for the main stream's states. hls.js 1.7.5 gives the audio stream two more
(`src/controller/audio-stream-controller.ts:259-275`, `:685-701`): `WAITING_TRACK` and `WAITING_INIT_PTS`, the latter when an
audio fragment's bytes arrived before the picture's first timestamps (CL1: audio `segment-00000.mp4` delivered 11:32:05.516,
video 11:32:06.761). The proxy cannot place a stream it is told is `OTHER`.

Assumption (not a fact): the state at 11:32:07.383 was `WAITING_INIT_PTS`. After this change the page says it by name and
the field log settles it.

## What changes

- `public/domain/request-demand.js`: `WIRE_STATES` gains `WAITING_INIT_PTS` and `WAITING_TRACK`; any other name is still sent
  as `OTHER`.
- `docs/layout.md` states the wire set; a changeset (`fix`).

## Out of scope

- `KEY_LOADING` and `FRAG_LOADING_WAITING_RETRY`: not seen in the field logs of this task; they stay `OTHER`.
- Placing the states: the proxy change.
