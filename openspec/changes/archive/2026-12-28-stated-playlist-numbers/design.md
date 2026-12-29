# Design

All measurements: Node 24.23.0, Apple Silicon Mac, 2026-12-25, server 034271b9, hls.js 1.7.5 from `node_modules`. The parser is
exported by `dist/hls.mjs`; the transmuxer is not, so a copy of that file with one more `export` line was run. No torrent, proxy
or server ran, and no browser: times are for Node, not for a viewer's device. Line numbers of hls.js are of its `src/`, those of
this repository of bd148a13. Section 5, the last rule of section 1 and rule 5 of section 3 were measured on 2026-12-29, at a3d31860.

## Where the answers enter

`loading.js:6548` gives hls.js the loader of `createWebRtcHlsLoader` for a WebRTC transport, and `hls-player.js` passes it as
`config.loader`. hls.js takes `pLoader || loader` for playlists (`loader/playlist-loader.ts`, `createInternalLoader`) and
`fLoader || loader` for fragments (`loader/fragment-loader.ts`); the page sets neither `pLoader` nor `fLoader`. So the master
playlist, the variant and audio playlists, the init segment and every fragment pass
`webrtc-hls-loader.js:223-228`. That is the one place of both checks.

- The page creates transports only with `ProxyTransport.fromWebRtc` (`loading.js:5111`, `:6197`); `fromHttp` has no caller.
- `waitForHlsPlaylist` reads a playlist too, but only looks for four substrings in it (`torrent-session.js`), so no number
  of it is used.
- Native HLS cannot fetch the nominal `http://webrtc-proxy/` address.

## 1. Playlists

### What the numbers of a playlist do in hls.js

| Number | Used for | Measured |
|---|---|---|
| `SKIPPED-SEGMENTS` of `EXT-X-SKIP` | one array entry per segment (`m3u8-parser.ts:509`) | 84 bytes, 1e8: 1.2 s, 1.9 GB |
| `EXT-X-DEFINE` | a variable's value may name earlier variables, so its length can double per line (`variable-substitution.ts`) | 982 bytes: a string of 8,388,608; 1,166 bytes: 134,217,728, and the master parser ends the process |
| `EXT-X-TARGETDURATION` | the delay of `setTimeout` before a growing playlist is asked for again (`level-helper.ts:547`, `base-playlist-controller.ts`, `scheduleLoading`) | the whole player over a stub loader, 3 s: 2 requests at 4 s, 788 at 9e9 s |
| `EXTINF` | the same delay near the end of the list, so a short last piece asks at once; the film's position, which `normalizePts` (`remux/mp4-remuxer.ts:1217`) reaches in steps of 2^33 ticks of 90 kHz | section 5 |
| `EXT-X-PART`, `PART-TARGET`, `CAN-SKIP-UNTIL`, `RENDITION-REPORT` | low-latency reloads without a wait | read only |
| `EXT-X-BYTERANGE`, `BYTERANGE` of `EXT-X-MAP` | two numbers kept on the fragment; this loader sends no range | read only: no loop, no allocation |
| `EXT-X-MEDIA-SEQUENCE` | the first fragment's number; loops over the difference of two playlists stay within the list (`level-helper.ts:420-442`), but without a common piece the difference times the piece length becomes the film's position (`adjustSliding`) | a second playlist that states 1e15: position 6e14 s; one of 400 digits: infinite. Section 5 |
| `EXT-X-DATERANGE` | one entry per tag, searched among the fragments | read only |
| `BANDWIDTH`, `RESOLUTION`, `VERSION` | compared, never counted up to | read only |

### The rule

| Way | Closes | Verdict |
|---|---|---|
| Refuse `EXT-X-SKIP` | one row of the table | the next tag of hls.js is open again, `EXT-X-DEFINE` today |
| Compare each number with the text | needs a rule per tag for features the proxy does not use | more code than the feature |
| Accept only the tags the proxy writes | every tag above except two durations | chosen |

The proxy's texts are `mediaPlaylistText` and `masterPlaylistText` (proxy `services/encode/output/playlists.js`) with the
header lines of `segment-formats/fmp4.js:245` and `mpegts.js:111`. Accepted:

`EXTM3U`, `EXTINF`, `EXT-X-VERSION`, `EXT-X-TARGETDURATION`, `EXT-X-MEDIA-SEQUENCE`, `EXT-X-PLAYLIST-TYPE`,
`EXT-X-INDEPENDENT-SEGMENTS`, `EXT-X-MAP`, `EXT-X-ENDLIST`, `EXT-X-MEDIA`, `EXT-X-STREAM-INF`.

A file whose duration the proxy cannot read is served with the playlist ffmpeg writes (`OutputOpening.js:404`,
`source-command.js:228-245`: `hls` muxer, `independent_segments+temp_file`, no `EXT-X-ENDLIST` until the end). `EXT-X-ENDLIST` is not
required, because of this playlist. Its tags are all in the list:

- Measured on 2026-12-25 with these options and `-start_number` 0 and 3: ffmpeg 6.0 on a Mac (fMP4 and MPEG-TS) and 8.1.3 of the add-on
  on Home Assistant (fMP4) write `EXTM3U`, `EXT-X-VERSION` (6 for MPEG-TS, 7 for fMP4), `EXT-X-TARGETDURATION`, `EXT-X-MEDIA-SEQUENCE`,
  `EXT-X-INDEPENDENT-SEGMENTS`, `EXT-X-MAP:URI="init.mp4"` (fMP4), `EXTINF` and, at the end, `EXT-X-ENDLIST`.
