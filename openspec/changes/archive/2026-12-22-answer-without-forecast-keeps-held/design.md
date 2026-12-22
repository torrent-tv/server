# Design: answer-without-forecast-keeps-held (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Code anchors are server `origin/main` 189ded6; re-locate by name.

## 1. Facts

1. Contract: "`forecast-running` and `viewer-not-waiting` are the two answers that carry no forecast" (proxy
   `docs/browser-proxy-contract.md:301`); the stub has `ready: false`, `delaySeconds: null`, `bufferedSeconds: null`,
   `reserveSeconds: null`, `neededSeconds: null`, `preparedSegments: null`, `bufferedAtStartSeconds: null`, `reason`,
   `subtitles`, and no `operations` (`services/server/forecast-stub.js:21-24`).
2. `readinessVerdict` (`public/domain/readiness-gate.js:28-43`) gives `wait` for `ready !== true` whatever the reason (rule 5,
   `:38-40`) and takes `null` and a version other than 1 as `wait` (rules 2 and 3). Its header says the proxy sends `null` for
   a superseded action (`:2-6`).
3. `WaitingModel.update(facts)` (`public/domain/waiting-model.js:11-17`): `if (Object.hasOwn(facts, "playbackReadiness"))` the
   held `#readiness` becomes the given object, or `null` when it is not an object. `reason` is `readiness?.reason ??
   "forecast-not-received"` (`:40`).
4. `#onProxyMeasured` (`public/components/waiting/waiting.js:93-125`): `update` is given `playbackReadiness` only when the
   event has the key (`:99`); `operations` is `readiness?.operations` when the event has the key and the held value otherwise
   (`:114`); `readinessReason: unified.reason` (`:123`).
5. Events with `playbackReadiness`: the first-segment poll and the playlist wait through `#showWaitProgress` →
   `#renderTranscodeProgress` (`public/components/loading/loading.js:6043`) → `#publishTranscodeMeasurements` (`:6072`), the
   pre-buffer wait, and the seek hold (S2.5 in `#holdSeekUntilReady`, `:1394-`). The buffering poll's event has no
   `playbackReadiness` key (`#showBuffering`'s `poll`, `:1223`). `loading.js` also keeps its own `WaitingModel`
   (`#waitingModel`, `:1785`), updated at `:6053` (`#renderTranscodeProgress`), at S2.4 of the seek hold (`:1443`) and at C1.3
   of the pre-buffer wait (`:5851`); it gets the same `update` rule.
6. Field: diagnosis case 2, facts 3 to 5: proxy 14:40:06.634/.720/.723, page `seek hold: waiting ahead=0.0s delay=unknown
   reason=forecast-running` 14:40:06.751, samples 14:40:05.802 (output path lines, "has not been confirmed"), 14:40:06.804 to
   14:40:08.812 (no output path lines, default text), 14:40:09.814 (both back).
7. Existing tests: `test/waiting-model.test.js` (3 cases), `test/waiting-screen-readiness.test.js` (cut-out `#onProxyMeasured`
   with `WaitingModel` and `readinessVerdict` passed as arguments), `test/readiness-gate.test.js`.

## 2. Decisions

1. Principle: one owner per fact. The forecast's owner (the proxy) says an answer has none; the page keeps the last forecast it
   was given instead of making its own reading of the stub.
2. `readiness-gate.js` exports
   `carriesForecast(readiness)`: true when `readiness` is a non-null object whose `reason` is neither `forecast-running` nor
   `viewer-not-waiting`; false otherwise. The header of the file names it as the contract's list (fact 1). `readinessVerdict`
   is not changed (fact 2).
3. `waiting-model.js` `update`: where `next` is computed, an object for which `carriesForecast` is false is not stored:
   `if (next !== null && !carriesForecast(next)) { /* keep #readiness */ } else { this.#readiness = next; }`. `null` (a
   superseded action, or an answer that is not an object) still replaces the held forecast, as today: the held forecast
   would describe the old action. With nothing held the reason stays `forecast-not-received`; a forecast after a stub
   replaces the held one.
4. `waiting.js` `#onProxyMeasured`: `const noForecast = readiness !== null && typeof readiness === "object" &&
   !carriesForecast(readiness)`; `const forecastGiven = detail !== null && Object.hasOwn(detail, "playbackReadiness") &&
   !noForecast`. `forecastGiven` replaces the two `Object.hasOwn(detail, "playbackReadiness")` tests of fact 4 (the argument
   of `update` and the `operations` line), so a stub changes neither the reason, the operations nor the cushion. `readiness`
   (the stub) stays the value read by `downloading` and `readinessUnavailable` (`readinessVerdict({ readiness })` is `wait`
   for it, not `forecast-version-unsupported`): unchanged.
5. Log, on the edge, so one line per run of such answers:
   1. Fields `#forecastHeldAt = null` and `#noForecastSaid = false`. `#forecastHeldAt = performance.now()` when an answer
      carries a forecast; both are cleared where a wait starts (the two places `#waitSequence += 1`) and where the model is
      reset.
   2. A stub while `#noForecastSaid` is false: set it, and `console.debug` one line,
      `[wait-text] kept the forecast held for <age>s: the answer carries none (<reason>)` with `<age>` the seconds since
      `#forecastHeldAt` to one decimal, or `[wait-text] no forecast held: the answer carries none (<reason>)` when none is
      held. A forecast answer clears `#noForecastSaid`, so the next run of stubs logs again. The diagnosis' text named the time
      of the answer too; the client log line carries its own time, so it is not repeated in the line.
6. Contract and proxy: unchanged. The cushion, the reason and `operations` the viewer sees while a stub is the last answer are
   those of the last forecast: a stub older than the wait's own forecast cannot show newer facts than it holds, and the supply
   line and the buffer keep updating from their own events.

## 3. Order and pairing

Second server commit of round 4, after `wait-text-for-every-reason` (same function, same per-wait reset). Independent of the
third (`one-progress-reader-per-wait`): after it, a stub arrives only when the proxy's statistics call hangs or a run is long;
this change makes the display right for that case too.

## 4. Docs and log

1. `docs/layout.md`: no statement of the overlay's reading today; none added.
2. Log: the `[wait-text]` lines of design 5. Field reading: after every client line `seek hold: ... reason=forecast-running`
   (none expected after `one-progress-reader-per-wait`), the samples until the next seek hold line keep their output path lines
   and end with a nonterminal wait text; a `[wait-text] kept the forecast` line is in the log beside it.
