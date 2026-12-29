# Test plan

No test starts a browser, a proxy, a connection to one or a torrent. Fragments and playlists are built in the tests
(`test/fixtures/mp4-fragment.js`, `caption-fragments.js`, `mpeg-ts.js`), with the tags, boxes and flags read in pieces of the proxy's ffmpeg; no media
file is added. Limits are counts of reads, bytes, calls and
requests; clocks are mocked. The `timeout` of a test is a backstop only. The stated counts are 100,000 samples and 1,000 caption units, not the
100,000,000 and 16,000 of the specification: they show the same fault, and a check that walked them would be slow without filling the memory.

## Scope and risk

| Area | Risk and depth | Tests, each run as `node --test test/<name>.test.js` |
|---|---|---|
| `domain/proxy-playlist.js`, new | High, a wrong refusal ends a film: every accepted tag and form of a line, both bounds | `proxy-playlist`, unit |
| `domain/proxy-fragment.js`, new | High, the same: every rule at its bound and one past it, every length of each body | `proxy-fragment`, unit |
| `domain/webrtc-hls-loader.js` | High: refused, accepted, given up; the installed hls.js over it | `hls-loader-refusal`, integration |
| `utils/hls-js-file.js`, new | High, it changes what every viewer's player runs: the installed file as its own worker and as the page's module, before and after; every expression missing and twice | `hls-js-file`, `hls-js-lengths` (worker), `hls-js-player` (main thread), integration |
| `domain/hls-player.js`, the settings `play` gives hls.js | Low: the three settings | `hls-player-config`, unit |
| `server.js`, `/vendor/hls.min.js` | High for the text and the start check, low for the headers | `served-hls-file`, integration, `server.js` as a process on 127.0.0.1 |
| `domain/torrent-session.js`, `waitForHlsPlaylist` | High: three statuses, four kinds of `Retry-After` | `playlist-wait-state`, unit |
| `components/loading/loading.js`, the opening | High: each wait, before them, a replaced opening | `opening-player-failure`, integration of the page's own methods |

Not in scope: `hls-load-control.js`, which does not change (the `hls-load-control` tests hold what `canRetry: false` does).

## Cases

"No module" in the last column: the test calls the function `design.md` names and fails because its file is not there; what the page does
without it is shown by `hls-loader-refusal` and `served-hls-file`, which fail on behaviour. "Passes" marks a guard of what must stay; it
carries no `todo`. Rows with "accepted", "the unchanged file reads" or a count in it were measured on 2026-12-29 at a3d31860; there
"unchanged" is the installed `hls.min.js` and "served" the file the server makes of it. Each such test also ran green over the prototype's code.