- Read in `libavformat/hlsenc.c` and `hlsplaylist.c` of n6.0 and n8.1.3: `EXT-X-DISCONTINUITY` is written only with the flag
  `discont_start`, or for a segment marked by `append_list` (the only two places that mark one, `hlsenc.c:1198` and `:3108` of n8.1.3, are the reading
  of an old playlist under that flag and the line after it). `EXT-X-PLAYLIST-TYPE` is written only with `hls_playlist_type`, whose
  default is none. The proxy passes none of the three. `BYTERANGE`, `KEY`, `PROGRAM-DATE-TIME`, `ALLOW-CACHE` and `I-FRAMES-ONLY` also need
  an option it does not pass.

`EXTINF` and `EXT-X-TARGETDURATION` are at most 2147483 s: `setTimeout` takes its delay as a signed 32-bit number of
milliseconds (HTML, timers; Web IDL `long`), 2^31 - 1 = 2147483647. A longer delay runs at once. `EXTINF` has no lower bound: ffmpeg's
growing playlist can state a short piece. The wait between two requests has one instead (section 5).

Every line has a form the proxy or ffmpeg writes. The expressions of hls.js try a line without `=` in an attribute list, and a run of spaces
outside a tag, from each of their characters again, so their work is the square of the length. A line ends at `\n` or `\r\n`. hls.js also ends one at a
`\r` alone and, where its expression has a `.`, at U+2028 and U+2029, and reads what follows as a line of its own; so a text with a `\r`
not followed by `\n`, or with one of the other two, is refused wherever it stands. Accepted lines:

| Line | Form |
|---|---|
| empty | |
| an address | one to three names with `/` between them; a name holds letters, digits, `_`, `-` and `.`, and does not begin with `.` |
| `#EXTINF:` | a number, then the end of the line or a comma and any text |
| `#EXT-X-MAP:` | `URI="init.mp4"` |
| `#EXT-X-MEDIA:` | `TYPE=AUDIO,GROUP-ID="aud",NAME="<any text>"`, then `,LANGUAGE="<any text>"` or nothing, then `,AUTOSELECT=YES,DEFAULT=<YES or NO>,URI="<address>"` |
| `#EXT-X-STREAM-INF:` | `BANDWIDTH=<digits>,AVERAGE-BANDWIDTH=<digits>`, then `,RESOLUTION=<digits>x<digits>` or nothing, then `,AUDIO="aud"` or nothing |
| any other line that begins with `#` | the tag check alone |

| Text | hls.js, before | Prototype of the form check |
|---|---|---|
| a line of 20,000, 40,000, 80,000 spaces | 186, 662, 2618 ms | refused; 1,000,000 spaces: 0.6 ms |
| an `EXT-X-MEDIA` of 20,000, 40,000, 80,000 letters without `=` | 93, 362, 1491 ms | refused; 1,000,000 letters: 0.2 ms |
| `CODECS` with 4,000 and 8,000 different names, 40 and 80 KB | 14, 51 ms | refused: the proxy writes no `CODECS` |
| an address `a/a/.../../../` of 80, 160, 320 KB, resolved by hls.js one `..` at a time | 0.8, 2.6, 15.5 s | refused: the proxy's addresses are `v/<height>/index.m3u8`, `a/<track>/index.m3u8`, `init.mp4` and segment names |
| 8,000, 16,000, 32,000 soundtracks, each of its own group, and as many variants | 1.1, 2.7, 10.9 s | refused: the proxy writes one group, `aud` |
| 16,000, 32,000, 64,000 soundtracks and as many variants, where a variant names no group, or a soundtrack none: `findGroup` of hls.js goes over every variant for every soundtrack | 0.4, 1.5, 5.8 s; 0.6, 1.9, 8.7 s | refused: these three lines have every attribute the proxy writes, in its order, and a playlist with a soundtrack has `AUDIO` on every variant |
| after a `\r` alone in a comment or a tag: 20,000, 40,000, 80,000 spaces; an address with `..`; in `NAME`: as many letters | 156, 601, 2294 ms; 46, 134, 523 ms; 92, 316, 1229 ms | refused |
| an `EXT-X-MAP` address of 10 letters for each piece of a growing playlist of 1.1, 2.2, 4.5 MB, read again: hls.js compares the address once for each new piece | 0.35, 1.4, 6.0 s | refused: the proxy and its ffmpeg name one file, `init.mp4` |
| the proxy's media playlist of 1,800 segments, its master with and without a picture size, ffmpeg's two playlists | | accepted; 0.2 ms for the first |

### How the text is read

`playlistRefusal(text)` returns `null` or the reason. It matches
`/(#EXT(?:M3U|INF|-X-[A-Z0-9-]*))(?::\s*(\d+(?:\.\d*)?|\.\d+))?/g` over the whole text, not per line: the expressions of hls.js are
not anchored to a line start (`m3u8-parser.ts:50-73`), so it finds a tag in the middle of a line too. A tag that does not stand at the
start of its line (after `\n` or at the start of the text) is refused, also one of the list: hls.js would read the rest of that line as
the tag's own, and the form of the line does not check it. Measured with a comment that holds `#EXT-X-MEDIA:` and 10,000, 20,000, 40,000
letters: 28, 114, 451 ms in hls.js. The number is read by the
expression hls.js uses for `EXTINF`. The form of the lines is tested after the tags, so a refused tag is still named; its reason has the first 32
characters of the line, with `?` for each control character but the tab, because it goes into a log line. `#` followed by anything else is a comment to hls.js and to this function, so a track titled
`Cut #EXTENDED` is accepted.

