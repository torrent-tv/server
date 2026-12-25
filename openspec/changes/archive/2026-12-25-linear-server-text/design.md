# Design

## Measurements

All times are pure functions under Node 24.23.0 on an Apple M5 Pro, least of several runs where a ratio is given, 2026-12-25. Nothing
ran a server, a test or a torrent. The droplet has 1 vCPU (meta `research/droplet-disk-and-dockerd-2026-10-05.md`); its speed was not
measured, so every time below is for the Mac only.

"Same results" was compared between the old code and a prototype of the replacement on 200,000 generated strings for each expression,
for `removeGroups`, for the converter and for the own code of `parseReleaseName` with both libraries stubbed: no difference.

## Exact replacements

### Subtitles, `services/subtitles/convert.js`

- S1, line 29, `/\{[^}]*\\p[1-9]/u.test(raw)` becomes `isDrawing(raw)`: it walks the text from `}` to `}` with `indexOf` and
  answers `true` at the first piece in which a `{` is followed by `\p1` to `\p9`. The last, unclosed piece is checked too.
- S2, line 30, `raw.replace(/\{[^}]*\}/gu, "")` is applied to the text up to and including its last `}`, and the rest is appended
  unchanged: `raw.slice(0, cut).replace(/\{[^}]*\}/gu, "") + raw.slice(cut)` with `cut = raw.lastIndexOf("}") + 1`. Every `{`
  before the cut has a `}` after it, so each search ends at a match. `\{[^{}]*\}` is not equivalent.

  Peak resident memory of one conversion in a child process, one dialogue text repeating the unit up to the 4 MiB download limit,
  Node 24.23.0, Apple M5 Pro, 3 runs each, 2026-12-25, in MiB. Plain text takes 56.

  | Unit | on main before this change | a replacement callback per match, a list of pieces for the drawing check | S1 and S2 |
  |---|---|---|---|
  | `{}` | 52 | 430 to 436 | 57 |
  | `}` | 56 | 117 to 118 | 59 |
  | `{a}` | 52 | 274 to 275 | 57 |

  The same results as the callback form on 300,000 generated texts.
- S3, lines 19 to 23: the positions of `start` and `end` are taken once, when a `Format:` line is read (line 19), and used for every
  `Dialogue:` line. A missing column stays `-1`, so the field stays `undefined` as today.

### Release names, `services/metadata/release-name.js`

Each replaced expression becomes a named export of the module, called where the expression was, so that each has its own time test:
`parseReleaseName` as a whole cannot be used for one, because `guessit` alone is not linear.

- `removeGroups(text)`, lines 76 to 88: see below.
- `statesEpisodeCount(text)`, line 101: `/\d+\s*из\s*\d+/u` becomes `/\d\s*из\s*\d/u`. The result is only a yes or no.
- `trimWord(word)`, line 226: `/^[-–—,:;]+|(?<![-–—,:;])[-–—,:;]+$/g`.
- `trimTitleEnd(title)`, line 250: `/(?<![\s\-–—,:;])[\s\-–—,:;]+$/g`.
- `trimRun(run)`, line 256: `/^[\s\-–—,:;]+|(?<![\s\-–—,:;])[\s\-–—,:;]+$/g`.
- `parenthesizedTitles(text, primaryTitles)`, lines 272 to 282 and `parenthesizedTitle`, lines 184 to 194. Not in the issue's list, the
  same function: the scripts of the primary titles are computed again for every parenthesized group. They are computed once after
  line 266 (`primaryTitles` does not change after it) and passed to `parenthesizedTitle`, also from line 302.
- `withoutYearSuffix(value)`, line 303: `/(?<!\s)\s+(?:19|20)\d{2}(?:[-–](?:19|20)\d{2})?$/u`.
- `isDiscName(name)`, line 321: `VTS[_ .-]?\d+[_ .-]?\d+` becomes `VTS[_ .-]?(?:\d+[_ .-]\d+|\d{2,})`; the rest of the expression
  stays.

The exact shape of `parenthesizedTitles` (what it returns for the caller to push under `seen`) is the implementer's; the order of
titles does not change.

#### `removeGroups`

