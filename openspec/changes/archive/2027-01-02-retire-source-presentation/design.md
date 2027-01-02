# Source retirement and playback presentation

## Evidence

- torrent-tv/meta#627 capture: prior log lines 499–501 show a selected Russian
  sidecar, line 666 shows CLOSED, and line 674 shows SOURCE_OPENED on the same
  page. Replacement lines 139/141 show the first advancing audio-ready frame
  at media time 0.033333 s. None of the replacement's 578 lines records subtitle
  loading, modes or selection. The logs do not establish which time element
  was stale or how the old subtitle remained visible.
- `public/components/loading/loading.js`, `#onAppReset` and `#stopPlayback`:
  the existing picker reset stops playback, removes video `src`, calls
  `load()`, closes the application state and resets source facts. Source
  replacement by the source entry also uses the existing close/open edges
  (`public/components/torrent-tv/torrent-tv.js`, `#openSource`).
- `public/index.html` shows elapsed time and duration through
  `media-time-display`. Its seek range also has a preview time, so record
  which visible text is stale. In pinned `media-chrome` 4.19.5,
  `dist/media-store/state-mediator.js` recomputes current time for
  `timeupdate`, `loadedmetadata` and `seeking`. Its duration and seekable
  state also observe `emptied`. Clearing the media and refreshing the
  control's time have different event boundaries. This explains a possible
  stale elapsed value at retirement. It does not explain a value surviving
  the new media's advancing time updates without further evidence.
- `public/components/loading/SubtitlePlayback.js`, `reset` and `clear`:
  resetting advances the subtitle epoch, aborts work, removes the track
  elements and empties the menu. It does not explicitly disable showing native
  tracks before removal. `#loadProvider`'s `takeOut` explicitly disables
  before removing a track and documents why. The existing external subtitle
  load checks the epoch after reading its response body. Test the detached
  track mode and active cues, as well as late completion.

## Ownership and change points

Keep the close/open transitions in the existing application state machine.
Source retirement belongs to Loading's existing source lifecycle. Use Player's
source-reset presentation path for the time controls, including the visible
elapsed value and any source-derived duration or seek preview shown by the
reproduction. Keep the HTML media element as the owner of the current
position. Retire the display even if queued media events have not arrived, and
restore normal updates from the new media. Preserve time on pause, buffering
and same-source seek.

Retire native subtitle presentation in `SubtitlePlayback.clear()`, where
tracks and pending work are owned. Make the outgoing track ineligible to render
before removing it and keep the epoch/abort checks at asynchronous publication
points. `SubtitlePlayback.reset()` also forgets the retired source's
preference. Preserve the existing use of `clear()` to carry the viewer's choice
between files of the same source. Record retirement through an existing player
or subtitle log path, with enough state to distinguish it from a new source's
first presentation.

Loading empties the video after releasing playback on close. When opening a
fresh parsed torrent or magnet, it empties the video if a source URL remains
after hls.js teardown, as it can with direct and native playback.
When replacement closes the old source, Player empties the video as it
leaves the player view, before the queued source task announces its
selection. Player refreshes its controls there and in its source-reset
handler. The pinned media store reads the video through its options update
and clears its own seek preview state. The `player time controls reset` log
records the elapsed time and duration at this
boundary. Media notifications continue to make the store read the video's
current state. Subtitle teardown invalidates the epoch and disables each
track element's native text track before removal.

## Deterministic check

Build on `test/fixtures/viewing-page.js` and `test/fixtures/viewing-network.js`
(`ViewingPage` and `ProxyProcess`) with distinct registered source keys and
reused file indexes. Feed fake parsed torrent input through
`TORRENT_EVENTS.FILE_DETAILS_READY` and fake the transport and HLS media
boundary. Serve A's selected sidecar and hold another subtitle response body.
Confirm that A's actual advancing clock and showing cue reach presentation,
activate the Player close action, then open B with distinct time and duration
and no subtitle plan. Assert immediate retirement before B is ready, and assert
B's position after the production first advancing audio-ready frame detector
confirms B. Release A's old response after B is playing even if the fake
ignores cancellation. Assert that A's track and cues stay retired and no old
menu entry or old time returns. A separate B run with its own sidecar proves
new cues are still permitted. Deliver a delayed outgoing media notification
with the current element still belonging to B and assert that it cannot restore
A's time. Do not write an old numeric value to B's video element.

Use the pinned media-chrome component or its actual state contract for the time
assertion, and record the real control and native track behavior in Chrome
Canary. A fake that assumes which values survive `load()` cannot establish the
reported browser symptom. Record currentTime, duration, seekable bounds,
rendered time text, track modes and active cues at each edge. If the two stale
presentations cannot both be reproduced, report which assertions fail on the
base version. A cleared menu alone does not establish cleared native cues.

After publication, verify the released server version and run the same-page
sequence on the Home Assistant host when using real sources. Collect browser
and proxy logs for the same window and verify browser presentation at close,
at the replacement's first advancing frame, and while it advances.
