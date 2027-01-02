# Tasks

- [x] Reproduce the same-page close/open with deterministic source and media
  fixtures. Record failing assertions on the base version.
- [x] Retire time and subtitle presentation through the existing source
  lifecycle, and keep late updates scoped to their original source.
- [ ] Run the targeted regression and the required checks, publish the fix,
  and verify the reported transition on the released version.

## Test plan

1. **Scope and risk.** The Player's rendered time and seek controls and
   Loading's subtitle ownership are high risk because the same video element
   serves consecutive sources. Cover the Player and the subtitle teardown
   through the close/reset and open paths, including an outgoing track with
   cues and work still pending. Leave torrent parsing, proxy selection and
   codec negotiation out of scope. Their boundaries supply parsed source
   details and synthetic playback plans.
2. **Types and levels.** Run the page integration tests with
   `node --test test/source-presentation.test.js`. They use the production
   Player, source lifecycle and pinned media store. The close time and track
   cases cover acceptance criteria 1 and 3. The late subtitle case covers
   acceptance criteria 2 and 3. Check native video and time text in Chrome Canary using
   synthetic video and cues. Verify the same sequence after publication on
   the Home Assistant host using the existing field-check procedure.
3. **Cases.** Move A to a positive position with an available duration and
   choose its sidecar. Close A, which leaves no media at the boundary. Open B
   at its beginning, using the same file index but a distinct source key and
   duration. Wait for the first advancing frame. Verify B both with an empty
   subtitle plan and with its own single sidecar. When an outgoing subtitle
   response body and an outgoing media notification complete, verify that
   neither restores A's presentation. Same-source seek and pause remain
   covered by the existing player tests.
4. **Rules and exit.** The new assertions expect outgoing time to be
   retired even before queued browser notifications, and an outgoing native
   track to be disabled when it leaves the video. Separately exercise the
   existing late-result guard and the replacement's positive publication as
   passing controls. The page uses mocked timers and in-memory network and
   media boundaries. The late subtitle check delays the already-buffered
   response's real body read. Withholding data-channel frames would keep
   `fetch()` pending, leaving the post-fetch epoch check untested. No torrent
   is started. The release checks run
   `scripts/check.sh all` through the repository's workflow.

   Base result from the targeted command: the close left time at
   `0:25 / 1:36` and the detached track in `showing` mode. The replacement
   time, empty subtitle plan and held subtitle body controls passed.

   Chrome Canary 162.0.8246.0 with the real Player and subtitle teardown,
   synthetic media and pinned media-chrome: `0:02 / 0:08` and one active
   sidecar cue before close. At close the native elapsed time was zero,
   duration unknown and seekable empty. The display kept `0:02 / 0:08`
   and then `0:02 / 0:00` at the native `emptied` event. The detached
   sidecar kept `showing` mode but had no active cues. The replacement
   showed `0:00 / 0:04` at its first advancing audio-decoded frame
   (0.266667 s) and after a delayed time notification. This setup
   reproduced the stale elapsed time at retirement and the detached
   mode, with no stale cue or elapsed text at the replacement frame.
