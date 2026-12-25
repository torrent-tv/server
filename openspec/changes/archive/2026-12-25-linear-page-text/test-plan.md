# Test plan

Sources: the acceptance criteria AC1 and AC2 of torrent-tv/meta#584, `design.md` (places P1 to P17), P18 of the issue and
`specs/page-responsiveness/spec.md`. AC3 is a check of the release, not a test.

## Scope and risk

In scope, with the file that tests each:

| Module under `public/` | Places | Test file under `test/` | Risk and depth |
|---|---|---|---|
| `domain/torrent-parser.js` | P1–P3 | `torrent-display-names.test.js` (new) | high: a new algorithm; time, named cases, comparison |
| `domain/track-language.js`, `domain/audio-menu.js` | P4, P11 | `track-menu.test.js` | low: time, comparison |
| `domain/wait-trace.js` | P5 | `wait-trace.test.js` | low: time, comparison |
| `domain/playlist-groups.js`, `components/playlist/playlist.js` | P6, P17 | `playlist-groups.test.js` | low: time, long list, comparison |
| `domain/media-info.js`, `components/media-info/media-info.js` | P7, P16, P18 | `media-info.test.js` | high for P16 (new exports, request order) |
| `domain/chapter-navigation.js`, `components/chapters/chapters.js` | P8, P9, P15 | `chapter-navigation.test.js` | high: a new depth algorithm |
| `domain/subtitle-menu.js` | P10, P17 | `subtitle-menu.test.js` | high: labels of compared tracks |
| `components/loading/SubtitlePlayback.js` | P12, P13 | `subtitle-follow-lifecycle.test.js` | high: the track turned on, delivery after a reconnect |
| `domain/request-demand.js` | P14 | `request-demand.test.js` | high: what the proxy is told |
| `domain/waiting-text.js`, `domain/provider-subtitles.js` | P17 | `waiting-text.test.js`, `provider-subtitles.test.js` | low: long list, comparison for the offers |

Out of scope: the server process, `public/vendor/`, costs inside the browser (`addCue`, DOM insertion), and the places
the sweep of `design.md` lists as bounded. Nothing here reaches torrent startup: the tests import modules of `public/`
(and, in the existing `provider-subtitles.test.js`, of `services/subtitles` and `services/metadata`), with fakes for the
page and `fetch`.

## Types and levels

Unit tests of pure functions, and component tests of `SubtitlePlayback`, `Chapters`, `Playlist` and
`MediaInfoController` on fakes of the page. `node:test` only; no browser, server or proxy. One file:
`node --test test/<name>.test.js`.

Shared helpers in `test/fixtures/`:

1. `page-time-ratio.js`, `assertTimeInProportion`: builds the input outside the timed part, the least of 5 runs at `n`
   and at `16n` (3 runs for P13 and P16), the larger size first, passes below a ratio of 64. The time is the processor
   time of the test's own thread, not the wall clock: in a review of a sister change, linear code measured wall-clock
   ratios of 64 to 96 on a machine with 60 busy processes, and none above 64 by thread time. `thread-time.js` reads that
   time and repeats a call, each time on its own input, until the measurement is long beside the step of the clock (on
   Linux `process.threadCpuUsage()` alone moves in steps of up to 1 ms).
2. The same file, `withinBackstop`: stops a synchronous call after 10 s (chosen) through `node:vm`, since the runner's
   `timeout` cannot stop one.
3. `seeded-input.js`: the generator, seeds `584_0xx`.
4. `page-before-linear.js`: the replaced functions, copied from `0ec27745`, for the comparisons.

The sizes differ from the table of `design.md` where a smaller one keeps the failing run short or a larger one keeps the
old code's ratio well above 64.

## Cases

Tests of AC1, all `todo`. "Today" is the observed failure on the base.

