# Proposal: Each event of the page has a name and a listener

Issue torrent-tv/meta#574, stage 7 "Inside the programs", the server repository's part.

## Why

`PLAYER_EVENTS.DECLARED_TRACKS` is dispatched (`domain/torrent-session.js`) and listened to (`player.js`) but is not in the registry `public/shared/events.js`: the event goes under the name `undefined` and arrives by chance. Three names of the registry are dead: `PLAYER:SHOW` is neither dispatched nor heard, `PLAYER:FOCUS_PLAYLIST_TOGGLE` is heard and never dispatched, `PLAYER:SET_BUFFERING` is dispatched and never heard. The notice of a wait is drawn from the state and from `WAITING:STEP`.

## What Changes

- `PLAYER_EVENTS.DECLARED_TRACKS` is `PLAYER:DECLARED_TRACKS`, with `{ video: boolean, audio: boolean }`.
- The three dead events go, with the listener of the second and the dispatch of the third.
- `PLAYER:FIRST_FRAME` stays: the tests hear it, and `docs/layout.md` describes it. `APP:PLAY_AWAITS_FORECAST` stays: it is the value of a question on `APP:SIGNAL`.

## Test plan

- Scope: `public/shared/events.js` and each place that dispatches or hears one of its events. Low risk.
- Unit: `timeout 60 node --test test/page-events-named.test.js`. Positive: the page's code uses only registered names. Negative: a registered name nobody dispatches, or nobody hears. A name built at run time is not found; there is none.
- `test/fixtures/viewing-page.js` takes the notice of a wait from `APP:SIGNAL` and `WAITING:STEP`, which stay. Its tests pass before and after.
- Exit: each marked test names the events above before the change; `npm test` passes after it.
