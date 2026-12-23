# Proposal: a seek of a stopped picture ends on its frame

Issue: torrent-tv/meta#247, "How it is solved" item 9 and AC-23, AC-24, AC-25, found by AC-22 on the Home Assistant host.
Code anchors: `#holdSeekUntilReady` and the `APP_EVENTS.SIGNAL` listener in `public/components/loading/loading.js`,
`public/domain/playback-intent.js`.

## Why

A seek while the viewer has paused held the page in `SWITCHING` for ever. The seek hold ends only on a forecast with
`ready: true` (`loading.js`, the `release` verdict of `readinessVerdict` in `public/domain/readiness-gate.js`), and the proxy
gives no forecast to a paused viewer: it answers `viewer-not-waiting` (proxy `Viewer.js:858`, `ViewerRequests.js:883-893`, as
item 9 of the issue cites them). The page owns the fact "a seek of a stopped picture is done".

## What changes

- `public/domain/playback-intent.js`: `pausedSeekDone(video)` is true only when the viewer has stopped the element
  (`viewerHasStopped`), it is not seeking and `readyState >= HTMLMediaElement.HAVE_CURRENT_DATA`; false for any value that is
  not a video element.
- `public/components/loading/loading.js`, `#holdSeekUntilReady`: at the top of each pass, before the progress read, and after
  each wait for media, the hold ends when `pausedSeekDone` holds for the seek that still holds the picture. The page logs
  `seek hold released: viewer paused, frame shown at <t>s ahead=<a>s` and marks that a play from this position waits for the
  forecast (`#playAwaitsForecast`, the playback epoch). `SWITCH_FINISHED` lands in `PAUSED` through the machine's existing
  guard. The mark is cleared on a release by a `ready: true` forecast, on every new seek hold and on a new playback.
- `loading.js`, the `APP_EVENTS.SIGNAL` listener: on `RESUMED` while the mark names the current playback and playback is live,
  the page takes a seek hold in the same synchronous dispatch, logs `play after a paused seek: picture held until the forecast
  at <t>s`, clears the mark, reports at once and runs the seek hold. The state is `SWITCHING` when the player reads
  `acceptsPlaybackInput`, so the element's play is prevented; the hold ends on `ready: true` and the state goes to `ADVANCING`.
- Spec `readiness-gate`: the requirement of the one readiness verdict names the release on the frame as its one exception; a
  new requirement with the scenarios of AC-23, AC-24 and AC-25.
- A changeset (`fix`).

## Out of scope

- The proxy's answers to a paused viewer.
- The `encoder-run-stopped` hold after a play in the AC-22 run (torrent-tv/meta#535).
