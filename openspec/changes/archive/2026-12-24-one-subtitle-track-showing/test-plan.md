# Test plan

Integration, the production `SubtitlePlayback` over `test/fixtures/subtitle-playback.js`, node's mock timers:
`node --test test/one-subtitle-track-showing.test.js`; the track of an offer also in `test/provider-selection.test.js`, over fakes of
its own. What a mode decided once changes is in `test/subtitle-follow-lifecycle.test.js`. No test starts a browser, a proxy, a connection or a torrent.

The fake `<video>` turns tracks on as `design.md` measured it in Chrome: in one task after tracks were added, while a track is
`showing`, the first track whose mode has not changed since it was added, a `hidden` one too; taken out of the `video`, a track counts
as never changed again. It raises `change` after a mode changed. A `<track>` whose load failed or was stopped, and which was then
`disabled`, raises neither `load` nor `error` again. The browser's tasks are the option `ownTasks`,
off unless a test asks for it: three cases of `readiness-observation-gates` count the timers left in the page's `window`, where the
browser's tasks are timers too, and fail with it on. The cases of the other two files that use the fixture pass with it on.

The file has two embedded tracks, `English`, the container's default, and `German`; the provider offers 1 to 3; the subtitle files are 5 to
7. Expected is what is `showing` among all tracks of the `video` and what is checked in the menu, unless the case says otherwise.