Limit: a soundtrack whose title itself holds a tag, for example `#EXT-X-PART` or `#EXTINF`, makes the master playlist refused. The
proxy copies the title into `NAME`, and hls.js would look for that tag there as well. No such title is known.

Prototype of the tag check: 1,800 segments (2 hours of 4 s), 65 KB: 0.5 ms; 20,000 segments, 720 KB: 2.6 ms. hls.js parses the same texts in 3.7 ms
and 12.7 ms. A playlist is read once per variant or soundtrack.

## 2. The wait stated with a playlist answer

`waitForHlsPlaylist` takes `Retry-After` in two places, `torrent-session.js:1488` (202) and `:1531` (503 and 404). With no header it
waits `Math.min(3000, 500 + attempt * 250)`.

One function for both: `nextAskMs(retryAfter, attempt)`: a stated number of 0 or more gives `max(250, seconds * 1000)`, anything
else `500 + attempt * 250`, and the result is at most 3000. The 3000 ms is the ceiling the branch without a header has; it is
moved into one named constant with the other uses in the file (`:1148`, `:1516`, `:1564`).

- The proxy writes only `Retry-After: 1` (`routes/transcode/audio-file/get.js:51`, `variant-file/get.js:98`), so its waits do not
  change. A longer stated wait is asked again after 3 s; the answer is again 202 or 503 and costs the proxy one small request.
- A 503 with `Retry-After: 0` is asked again after 250 ms, as a 202 is, and not after the growing wait.
- A date in the header is not a number and takes the wait of an answer without a header, as before.

Measured, requests in 2 s with an answer that comes at once, 202 and 503:

| `Retry-After` | before | prototype |
|---|---|---|
| 1 | 2, 2 | 2, 2 |
| 60 | 1, 1 | 1, 1 |
| 2147484 | 1651, 1572 | 1, 1 |
| 9000000000 | 1586, 1578 | 1, 1 |

Other waits of the page that come from an answer: `delaySeconds` of a readiness forecast, already at most the page's own cadence
(`nextSeekHoldAsk`, `picture-holds.js:92`), and the redraw of the waiting text, at most 100 ms (`waiting.js:322`). Every other
`setTimeout` and `setInterval` in `public/` has a constant or a moment of the page itself.

## 3. Fragments

### What the numbers of a fragment do in hls.js

| Number | Used for | Measured through the transmuxer |
|---|---|---|
| `sample_count` of `trun` | one pass per sample (`mp4-tools.ts`, `parseSampleData`) | 112 to 128 bytes, 1e8: 0.46 s without columns, 0.61 s with size and flags, 1.55 s with all four |
| a sample's size, in `trun` or `tfhd` | a walk through the sample's units, 4 bytes a step where the data has ended | 116 bytes, one sample of 1e8: 0.13 s, of 4e9: 13.1 s |
| `reference_count` of `sidx` | one object per reference, when no sample states a duration | 12,900 bytes, 400 boxes: 0.45 s |
| the length of a unit inside a video sample | the bytes read for captions, up to the end of the fragment and not of the sample | section 4 |
| `base_data_offset` of `tfhd` (flag 0x1), 64 bits | the first byte of the samples (`mp4-tools.ts:1375`); from 2^55 on a step of 4 bytes no longer changes it | 8,308 bytes, one sample of 8,192, `trun` flags 0x601: 2^53 2.5 ms, 2^55 not done in 10 s |
| `tfdt`, the timescale of the init segment, the durations of the samples, `emsg` | the time of a caption or an event, brought near the film's position in steps of 2^33 | section 5 |

Where the time is spent:

- Playlists (section 1): always the page's main thread. hls.js parses them there, and the timers of the reload are there. Only the
  steps of `normalizePts` run with the fragments.
- Fragments (sections 3 to 5): hls.js's worker, except the rows of section 5 that name the main thread. The page leaves `enableWorker` at its default `true`, and the policy of `server.js:198` allows
  its `blob:` worker. Where a worker cannot start, or after an error in it, hls.js does the same work on the main thread
  (`transmuxer-interface.ts:101` and `:419`). In both the film stops: the next fragment waits for it.
- The checks of this change run on the main thread, in the loader.

A valid fragment: 96 samples in 3.8 MB take hls.js 0.3 to 1.6 ms, 240 samples in 9.6 MB 1.4 ms.

### The rule

`fragmentRefusal(bytes)` returns `null` or the reason. It walks the box headers and never the media:

1. a `trun` lists no more samples than its columns have room for in its box;
2. a `trun` with samples has their size stated in its own column or in the `tfhd` of its `traf`;
3. the samples of all runs of a fragment, each counted as at least one byte, state together no more bytes than the fragment has;
4. a `sidx` lists no more references than fit in its box, 12 bytes each (ISO/IEC 14496-12, 8.16.3);
5. a `tfhd` that states a `base_data_offset` states at most the length of the fragment. hls.js counts it from the first byte of the fragment.

With rules 3 and 5 every position hls.js computes is below 2^32 plus twice the length of the fragment, so it is exact (`Number.MAX_SAFE_INTEGER` is
2^53 - 1). The proxy states no base: `presentation-segment.js` writes `tfhd` flags 0x020000, and the 28 fMP4 pieces of section 5 have 0x020038. In the
prototype a base equal to the length is accepted, one byte more is refused, and so is 2^55.

Every bound is a length of the answer itself. Rule 3 also covers runs that point at the same stretch of data.

Rule 2 is there because the size could otherwise come from `trex` in the init segment. hls.js loads the init segment and the first
fragment at the same time (`base-stream-controller.ts`, `_doFragLoad`), so at the check it may not be here. The proxy never leaves
it to `trex`: `presentation-segment.js` writes a size per sample (`trun` flags `0xf01`), and the three ffmpeg pieces at hand state a
`tfhd` size (flags `0x020038`) with a `trex` size of 0.

