# Proposal: a wait reason with no text of its own shows the page's text for a not-ready answer

Issue: torrent-tv/meta#239, field check of 2026-12-22 (AC-9 (2), AC-35 (5), round 4, field check 4). Diagnosis: meta
`research/diagnosis-ttv239-ac35-5-2026-12-22.md` (code facts C1 to C3, case 1, fix 1). Code anchors are server
`origin/main` 189ded6 (0.69.12); the diagnosis' proxy anchors are proxy `origin/main` ec269797 (2.108.58). No proxy change.

## Why

AC-9 (2), as restated in the issue on 2026-12-22, says: after the encode rate is measured, 0 page samples of the default text
"Required playback measurements are unavailable"; every sample is a nonterminal wait text or the start. Field check 4 had 12
samples of that text in the whole session (`page-samples-cdp.jsonl`): 9 in the start wait from 14:38:25.598 to 14:38:33.623,
of which the 2 at 14:38:32.622 and 14:38:33.623 fall after the encode-rate line (14:38:32.202), and 3 in the seek hold
(14:40:06.804, 14:40:07.808, 14:40:08.812); 5 after the rate. The 3 of the seek hold are the change
`answer-without-forecast-keeps-held`.

The text comes from `formatWaitingText` (`public/domain/waiting-text.js:234`): a map of 15 reasons (`:265-281`) and, for any
reason not in it, "Required playback measurements are unavailable" (`:284`). The proxy sends reasons the map lacks
(`encoder-input-path-unknown`, `run-open-unavailable`, `init-size-unavailable`, `forecast-running`, `viewer-not-waiting`), and
the map keeps two keys the proxy no longer sends (`encode-rate-unavailable`, `download-schedule-unavailable`; 0 hits in proxy
`services/` at `origin/main`). In the field check the page held the answer `init-size-unavailable` (14:38:32.170, 32 ms before
the encode-rate line) for 2.17 s because the next answer came then, and showed the default for it. Of the 4 null forecasts of
the session 3 had no text (diagnosis, case 1, fact 1).

Root cause: the page's text for a reason it does not know contradicts its own verdict for that answer. `readinessVerdict`
(`public/domain/readiness-gate.js:28-43`, rule 5) gives `wait` for every `ready: false` answer whatever its reason; the
fallback says the measurements are "unavailable". The page's map is a second copy of the proxy's vocabulary and the copies
drifted.

## What changes

- `public/domain/waiting-text.js`: the reason map becomes a module constant; the two keys the proxy no longer sends are removed;
  a reason with no entry gives the existing text of `minimum-safe-delay`, "Playback readiness has not been confirmed"; the
  default "Required playback measurements are unavailable" is removed; the function `hasReasonText(reason)` is exported.
- `public/components/waiting/waiting.js`: the overlay logs `[wait-text] reason <r> has no text of its own; shown as "Playback
  readiness has not been confirmed"` once per wait and reason.
- A changeset (`fix`).

## Out of scope

- The proxy: it keeps its reasons; the contract is unchanged. The page keeps a map of the reasons that have their own
  wording; the log line makes a new proxy reason without wording visible in the field.
- New wording for any reason: the fallback adds no new viewer text (diagnosis A2). The answer that carries no forecast
  (`forecast-running`, `viewer-not-waiting`) is the change `answer-without-forecast-keeps-held`.