Today each pass is one global replace of the innermost groups, repeated until nothing changes: a name of nested brackets costs a pass
per level. The result has two properties a plain single stack does not give: in one pass a group of one kind of bracket swallows
brackets of the other kinds inside it (they never become groups of their own), and `groups` is ordered by pass, then by position.

The replacement keeps the passes and does only the work each one changes:

1. The characters are a linked list by index. The brackets of each of the three kinds are a doubly linked list of their own.
2. A candidate is an opener whose next bracket of the same kind is its closer. The first pass's candidates are collected while the
   lists are built.
3. A pass takes its candidates in order of the opener. A candidate that starts before the end of the last group taken is skipped. For
   a taken one the content is read along the character list, its brackets are removed from their lists, and the whole group becomes
   one space.
4. Removing a bracket can make its two neighbours of the same kind a candidate. It goes to the next pass, never to the current one.

Every character is removed once. The candidates of a pass are sorted, which is the only part above linear.

### Header, `store/proxy-clients-store.js`

S6, line 65: `/\/+$/` becomes `/(?<!\/)\/+$/`.

### Season files, `services/metadata/episode-match.js`

S7, lines 76 and 137: the episode or claim is pushed into the array already in the map; a new array is made only for a new key. No
other holder of either array exists (by reading lines 71 to 157).

## Release names (S4)

### What holds the loop today

`parseReleaseName` (`release-name.js:202`) is synchronous. One `identify` request that finds nothing reads its names four times and
its evidence titles once: `MetadataService.js:371` (titles) and `:378` (names), `AniListProvider.js:83`, `MetadataService.js:208`
(the last resort, `TmdbProvider.lastResort`), `routes/api/metadata/identify/post.js:219` (the reply). `post.js:81` adds one for a
`hashIdentity` request, `AniListProvider.js:100` reads every name of every AniList result, `ContainerMetadata.js:72` the container's
titles, `adult-name-evidence.js:12` up to four names per scene.

Lengths: the page's names are at most 300 (`post.js:39`), evidence titles 160 (`post.js:45`), container texts 300
(`ContainerMetadata.js:30`). AniList's titles and synonyms have no limit but the answer's 128 KiB (`AniListProvider.js:240`), and they
are also sent back into identification as names (`AniListProvider.js:144` and `:190`).

### How the slowest inputs were searched

88 repeated units at 300 characters; then a random search over about 75 units (repeating patterns of one to five units, kept and
mutated while slower), 55 s per run, two seeds at 300 and one at 160, and 45 s at 300 through the whole `parseReleaseName`. The search
is not exhaustive.

| Input | Time, one name |
|---|---|
| 1,543 real names and titles (meta `research/metadata-candidate-names-2026-10-21.json`, longest 96) | `guessit` p50 0.9 ms, p99 1.6, most 2.7 |
| worst found, 160 characters | `parseReleaseName` 16 to 18 ms |
| worst found, 300 characters | `guessit` 70 ms; `parseReleaseName` 56 to 60 ms on the patterns re-measured |
| the same pattern, 1,200 characters | 635 ms |
| the same pattern, 4,800 characters | 9.0 s |

One name of 128 KiB was not run; the growth above puts it in hours.

A request at the page's limits (24 worst names of 300, 50 worst titles of 160): the first pass over titles and names took 2.5 s without
a break, one further pass over the names 1.5 s; a request that finds nothing is that first pass and three more, 7.0 s (computed from
the two measured passes).

A real AniList answer (8 public searches on 2026-12-25, the query of `AniListProvider.js:19`): at most 24 KB, 257 names, longest name
124 characters. Four of those answers together (what one request may ask, `AniListProvider.js:88`), 853 names, took 0.8 to 0.9 s;
with cached answers nothing runs between them (by reading `AniListProvider.js:94` to `:103` and `#ask`).

### Options

