# Test plan

Integration, the production `SubtitlePlayback` over `test/fixtures/subtitle-playback.js`, node's mock timers:
`node --test test/subtitle-follow-lifecycle.test.js`. No test starts a browser, a proxy, a connection or a torrent.

| Scenario | Test file | Case | Expected |
|---|---|---|---|
| The subtitles key after the opening | `subtitle-follow-lifecycle` | Tracks 0 and 1, 1 the container's default and shown; the key twice | Nothing shown, then track 1 |
| | | The same, then the next file with the same tracks; the key once before they load | Track 1 |
| | | Tracks 0 and 1, neither the default, nothing shown; the key once | Track 0 |
| | | The same, track 0 and then track 1 chosen in the menu; the key twice | Nothing shown, then track 1 |
| | | Files 5 to 7, 5 refused, 6 shown at the opening; the key twice | Nothing shown, then file 6 |
| The subtitles key after a choice in the browser's own controls | `subtitle-follow-lifecycle` | Tracks 0 to 2, 1 the container's default and shown; 2, loaded, picked in the browser's own controls; the key twice | Nothing shown, then track 2 |
| | | The same, 2 loading only after it was picked | The same |

Before the code exists the cases of a track that is not the first in the menu fail because the key shows the first one, or the track
with which the file opened. After it: `npm test`.