The boxes are walked as hls.js walks them (`findMoofTrafs`): a stated box size of 0 or 1 reaches the end of the parent, a box that
ends past its parent is cut there, the first `tfhd` of a `traf` counts. Fields past the end of a box read as 0. An MPEG-TS piece and
an init segment hold no `moof`, so nothing in them is checked here; what hls.js does with their numbers is in section 5.

### Cost and result of the prototype

| Fragment | Steps | Answer |
|---|---|---|
| 96 samples, 3.8 MB | 103 | accepted |
| 188 samples of one `tfhd` size (AC-3), 289 KB | 7 | accepted |
| three ffmpeg pieces of 4 to 9 KB | 15 to 35 | accepted |
| 1e8 samples, 112 to 128 bytes (each row above) | 6 | refused |
| one sample of 4e9 bytes, 116 bytes | 7 | refused |
| 1,000 runs over one stretch, 40 KB | 1,005 | refused |

A step is one box or one listed sample. Time per fragment of 9.6 MB: 0.009 ms the first time and 0.002 ms after (96 samples), 0.022 and
0.011 ms (2,000 samples).

## 4. The units inside a video sample

A video sample is a row of units, each after its length. For captions hls.js reads every unit whose header says "SEI", from its start over
its stated length: `parseSEIMessageFromNALu(data.subarray(naluOffset, naluOffset + naluSize), ...)` (`mp4-tools.ts:1408` for runs with only
size and flags, `:1539` for the others). `data` is the whole fragment. A unit that states more than its sample has is read to the end of the
fragment, once per sample, so the work is samples times bytes.

`parseSamples` (`:1803`) has the same read. It is not reached with a result: it runs only without an init segment, when the track's id is
-1 (`dummy-demuxed-track.ts`), and no `tfhd` can state that id.

| Way | Finding | Verdict |
|---|---|---|
| A setting of hls.js | none. `mp4demuxer.ts`, `parseFragment`, always passes the caption context. `enableCEA708Captions` is read only by `timeline-controller.ts`, after the units have been read. The page listens to no caption or ID3 event and sets no such option | not possible |
| A later release | 1.7.5 is the latest; in the newest canary, 1.7.6-0.canary.12161, both reads are the same | not possible |
| A check in `proxy-fragment.js` that a unit fits its sample | see below | refuses valid films |
| Bound the read at the end of the sample | two expressions of the served file | chosen |

Why not the check:

- hls.js reads AV1 and VP9 samples as units too, and the page asks the proxy to copy them where the browser plays them (`loading.js`,
  `VIDEO_CODEC_MIME_CANDIDATES`). Their first bytes are not a length. In 240 samples of 40,000 bytes whose fifth byte takes all values, hls.js reads
  36.5 MB in a 9.6 MB fragment. So the check needs the codec, and with a stated AV1 it could check nothing.
- The master playlist cannot give the codec: the proxy writes no `CODECS` (`playlists.js`, `masterPlaylistText`). The init segment has it. hls.js
  asks for it just before the first fragment and does not wait, so the fragment can arrive first; it is only certain that both are here
  before the fragment is read (`base-stream-controller.ts:1134-1180`, `Promise.all`). The loader would have to hold the fragment until then.
- A copied H.264 stream with one damaged unit plays today with a visible fault. The check would end the film.

### The edit

`utils/hls-js-file.js`: `boundUnitReads(text)` replaces in `hls.min.js` 1.7.5

| Found | Replaced by | The end of the sample |
|---|---|---|
| `e.subarray(re,re+ne)` | `e.subarray(re,Math.min(re+ne,q+Q))` | `sampleOffset + size` |
| `e.subarray(Ae,Ae+Ie)` | `e.subarray(Ae,Math.min(Ae+Ie,Se))` | `sampleEnd` |

- Each has to be found exactly once, otherwise the function throws and the server does not start. The image build runs
  `node ./server.js --check`, so another file of hls.js fails there and not at a viewer. `hls.js` is pinned at 1.7.5.
- The worker is made from the text of the same file (`inject-worker.ts`), so one edit covers the worker and the main thread.
- `server.js` reads the file at the start, edits it (0.4 ms) and answers `GET /vendor/hls.min.js` with it, before the static folder of the
  other files. nginx passes `/vendor/` to the server (infra `nginx/webauth.courses.conf:41`). The answer has the content type of the
  static file, `Cache-Control: public, max-age=0`, and an `ETag` of its content, with 304 for a match, so a page load does not carry the 625 KB again.
  nginx compresses the answer (infra `nginx/compression.common`), which makes a strong `ETag` weak, so the match is the weak comparison of
  RFC 9110, 13.1.2, as that of the static folder is.
- hls.js is under Apache-2.0, which asks a changed file to say so (section 4b): one comment line is added at the end of the text, where it does not
  move the source map.

With it the units of one sample cover it at most once, and rule 3 of section 3 holds the samples to the size of the fragment. So the bytes
read for captions are at most those of the fragment, for every codec.

### Measured on the served file

`hls.min.js` as its own worker, wrapped as `inject-worker.ts` does and run in a Node `vm`; the bytes are those given to the unit reader.

