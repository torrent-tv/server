# Tasks: The page joins the frames of a long store event (server)

Issue torrent-tv/meta#574, stage 4. One commit (changeset `patch`), after `advice-and-sessions-from-store` and in its pull request; it builds, runs and passes `bash scripts/check.sh all`. No test starts a torrent.

- [x] 1.1 `public/domain/framed-events.js`, as in Design. AC 4.1.
- [x] 1.2 `public/domain/webrtc-proxy.js`: `#dispatchText`, the bit, the object of the control channel, `material.sync`. AC 4.1.
- [x] 1.3 `README.md:250-273`: `material.sync` in the event table; bit 1. AC 4.1.
- [x] 1.4 `public/domain/viewing-store.js`: `receive` takes `viewing.sync` only, as in Design. AC 4.1.
- [x] 1.5 This change is archived in the same commit.

## Tests that change

`webrtc-proxy-contract.test.js` (a flag other than the known ones). New: `framed-events.test.js`; `fixtures/viewing-network.js` carries frames.

## Acceptance

| AC 4.1 | Check |
|---|---|
| 3 000 cues of 60 characters arrive whole | the writer of the contract with 3 000 cues, its text cut into frames of 65 536 bytes: the event given on equals the one written |
| A second framed event begun before the first ended | refused with one line; the first arrives whole; a third after it as well |
| One above the limit | refused with one line, its later frames ignored, the next event read |
| A frame of the body of an answer between them | the answer is settled as before |
| A `seekAnswer` between two frames | the wait for it ends before the last frame |
| The channel ends in between | nothing is given on, and the next connection begins empty |
| Bit 1 on the media channel; flag 4 | `reason=frame` |