| Way | Longest hold | Other cost | Verdict |
|---|---|---|---|
| Remember results per name within a request | 2.5 s: the first pass stays whole | 6 % of the AniList names above repeat | does not meet AC3 |
| Bound the length of AniList names only | 2.5 s for a request; 853 honest names still 0.9 s | none | does not meet AC3 alone |
| A check that leaves slow names out of `guessit` | depends on a threshold | a chosen number; a real name past it gets another answer | rejected |
| A worker thread | about none | 48 MB more resident memory (79 to 127 MB; 393 MB were free on the droplet, `research/metadata-enrichment-2026-09-30.md`), 59 ms to the first answer, 48 to 50 ms per restart; message cost within noise (1.04 against 1.07 ms per name); an owner for start, restart and shutdown; without the length bound also a time limit with no source for its value | rejected for now |
| One name per turn of the event loop, and the length bound | one name: 79 ms measured with one worst request, 84 ms with four at once; 12.5 ms on the 853 AniList names | 0.016 ms per turn; no memory | chosen |

Choice: the root of the hold is that any number of names is read with nothing between them, and that AniList text of any length reaches
a superlinear function. Reading one name per turn and bounding the length removes both with no new thread. What remains is a hold of
one name of at most 300 characters: about 1 ms for a real name, 79 to 84 ms on the Mac for the worst found; today's converter takes
43 ms on an ordinary ASS file at its 4 MiB limit. A worker would remove that remainder too; every caller below is asynchronous after
this change, so only the body of the reader would change if the droplet's log shows it is needed.

### The reader

New module `services/metadata/read-release-name.js`:

```js
import { setImmediate as nextTurn } from "node:timers/promises";

let previous = Promise.resolve();

export function readReleaseName(raw) {
  const name = String(raw ?? "");
  const reading = previous.then(() => nextTurn()).then(() => parseReleaseName(name.length > MAX_NAME_LENGTH ? "" : name));
  previous = reading.catch(() => {});
  return reading;
}
```

One queue for the whole process: waiting on `setImmediate` alone would let every concurrent request read a name in the same turn.
Callers read their names one after another, never with `Promise.all`, so concurrent requests take turns name by name.

`MAX_NAME_LENGTH = 300` moves to `services/metadata/title.js` and `post.js` imports it: it is the limit the route already applies to a
name. A longer name is read as an empty name (no titles, no year). It reaches the reader only from AniList or TMDB text: the longest
AniList name measured is 124. AniList's whole-name comparison (`AniListProvider.js:99`) still applies to it.

`parseReleaseName` stays synchronous and exported, for tests and for the one synchronous default below. No server code calls it
directly.

### Callers

- `MetadataService.js:208`, `:371`, `:378`: a loop with `await readReleaseName`. Lines 371 and 378 stay before the request's deadline
  is set, so reading does not use the provider's time.
- `AniListProvider.js:83`: the same. Lines 98 to 103: the whole-name comparison of all names first, then, only when none matched, the
  names are read one at a time until one matches.
- `post.js:81` and `:219`: `conflictsWithHashIdentity` becomes asynchronous; the reply's `releaseEvidence` is filled in a loop.
- `adult-name-evidence.js`: `matchesAdultNameEvidence` becomes asynchronous; `ThePornDbProvider.js:84` and `StashDbProvider.js:83`
  await it.
- `ContainerMetadata.js`: `isPlainTitle(title)` and `fields(record)` stay synchronous for their present callers. `fields` takes a second
  argument, the test of a title, with `isPlainTitle` as its default. A new method `fieldsInTurns(record)` reads the record's titles with
  `readReleaseName` until one is stated whole and calls `fields` with that answer. `MetadataProvider` gives `fieldsInTurns` as
  `this.fields(record)`; `MetadataRegistry.#merge` (lines 145 and 278) becomes asynchronous and calls it.

### Log

The reader times each read and writes `[metadata] release name read in <ms> ms (<length> characters), the longest since start` when a
read is longer than every one before it. No threshold and no name. It shows on the droplet what the remaining hold is.

## Combining marks (found while planning)

`normalize("NFKD")` and `normalize("NFC")` sort a run of combining marks of different classes in quadratic time. On `а` followed by
alternating U+0301 and U+0316: `normalizeTitle` (`title.js:27`) 4.4 ms at 4,000 marks and 1.07 s at 64,000;
`matchesRussianTransliteration` (`russian-transliteration.js:31`) 10 ms and 2.1 s. AniList names reach `normalizeTitle` unbounded
(`AniListProvider.js:99`), and TMDB titles up to 512 KiB (`TmdbSource.js:20`). The reader's bound does not cover them.