| Fragment | Bytes read, before and after | Time, before and after |
|---|---|---|
| 4,000 units past their sample, 864 KB | 1.6 GB, 784 KB | 1,161 ms, 2.2 ms |
| 8,000, 1.73 MB | 6.4 GB, 1.57 MB | 4,638 ms, 3.3 ms |
| 16,000, 3.46 MB | 25.6 GB, 3.14 MB | 18,646 ms, 4.9 ms |
| the same in a run with only size and flags, 3.33 MB | 25.6 GB, 3.14 MB | 18,717 ms, 4.8 ms |
| 240 samples stated as AV1, 9.6 MB | 36.5 MB, 0.32 MB | 28.2 ms, 1.7 ms |
| 240 valid H.264 samples, 9.6 MB | 0, 0 | 0.7 ms, 0.8 ms |
| three ffmpeg pieces of 3 to 8 KB, with their init segments | 684, 684 (two of them), 0, 0 | below 0.3 ms |

The messages of the worker are the same before and after in every row, the media compared by SHA-256, and for a sample with a valid caption
unit too. The edit costs two comparisons per caption unit at most, and nothing for a fragment without one.

## 5. Every other number and length

hls.js 1.7.5 was read for loops, allocations, timers and arithmetic with a number of the answer: the playlist parser, `demux/`, `remux/`,
`mp4-tools.ts`, `level-helper.ts`, `discontinuities.ts`, and the controllers of playlist reloads, levels, buffer holes and cues. The buffer, stream,
audio-stream, latency and bandwidth controllers were searched for loops, timers and allocations and read at those places, not whole. Not
read, because the page does not use them: DRM, I-frame playlists, interstitials, WebVTT and IMSC, low-latency parts.

### Open

The first place is closed for every number at once, so the check of a fragment need not know the timescale of the init segment, which may arrive later.

| Place | What makes it long | Before | After |
|---|---|---|---|
| `normalizePts`, `mp4-remuxer.ts:1233`: steps of 2^33 | `tfdt`: 224 bytes, timescale 1, times of 2^56, 2^58, 2^60 | 0.6, 2.4, 10.1 s | 1.4 ms, 2^63 too |
| | a timescale of 0 in `emsg`, 590 bytes: an infinite time | not done in 10 s | 13 ms |
| | 1,000, 4,000, 16,000 samples of 2^32 - 1 ticks, timescale 1, 48 to 768 KB | 32, 335, 4803 ms | 15 ms at most |
| | the film's position (`EXTINF`, `EXT-X-MEDIA-SEQUENCE`), once per MPEG-TS sample: 1,000 samples, 188 KB, at 1e9 s and 1e12 s | 2.8 s, not done in 57 s | 43 ms, 12 ms |
| `computeReloadInterval`, `level-helper.ts:543`: the wait for a growing playlist, main thread | a last piece of 0.001 s | 2,673 requests in 3 s | 6 |
| `parseSEIMessageFromNALu`, `mp4-tools.ts:1863`, fMP4 and MPEG-TS: a message that ends exactly where its unit does is not stepped over, and its body is read as messages again | one unit of 40, 160, 640 KB of nested messages; every copy is kept | 33, 116, 517 ms; 488 MB | 17 ms at most; one message |
| `syncOffset`, `tsdemuxer.ts:107`: the search window moves with each packet found | 20,000, 40,000, 80,000 packets (3.8, 7.5, 15 MB) without a program table | 0.5, 3.3, 15 s | 15, 25, 50 ms |
| `parseNALu`, `base-video-parser.ts`: a unit that goes on in the next PES is copied whole each time | 8,000, 16,000, 32,000 PES (1.5, 3, 6 MB) | 0.3, 2.2, 4.1 s; 732 MB | 11, 20, 40 ms |
| `parsePES`, `tsdemuxer.ts:1152`: empty packets are taken out of the list one by one | 16,000, 64,000 packets (3, 12 MB) | 29, 1354 ms | 21, 23 ms |
| `remuxAudio`, `mp4-remuxer.ts:1060`: each AAC gap below 10 s is filled with frames, without a bound for the piece | 400, 1,600, 3,200 frames 9.9 s apart (76, 302, 603 KB) | 0.5, 2.0, 5.7 s; 1663 MB | 7 ms at most |
| `_trySkipBufferHole`, `gap-controller.ts:623`: walks a hole in steps of a piece's length, main thread | a hole of 2 s after a piece of 1e-8 s, 1e-9 s; run over a stub of the fragment list | 2e7 and 2e8 steps, 85 and 627 ms | 3 steps |
| `level-controller.ts:164`: the n-th variant that differs only in its address gets a name of n characters, main thread | a master of 16,000 and 32,000 variants (1.1, 2.3 MB) | 0.5, 2.2 s | 31, 61 ms |
| `id3-track-controller.ts`, `updateId3CueEnds`: all cues for each new one, main thread | 16,000, 32,000 events; an array in place of the browser's cue list | 0.2, 1.0 s | 0 |
| `timeline-controller.ts:151`, `addCues`: all time ranges for each new caption; `cues.ts:66` and `texttrack-utils.ts:53`, `:56`: up to three searches of the track for one cue, main thread | 16,000, 32,000 caption samples (8,000, 16,000 cues), a list in place of the browser's track | 0.39, 1.35 s; 64 and 256 million ids compared | 0.09, 0.21 s; none |

### The edits

Added to the table of `utils/hls-js-file.js`, each found exactly once in `hls.min.js` 1.7.5, with the same refusal to start otherwise. The comment at the
end of the file then says that reads, steps and waits are bounded, not only the caption unit.

