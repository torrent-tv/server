# Checks

| Acceptance criterion | Owners and deterministic evidence |
| --- | --- |
| AC-1 | `first-advancing-frame-page.test.js` runs the browser components over controlled clocks and fake media. It covers prepared forward and reverse seeks, a replacement outside the held ranges, in-flight seek acknowledgement, viewer pause and resume, and rejected play with no frame. |
| AC-2 | The same page test drives the actual opening gate with a fake proxy and verifies request, receipt, evaluation and repeated pending results. `subtitle-follow-lifecycle.test.js` verifies that the current track's cues are recorded when the browser installs them. |
| AC-3 | `first-advancing-frame.test.js` and the page tests cover canonical frame versus confirmation, repeated callbacks, paused targets, changing audio coverage and counters. |
| AC-4 | The page test runs the actual waiting overlay. It compares raw seconds, deadline and rounded label, then checks expiry, hidden estimates, missing numbers and a render whose timestamp follows the canonical frame. |
| AC-5 | The controlled page tests compare release, callback and display; the paired browser and proxy trace on Home Assistant checks real opens and seeks with and without a number. Compare tracing on and off for decisions, stalls and overhead there. |

The browser fixtures replace network and media inputs in process. Run the
repository's full Checks in GitHub; real media checks run on Home Assistant.
