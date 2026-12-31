# Design: A seek in a film from its web seed ends

**Cause.** The seek hold (`#holdSeekUntilReady`) asks the film's session on the proxy for a forecast. A film from its web seed has no session, so `fetchActiveTranscodeProgress` gives null without a request, `readinessVerdict` answers `wait` with `forecast-missing`, and the hold asks again, without an end.

**Where it is decided.** `#moveToPosition` is the one place where a seek takes the hold. It takes none now when the film plays from its web seed. A play from a paused place takes one too, but only after a hold that ended on its frame (`#playAwaitsForecast`), so it follows from the same decision.

**How the page knows.** `#playsFromWebSeed`: the element has an `http(s)` address of its own. The loss of a connection asks the same (`2026-12-31-web-seed-outlives-proxy`), so there is one answer to it.

**What shows the wait instead.** The element. While it has no picture of the new place, the state is `STALLED` with the notice over the picture, as for any stop of the picture, and it ends with the picture.

**Start and resume.** Neither waits for a forecast: such a film starts when the element has a picture (`#ensureVideoReady`), and its resume is a move of the page, which is no seek (`viewer-intents`, "Only the viewer's decision is a seek").

Not chosen: to let `readinessVerdict` release on a missing forecast. For a film of the proxy a missing forecast does not allow playback, at the start and after a seek.

The log says `no seek hold: the film plays from its web seed` after `seek intent`.

## Test plan

- **Scope and risk.** A move within a film the browser reads from its web seed. High risk: a film that stands still for good after a seek, and a film of the proxy that starts before its forecast. Out of scope: how a browser decides that it can play.
- **Level and command.** Integration, the whole page over fakes and a clock the test moves: `env -C <worktree> timeout 60 node --test test/web-seed-seek.test.js`.
- **The fake element.** It seeks by the steps of the HTML standard ("Seeking", "Ready states"), which Chromium follows also for a place it holds: `seeking`, and `waiting` if it played, with `readyState` 1; once the data is there `timeupdate`, `seeked`, `canplay`, `playing` if it is not paused, and `canplaythrough`. A `play()` without data says `waiting`.
- **Positive.** Forward and back with a live connection, with none, and with a proxy that came after a loss, each by the player's control and by the browser's own.
- **Timing.** Two seeks 0, 100 and 1000 ms apart, a second seek while the element waits for the first place, data that comes 5 s late, a connection lost in that wait, and data that runs out with no seek.
- **Paused.** The film stays paused at the new place, with the waiting notice while the data is not there, and plays on when the viewer says so.
- **Start.** At a place from the address, by Retry where the film failed, and with a seek while it is still opening.
- **Boundaries.** The first file of a release (index 0), and an `http:` address.
- **What stays.** Three films of the proxy, by both controls: held while the forecast is not ready though the element could play. A `blob:` address that names an `https:` origin is no web seed.
- **Log.** One line for each seek of such a film, none for a film of the proxy.
- **Exit.** The tests of the file pass, and those of every other file that uses the fake element.
