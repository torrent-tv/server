# Tasks

- [x] Write the test plan and failing AC1–AC3 regression tests (test writer).
- [x] Implement direct copy in the existing player and remove the obsolete
  menu, copied styling and timer; preserve source reset and URL receiver.
- [x] Demonstrate the new or changed tests kill the relevant mutations (test writer).
- [x] Archive this change and add the server patch changeset.
- [ ] Full required checks and independent review.
- [ ] Verify the deployed version and direct copy using a synthetic browser
  check without a real torrent (AC4).

## Test plan

### Scope and risk

- `public/components/player/player.js`: high risk at the clipboard/source
  boundary; unit tests in `test/player-share.test.js` exercise the public
  source events and share button click with a fake DOM and clipboard.
- `public/index.html` and `public/components/player/player.css`: low risk,
  native control semantics, no obsolete menu or copied styling; static tests
  in `test/player-share.test.js` plus the synthetic browser check.
- `test/player-reset.test.js` retains the source-control reset regressions
  except the obsolete share-menu assertion; the share-specific reset coverage
  uses the actual click and clipboard boundary instead.
- Loading's base URL builder, URL receiver, other controls, state machine,
  proxy and transport are unchanged; no real torrent or playback integration
  is needed. The test URL is synthetic data only.

### Types and levels

Unit/static (AC1–AC3): `node --test test/player-share.test.js test/player-reset.test.js`.
AC4: on the deployed version, check the browser's `window.env.version`,
  then supply a synthetic share URL and position to the player. Activate the
  native button by click, Space and Enter, inspect the copied text, repeat at a
  second position, verify no menu or changed visual feedback, and reset the
  source. Pass if the deployed release behaves as AC1–AC3 require. Mute by
  default; no real torrent. This browser check covers browser-native activation
  and accessibility not modeled by the Node fake.

### Cases

- AC1: source, selected file and work/episode query parameters survive unchanged;
  a fractional second is floored, a later click reads the new position, and
  each click performs exactly one synchronous clipboard invocation. No state
  or media intent event, play, pause or seek is emitted.
- AC1: zero, 0.99, one second, NaN and infinity; guard against bogus and
  off-by-one positions. A source URL with no existing query exercises the
  separator boundary.
- AC2: no menu opening, no feedback class, no timer scheduled, stable accessible
  name after two successful writes; success is logged without exposing the link. The markup keeps the native button and
  current-time name but removes menu choices and menu ARIA. The shared button
  retains hover and focus-visible styling without copied/menu CSS.
- AC3: missing/empty/non-string source is hidden and cannot copy; each source-reset event
  clears the previous link, even when some old media position remains;
  replacement source copies its own time. A rejected write logs a warning;
  the next activation still works with no feedback state. A pending write
  completing after reset cannot change the replacement button's presentation.
- No real permission prompt, device, timer delay or torrent is used in unit
  tests; clipboard success/failure are injected. The synthetic browser check
  covers physical activation separately. Activation key isolation for Space and
  Enter is also checked with the unit fixture.

### Rules and exit

Run the exact targeted command above with the new tests marked todo. On the
base, AC1 fails because activation opens the old menu instead of writing to
the clipboard; AC2 fails because the menu opens or the obsolete markup/CSS is
present; AC3 fails because a valid activation after reset/rejection cannot
write directly, or a pending direct write cannot begin. Existing reset tests
remain green. The static import graph of the two test files terminates in
player/shared/domain helpers, not loading or transport; no torrent entry point
executes. Tests use synthetic media and clipboard values, bounded runner
timeouts and promise completion instead of real waiting.

Relevant mutants: drop currentTime, ceil/round instead of floor, keep first
position, duplicate writes, strip query identity, mishandle zero/unavailable
time or URL separator, emit play/pause/seek intent, restore menu/feedback
or change the name, omit success logging or log the source URL, skip source guard/reset/hide, copy the old source, omit
rejection logging or allow late feedback. Kill these with the corresponding
cases; mark equivalent mutants only with the reason. Exit: `npm test` (CI
full required checks; do not duplicate that work locally).
