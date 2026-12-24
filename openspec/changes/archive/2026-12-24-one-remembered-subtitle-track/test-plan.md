# Test plan

## Scope and risk

| Area | Files | Depth |
|---|---|---|
| The rule that names the track | `public/domain/subtitle-start.js` | High: each kind of counterpart, several of each, tracks not offered |
| Which track is shown, told and waited for | `public/components/loading/SubtitlePlayback.js` | High: each order of loading and of the `change` event, each way a subtitle file fails |

Out of scope, with their tests kept: off, the container's default and a choice made in the open file (`subtitle-start`,
`subtitle-follow-lifecycle`); how a choice is remembered and matched (`track-memory`); the start and seek gates that read the
state of the report (`readiness-observation-gates`).

No test starts a browser, a proxy, a connection or a torrent.

## Level and command

- Unit, the rule: `node --test test/subtitle-start.test.js`.
- Integration, the production `SubtitlePlayback` over `test/fixtures/subtitle-playback.js`, node's mock timers:
  `node --test test/subtitle-follow-lifecycle.test.js`.

## Cases

In the integration cases the viewer chooses in file 0, then opens file 1 with the same tracks; every report is answered.

| Scenario | Test file | Case | Expected |
|---|---|---|---|
| Two embedded tracks the language and title do not tell apart | `subtitle-follow-lifecycle` | Track 0 or 1 chosen; loaded 0, 1 or 1, 0; `change` before or after the deferred application of the mode (8 cases) | Modes `showing`, `disabled`; told once: file 1, track 0, `off` false |
| | | The start, track 1 chosen: before loading, after both have loaded, after the answers | `reporting` 0, `reporting` 0, `reported` 0 |
| | `subtitle-start` | Track 0 of another language, 1 and 2 alike, 2 the container's default | `{ planIndex: 1 }` |
| | | Tracks 0 to 3 alike, 0 not text, 1 marked unusable | `{ planIndex: 2 }` |
| An embedded track and a subtitle file alike | `subtitle-follow-lifecycle` | The track or the file chosen; the file loaded first or last | Modes `showing`, `disabled`; told once: file 1, track 0, `off` false |
| | | The file's name states no language, the proxy reads the same one from its text; loaded first or last | The same |
| | `subtitle-start` | Track 1 and file 5 alike | `{ planIndex: 1 }` |
| Only a subtitle file is the counterpart | `subtitle-follow-lifecycle` | File 5 or 6 chosen, both alike; the embedded track of another language is the container's default | Modes `disabled`, `showing`, `disabled`; told once: file 5, track null, `off` false; the start waits for no track |
| | `subtitle-start` | Files 7, 5 and 6 in the plan's order, 5 of another language | `{ fileIndexes: [7, 6] }` |
| | | One file alike | `{ fileIndexes: [5] }`, no embedded track to wait for |
| | | An entry that is null, a file with no naming, file 6 alike | `{ fileIndexes: [6] }` |
| The first subtitle file cannot be shown | `subtitle-follow-lifecycle` | File 5 answered 422, its request failed, or its body no WebVTT; then 6 and 7 load | File 6 `showing`, every other track `disabled`, before and after the deferred application; told once: file 6, track null, `off` false |
| | | Files 5 and 6 answered 422, 7 loads | File 7 shown and told |
| | | Files 5, 6 and 7 answered 422 | Nothing shown, the container's default neither; nothing told or waited for |
| | | File 5 answered 422; the viewer chooses the embedded track, or off, before 6 loads | That choice shown, and the only one told |
| | | The same, after 6 was shown and before 7 loads | That choice shown; told: file 6, then the choice |
| | | File 6 shown because 5 was refused; another file opened, in which every file loads | File 5 shown |
| | | An embedded track alike beside them, 5 answered 422, 6 loads before it and 7 after | Only the embedded track shown and told |

In the cases of "The first subtitle file cannot be shown" file 4, of another language, has loaded first, and the
embedded track, of another language, is the container's default, unless the case says otherwise.

## Existing tests

"a remembered subtitle FILE is not an embedded track to wait for" (`subtitle-start`) expected an identity; it expects
`{ fileIndexes: [5] }`, and its subtitle file states its number.

## Exit

Before the code exists the unit cases fail because the rule returns an identity, the integration cases because a second track is
shown, told or waited for, or because the first is told twice.
Before the files are named in a list, the cases of a file that cannot be shown fail because no file is shown after it.
After it: `npm test`.
