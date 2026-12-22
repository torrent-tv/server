# Proposal: an answer that carries no forecast keeps the forecast the overlay holds

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9 (2), AC-35 (5), round 4, field check 4). Diagnosis: meta
`research/diagnosis-ttv239-ac35-5-2026-12-22.md` (code facts C3 to C8, case 2, fix 2). Code anchors are server `origin/main`
189ded6 (0.69.12). No proxy change.

## Why

The proxy's contract says that `forecast-running` and `viewer-not-waiting` are the two answers of `playbackReadiness` that
carry no forecast: `{ version: 1, ready: false, delaySeconds: null, ..., reason, operations absent }` (proxy
`docs/browser-proxy-contract.md:301`; `services/server/forecast-stub.js:21-24`). The page's display reads such an answer as a
forecast. The waiting overlay replaces its held readiness and its `operations` with whatever object arrives under the key
`playbackReadiness` (`WaitingModel.update`, `public/domain/waiting-model.js:12-16`; `#onProxyMeasured`,
`public/components/waiting/waiting.js:99`, `:114`).

Field check 4, seek hold: the buffering poll's read began a forecast run at 14:40:06.634 and the seek hold's read reached the
proxy 3 ms later, so the proxy answered it with the `forecast-running` stub (proxy 14:40:06.634 to 14:40:06.720: the run ended
after 88 ms, 1 request told to wait). The seek hold published the stub; the overlay replaced its held forecast
(`minimum-safe-delay`, with two output path lines) with it. The text had no line for `forecast-running`, so the page showed
the default "Required playback measurements are unavailable" and no output path lines in the samples of 14:40:06.804,
14:40:07.808 and 14:40:08.812; the seek hold's next answer, 1.5 s later (`nextSeekHoldAsk`, `public/domain/picture-holds.js:87-90`:
1500 ms when `delaySeconds` is not finite), restored the text (sample 14:40:09.814). The stub was 2.08 s on screen.

Root cause: the display takes an answer that carries no forecast for a forecast, so the stub erases the forecast and the output
paths the page already holds. The stub is a contract answer the page also gets for reasons other than two loops (a hung
statistics call, proxy design `2026-12-20-forecast-state`, "A statistics call that does not return"), so the reading has to be
right whatever caused the stub. The page's verdict already reads it right (`readinessVerdict`: `ready: false` is `wait`).

## What changes

- `public/domain/readiness-gate.js` exports `carriesForecast(readiness)`: the one predicate for the contract's two answers.
- `public/domain/waiting-model.js` `update`: an object that carries no forecast leaves the held readiness as it is.
- `public/components/waiting/waiting.js` `#onProxyMeasured`: such an answer is read as an event without `playbackReadiness`, so
  `operations` and the reason stay; one log line on each edge into a run of such answers.
- A changeset (`fix`).

## Out of scope

- `readinessVerdict` and the seek hold's cadence: unchanged (`wait`, ask again after 1500 ms); release is the same.
- Why two loops read the same forecast: the change `one-progress-reader-per-wait`.
- The text of a reason with no wording: the change `wait-text-for-every-reason`.
- The contract and the proxy.
