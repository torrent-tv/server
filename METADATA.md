# Media metadata

`POST /api/metadata/identify` returns `work` once any work matches the names.
Identification is a progressive enhancement: it never blocks playback, it
always chooses when it has candidates, and a card may change when the duration
or the audio languages arrive (torrent-tv/meta#172).

## Choosing among several works of one title

`services/metadata/candidate-score.js`. Candidates are search results whose
title (or original title) equals a searched spelling or begins with it followed
by a whole word, then alternative titles, then episode names.

1. A candidate that contradicts the release is set aside: a film for numbered
   episodes, or a known runtime whose ratio to the measured file's duration
   is below 0.7 (shorter divided by longer). Missing runtime is not a
   contradiction. If every ranked candidate contradicts the release, no work
   is returned.
2. The remaining candidates are ranked on title, year, runtime, episodes,
   title spellings, release episode count, episode names and original audio
   language. Each feature has a share from 0 to 1; an unknown share is 0.
   The weights are in `candidate-score.js`. For series, only an explicit
   work year can score against the premiere. A container must state its own
   series title and valid season and episode numbers, along with separate work
   and item dates. A bare container date does not gain scope from a filename's
   episode marker. The same rule applies when filling a missing premiere or
   reporting a work-year disagreement: the bare date remains raw evidence.
   Filename years can describe a season or edition; an episode's own year is
   not the premiere. Conflicting explicit work years for the same scope do not
   score. A torrent descriptor's
   creation date is never the year of the work: it only breaks equal-score
   ties between known years on opposite sides of its year. It does not
   exclude candidates or prefer a more recent plausible premiere.
3. When AniList holds exactly one anime under the title and TMDB chose a work
   that disagrees with it, the TMDB candidate of its kind and year is taken
   instead (`identification: "anilist"`).

One probed file can send `measuredEpisode: { season, episode }` with its
`durationSeconds`. The two numbers come from that file's own marker, not the
release's list of episodes. A special, part, multi-episode file or marker
without an explicit ordinary season has no exact scope. For competing series
with exact scope, at most five leading candidates are supplemented from that
season, under the identification deadline. A single valid runtime for the
exact numbered episode takes precedence over TMDB's series aggregate. A
missing, invalid or differently numbered entry leaves the series aggregate
as the fallback; without either, the runtime is unknown. The season cache is
shared with episode-title checks and presentation, but the episode matching
response still carries only number, name and still.

The answer carries ranked candidates with their shares, score, contradiction
and, when measured, the runtime scope used. Diagnostics name the chosen reason
and actual scoring scope, not the requested scope when only an aggregate was
available.

## A work the address names

Once identified, the page writes the open file's work into its address:
`type` (`tmdb`, `imdb`, `anilist`), `id`, `kind` (`movie`, `tv`; required for
TMDB, which numbers films and series apart), `category` (`anime`, `adult`) and
for an episode `season` and `episode`. The share link carries the same. On a
refresh or a shared link the page sends `record: { type, id, kind }`, and the
record is looked up instead of searched for. For a direct lookup of a series
with a measured numbered episode, compatibility uses the same cached episode
runtime before the series aggregate. With no measured episode, no extra season
read is made. With no `fileIndex` in the address, `season` and `episode` open
the one file whose marker names that episode.

The work contains two separate sections:

1. `sources`: provider records keyed by `tmdb` and `anilist`. A missing provider
   key means that provider has not established a matching record.
2. `normalized`: presentation fields (`kind`, `title`, `originalTitle`, `year`,
   `isAnime`, `overview`, `images`, `seasons`) and their `provenance`.

Normalized kinds are `movie` and `series`. Unknown anime classification is
`null`. Provider records are not overwritten by other providers. Images name
their provider, file, dimensions and role. TMDB remains the artwork and episode
title source. An AniList-only identity has no invented TMDB artwork or seasons.

The browser's metadata state keeps `markers` from the proxy independently of
`episodes` matched against TMDB. Labels use release numbers; titles are used
only after episode matching. A mismatch never changes the release numbering.

## Sources and their interface

Every source extends `MetadataProvider` (`services/metadata/`), the way the
subtitle sources extend `SubtitleProvider`, and `MetadataRegistry` holds the
list. A source states the evidence it takes (`names`, `release`, `fingerprint`,
`container`, `externalIds`) and the stage it answers in: primary (TMDB), supplementary
(AniList, asked with the answer so far) or evidence only (the media container).
The registry never asks a source about evidence it does not take.

A provider that states how long to wait (`Retry-After` in seconds or as a date)
is not asked until then, and for at most 24 hours
(`stated-wait.js`). A shortened wait writes a `[provider]` line with the stated
and the applied seconds.

1. Each source keeps its own record. `fields(record)` reduces it to the common
   format of `normalize-work.js`; a field the record does not state is
   `undefined`, so the next source supplies it.
2. Preference is stated per field in `FIELD_PRIORITY`, not per source, and the
   `provenance` of the answer names the source of each field.
3. The media container (`ContainerMetadata`) is a source and evidence at once.
   The proxy reads it from the opened file — Matroska `Tags`, `Info/Title`,
   chapters and the `cover.*` attachment, the MP4 iTunes item list and
   QuickTime keys, AVI `LIST INFO` — only from the first and last piece of the
   file, which opening it fetches anyway (proxy
   `GET /api/sources/:key/files/:i/container-metadata`). The proxy is trusted;
   the shape of every value is still checked and bounded, because the bytes of
   a file are not.
   1. As a source: its title (when it is not a release name), year and
      description enter normalization after the databases. Genres stay in its
      record: LostFilm states `Drama` for nearly every work.
   2. As evidence: every title it states is another name to search — a release
      name is read like one, which is how it adds a year the file name lacks; a
      stated season or episode makes the request a series (`kindHint: "tv"`),
      and a stated episode title is matched against the series' episodes when
      the release itself states none.
   3. An `IMDB`, `TMDB` (`movie/<id>`, `tv/<id>`) or `TVDB` id replaces the
      search with a lookup: TMDB's work for a TMDB id, TMDB "Find by ID" for the
      others (`MetadataService.identifyById`). An id that names no work or more
      than one leaves the search by name to decide.
4. What a file states is kept by the torrent's infohash and the file's index
   (`ContainerRecords`, the disk cache's `container` namespace). The page sends
   `source: { infoHash, fileIndex }` with every identification of one file; with
   `container` the record is kept, without it the kept record is used and
   returned as `container`. The page can also use
   `POST /api/metadata/container` when it only needs to keep the record.
5. On the page (`media-info.js`), a file can fill an empty episode title, year,
   description and cover. New evidence can lead to a different work. A late
   season answer must still match both the release selection and the work it
   was requested for. The artwork key and address read the catalogue ID from
   the raw work; enrichment of the same ID does not change the key.
6. A raw file hash is not a work ID. An independent subtitle hash match can
   correct a card only when the direct lookup resolves that ID, not when name
   search supplies the answer or a container ID names a different work. On
   arrival, the hash lookup must still refer to the chosen file, if one is
   known, and agree with the current explicit container ID, even if its own
   lookup is pending. The page reads the chosen file from loading's shared
   fact, so the guard applies while the file is opening, before it plays.
   An accepted exact hash result cannot be replaced by an older name answer.
   A committed catalogue change emits one `[media-info] work-switch` line:
   phase, old and new catalogue IDs, evidence flags, and the reported reason
   and scoring scope when available. It carries no release names, paths, URLs,
   hashes, or provider records.

## Reading release names

`parseReleaseName` (`services/metadata/release-name.js`) is synchronous, and its
time grows faster than the length of a name. While answering a request the server
therefore reads names through `readReleaseName`
(`services/metadata/read-release-name.js`):

1. One name is read per turn of the event loop, over all requests, so other work
   runs between any two names: the request's names and episode titles, the titles
   a container states and the names in a provider's results.
2. A name longer than 300 characters, the limit of a name in a request
   (`MAX_NAME_LENGTH`, `title.js`), is read as an empty one. An AniList name of
   any length is still compared whole with the title searched for.
3. A read longer than every one before it since the start is logged with its time
   and the length of the name, never the name:
   `[metadata] release name read in <ms> ms (<length> characters), the longest since start`.

## Provider selection

1. Always query AniList when a release name has an anime hint, including anime,
   OVA, ONA or one of the supported fansub group names.
2. Without such a hint, query it when TMDB returns `not-found` or identifies a
   work carrying the `anime` keyword. An unavailable or ambiguous TMDB search
   is not treated as a missing work.
3. AniList identification requires an exact normalized main or alternative
   title, the stated year and compatible format. Alternative titles containing
   a year are parsed by the same release-name reader. Incomplete searches and
   multiple matches are not selected.
4. A confirmed AniList identity may supply its canonical names for another
   TMDB search. It does not infer TMDB episode ordering or seasons.

AniList uses public GraphQL without credentials: one concurrent request, starts
spaced at 0.45 per second, eight queued searches, a four-second fetch timeout,
128 KB answers, a one-megabyte search cache with one-hour expiry and shared
in-flight searches. Rate refusals pause requests; failures preserve TMDB data.
No provider request blocks playback.

## Artwork

Portrait players prefer a work poster; landscape players prefer a work
backdrop. Episode stills and the other orientation are fallbacks. TMDB image
dimensions select the smallest sufficient rendition for the player dimensions
and device pixel ratio. When the original is insufficient, it is centered,
fitted within the player and displayed at no more than one image pixel per
device pixel. Video rendering itself is unchanged.

## Supplied anime examples, checked 2026-10-01

Reading `.torrent` names and file lists does not start a torrent.

1. Drifters: TMDB `tv/68103`, AniList `21123`; file episode numbers were already
   parsed by the proxy.
2. Koukaku Kidoutai (2026): AniList `177699`, matched by its year-bearing synonym;
   canonical titles then identify TMDB `tv/255358`.
3. Howl's Moving Castle: TMDB `movie/4935`.
4. Nausicaa: TMDB `movie/81`; TMDB's English title is currently "Warriors of the
   Wind", which is retained rather than silently replaced.
5. Princessa.Mononoke.1997: neither provider establishes that spelling. The
   release's name remains visible. No hand-written title substitution is added.

The checks combine the new AniList adapter with the deployed TMDB service.
New TMDB image dimensions and keywords are verified using controlled provider
answers; they require the updated server before being available in production.

## Russian transliteration fallback

Only after ordinary TMDB and AniList identification returns `not-found`, search at most three distinct Latin title words (five or more letters), using the existing cache and provider gate. Require exactly one stated year and a matching kind. Check at most five candidates against complete Russian catalog titles using bounded transliteration variants. Capped searches, unavailable checks, and multiple identities cannot select a work. This is not fuzzy title matching. A catalogue title longer than 300 characters is not matched by its transliteration.

`subtitleEvidence?: { titles: string[], years: number[] }` accepts at most four bounded titles and years. Evidence comes from explicit ASS/SSA header fields preserved by the proxy in `NOTE TORRENT-TV-METADATA`. Already-loaded sidecars may trigger one retry after `not-found`; generic `Title` is usable only for a film. Dialogue, subtitle language, and author/update dates do not identify a work. No extra subtitle download is requested. Missing header metadata adds no evidence.