| Found | Replaced by |
|---|---|
| `for(r=t<e?-za:za;Math.abs(e-t)>4294967296;)e+=r;return e` | `return r=t<e?-za:za,Math.abs(e-t)>4294967296&&(e+=r*Math.ceil((Math.abs(e-t)-4294967296)/za)),e` |
| `n>0&&n<r&&(r=n)` | `n>0&&n<r&&(r=Math.max(n,500))` |
| `if(o<u)a+=o;` | `if(o<=u)a+=o;` |
| `r=Math.min(a+18612,e.length-Ia)+1` | `r=Math.min(940,e.length-Ia)+1` |
| `p.data=ht(p.data,t.subarray(0,f))` | `p.data=joinUnit(p.data,t.subarray(0,f))` |
| `E.data=ht(E.data,t)` | `E.data=joinUnit(E.data,t)` |
| `function ht(e,t){` | `joinUnit`, below, then `function ht(e,t){` |
| `for(;l[0].length<19&&l.length>1;)l[0]=ht(l[0],l[1]),l.splice(1,1);` | `for(var taken=1;l[0].length<19&&taken<l.length;)l[0]=ht(l[0],l[taken++]);l.splice(1,taken-1);` |
| `k<1e4&&g` | `(v.filled=(v.filled\|\|0)+k)<1e4&&g` |
| `v+=p}if(g)return 0` | `v+=Math.max(p,n.maxBufferHole)}if(g)return 0` |
| `new Array(L+1).join(".")` | `"."+L` |
| `for(var a,s,o,l,u=!1,d=n.length;d--;){var h=n[d],f=(a=h[0],s=h[1],o=t,l=r,Math.min(s,l)-Math.max(a,o));if(f>=0&&(h[0]=Math.min(h[0],t),h[1]=Math.max(h[1],r),u=!0,f/(r-t)>.5))return}if(u\|\|n.push([t,r]),this.config` | `if(cueSeen(n,t,r))return;if(this.config` |
| `f.getCueById(v)\|\|` | `cueOf(e,v)\|\|` |
| `e.cues&&!e.cues.getCueById(t.id))try{if(e.addCue(t),!e.cues.getCueById(t.id))throw new Error("addCue is failed for: "+t)}` | `e.cues&&!cueOf(e,t.id))try{if(e.addCue(t),t.track!==e)throw new Error("addCue is failed for: "+t);e.cueIds.set(t.id,t)}` |
| `i.id=t.id,e.addCue(i)}` | `i.id=t.id,e.addCue(i),e.cueIds.set(i.id,i)}` |
| `function Vl(e,t){` | `cueSeen` and `cueOf`, below, then `function Vl(e,t){` |

```js
function joinUnit(e,t){var r=e.length+t.length,i=e;return e.room>=r||((i=new Uint8Array(2*r)).set(e),i.room=2*r),
(i=new Uint8Array(i.buffer,i.byteOffset,r)).set(t,e.length),i.room=e.room>=r?e.room:2*r,i}

function cueSeen(e,t,r){if(!(r>=t))return!1;for(var i=0,n=e.length,a,s=!1,o=t,l=r;i<n;)e[a=i+n>>1][1]<t?i=a+1:n=a;
for(;n<e.length&&e[n][0]<=r;n++)s=s||(Math.min(e[n][1],r)-Math.max(e[n][0],t))/(r-t)>.5,o=Math.min(o,e[n][0]),l=Math.max(l,e[n][1]);
return n===i+1?(e[i][0]=o,e[i][1]=l):e.splice(i,n-i,[o,l]),s}

function cueOf(e,t){var r=e.cueIds,i;if(!r)for(r=e.cueIds=new Map,i=e.cues.length;i--;)r.set(e.cues[i].id,e.cues[i]);
return(i=r.get(t))&&i.track===e?i:null}
```

Why each is right for valid files:

- The step: one step gives the same number as before, and a valid time needs none or one (a 33-bit clock that has turned over). An infinite time becomes
  `NaN` and ends.
- The wait: 500 ms is the shortest wait hls.js has for a playlist that did not change, half of a target duration of at least 1 s (`m3u8-parser.ts`,
  `level-helper.ts:570`; RFC 8216, 6.3.4). A last piece of 0.5 s or more is waited for as before: 1.5 s gives 2 requests in 3 s before and after.
- The message: a valid unit ends with a stop bit after its last message (ITU-T H.264 and H.265, `rbsp_trailing_bits`), so its last message never reaches
  the end.
- The search: 940 is the window hls.js starts with, five packets. ffmpeg's pieces begin with packets of PID 17, 0 and 4096, so the search
  ends at the first byte.
- The unit: the same bytes; the space doubles, so each byte is copied a bounded number of times. A piece in which every fourth packet of the
  picture was made a PES of its own gives the same media before and after.
- The audio gap: hls.js does not fill one gap of 10 s or more. The bound is now for the gaps of one piece together. Limit: in a piece whose gaps, each below
  10 s, are 10 s or more together, the gap that reaches the bound and those after it are left unfilled, so the rest of that piece's sound comes early, as
  after one gap of 10 s today. Such a piece is longer than 10 s.
- The hole: the player steps over a hole of `maxBufferHole` (0.5 s, `buffer-metrics.js`) without asking what is missing, so a missing piece shorter
  than that is not looked for here either.
- The empty packets: the same bytes joined in the same order; a header split over three packets gives the same media.
- The name of a variant: hls.js compares and logs it. The proxy's variants of one film can share it when the picture size is unknown.

### The two cue lists

ID3 and `emsg`: `hls-player.js` passes `enableEmsgMetadataCues: false` and `enableID3MetadataCues: false`. The proxy writes no `emsg` and no ID3 track, and
nothing in `public/` reads such a cue.

Captions inside the picture (CEA-608): `enableCEA708Captions` stays at its default, so a film with them behaves as today. What was read of it:

