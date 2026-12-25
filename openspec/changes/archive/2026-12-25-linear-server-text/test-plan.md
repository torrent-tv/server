# Test plan

## Scope and risk

| Area | Files | Depth |
|---|---|---|
| Subtitle conversion | `services/subtitles/convert.js` | High: each replaced operation timed, the old ASS branch compared on generated files |
| Release name expressions and bracket groups | `services/metadata/release-name.js` | High: each named export timed and compared with the old expression |
| Reading one name per turn | `services/metadata/read-release-name.js` and every caller of `design.md`, "Callers" | High: each caller on its own, then a request at its limits, one and two at once |
| Header and season files | `store/proxy-clients-store.js`, `services/metadata/episode-match.js` | High: timed and compared |
| Combining marks | `services/metadata/title.js`, `russian-transliteration.js` | High for `normalizeTitle`; the length limit of the other at 300 and 301 |

Out of scope: the page in `public/` (its own issue); `guessit` and `anitomy` themselves, bounded by the length of a name. No test
starts a server, a browser, a proxy or a torrent; every provider is a function.

## Level and command

Unit and integration, `node --test test/<file>.test.js`, over `provider-subtitles`, `release-parsers`, `read-release-name`,
`proxy-clients-store`, `metadata-episode-match`, `metadata-identification` and `russian-transliteration`. The exit command is
`npm test`.

Shared: `test/fixtures/linear-time.js`. An operation is timed at `n` and `16n` (`design.md`, "Tests"), the least of 5 runs (chosen), the
`16n` input before the `n` input; `test/fixtures/thread-time.js` takes each time from the processor time of the test's
thread and repeats the call until the measurement is long beside the step of that clock. It passes below a ratio of 64. It also holds the seeded generator.

## Cases

| AC | Tests | File | Fails on the old code because |
|---|---|---|---|
| AC1 | S1, S2, S3 | `provider-subtitles` | the ratio is above 64 |
| AC1 | `removeGroups`, `statesEpisodeCount`, `trimWord`, `trimTitleEnd`, `trimRun`, `parenthesizedTitles`, `withoutYearSuffix`, `isDiscName` | `release-parsers` | the export is missing; with the old expression in the export the ratio is above 64 |
| AC1 | S6; S7 claims and titles | `proxy-clients-store`, `metadata-episode-match` | the ratio is above 64 |
| AC2 | Named and generated cases against the old expression, one test per export | `release-parsers` | the export is missing |
| AC2 | Cues of override blocks, drawings, columns; generated ASS files; parenthesized titles through `parseReleaseName`; base URLs; generated seasons | as above | they pass: they hold the results in place |
| AC2 | Peak memory of converting `{}` or `}` repeated to the download limit, in a child process, against plain text of the same length | `provider-subtitles` | a callback per match adds 376 MiB; a drawing check that splits at every `}` adds 63 MiB |
| AC2 | Generated braces and line ends, open braces after the last `}` included, against the old expression | `provider-subtitles` | they pass: they hold the results in place |
| AC3 | Turns of the loop counted for the reply, the hash identity check, the TMDB search, the last resort, AniList's names, ThePornDB, StashDB, container titles; a request at its limits; two at once | `read-release-name` | 0 turns |
| AC3 | The provider's time starts after the names are read | `read-release-name` | the clock is read at turn 0 |
| AC3 | `fieldsInTurns` answers as `fields` | `read-release-name` | the method is missing |
| AC3 | The reader: parser's answer, 300 and 301 characters, one per turn, a throw, the log line | `read-release-name` | the module is missing |
| AC3 | An AniList synonym of 301 characters is not read | `read-release-name` | it is read and matches |
| AC3 | A synonym of 300 is read; a longer one is compared whole; ordinary names are read as before | `read-release-name` | they pass: they hold the results in place |
| AC4 | No test: the release's `install` job waits for `https://webauth.courses/env.js` | | |
| AC5 | `normalizeTitle` and `matchesRussianTransliteration` on runs of marks | `metadata-identification`, `russian-transliteration` | the ratio is above 64 |
| AC5 | A title of 301 characters is not matched by its spelling | `russian-transliteration` | it is matched |
| AC5 | `normalizeTitle` on generated marks and compatibility characters; a title of 300 is matched | as above | they pass: they hold the results in place |

Tests for behaviour not there yet carry `todo` with their AC.
