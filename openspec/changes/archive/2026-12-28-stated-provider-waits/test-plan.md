# Test plan

Acceptance criteria, as named by the scenarios of `specs/provider-waits/spec.md`: AC1 a stated wait ends within 24 hours, AC2 other
waits and unreadable values, AC3 the log line of a shortened wait.

## Scope and risk

Files the change touches, with their tests:

| File | Tests |
|---|---|
| `services/metadata/stated-wait.js` (new) | `test/stated-wait.test.js` |
| `services/subtitles/ProviderHttp.js`, `OpenSubtitles.js`, `SubtitleProvider.js` | `test/stated-wait-callers.test.js`, `test/provider-subtitles.test.js` |
| `services/metadata/adult-http.js`, `AniListProvider.js`, `TmdbSource.js` | `test/stated-wait-callers.test.js`, `test/metadata-service.test.js`, `test/metadata-adult.test.js`, `test/metadata-providers.test.js` |
| `services/metadata/provider-diagnostics.js` | `test/provider-diagnostics.test.js`, `test/stated-wait-callers.test.js` (no line for a reset that pauses nothing) |

Out of scope: `RequestGate.js`, whose contract is kept; the page, which sees the same answers as today.

Risk: the waiting model of the providers, high, every case below. Playback, signalling and torrent startup are not reached.

## Level and command

Unit and integration with `node:test`: a stub `fetch`, a mocked `Date`, and a gate without spacing between starts. Requests are counted;
nothing waits and nothing reaches the network. AC1, AC2 and AC3 are all checked at this level.

`node --test test/stated-wait.test.js test/stated-wait-callers.test.js test/provider-diagnostics.test.js`

## Cases

- The function: each row of the prototype in `design.md`, a text with spaces around it, a moment in ms, a moment in the past, every
  unreadable form, and the log line at 86400 and 86401 seconds.
- Each reader of `Retry-After` (subtitle JSON and file requests, adult databases, AniList, TMDB): no request 1 ms before the wait ends
  and one when it ends, for 1000000000 seconds and a date in the year 9999.
- Ordinary waits of each reader: 60, 0, a date 30 seconds ahead, no header, unreadable, negative, 400 digits.
- The rate headers: a long, an infinite and a zero value; `x-ratelimit-reset` as a moment; the latest of two stated waits.
- The download quota, `200` with none left and `406`: a reset in the year 9999, 30 seconds ahead, absent, unreadable, a list (one item and
  200,000 items), an object, a number (a moment in ms, near and far ahead).
- The adult databases and AniList: a date already past is the default 60 seconds.
- A wait that ended at the epoch is over, not unstated: in the function, for TMDB (retried at once) and for the download quota of a `200`.
- A reset far ahead that pauses nothing writes no line: a refused file download, a refused search (`500`, `406`), an adult database (`500`,
  `429`), AniList and TMDB (`500`). An adult `429` without `Retry-After` whose body has a reset is waited for the default 60 seconds.
- `providerResponseError` keeps the reset as sent (`statedReset`) and sets no `resetAt`; the `406` through `ProviderHttp` the same.
- A download refused with `500`, and a `200` with downloads left, do not stop the next download.
- A refused answer whose body is not JSON records no failure of its own; a refused file download keeps the provider's message.
- The log line: one for each shortened answer, with both numbers; the provider's name (`tmdb`, `anilist`, the host of an adult
  database, `opensubtitles`); none for a wait that is kept.

Not covered:

- TMDB with `Retry-After: 0`, one immediate retry: `test/metadata-service.test.js` asserts it.
- The file request of the subtitle providers with ordinary waits: it reads the headers with the same function as the JSON request.

## Rules and exit

Tests marked `todo` fail before the code exists: the pause ends at another moment than the specification states, no log line is written,
or, in `test/stated-wait.test.js`, the one function does not exist (`ERR_MODULE_NOT_FOUND`). Tests without a mark state behaviour that is
the same before and after the change; they pass on the unchanged code.

Existing tests that state the old behaviour: two in `test/provider-diagnostics.test.js`, which read `resetAt` from
`providerResponseError` and from a `406` of `ProviderHttp`.

Exit: `npm test`, the command CI runs.