- hls.js adds a `track` element of kind `captions`, with the label "English" for the first channel and mode `hidden`, to the `video` when the first caption
  comes (`timeline-controller.ts`, `createNativeTrack`; `config.ts:704`). Its comments in `texttrack-utils.ts` (`createTrackNode`) speak of Chrome's
  built-in captions menu and of Safari keeping the cues of a hidden track.
- The page's subtitle menu lists only the page's own tracks (`SubtitlePlayback.js`, `#menuEntriesNow`).
- On an iPhone full screen is the system's own player (`index.html:77`). What it or another browser offers of these tracks was not read or measured.

The two edits of this list keep its cues:

- `cueSeen` keeps the time ranges sorted and apart, and joins those a caption touches. It finds them by halving; each range is joined once. A caption that
  one range covers by more than half is left out, as before. A caption that ends before it begins, or has no time, meets no range, as before.
- `cueOf` remembers the cues by their id. A cue counts as present while its `track` is this track; HTML defines `track` as the text track in whose list of
  cues the cue is, or null. So a cue that was removed is added again, as before. The list is read once, when a track is first asked for.
- Same cues, order, ids and positions before and after (`addCues` of both files over one list): overlapping, repeated and out-of-order times;
  2,000 made-up films, each read in 8 stretches that begin inside a caption, 144,233 captions, 76,179 of them left out.
- Limit: a caption that two joined ranges cover by more than half together, and neither alone, was shown and is left out. It needs captions of one channel
  that overlap in time, which the decoder does not make: it ends one before it begins the next. Of 2,000 lists of 30 random intervals 15 differ.
- A range put before others moves their places in memory: 64,000 captions, each before the last, 6.2 s before, 0.4 s after.
- What a browser does itself when a cue is added was not measured.

### Bounded by the bytes of the answer, no change

| Place | By what |
|---|---|
| box walks, `trun`, sizes, `sidx` | at least 2 bytes a step, or rules 1 to 5 of section 3 |
| `parseInitSegment`, `parseStsd`, lengths of descriptors | the boxes; at most 5 bytes of a length |
| the track's id | an index of an object; nothing counts up to it |
| `discardEPB`, SPS of H.264 and H.265, `exp-golomb.ts` | at least one bit a step, or an error at the end of the data |
| CEA-608 bytes of a unit | 5-bit count: at most 95 bytes |
| `emsg` strings | the box; its 64-bit time is cut at `Number.MAX_SAFE_INTEGER` by hls.js |
| PAT, PMT and its descriptors | a 12-bit length per packet of 188 bytes; reading starts again once at most |
| ADTS, MPEG audio, AC-3 frames, ID3 tags | at least one byte a step; a frame of ADTS is at most 8,191 bytes (13 bits) |
| a PES length, an adaptation field longer than its packet | compared; an error of the piece |
| sorting and durations of MPEG-TS samples, the boxes written from them | the number of samples |
| playlists: matching pieces of two lists, searches, the fragment list | the number of pieces listed |
| timers of the controllers | constants of hls.js, the page's configuration or measured loading times, except the wait for a growing playlist |
| `BANDWIDTH`, `RESOLUTION`, `EXT-X-VERSION`, `EXT-X-PLAYLIST-TYPE` | compared only |

### What valid pieces give

The proxy's bundled ffmpeg made 48 pieces of 4 to 5 s from its own test picture and tone, with the proxy's arguments: `segment` muxer, fMP4 with
H.264 and AAC, AC-3, MP3, H.264 with an SEI text in every picture group, VP9 and Opus, AAC alone; MPEG-TS with H.264 and AAC, AC-3, MP3, and H.265
and AAC; `hls` muxer, fMP4 and MPEG-TS. Every piece and init segment is accepted by rules 1 to 5. The messages of the worker, the media compared by
SHA-256, are the same with all edits as without the new ones, for each set read as one film. In three MPEG-TS sets one audio gap is filled, before and after.
Every PES of the picture begins with a start code, so `joinUnit` is not reached by them.

## 6. What a refusal does

In `webrtc-hls-loader.js`, after the body has arrived and before the net sample and `onSuccess`:

```js
const refusal = typeof data === "string" ? playlistRefusal(data) : fragmentRefusal(new Uint8Array(data));
```

On a refusal the loader writes one line, calls `noteProxyRefusal(refusal)`, closes its trace with the outcome `refused`, and calls
`callbacks.onError({ code: 0, text: refusal }, context, { canRetry: false, reason: refusal, status: response.status })`. It must not
throw: its `catch` would report a transport failure. `canRetry: false` makes `fixedOutputErrorController` (`hls-load-control.js`) stop
the loading at once; asking again would bring the same bytes.

Log: `[torrent-tv][hls-loader] refused <path>: trun states 100000000 samples; its box holds 1`. The reason always has the stated number and
the real one, or the tag; a stated number or a tag's name is cut at 32 characters.

What the viewer sees:

| When | Shown |
|---|---|
| the master playlist, at the start | the existing text for a file that cannot be played: "This video couldn't be played. Choose another file or torrent." (`viewer-failure.js`) |
| later playlists and fragments, while the film is being opened | "The video player stopped and can't continue. Press Retry to start it again from where you were." |
| the same during playback | the same text, as today |

The second row needs a change. `#onPlayerUnrecoverable` (`loading.js:7716`) leaves a failure during the opening to the loading flow, and the
flow is not told: `#waitForStart` ends on a cancel, a video error or the proxy's progress. The handler hands the error it already makes
(`#armRetryableStall(fileIndex, playerCannotContinue)`) to the attempt's wait: the first phase aborts by its `preparation` controller,
which exists for the progress poll, and the pre-buffer loop throws it where it looks for a cancel. An error that comes after the player has started
and before the wait begins ends the wait as it begins. The file is the one being opened,
since `#activeFileIndex` is set only after this wait. An error of an earlier attempt is dropped by its epoch.