| AC | Case | Expected | Before the code |
|---|---|---|---|
| | **`proxy-playlist`** | | |
| AC2 | The proxy's media playlist, fMP4 and MPEG-TS; ffmpeg's growing one; a master with a soundtrack; a soundtrack named `Cut #EXTENDED #1`; a first segment numbered 9000000000; an empty text | `null` | No module |
| AC1 | `EXT-X-SKIP`, `DEFINE`, `PART`, `DATERANGE`, `BYTERANGE`; `EXT-X-MAP2`; `EXT-X-` alone | Refused, the tag named | No module |
| AC1 | `EXT-X-SKIP` after an `EXTINF` and after an address on one line | Refused | No module |
| AC1 | `EXTINF` and `EXT-X-TARGETDURATION` of 2147483; of 2147483.5, of 2147484, after a space, with a fraction | Accepted; refused with both numbers | No module |
| AC3 | An `EXTINF` of 400 digits; a tag with a name of 400 letters | 32 characters of each in the reason | No module |
| AC2 | A master without a picture size; a soundtrack without name and language, and one named `a, b=c`; ffmpeg's finished playlist; a last piece of 0.001 s; a duration without a comma, as `.5`, with a title; a comment; empty lines; `\r\n`; no end of the last line | `null` | Passes |
| AC1 | A line of spaces, of tabs; an address with a space in it, before it, after it; `#EXTINF` with spaces after its number, with a word, with nothing, alone; attributes without `=`, with an open quote, with `CODECS`, with a space after a comma, with a comma at the end; `#EXT-X-MAP:` alone; each inside a playlist and with `\r\n` | Refused, at most 32 characters of the line in the reason | Accepted |
| AC1 | A line of two words, then `EXT-X-SKIP` | The tag is named | Passes |
| AC1 | `#EXTINF` with a space before its number; an attribute's name alone, a space in a value without quotes, two attributes with no comma between them | Refused, with the line's first 32 characters | Passes |
| AC2 | A duration that ends with its point; a soundtrack with an empty language; an address of two names, and names with a capital letter, a dash or an underscore first and dots inside | Accepted | Passes |
| AC1 | An address with `..` or `.` as a name, a name that begins with a point, a query, a number sign, a scheme, a host, a slash at either end, two slashes together, four names, an encoded point, an encoded letter, a backslash, a letter that is not ASCII; each as a line and as the `URI` of a soundtrack | Refused, with the line's first 32 characters | Accepted |
| AC1 | A map that names `other.mp4`, `v/init.mp4`, `init.mp4.bak` or `initxmp4` | Refused, with the line's first 32 characters | Accepted |
| AC1 | A map with one of the two quotes of `init.mp4` missing | Refused, with the line's first 32 characters | Passes |
| AC1 | A soundtrack with a `GROUP-ID` other than `"aud"`, a `TYPE` other than `AUDIO`, and `NAME`, `LANGUAGE`, `AUTOSELECT`, `DEFAULT` or `URI` of another form; a variant with an `AUDIO` other than `"aud"`, and `BANDWIDTH`, `AVERAGE-BANDWIDTH` or `RESOLUTION` of another form; each in a line that is otherwise the proxy's | Refused, with the line's first 32 characters | Passes |
| AC1 | A map, a soundtrack and a variant with each attribute left out that the proxy always writes, with each twice, with each two neighbours in the other order, with an attribute of another line; a soundtrack with `AUTOSELECT=NO` | Refused, with the line's first 32 characters | Accepted |
| AC1 | A soundtrack and a variant without `AUDIO`: the variant before it, after it, beside a variant that has it, without a picture size, beside a soundtrack that is not the default; lines that end with `\n` and with `\r\n` | Refused | Accepted |
| AC1 | A `\r` without `\n`, U+2028 and U+2029, each inside a comment and at its end, after a tag, in the name and in the language of a soundtrack, at the end of the text | Refused | Accepted |
| AC1 | The same three in a line of another form | The reason names the line ends | Passes |
| AC1 | A variant with another group beside a soundtrack | Refused, with the line's first 32 characters | Passes |
| AC2 | A comment and an empty line that end with `\r\n`; a media playlist and a variant without `AUDIO` in one text | Accepted | Passes |
| AC2 | A soundtrack without a language; a variant with a soundtrack and without a picture size, one without `AUDIO` or with it where there is no soundtrack; two soundtracks after two variants | Accepted | Passes |
| AC1 | A tag of the list inside a comment (after text, after `#`, after a lone `\r`, on the first line), after the first character of the text, an address, the title of a segment, the name of a soundtrack | Refused, the tag named | Accepted |
| AC3 | A refused line with control characters and a tab | `?` for each but the tab in the reason | Passes |
| | **`proxy-fragment`** | | |
| AC2 | Nine valid fragments, one with the flags ffmpeg writes, an init segment, MPEG-TS, an empty body, box sizes of 2 | `null`, and no byte changed | No module |
| AC2 | Each of them cut at every length from 0 to its own | An answer, no error | No module |
| AC1 | A run with each column, and with all: the 3 samples it lists; 4 | Accepted; refused with both numbers | No module |
| AC1 | A last sample, and a last reference, that its box holds only in part | Not counted as listed | No module |
| AC1 | 100,000 samples, one listed | The reason in the words of `design.md` | No module |
| AC1 | Samples without a size, with a `tfhd` and without one | Refused | No module |
| AC1 | The sum of the samples equal to the fragment; one byte more: a listed size, a `tfhd` size, sizes of 1 and of 0, the last of three listed samples, the last of two runs, tracks, `moof` boxes | Accepted; refused with both numbers | No module |
| AC1 | One sample of 4,000,000,000 bytes; 40 runs over one stretch | Refused | No module |
| AC1 | `sidx` of version 0 and 1: what it lists; one more; 65,535 with none | Accepted; refused with both numbers | No module |
| AC1 | `moof`, `traf` and `trun` of a stated size 0, 1 or past what holds them; two `tfhd` | Read as hls.js reads them | No module |
| AC1 | A stated size of 2, then a `moof` 2 bytes on; a `moof` after an accepted `sidx` | The samples of the `moof` are checked | No module |
| AC2 | A `tfhd`, a `trun` and a `sidx` that end before a field they announce | The field is 0 | No module |
| AC2 | A `tfhd` with a base of 0; of the fragment's length; one it announces and does not hold | Accepted | Passes |
| AC1 | A base of one byte more, of 2^32, of 2^55; of 100,000 in the last of two tracks | Refused with both numbers | Accepted |
| AC1 | The size of the samples after a base: their sum equal to the fragment, one more | Accepted; refused | Passes |
| AC1 | Reads for 100,000 stated samples against 2 (listed) and 1,000 (one size for all); for 65,535 references against 2 | No more | No module |
| AC1 | Reads for samples of 4,000 bytes against 40; for 1,000 samples of one stated size against 1 | The same | No module |
| | **`hls-loader-refusal`** | | |
| AC1 | A playlist with `EXT-X-SKIP`, one with 2147484 s, a fragment of 100,000 samples that lists one | `onError` once with `canRetry: false`, no `onSuccess` | `onSuccess` gets the body |
| AC3 | The same three | One log line with the path and what is stated; the page's last refusal is that reason | No line |
| AC1 | A refused fragment, then an accepted one | One link sample, of the second | Two |
| AC3 | The wait trace of a refused fragment | Ends as `refused`, with the status | Ends as `body-complete` |
| AC1 | The installed hls.js, a refused master and a refused variant playlist, two minutes of its own waits | One fatal error that ends the output, one request | No error |
| AC2 | The proxy's media and master playlist, an init segment, a fragment | `onSuccess` with the same object, unchanged | Passes |
| AC2 | The body of a load that was given up | No callback, no line | Passes |
| | **`hls-js-file`** | | |
| AC1 | Caption units past their sample, both kinds of run: 100 samples in the unchanged file, 1,000 in the changed one | The unchanged reads more than the fragment, the changed at most the fragment | No module |
| AC2 | H.264 without a caption unit, and with one in both kinds of run; AV1 with every value of the fifth byte | The messages of the unchanged file, media by SHA-256; as many caption bytes read | No module |
| AC2 | The end of the changed file | One more line, which says it was changed | No module |
| AC2 | Each of the two expressions missing; found twice | An error that names it and how often it is there | No module |
| AC1 | Each of the 16 expressions of section 5 missing; found twice | An error that names it and how often it is there | No error |
| | **`hls-js-lengths`**, the worker | | |
| AC1 | A run that begins at 2^60 and at 2^63 s; an event with a timescale of 0; an MPEG-TS piece at 1e12 s of the film | Read, with at most two comparisons where a time at the position takes one | Not at its end after 1,000,000 comparisons |
| AC1 | An MPEG-TS piece at 1e6 s | The same | 120 comparisons, 12 at the position |
| AC2 | Two times half a turn of 2^33 apart, one tick more, one turn above and below, four turns; the clock turning over inside an MPEG-TS piece; the film one and about a thousand turns further | The messages of the unchanged file | Passes |
| AC1 | A message that ends with its unit and holds the bytes of another | One message | Two |
| AC2 | One and two messages, and one that holds another, each before the stop bits | The messages of the unchanged file | Passes |
| AC1 | 100 and 200 packets without a table | At most twice the reads (the unchanged file: 2.5 times) | 76,423 and 193,023 |
| AC1 | 200 and 400 PES that continue one unit | At most 3 times the bytes copied | 3.6 and 14.2 million |
| AC1 | 100 and 200 empty packets inside the header of a PES | At most 3 times the list entries moved | 5,151 and 20,301 |
| AC2 | The shorter of each three | The messages of the unchanged file | Passes |
| AC1 | Three gaps of 9.9 s in the sound of one piece | The first filled, with 463 frames | All three filled |
| AC2 | One gap of 9.9 s; of 5 and 4 s; of 12 s; one of 9.9 s in each of three pieces, the second read with the tracks of the first | Silence as in the unchanged file; both filled | Passes |
| AC2 | MPEG-TS in ffmpeg's order of tables with picture and sound; a PES header split over three packets, and inside its time of decoding; a PES of 10 bytes; fMP4 with ffmpeg's flags | The messages of the unchanged file | Passes |
| AC2 | 100 bytes that are no packet, then three packets, ten, and five of which the fourth has no sync byte | The messages of the unchanged file: media, media, none | Passes |
| | **`hls-js-player`**, the main thread | | |
| AC1 | A growing playlist with a last piece of 0.001 s | Asked at 0, 500, 1000 ms | Asked every 1 ms |
| AC2 | The same with 0.5, 1.5 and 4 s | Asked after that time, as by the unchanged file | Passes |
| AC1 | A hole of 2 s in the buffer after a piece of 0.000001 s | At most 5 questions to the fragment list | Not at its end after 10,000 |
| AC2 | The hole with whole pieces, pieces of 0.6 s, none, one missing | The player goes where the unchanged file goes | Passes |
| AC1 | 100 variants that differ only in address | 99 different names of at most 4 characters; the same variants offered | Up to 100 characters |
| AC2 | Captions in order, touching, overlapping, inside another, half covered, twice, out of order, joining two stretches, of no length; a film read again from inside a caption; after a flush; a track that takes only the older cue | The cues of the unchanged file | Passes |
| AC2 | Captions that touch, overlap, join stretches or come out of order, then one that begins or ends elsewhere; one covered by 0.55; one whose time is no number; one that is in the track before the first; a track that refuses the newer cue without an error | The cues of the unchanged file | Passes |
| AC1 | 100 and 200 captions apart in time | Less than 3 times the reads of the list of times; no `getCueById` | 4,950 and 19,900; 200 searches for 100 |
| AC1 | The first of 100 and of 400 captions read again; the ids read for 100 and 200 captions | Less than twice the reads of the list of times; less than 3 times the ids | Passes |
| | **`hls-player-config`** | | |
| AC1 | The settings of `play` | `enableEmsgMetadataCues` and `enableID3MetadataCues` are `false` | Not set |
| AC2 | The same | No `enableCEA708Captions` | Passes |
| | **`served-hls-file`** | | |
| AC1 | The served file as a worker, 100 units past their sample, both kinds of run | At most the bytes of the fragment | 1,009,600 bytes read of 21,696 |
| AC2 | `server.js --check` over an hls.js file without one expression | Fails and names it | Exits 0 |
| AC2 | Type, `Cache-Control`; its `ETag`, quoted and made of the text, sent back as it is, weak, in a list, as `*`; another `ETag` | A script in UTF-8; 304 without a type; 200 | Passes |
| AC2 | The type beside that of `/vendor/hls.js` | The same | Passes |
| AC2 | `/vendor/hls.min.js.map` | The installed file | Passes |
| | **`playlist-wait-state`** | | |
| AC1 | 202, 503, 404 with `Retry-After: 9000000000` | Asked at 0 and 3000 ms | Asked every 1 ms |
| AC1 | The same with 0 | Asked every 250 ms | Passes for 202; the wait grows for 503 and 404 |
| AC2 | The same with 1; with a date, with -1 and with none | At 1000 ms; at 500 and 1250 ms after a 202, at 750 and 1750 ms after a 503 and a 404 | Passes, but -1 after a 202 |
| AC2 | A playlist without a segment; a request that fails | At 750 and 1750 ms | Passes |
| AC2 | A session whose playlist is still warming up | Waits that grow by 250 ms to 3000 ms | Passes |
| | **`opening-player-failure`** | | |
| AC3 | The player cannot continue during the first wait; during the pre-buffer | The player's message, Retry of the file being opened at its position | The opening goes on |
| AC3 | The same between the player's start and the waits | The same | The opening goes on |
| AC3 | The same while the answer that lets the film start is on its way | The film does not start | It starts |
| AC3 | In either wait, the player of a replaced opening; then the opening's own | Nothing; the message | The opening goes on |
| AC3 | The player of a proxy that had no place, within the same opening; then that of the next proxy | Nothing; the message | The opening goes on |
| AC3 | The player cannot continue and its element has an error, during the pre-buffer | The film does not start | It starts |
| AC3 | An element no hls.js player feeds fails during the first wait | The element's own failure | Passes |
| AC3 | The master playlist fails | The message for a file that cannot be played | Passes |
| AC3 | The player cannot continue during playback | The player's message and Retry | Passes |

