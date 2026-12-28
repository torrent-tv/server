# Design

Measured with Node 24.23.0 on a Mac, 2026-12-25, server 034271b9, with a stub `fetch`; no provider was asked.

## Today

Seconds until the provider is asked again after a `429`:

| `Retry-After` | `ProviderHttp.js:5` | `adult-http.js:37`, `AniListProvider.js:245` | `TmdbSource.js:88` |
|---|---|---|---|
| `60` | 60 | 60 | 60 |
| `0` | 1 | 60 | 0 |
| `-5` | 1 | 60 | 0 |
| `abc` | 1 | 60 | 10 |
| 400 digits | 1 | no end | 10 |
| a date in 30 s | 30 | 60 | 30 |
| `1000000000` | 1000000000 | 1000000000 | 1000000000 |
| a date in the year 9999 | 251604097406 | 60 | 251604097406 |

`AniListProvider` has the expression of `adult-http` and was read, not run. `ProviderHttp` also takes `x-ratelimit-reset-after`,
`x-ratelimit-reset` and `ratelimit-reset` as stated. `OpenSubtitles.js:103` and `:107` take `reset_time_utc` for the download quota: with a
reset in the year 9999, one of three downloads reached the provider, for an answer of 200 and of 406.

## The ceiling

- RFC 9110, section 10.2.3, defines `Retry-After` as an HTTP date or a non-negative decimal number of seconds. It gives no upper bound.
- The provider documents were not read for this change. The server already holds one length for the longest wait of a provider: the
  OpenSubtitles download quota, 24 hours when the answer names no reset (`ProviderHttp.js:43`, `OpenSubtitles.js:107`).

That constant is the ceiling for every stated wait. It is the longest wait the server itself applies to a provider.

| Way | A right long wait | A wrong one | Verdict |
|---|---|---|---|
| No ceiling, one probe request per default pause (60 s, 10 s) | up to 1,440 requests a day into a pause the provider asked for | ends after one default pause | asks a provider that said not to; needs a probe state in `RequestGate` |
| The default pause as the ceiling | the same | the same | the same |
| 24 hours | kept whole up to 24 hours, then one request a day | ends after a day | chosen: no new state, no new number |

A wait stated correctly for longer than 24 hours costs the provider one more request a day, which states the wait again.

## The function

```js
export const LONGEST_STATED_WAIT_MS = 24 * 60 * 60_000;

/** The moment a stated wait ends, in ms, or null when none is stated. */
export function statedWaitEnd(stated, now, provider)
```

- `stated` is a header's text, a date text or a moment in ms. A text is trimmed; a number of 0 or more is seconds from `now`; any
  other text is read by `Date.parse`.
- Empty, negative, infinite or unreadable: `null`. The caller then applies the default it has for an answer that states nothing.
- The result is at most `now + LONGEST_STATED_WAIT_MS`. A moment in the past is returned as it is: the pause is over.
- `stated` may also be a list of such values, for an answer with several headers: each is read as above, the latest end counts, and the line
  of "Log" is written once, with the longest wait stated.
- `provider` is only for the log: `tmdb`, `anilist`, the host asked for an adult database, the subtitle provider's own name otherwise.

It is a function and not a limit inside `RequestGate.pause`, because the download quota of OpenSubtitles does not go through the gate and
because the gate does not know what was stated. `RequestGate` keeps its contract.

| Caller | `stated` | Default when `null` | Kept |
|---|---|---|---|
| `ProviderHttp.retryAt` | `Retry-After`, `x-ratelimit-reset-after`, `ratelimit-reset`; `x-ratelimit-reset * 1000` as a moment | 60 s | the latest of those stated, at least 1 s |
| `adult-http` | `Retry-After` | 60 s | a stated 0 is also 60 s |
| `AniListProvider` | `Retry-After` | 60 s | the same |
| `TmdbSource` | `Retry-After` | `DEFAULT_PAUSE_MS`, 10 s | a stated 0 is one immediate retry |
| `OpenSubtitles.download`, 200 with none left and 406 | `reset_time_utc` | 24 hours | - |

`retryAt` treats a rate header of 0 or less as not stated, as it does now. The three `24 * 60 * 60_000` become the constant. `retryAt` gets
the provider's name for the log; `ProviderHttp` takes it from `SubtitleProvider`, which has it.

`reset_time_utc` is the reset of the download quota and a wait only there. `providerResponseError` keeps it on the error as the provider sent
it (`statedReset`) and reads no wait from it; `ProviderHttp` sets no `resetAt`. `OpenSubtitles.download` reads it, from the answer or from the
cause of a 406, in one place. So a line is written only for a pause that is applied, and `provider-diagnostics.js` does not import
`stated-wait.js`.

### What changes for valid answers

Nothing for a number of seconds up to 86400. An HTTP date is now honoured by `adult-http` and `AniListProvider`, which waited 60 s for it. An
unreadable or negative value gives the caller's default in every reader; `ProviderHttp` waited 1 s and `TmdbSource` did not wait after a negative one.

Prototype, seconds: `60` 60; `0` 0; `2.5` 2.5; `86400` 86400; `86401` 86400; a date in 30 s 29.3 (a date has whole seconds); `1000000000` 86400; the
year 9999 86400; `-5`, `abc`, empty, `Infinity`, 400 digits: not stated.

## What the viewer sees

As today while a provider is paused: the film opens with the names from the torrent and without that provider's titles or pictures, and the
subtitle menu says that the provider is unavailable. Playback does not depend on it. The difference is that it ends within a day.

## Log

`[provider] {"provider":"tmdb","operation":"pause","statedWaitSeconds":1000000000,"waitSeconds":86400}`, through `providerOutcome`, once per answer
whose wait was cut. A wait that is not cut writes nothing new. The values are numbers, so no text of the provider reaches the line.

## Tests

With a stub `fetch` and a given or mocked clock; requests are counted, nothing waits.

- `statedWaitEnd`: each row of the prototype; 86400 kept without a log line, 86401 cut with one.
- Each caller with `Retry-After: 1000000000` and, where it reads one, a date in the year 9999: no request at 24 hours less 1 ms, one request at 24
  hours. The same for each rate header of `ProviderHttp`, and for a download after `reset_time_utc` in the year 9999, with 200 and 406.
- Each caller with 60, 0, a date in 30 s and no header: the pause of the table "Today", except as "What changes" states.
- The log line: both numbers and the provider's name.