## Tests

By steps, calls and refusals; no time limits. The cases, and what each gave before the code: `test-plan.md`.

- `playlistRefusal`: each accepted tag in the texts of the proxy (media with `EXT-X-MAP`, media without it, growing without
  `EXT-X-ENDLIST`, master with soundtracks); a title with `#`; `SKIP`, `DEFINE`, `PART`, `DATERANGE`, `BYTERANGE`; a tag in the middle of a line;
  2147483 accepted, 2147484 refused, for both durations.
- `fragmentRefusal`: valid ones from the table, a fragment with no samples, two runs, sizes in `trun` and in `tfhd`, version 0 and 1; a run filled
  exactly and one sample more; the sum equal to the fragment and one byte more; `sidx` exact and one more; a truncated box; an init
  segment, MPEG-TS bytes, an empty body. Each with every byte length from 0 to its own: no throw.
- Test: `playlistRefusal`, forms: each row of the accepted forms in section 1; a line of spaces, an address with a space, `#EXTINF:4` and spaces, an
  `EXT-X-MEDIA` without `=`, with an open quote, and with `CODECS`: refused, at most 32 characters of the line in the reason; a soundtrack named `a, b=c`: accepted.
  A tag of the list inside a comment, an address, the text after an `EXTINF` and a soundtrack's name: refused, and the reason names the tag.
- Test: `fragmentRefusal`, base: a `tfhd` with flag 0x1 and a base of 0, of the fragment's length, of one more, of 2^32, 2^55: the first two
  accepted, the others refused with both numbers; the size and duration after a base are still read at their place.
- Work: the bytes are given through a `Proxy` that counts reads. For a run that lists one sample, a large stated count takes at most the reads
  of 2 stated samples; one stated sample is valid, and its size is read too.
- The loader with a stub transport: a refused answer calls `onError` once with `canRetry: false` and never `onSuccess`; no net sample; the log
  line has both numbers; an accepted answer reaches `onSuccess` as the same object.
- `waitForHlsPlaylist` with mocked timers: 202, 503 and 404 with 9000000000: one request before 3000 ms, the second at 3000 ms;
  with 1: at 1000 ms.
- The opening: a refused first fragment ends `#waitForStart` with the text above, in either phase; an error of a replaced attempt does not.
- The check changes no byte of a fragment.
- `boundUnitReads`: throws when an expression is missing or found twice; the installed `hls.min.js` is accepted.
- The edited file as its own worker, as measured above, against the unedited one: the same messages for valid fragments, for one with a caption
  unit, and for AV1; for units past their sample the bytes given to the reader (its first call is `indexOf(3, 3)`) are at most the bytes of the
  fragment, in both kinds of run.
- `GET /vendor/hls.min.js` gives the edited text; with the `ETag` it gives 304; another file of `/vendor/` is still served.
- Test: each added expression of section 5, missing or twice: the server's edit throws and names it.
- Test: the pairs of section 5, by the worker, edited against unedited. By results and counts, not by time; for a loop that would not end the test runs the
  unedited file only with a small number:
  - time: `tfdt` 2^60 and 2^63 with timescale 1, `emsg` with timescale 0, a position of 1e12 s: an answer comes. For a time one turn of 2^33 away, above and below
    the position, and for none: the same messages as unedited;
  - messages of a unit: a user-data message that ends with its unit, with another inside it: 1 message, unedited 2; a valid unit with stop bits: the same;
  - sync: packets of PID 0x1fff only, through a `Proxy` or a counted read: for 200 packets at most twice the reads of 100 (edited 1.98 times,
    unedited 2.5);
  - continued unit: 200 and 400 PES without a start code: the same media as unedited; the bytes copied (`Uint8Array.prototype.set`) for 400 are less than
    3 times those for 200 (measured: 151,182 and 300,638; unedited 3.6 and 14.2 million);
  - packets of a header: a PES header split over three packets: the same media as unedited; 100 empty packets: the same error as unedited;
  - audio gap: one gap of 9.9 s is filled as unedited (463 frames at 48 kHz); of three such gaps in one piece only the first is.
- Test: `hls.js` as edited over a stub loader with mocked timers, a growing playlist: last piece 0.001 s, the next request at 500 ms and not before; 1.5 s, at
  1500 ms; 4 s, at 4000 ms.
- Test: the gap controller over a stub fragment list: a hole of 2 s after a piece of 1e-6 s asks the list at most 5 times; with whole pieces across the hole
  the player seeks as unedited.
- Test: a master of 100 variants that differ only in address: each `PATHWAY-ID` at most 4 characters, all different.
- Test: the configuration `play` gives hls.js has `enableEmsgMetadataCues` and `enableID3MetadataCues` `false`, and no `enableCEA708Captions`.
- Test: captions, both files, over a stub of the text track that counts calls of `getCueById` and sets `track` of a cue as HTML says:
  - the same cues with times that overlap (0-4, 3-6, 5.5-8), repeat (the same three captions twice), and come out of order (10-12, 1-3, 5.5-10.5, 12-9);
  - a film read again from inside a caption: the same cues;
  - cues removed by a flush of the buffer and read again: added again;
  - 100 and 200 captions apart in time: no call of `getCueById` by the edited file, and the reads of the range list (a `Proxy`) grow less than three times;
    unedited, four times.
