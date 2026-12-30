# Proposal: The page reads every error answer as a problem of RFC 9457 (page)

Issue: torrent-tv/meta#574, stage 6.

## Why

The page reads an error in eight places, each in its own way: by `outcome`, by `canRetry`, by `retryable` or `terminal`, and once by the text of the error, which no proxy sends. What nginx answers (HTML for 502 and 413) is none of these forms.

What the viewer gets: the same decisions as today for every answer the proxy gives, and none that hangs on a sentence.

## What changes

- `public/domain/http-problem.js` has the one function that reads an error answer, `readHttpProblem(response)`. It gives a problem for every answer and throws nothing.
- The readers decide by the name of the problem, by `canRetry` or by the status. `retryable: false` and `terminal: true` become `canRetry: false`, `error` becomes `detail`.
- The comparison of the text "HLS playlist is still warming up" goes, and with it the only case in which the start of a session is asked again inside `tryCreateTranscodeSession`: no code of the proxy writes that text (`problem-details` of the proxy). No name takes its place.
- Inside the page nothing changes its form: the `outcome` of the page's own errors (`NoCapacityError`, `OutputUnavailableError`) and of what `onProxyOutcome` tells stays the bare name.

## Impact

- `public/domain/`: `http-problem.js` (new), `proxy-outcome.js`, `torrent-session.js`, `webrtc-hls-loader.js`.
- A lost connection by its `code`: `public/domain/webrtc-proxy.js`, `transport/control-connection.js`, `hls-player.js` and `public/components/loading/loading.js`.
- Not changed: `public/components/loading/ProviderSubtitles.js`, `public/components/proxy-selector/proxy-selector.js`. They decide by the status, or by the `canRetry` and the `outcome` of the error they are given.
- Goes out with the proxy that answers in this form; the form before is not read (constraint 6 of the issue).
