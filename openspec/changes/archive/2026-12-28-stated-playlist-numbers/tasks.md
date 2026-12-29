# Tasks

- [x] 1. Test plan and failing tests for AC1, AC2 and AC3 (test writer).
- [x] 2. `public/domain/proxy-playlist.js`: `playlistRefusal`, `LONGEST_TIMER_SECONDS`.
- [x] 3. `public/domain/proxy-fragment.js`: `fragmentRefusal`.
- [x] 4. `public/domain/webrtc-hls-loader.js`: both checks, the refusal, its log line.
- [x] 5. `utils/hls-js-file.js`: `boundUnitReads`; `server.js` answers `/vendor/hls.min.js` with it.
- [x] 6. `public/domain/torrent-session.js`: `nextAskMs` and the named 3000 ms.
- [x] 7. `public/components/loading/loading.js`: a player that cannot continue ends the opening.
- [x] 8. `README.md` (table of `public/domain`, the served hls.js), `docs/layout.md`, changeset, archive of this change.
- [x] 9. Test plan and failing tests for the added rules: the lines that begin with "Test:" in `design.md` (AC1, AC2; test writer).
- [x] 10. `public/domain/proxy-playlist.js`: the form of the lines, and no tag in the middle of one (`design.md`, section 1).
- [x] 11. `public/domain/proxy-fragment.js`: rule 5, the base of `tfhd` (section 3).
- [x] 12. `utils/hls-js-file.js`: the edits of section 5, those for the captions included, the comment at the end of the file; `README.md` names them; the changeset.
- [x] 13. `public/domain/hls-player.js`: the ID3 and `emsg` cue settings; `enableCEA708Captions` is not set (section 5).
- [ ] 14. Release; on https://webauth.courses the served `hls.min.js` has the edit, and a film opens, plays and seeks through the Home Assistant
  proxy, in fMP4 and in MPEG-TS, with no `refused` line in the log (AC5).