The mocked clock runs a delay above 2^31 - 1 ms at once, as Node and browsers do.

## Existing tests changed

No existing test states the old behaviour. Two harnesses that cut the opening out of the page declare its members by hand and would refuse
or misread one the page adds: `prebuffer-supply-line` (the hand-over of the file to both waits) takes it from the page by
`withPageMembers`; in `progress-no-capacity` a member the page starts as `null` starts as `null`.

## Not covered

- That the check of a line's form takes time in proportion to the line: a regular expression has no steps a test could count, and tests take no
  times. Measured once, on 2026-12-29: 80,000 characters in each accepted form, at most 3.1 ms in the check and 7 ms in hls.js.
- That hls.js itself takes time in proportion to an accepted playlist. Measured once, on 2026-12-29, in Node without a media element, from
  `loadSource` to the first request for a piece and one switch: `design.md`, section 1, has what grew. The shapes were built from what hls.js 1.7.5
  goes over: the expressions of `m3u8-parser.ts` for the variants, the soundtracks and the lines of a media playlist, and that of `attr-list.ts`;
  `parseMasterPlaylistMedia` with `findGroup`; the text's variables (`variable-substitution.ts`); `onManifestLoaded` and
  `filterAndSortMediaOptions` of `level-controller.ts`; `switchLevel` and `findTrackId` of `audio-track-controller.ts`; `mergeDetails` of
  `level-helper.ts` for a growing playlist. `findClosestLevelWithAudioGroup` (`rendition-helper.ts`) goes over variants times soundtracks; only
  `setAudioOption` calls it, and the page does not.
- Real pieces of ffmpeg (0.3 to 1.1 MB each) are not in the repository; `design.md`, "What valid pieces give", has their result.
- That a film plays in a browser with the served file: AC5, after the release.
- The caption reads of `parseSamples` (`mp4-tools.ts:1803`), which is not reached with a result (`design.md`, section 4).

After the code: `npm test`.
