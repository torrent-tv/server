# Test plan

## Scope and risk

| Area | Files | Depth |
|---|---|---|
| The three reconnect paths | `public/components/loading/loading.js` | High: each path, its connection, position and log line, a refused file |
| The file's statement | `public/domain/torrent-session.js` | High: the whole body, refused, failed, aborted |
| The choice's statement and its state | `public/components/loading/SubtitlePlayback.js` | High: each kind of choice, each answer, each replacement |

Out of scope: the soundtrack's restatement and the cues asked for again keep their tests (`soundtrack-restated`,
`subtitle-follow-lifecycle`); `subtitleStartHold` and the seek gate do not change (`subtitle-start`,
`readiness-observation-gates`). The proxy's side of both requests is tested in the proxy.

No test starts a browser, a proxy, a connection or a torrent.

## Level and command

Integration, `node --test test/reconnect-restates-choice.test.js`; the queue without a reconnect in
`test/subtitle-follow-lifecycle.test.js`; the file's statement alone in
`test/torrent-session-restate-file.test.js`. The page's reconnect paths and seek gate are cut out of `loading.js` and run over the production `TorrentSession`, `ProxyTransport` and `SubtitlePlayback`. The connection is a fake
that holds each statement until the test answers it. The timers are node's mock timers.

## Cases

The viewer plays file 2 at 600 s over connection `first`; the new connection is `second`, the next `third`. File 2 has the
embedded tracks 0 (the container's default, recorded) and 1, and the subtitle file 5 beside it.

| Scenario | Case | Expected |
|---|---|---|
| An embedded track after a seamless reconnect; the other two paths | Each path, before any answer | One request, `POST /api/playback-plan` on `second`, with exactly `sourceKey`, `fileIndex` 2, `userAgent`, `consumerId`, `positionSeconds` 600 |
| | Each path, the file answered 200 | Then `POST /api/subtitles` on `second`: file 2, track 0, `off` false |
| | Each path, the choice answered 200 | No outcome line before the answer, one `file restated, subtitle choice recorded` after it |
| | The kept player reached 612 s while the page reconnected (seamless, session started again) | `positionSeconds` 612 |
| | The viewer at 0 s | `positionSeconds` 0, stated |
| | A seek after the reconnect | Held with `reason=subtitles-pending` until the file and then the choice are answered |
| | Track 1, chosen by the viewer | File 2, track 1 |
| | The file beside the video, with and without embedded tracks in the video | The plan names file 2; the choice is file 5, track null, `off` false; `recorded` |
| A seek while the source is being registered | Each path: a reconnect at 600 s, the registration unanswered, the viewer at 1200 s, then the registration answered | Nothing posted before the answer; then `positionSeconds` 1200 |
| | `TorrentSession` alone: at 600 s when asked, at 1200.5 s when the registration is answered | `positionSeconds` 1200.5 |
| Subtitles are off, or a downloaded file is shown | Off, on each path; a downloaded file | The file is named; once it is answered `off: true` with file 2 is posted once; one `file restated, subtitle choice recorded` line |
| | Off unanswered on `first` when the page moves to `second` | `off: true` is posted on `second`, once the file is answered |
| | A seek after the reconnect, the file unanswered | Not held |
| No subtitle choice was told in this file | A torrent with no subtitles; tracks with no default, none chosen | The file is named, no choice is posted, one `file restated, subtitle choice none` line |
| Another file is being opened | File 3 begins to open while the second connection is raised | The connection is adopted; nothing is posted, no outcome line |
| A choice replaced before it was sent | No reconnect (`subtitle-follow-lifecycle`): track 1 unanswered, then the file beside the video, then track 0 or off | Only the last is posted after track 1 |
| | Track 1, then the file beside the video, chosen while the file is unanswered | Only the file beside the video is posted; one `replaced` line |
| The proxy refuses | Each path, the file answered 500 | No choice, the player kept on `second`, one `file refused, subtitle choice refused` line |
| | Off, a downloaded file; the file answered 500 | No choice, the player kept, one `file refused, subtitle choice refused` line |
| | No choice told in this file; the file answered 500 | The player kept, one `file refused, subtitle choice none` line |
| | The file's or the choice's request lost with its connection | A line that names it `refused`, then a `recorded` line of the next reconnect, on `third` |
| | The file answered 409, or its request rejected, a seek held | The seek is let go, the player kept, one `file refused, subtitle choice refused` line |
| | The choice answered 409, or its request rejected, a seek held | The seek is let go, the player kept, one `file restated, subtitle choice refused` line |
| | The file beside the video answered 409 | One `file restated, subtitle choice refused` line |
| | The file's or the choice's request aborted | Nothing more posted, no warning, no outcome line, no seek held |
| The viewer chooses another track meanwhile | Track 1 chosen while the file is unanswered | Nothing posted before the file's answer; then track 1 only; a seek is held until it is answered; one `file restated, subtitle choice replaced` line and the ordinary line of track 1 |
| | The same, the file then refused | No choice posted, the held seek is let go, one `file refused, subtitle choice replaced` line |
| | Track 1 chosen while the file is unanswered, subtitles having been off | Track 1 is posted after the file; one `file restated, subtitle choice replaced` line |
| | Track 1 chosen while track 0 is unanswered | The answer for track 0 lets no seek go; track 1 is posted; one `replaced` line |
| | Off chosen while the file is unanswered | The held seek is let go; `off: true` is posted once, after the file, and no track; one `replaced` line |
| A replaced statement (design, "Failure") | File 3 opened while file 2 is unanswered; the late answer 200 or 500 | Only file 3's choice is posted, its seek is held until its own answer, no outcome line |
| | A second reconnect while the file is unanswered (seamless, second connection); the late answer 200 or 500 | The file is named again on `third` at 620 s; the late answer posts nothing and lets no seek go; one choice on `third`; one `recorded` line |

Not covered: a second loss while a session is being started again (`loading-reconnect-kept-player` covers its abort).

## Existing tests

The fakes of the page's subtitles and session in `loading-reconnect-kept-player`, `loading-transport-lost-resume`,
`source-registration-rebuild` and `progress-no-capacity` answer any further call with nothing: the paths now ask more of both.

## Exit

Before the code exists every case fails because no `/api/playback-plan` follows the reconnect, or because a seek is not held.
Before off is restated, its cases fail because no `/api/subtitles` follows the file, or because the line says `none`.
After it: `npm test`.
