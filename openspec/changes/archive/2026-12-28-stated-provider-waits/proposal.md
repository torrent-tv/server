# Bound the waits a provider states (torrent-tv/meta#588)

## Why

A metadata or subtitle provider that is asked too often answers how long to wait, and the server does not ask it until then. The server takes
that time as stated. One answer with a wrong number leaves every viewer without that provider's titles, pictures or subtitles until the
server restarts. The same header is also read in four places in four ways.

## What

- One function turns a stated wait (seconds, an HTTP date, a reset time) into the moment the pause ends, at most 24 hours ahead
  (`services/metadata/stated-wait.js`).
- Every reader of a stated wait calls it: `ProviderHttp`, `adult-http`, `AniListProvider`, `TmdbSource` and
  `OpenSubtitles`.
- A wait that is cut is logged with the stated and the applied time.

## Not changed

Waits of up to 24 hours. The request limits per provider, the number of retries, and what is asked for.