- `title.js`: `.replace(/\p{M}+/gu, "")` also before `.normalize("NFKD")`; the removal after it stays. Over every code point, a mark
  decomposes only into marks, and 200,000 generated strings gave the same results. At 64,000 marks: 0.8 ms.
- `russian-transliteration.js`: `matchesRussianTransliteration` returns `false` before line 31 when `String(russian)` is longer than
  `MAX_NAME_LENGTH`. Marks cannot be removed there, since `й` and `ё` are composed from them. This changes the answer only for a
  catalogue title longer than 300 characters matched by its spelling.

## Tests

Time rule: each place is measured at n and 16n, the least of several runs at each, and passes below a ratio of 64, the geometric mean
of 16 (linear) and 256 (quadratic). Measured old code and prototype:

| Place | Input of size n | n | old at n / 16n, ms | new at n / 16n, ms |
|---|---|---|---|---|
| S1 (converter) | one `Dialogue:` text `{` × n then `}`; a second, plain cue | 2,000 | 1.7 / 370 | 0.003 / 0.02 |
| S2 (converter) | `{` × n then `a` (old S1 is slow on it too) | 2,000 | 3.8 / 744 | 0.004 / 0.03 |
| S3 (converter) | `Format:` of `x,` × n/2 then `start,end,text`; n/2 empty `Dialogue:` lines; one valid cue | 4,000 | 4.3 / 1036 | 0.3 / 6.2 |
| `removeGroups` | `(` × n/2 then `)` × n/2 | 2,000 | 1.9 / 380 | 0.22 / 3.0 |
| `statesEpisodeCount` | `1` × n then `из` (without `из` the old one is fast) | 2,000 | 3.4 / 968 | 0.003 / 0.05 |
| `trimWord`, `trimRun` | `a`, `-` × n, `a` (with no leading `a` the old one is fast) | 2,000 | 1.9 / 385 and 1.6 / 425 | 0.006 / 0.1 |
| `trimTitleEnd` | the same | 2,000 | 1.9 / 430 | 0.006 / 0.1 |
| `parenthesizedTitles` | a title of `Слово ` × n/12, text of `(Some Words) ` × n/26 | 4,000 | 5.5 / 1292 | not measured alone |
| the same, the whole own code with both libraries stubbed | the same | 2,000 | 1.4 / 313 | 0.19 / 3.0 |
| `withoutYearSuffix` | `a`, tab × n, `a` | 2,000 | 1.8 / 456 | 0.01 / 0.1 |
| `isDiscName` | `VTS`, `1` × n, `x` | 2,000 | 1.5 / 466 | 0.003 / 0.1 |
| S6 `upsertClient` | `/` × n then `x` | 2,000 | 1.5 / 373 | 0.01 / 0.1 |
| S7 `matchSeason`, claims | n files claiming one episode | 2,000 | 2.3 / 1241 | 0.29 / 5.7 |
| S7 `matchSeason`, titles | n episodes of one name, no file | 2,000 | 2.0 / 1204 | 0.31 / 4.4 |
| `normalizeTitle` | `а` then n marks, U+0301 and U+0316 in turn | 4,000 | 4.4 / 1074 | 0.1 / 0.8 |

The named exports do not exist in the old code, so "fails on the old code" is shown for them by putting the old expression back into
the export and running the test.

AC2: named cases, and generated input with a fixed seed against the old expression copied into the test, for the same places; for the
converter, S1 to S3 together.

AC3: through `handleApiMetadataIdentifyPost` and through `MetadataService` with a fake source and a fake AniList `fetch`, never the
network. A `setImmediate` that re-arms itself counts the turns of the loop while one request with many names is answered, and while two
are: the count is at least the number of names read. One timer alone would pass with a single pause at the start. A name of 301
characters is read as an empty one, one of 300 is not.

## Found, not part of this change

- `anitomy` 0.0.35 throws on some names: the change `read-names-anitomy-rejects`, a commit of its own.
- `public/domain/media-info.js:361` calls `normalize("NFKD")` in the browser; the page is its own issue.
