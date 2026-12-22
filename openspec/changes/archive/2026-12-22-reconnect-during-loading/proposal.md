# Proposal: a transport lost while a file is opening is recovered like one lost while it plays

Issue: torrent-tv/meta#247, "Problem" item 4 and "How it is solved" item 2. Code anchors are server `origin/main` 145f2df.
The proxy half of the issue (`bound-forecast-marks-cost`) is a separate change in the proxy repository.

## Why

`#onTransportLost` in `public/components/loading/loading.js` returns while `#isProcessing`, on the assumption that the loading
flow's own failure path reports the loss. During the start's waits it does not: `#waitForPrebuffer` waits for a readiness
answer that a lost transport cannot send, and its loop ends only on a cancelled epoch, a video error or a release verdict.
On Home Assistant on 2026-12-22 the page lost its transport inside a loading flow and logged `prebuffer waiting ...
reason=forecast-missing` for more than 5 minutes after the proxy was back, with no reconnect and no error.

## What changes

- `#onTransportLost`: when it finds `#isProcessing` with a file being opened, it ends the running wait and runs
  `#autoReconnect(resume)`. `resume` holds the opening's file index, its start position and `this.#session.current`, built as
  the playing case builds it. It logs `transport lost during loading — reconnecting (file <index>, from <seconds>s)`.
- `#waitForPrebuffer` and `#waitForStart` stop on that transport's loss instead of looping.
- A loss outside a loading flow, and a loss during playback, behave as today.
- A changeset (`fix`).

## Out of scope

- The proxy's cost of a progress answer (`bound-forecast-marks-cost`, proxy).
- The overlay's statement of the wait time (torrent-tv/meta#185).