| Place | Test (file of the table above) | Input at `n` | Today |
|---|---|---|---|
| P1 | names of opening brackets with no closing one | `[` × 500 | ratio 211 |
| P2 | names with a long run of separators | `-` × 500 + `x` | ratio 251 |
| P3 | names with many bracketed parts | `[0]…[499]` | ratio 252 |
| P4 | a long title with separators after its language code | `rus x` + `-` × 500 + `x` | ratio 203 |
| P5 | a path that repeats the transcode folder | `/transcode/` × 250 | ratio 244 |
| P6 | rows of many files in one folder | 1000 files | ratio 303 |
| P7 | episode evidence of one season | 1000 episodes | ratio 276 |
| P8 | intervals of sections with as many parents | 1500 sections | ratio 197 |
| P9 | current section: one chain, one cycle, many sections of one id | 250 sections | ratios 290, 340, 221 |
| P10 | menu: tracks alike, each of its own team, of its own source | 150, 50, 50 tracks | ratios 203, 1153, 198 |
| P11 | audio tracks with equal labels | 1000 tracks | ratio 119 |
| P12 | embedded tracks of a plan are published once | 50 tracks | 50 publications |
| P13 | the toggle among tracks none of which the file opens with | 32 tracks, 4096 subtitle files declared, a choice remembered from the file before | ratio 240 |
| P14 | requests opened and then closed | 250 requests | ratio 302 |
| P14 | requests opened after most of a long closed list left | 4,000 requests, 70% closed at 0 and 30% at 1,000 ms, then as many opens at 30,500 ms | ratio 173 to 203 |
| P15 | ids of the panel's lists for one chain | 100 and 1600 levels | 11,583 and 2,585,583 characters |
| P16 | seasons of files, each of its own season | 2000 files | ratio 140 |
| P18 | season groups of files whose markers name no season, a work of as many seasons | 1000 files and seasons | ratio 164 |
| P17 | menu, 100,000 teams of two | 200,000 tracks | `RangeError` |
| P17 | menu, one team of 199,999 and one track of another | 200,000 tracks | stopped at 10 s |
| P17 | menu, no team | 200,000 tracks | stopped at 10 s |
| P17 | a folder of one season in the playlist | 200,000 files | stopped at 10 s |
| P17 | waiting text, the paths counted in its one line joined by " • " | 200,000 operations | `RangeError` |
| P17 | provider offers of one language | 200,000 offers | `RangeError` |

The three P17 tests stopped at 10 s fail today in the quadratic work before the list is passed as arguments (P6, P10).

P13 takes its quadratic part from a remembered choice and many declared subtitle files: with neither, the choice for
each entry is small beside the publication the toggle makes, and the ratio of the old code stays near the bound. Its
tracks are of as many languages, so that today's one publication for each added track stays short.

Tests of AC2. `todo` where the behaviour is not there yet:

1. A part spelled only after another was cut stays in the name (today `1`, `2`).
2. `seasonResolver` answers as `seasonOf` did (today not exported).
3. `seasonFilesBySeason` holds what `seasonFiles` returned for each season (today not exported).

Passing today and after the change:

1. Named: the season group of a file with no season, for a work with one regular season, several, only specials and
   none; nested brackets; a shared part behind an open bracket; audio tracks that state one index or none; a cycle of
   chapter parents, with and without a section below it; subtitle tracks no field tells apart; every embedded track in
   the menu in the plan's order; after a reconnect each embedded track is asked again and gets its own answer; each
   button of the chapter panel names its own list.
2. Compared on generated input with `page-before-linear.js`: file names (20,000 lists, brackets never nested), titles
   (20,000), audio menus (3,000), request processes (30,000), playlist rows (5,000), season and season files (5,000),
   episode evidence (3,000), season requests of the component (300 releases), chapter intervals and current chapter
   (20,000), subtitle menus (5,000), the track the toggle turns on (500 plans, against the old rule written in the
   test), the request ledger (1,500 sessions, a clock that does not go back, with both lists cut in some), provider
   offers (5,000).
3. The existing tests, which hold, among others, the toggle with subtitle files of a remembered choice and the ledger's
   times that go back.

Boundary and negative values are inside the generated input: empty lists, missing ids, indexes and seasons, repeated
ids, cycles, unknown outcomes, a handle closed twice. Not covered: inputs that are not arrays or objects where the
change does not touch the check of them.

Added after the mutation pass, passing on the change: two shared parts ending at one bracket; a repeated id in a cycle and
under a sibling; a team named as a flag is labelled; the menu in time for tracks that cue counts tell apart (P10); a close
told an earlier time, a report over an expired record closed after a younger one, and expiry in time (P14); the season
group of a normalized work, season 0, and the season requests for the file played, another chosen work and a hash identity
(P16, P18); the season that starts open (playlist); 200,000 offers of unknown eligibility (P17).

Added after the review, `todo`: the P14 row of the long closed list above, and the memory of one name of a list:

| Place | Test | Input | Today |
|---|---|---|---|
| P1–P3 | a name that repeats a shared part takes memory in proportion to its text, not to its cuts (`torrent-display-names`) | `[a]` × 1,000,000 in the second of two names, in a child process | 301 to 306 MiB against 46 to 53 for plain text of the same length (bound: 113 MiB above it) |

Added after the review, passing: a shared part that stands several times in a row is cut each time. Several shared parts
ending at one bracket are held by the test named above.

## Rules and exit

1. Every `todo` test fails on the base for the reason in its row; run each changed file with
   `node --test test/<name>.test.js`.
2. No timers are waited for and no network is used.
3. Exit: `npm test`.