| Scenario | Case | Expected | Before the code |
|---|---|---|---|
| Offers of a provider come while a track is shown | Offers 1 to 3 at once | `English`; the three offers in the menu | Offer 1 is on too |
| | One more offer in each of three answers | The same | Offers 1 to 3 are on too |
| | Offer 1 before `English` is shown, then file 5 | `English` | Offer 1 is on too |
| Subtitle files load while a track is shown | 5, 6, 7, the browser's task after each | `English` | Passes: today's second `disabled` covers it |
| | 5 and 6 before the browser's task, then 7 | `English` | File 6 is on too |
| | 5 before `English` is shown, then 6 | `English` | File 5 is on too |
| An offer is chosen | 2 of three, downloaded, not loaded by the browser yet | `English` | Offer 1 is on too |
| | The same, loaded | Offer 2, with its own text | Passes: the choice turns every other track off |
| | 1 chosen and loaded, then offers 1 to 3 | Offer 1; the three offers in the menu | Offer 2 is on too |
| | 1 chosen and loaded, then the 5 s its text had to load in pass | Offer 1 | Passes: guards the track's removal after a failed load |
| | 1 chosen and loaded, then the embedded track, then a search with offers 1 and 2 | Both in the menu; the `video` holds the two embedded tracks only | It holds the two offers |
| | 2 loaded and `German` chosen before the page acts on the load | `German`; the `video` holds the two embedded tracks only | It holds the offer's track |
| | 2 downloaded, then its track turned on in the browser's own controls | Offer 2, its track named `Spanish (loading)` | Passes: guards the menu entry's track |
| | 2 and 4, of one language, loaded one after the other, with one cue and with two | The menu tells them apart by the number of cues | Passes: guards the cue count |
| | 1 downloaded; its text loads 1 ms before the 5 s end | Offer 1 | Passes: guards the length of the limit |
| The text of a chosen offer does not load | Offer 2 of three: its download refused; the browser's load of its text failed, or not ended in 5 s | `English`; the three offers in the menu | Offer 1 is on too |
| | `German` chosen during its download, or during the browser's load | `German`; the three offers in the menu | Passes: the choice turns every other track off |
| | Each of these five | The `video` holds the two embedded tracks only | It holds the three offers |
| | Each of these five, then offer 2 again | Offer 2, with its own text | Passes, but for `German` chosen during the browser's load: `German` stays, the same `<track>` never loads |
| | The browser's load failed, then a search without offer 2 | Offers 1 and 3 in the menu | Passes: guards the end of the load |
| | `German` chosen during the download of 2, whose text comes nevertheless | `German`; the `video` holds the two embedded tracks only | It holds the offer's track |
| | `German` chosen during the download of 2, then a search without offer 2 | Offer 1 only in the menu | Passes: guards the loading mark, which a choice takes off |
| An offer is chosen again | Offers 2 and 4 of one language; the browser's load of 2 failed, took 5 s, or was stopped by choosing `German` or 2 again; 2 downloaded again, not loaded yet | The track in use before (`German` where it was chosen, else `English`); the track of 2 `hidden` | Offer 2 is on too, but for `German` chosen |
| | The same | The track of 2 is of kind `subtitles`, in Spanish, named `Spanish (loading)` | Fails for 2 chosen again: the end of the first load takes `(loading)` off |
| | Each of these four, then loaded | Offer 2, with its own text; every other track `disabled` | Fails for `German` chosen: the same `<track>` never loads |
| | Each of these four, then failed again | The track in use before; the `video` holds the two embedded tracks only | Offer 2 stays checked; for `German` chosen its track stays in the `video` |
| | The same, then a search with offer 4 only | Offer 4 only in the menu | Offer 2 stays |
| | Each of these four, then such a search during the second load | Both offers in the menu | Passes: guards the second load from the end of the first |
| | Each of these four, loaded or failed again | Offers 2 and 4 in the menu once each, in this order and with the same text, during and after the second load | Passes: guards the entry when its track is replaced |
| An offer turned on in the browser's own controls while its text loads | Offers 2 and 4; the track of 2 turned on and `English` off there; then the browser's load fails, or 5 s pass | No track `showing`, nothing checked, which the player shows as "Off"; both offers in the menu | Offer 2 stays checked |
| | Each of these two, then a search with offer 4 only | Offer 4 only in the menu; no track `showing`, nothing checked | Offer 2 stays, checked |
| | Each of these two, or `German` chosen in the page's menu instead, then the next file | No track `showing`, nothing checked; after `German`, `German` | `English` opens, but for `German` chosen: off is not recorded |
| | The same, but `German` chosen in the page's menu instead, before and after such a search | `German`; both offers in the menu, then offer 4 only | Passes: guards the choice that stops the load |
| | The track of 2 turned on there, then its text loads | Offer 2; every other track `disabled` | Passes: guards the load of the offer's own track |
| Another choice in the browser's own controls while an offer loads | Offers 2 and 4; `German` turned on, or subtitles turned off, during the download of 2 or during the browser's load; then the text comes | `German`, or no track; the two embedded tracks only in the `video`; both offers in the menu | Offer 2 replaces the choice |
| | The same four | The proxy is told `English`, then `German` or off, and nothing after | Fails for `German`: off is told, which an offer is told as; passes for off |
| | The same four, then the next file | `German`, or no track | `English` opens |
| | The same four, but a search with offer 4 only instead of the text | Offer 4 only in the menu; the two embedded tracks only in the `video` | Offer 2 stays |
| | The same four, then 2 chosen again and loaded | Offer 2, with its own text | Passes: guards the offer after its load was ended |
| The same offer chosen again after it was turned on in the browser's own controls | 2 downloaded, its track turned on there, 2 chosen in the menu and downloaded again | No track `showing`; the track of 2 in the `video`, loading | Passes: guards the second load from the page's own turning off |
| | The same, then loaded | Offer 2, with its own text; every other track `disabled` | Passes: the same |
| | The same, but the browser's load fails, or 5 s pass | No track; the two embedded tracks only in the `video`; both offers in the menu | Passes: the same |
| Another file opens while an offer loads | 2 downloaded and its track turned on in the browser's own controls; then another file opens, or the file is closed first | `English` of that file; nothing is told or logged of off | Passes: guards the end of the load when a file is left |
| | 2 being downloaded | The download is stopped | Passes: the same |
| A choice while an offer that was turned on loads | `German` chosen in the browser's own controls, or in the menu | `German`, there and in the next file; it alone is told after the offer, and no off is logged | Fails for the browser's own controls: the offer replaces it |
| | The report of the offer refused by the proxy, then the browser's load fails | Off is told again | Passes: guards the report of off |
| | The browser's load of an offer that was not turned on fails | Nothing more is told; the next file opens with `English` | Passes: guards the choice of the file |
| Subtitle selection menu | `provider-selection`: an offer not chosen; off chosen during its download, whose text then comes | The offer in the menu; no track in the `video` | A track with mode `disabled` |
| | `provider-selection`: the offer loaded, then another file opened | A new offer in the menu; no track in the `video` | A track with mode `disabled` |
| A file opens with at most one subtitle track | `subtitle-follow-lifecycle`: track 0 or 1 of two alike chosen; in the next file both load, in either order | The first is shown and told to the proxy, the second neither | Passes |
| | `subtitle-follow-lifecycle`: both tracks loaded, the second turned on in the browser's own controls | It stays on, before the `change` event and after | Fails: the second application of the mode turns the default on again |
| | `subtitle-follow-lifecycle`: an English offer chosen; the next file has an English track and a German default | The default | The `video` holds the next file's offer too |

In the rows of "An offer is chosen again" the last column is the code that uses the same `<track>` for each attempt.

Not covered: that Chrome behaves as the fake does. It is measured in `design.md`, and the menu of episode 10 in Chrome Canary is AC9's own check. After the code: `npm test`.
