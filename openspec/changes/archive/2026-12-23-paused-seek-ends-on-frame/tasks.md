# Tasks: paused-seek-ends-on-frame (torrent-tv/meta#247, server)

Branch `fix/ttv-247-paused-seek-ends-on-frame`, one atomic commit with its changeset, from `origin/main` 8fa4377.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-23 | `pausedSeekDone(video)` is true only when the viewer has stopped the element, it is not seeking and `readyState >= HAVE_CURRENT_DATA`; each condition false on its own gives false, and so does a value that is not an element. | unit, `node --test test/paused-seek-done.test.js` |
| AC-24 | The seek hold of a stopped viewer ends on its frame: released once, before the next progress read, one `SWITCH_FINISHED`, the log `seek hold released: viewer paused, frame shown at 8389.0s`, `SWITCHING -> PAUSED`. An element the viewer did not stop keeps the hold. A second seek while paused takes the hold over; the first seek's frame releases nothing. | unit, `node --test test/seek-hold-paused.test.js` |
| AC-25 | A play after a paused seek passes the seek gate: `SWITCHING` when the player reads `acceptsPlaybackInput`, the element's play prevented, in both orders of the two `SIGNAL` listeners; the log `play after a paused seek: picture held until the forecast at 8389.0s`; `ready:false` keeps the hold, `ready:true` releases it, `SWITCHING -> ADVANCING`. A play from `PAUSED` without a seek, or after a hold that ended on `release`, goes `PAUSED -> ADVANCING` with no hold. | unit, `node --test test/seek-hold-paused.test.js` |

## Tasks

1. [x] Test writer: this change and the tests below, marked `todo`, in a commit of their own.
2. [x] Implementer: `pausedSeekDone`, the release on the frame in `#holdSeekUntilReady` and its docstring, the hold on a play
   in the `APP_EVENTS.SIGNAL` listener, the search of item 9 step 5 for text that says the seek hold ends only on a forecast,
   this change archived and its changeset (`fix`), folded into one atomic commit.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

The seek hold is run over fakes in `test/seek-hold-paused.test.js`. Three parts of the page are cut out of their sources and
joined through one `document` (an `EventTarget`, which dispatches synchronously as the browser's does) with the production
`signalApp` and `PictureHolds`: from `loading.js` `#holdSeekUntilReady`, `#untilMediaArrivesOr`, `#readProgressInTurn`, the
methods they call and every `document.addEventListener(APP_EVENTS.SIGNAL, ...)` statement; from `torrent-tv.js` `#onSignal`
and `#send` over the production `nextState`; from `player.js` `#onPlaybackRequest`, with `acceptsPlaybackInput` recording the
state it is asked about. The proxy's progress answers, the stats request, the clock and the timers are fakes; the element is a
fake `HTMLVideoElement` (an `EventTarget` with `seeking`, `readyState` and `currentTime` 8389) that fires `seeked` and
`canplay`. No torrent, proxy or network is reached. A play is the player's `mediaplayrequest`; a frame is `seeking = false`,
`readyState = 2`, then `seeked` and `canplay`.

On `origin/main` 8fa4377 every marked case fails; the reason is given per case. The AC-25 cases fail first at the frame of
the paused seek, which never ends the hold on `origin/main` (AC-24). With `pausedSeekDone` and the release on the frame alone
(items 9.1 and 9.2, applied to a scratch copy of the worktree and reverted), cases 9 to 13 still fail for their own reason:
the play reaches `ADVANCING` with no hold (`'ADVANCING' !== 'SWITCHING'` at the player's read, and no forecast asked for).
Case 16 passes there, since it checks the mark cleared by a `ready: true` release (item 9.2). With item 9.3 added too, every
case passes.

`test/paused-seek-done.test.js` (AC-23):

| # | case | marker | fails on `origin/main` because |
|---|---|---|---|
| 1 | an element the viewer stopped, not seeking, `readyState` 2, 3 and 4: true (three cases) | `todo: AC-23` | `intent.pausedSeekDone is not a function` |
| 2 | an element the viewer did not stop: false | `todo: AC-23` | the same |
| 3 | an element the viewer stopped and then played: false | `todo: AC-23` | the same |
| 4 | an element the viewer stopped that is seeking: false; `readyState` 0 and 1: false (three cases) | `todo: AC-23` | the same |
| 5 | `null`, `undefined`, a plain object that looks like a stopped element, a media element that is not a video element: false (four cases) | `todo: AC-23` | the same |

`test/seek-hold-paused.test.js` (AC-24, AC-25):

| # | case | marker | fails on `origin/main` because |
|---|---|---|---|
| 6 | a seek of a stopped picture is released once on its frame, before the next progress read, and lands in PAUSED | `todo: AC-24` | the hold loop does not end on the frame: it asks the forecast again (`the hold loop ended`, `false !== true`) |
| 7 | a seek of a picture the viewer did not stop keeps the hold when its frame is shown | none | passes: today's behaviour, kept |
| 8 | a second seek while paused takes the hold over, the first seek's wake releases nothing, and the second's frame releases it once | `todo: AC-24` | the second seek's frame does not end its hold (`false !== true` at `second.hold.ended`) |
| 9, 10 | a play after a paused seek finds SWITCHING when the player reads it and the element's play is prevented, machine's listener first and page's first | `todo: AC-25` | `the paused seek ended on its frame` fails; with 9.1 and 9.2 alone, `'ADVANCING' !== 'SWITCHING'` |
| 11, 12 | a play after a paused seek stays held on a `ready:false` answer (`encoder-run-stopped`, `minimum-safe-delay`) | `todo: AC-25` | the same first failure; with 9.1 and 9.2 alone, no forecast is asked for (`the hold asked the forecast`) |
| 13 | a play after a paused seek is released by a `ready:true` answer and goes SWITCHING -> ADVANCING | `todo: AC-25` | the same first failure; with 9.1 and 9.2 alone, the state is `ADVANCING` with no hold before the forecast |
| 14 | a play from PAUSED without a seek goes PAUSED -> ADVANCING with no hold | none | passes: today's behaviour, kept |
| 15 | a play after a paused seek that a `ready:true` answer released goes PAUSED -> ADVANCING with no hold | none | passes: today's behaviour, kept |
| 16 | a play after a seek ended on its frame and a later seek ended on a `ready:true` answer goes PAUSED -> ADVANCING with no hold | `todo: AC-25` | `the paused seek ended on its frame` fails |

The `ready:true` case (13) runs in the page's order, the machine's listener first: the application adds its listener in its
constructor and the page adds its own when playback attaches (`#attachPlaybackDiagnostics`). In the other order `RESUMED`
reaches the machine in `SWITCHING`, a self-transition for which `#send` returns false, so `#onSignal` does not commit
`viewerWantsPlayback: true` (`torrent-tv.js`, `#send` and `#onSignal`); seen on `origin/main`, where the release then went
`SWITCHING -> PAUSED`.
