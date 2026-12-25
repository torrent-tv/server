# Design

Base: server `origin/main` at `0ec27745` (`public/` as at `1cf9fa30`). All paths are under `public/`; line numbers are those
of the base.

The replacements below were run as copies of the modules outside the repository, on Node 24.23.0, beside the functions of
the base: on input generated from a fixed seed (P4 200,000 cases, P5, P8 and P9 300,000, P6 and P7 50,000, P10 100,000,
P1–P3 200,000 with brackets never nested, P11 and P16 100,000, P14 3,200 sequences of calls) every result was equal. The
one difference found is that of P3.

## The time test (AC1)

One test per place (P12, P15 and P17 are not timed: see below). It builds the input of size `n` and of size `16n`, runs
the public function at size `16n` first and then at size `n`, and takes the least of several runs at each size. It
passes when `time(16n) / time(n) < 64`, the geometric mean of 16 (linear) and 256 (quadratic). Inputs are built outside
the timed part. The time is the processor time of the test's own thread, not the clock: what other processes of the
machine take is not counted. `test/fixtures/thread-time.js` reads it, after `process.cpuUsage()` has made Linux write it
down, and repeats a call, each time on its own input, until the measurement is long beside the step of that clock.

Measured with these inputs, `n` as stated, least of 2 runs on the base and of 7 on the replacements (P13: the sizes,
input and 3 runs of `test-plan.md`):

| Place | Public call and input of size `n` | `n` | Base: ms at `n` / `16n` (ratio) | New: ms at `n` / `16n` (ratio) |
|---|---|---|---|---|
| P1 | `mediaFilesFrom`, two videos named `"["` × n | 2000 | 1.5 / 379 (261) | 0.002 / 0.02 (9) |
| P2 | the same, `"-"` × n + `"x"` | 2000 | 8.6 / 2202 (255) | 0.003 / 0.04 (13) |
| P3 | the same, `[0][1]…[n-1]` | 1000 | 14 / 2410 (171) | 0.85 / 23 (27) |
| P4 | `mediaTrackLanguageInfo`, title `"rus x"` + `"-"` × n + `"x"` | 2000 | 4.2 / 851 (204) | 0.006 / 0.02 (3) |
| P5 | `WaitTrace#request`, path `"/transcode/"` × n | 1000 | 16 / 3561 (225) | 0.03 / 0.43 (15) |
| P6 | `playlistRows`, n files in one folder | 2000 | 1.7 / 1247 (746) | 0.13 / 1.7 (13) |
| P7 | `episodeEvidenceOf`, n titled episodes of one season | 2000 | 2.3 / 1228 (536) | 0.04 / 0.5 (12) |
| P8 | `playbackSectionIntervals`, n sections with n parent ids | 2000 | 11 / 1690 (160) | 0.27 / 6.4 (24) |
| P9 | `currentSectionId`, one chain of n sections | 1000 | 25 / 9003 (363) | 0.6 / 9.0 (15) |
| P10 | `subtitleMenuItems`, n tracks of one language and source, each its own team and download count | 50 | 1.0 / 1068 (1058) | 0.12 / 1.9 (16) |
| P11 | `audioMenuItems`, n tracks alike of one language | 1000 | 5.4 / 636 (118) | 1.5 / 26 (17) |
| P13 | `toggle()`, n tracks none of which the file opens with, 128n subtitle files declared, a choice remembered from the file before | 32 | 2.9 / 526 (180) | 0.64 / 8.2 (13) |
| P14 | `RequestDemand`, n `open` then n `close` | 500 | 14 / 4755 (340) | 0.25 / 3.9 (16) |
| P16 | the season requests of n files, each its own season | 250 | 0.37 / 91 (245) | 0.05 / 0.49 (10) |
| P18 | `playlistNaming`, n files whose markers name no season, a work of n seasons (the seasons read once per naming) | 1000 | 2.5 / 1343 (542) | 0.07 / 0.87 (13) |

The row of P16 times the pure part; its test reaches it through the component, as the test of P13 does. Not timed:

1. P12: the test counts menu publications, one for the embedded tracks of a plan whatever their number.
2. P15: the total length of the list ids at `16n` is below 64 times that at `n` (a chain of 100 and 1600 levels: today
   11,583 and 2,585,583 characters, new 1,970 and 34,068).
3. P17: each call returns for 200,000 items.

P5 is timed through `new WaitTrace(...).request(path, method)`. P9 was also measured with one cycle of n sections (new
ratio 18) and with half the sections sharing one id (17); P10 with equal tracks (11) and with a source of its own per
track (16).

## P1–P3: the names of a torrent's videos (`domain/torrent-parser.js:185-214`)

Callers: `mediaFilesFrom`, from `components/loading/loading.js:2629` (the opened `.torrent`) and `:3127` (the proxy's
list). Only the video list gets a `displayName`, and only when it holds at least two files.

Today:

1. The parts are the non-overlapping matches of `\[[^\]]*\]` in the first name, left to right (a `[` with the first `]`
   after it), repeats kept (`:190`). The expression scans to the end from every `[` when no `]` follows (P1).
2. A part is shared when every name holds it as a substring (`:192-194`). Every part is searched in every name (P3).
3. In each name every shared part, in the order of step 1, is replaced everywhere by one space (`:198-200`).
4. The extension is cut, runs of space collapsed, then `\s*[-–—_.]+\s*$` removes the trailing separators with the space
   around them (`:207`); it rescans a run of separators from each of its characters (P2). A name that does not end in a
   separator (space aside) is left as it is.

New:

```js
/** The bracketed parts of a name; a "[" with no "]" after it is read once, to the end. */
function bracketedPartsOf(name) {
  return (name.match(/\[[^\]]*\]?/g) ?? []).filter((part) => part.endsWith("]"));
}
```

A part holds one `]`, its last character. So wherever it stands in a name it ends at a `]` and begins after the `]` before
it. The distinct parts are sorted by their characters read from the last one back, and each span of a name that ends at a
`]` is walked backwards once, narrowing the range of parts that still match. That finds every shared part and every place
to cut in time proportional to the characters of the names times the logarithm of the number of parts.

```js
/** The code `back` characters before the last one, or -1 when the text is shorter. */
function codeFromEnd(text, back) {
  return back < text.length ? text.charCodeAt(text.length - 1 - back) : -1;
}

// byEnding compares two parts with codeFromEnd, from back = 0 up to the first difference.
// firstFrom is the binary search for the first part of [low, high) with `code` or more at `back`.

function eachPartIn(name, parts, found) {
  let floor = 0;
  for (let close = name.indexOf("]"); close !== -1; close = name.indexOf("]", floor)) {
    let low = 0;
    let high = parts.length;
    for (let back = 0; low < high && back <= close - floor; back += 1) {
      const code = name.charCodeAt(close - back);
      low = firstFrom(parts, low, high, back, code);
      high = firstFrom(parts, low, high, back, code + 1);
      // A part that ends here sorts before the longer ones with the same ending.
      if (low < high && parts[low].text.length === back + 1) found(parts[low], close - back, close);
    }
    floor = close + 1;
  }
}

/** Where several shared parts end at one "]", the one first in the first name is cut. */
function withoutSharedParts(name, parts, nameCount) {
  let shown = "";
  let kept = 0;
  // Only the last cut is held, until a part is found at a later "]": `eachPartIn` finds them in ascending order, and
  // one entry for each cut would cost far more memory than the name.
  let cutFrom = 0;
  let cutClose = -1;
  let cutOrder = 0;
  const cut = () => {
    if (cutClose === -1) return;
    shown += `${name.slice(kept, cutFrom)} `;
    kept = cutClose + 1;
  };
  eachPartIn(name, parts, (part, from, close) => {
    if (part.names !== nameCount) return;
    if (close !== cutClose) cut();
    else if (cutOrder < part.order) return;
    cutFrom = from;
    cutClose = close;
    cutOrder = part.order;
  });
  cut();
  return shown + name.slice(kept);
}

function withoutTrailingSeparators(name) {
  const text = name.trimEnd();
  let end = text.length;
  while (end > 0 && "-–—_.".includes(text[end - 1])) end -= 1;
  return end === text.length ? name : text.slice(0, end).trimEnd();
}
```

In `withDisplayNames`:

```js
const names = files.map(pathOf);
const parts = [...new Set(bracketedPartsOf(names[0]))]
  .map((text, order) => ({ text, order, names: 0 }))
  .sort(byEnding);
// Present in every name, so it describes the release rather than the file.
names.forEach((name, position) => {
  eachPartIn(name, parts, (part) => {
    if (part.names === position) part.names = position + 1;
  });
});
```

and per file `withoutSharedParts(full, parts, names.length)`, the two `replace` calls for the extension and the space runs,
`withoutTrailingSeparators`, the `replace` of the leading separators and `trim()`, in today's order.

`trimEnd` removes the characters `\s` matches, so `withoutTrailingSeparators` returns what the expression returned.
No lookbehind is used, so no question of browser support arises.

A tree of the parts' characters (one `Map` per character) was rejected for its memory: it took 184 MB of heap for a part
of 1,000,000 characters and 3.7 GB for one of 20,000,000, where the base takes next to none for one long part. Two names
of 20,000,000 characters with one part take 40 MB and 0.5 s with the sorted parts. With 2,000,000 distinct parts in such
a name the sorted parts take 9.2 s and 730 MB of process memory, the tree 8.5 s and 2.1 GB. On 200,000 generated sets of
names with nested and open brackets the sorted parts and the tree gave equal results.

A shared part can also be repeated in one name, so `withoutSharedParts` holds only the last cut and joins the pieces as it
finds the next one. Peak process memory, in MiB, of `mediaFilesFrom` on the names `[a] 1.mkv` and `[a]` × n + ` 2.mkv`,
each run in its own process, read from `process.resourceUsage().maxRSS`, 5 runs each on an Apple M5 Pro, macOS, Node
24.23.0:

| Code | n = 1,000,000 | n = 6,000,000 |
|---|---|---|
| Base (`split` and `join`) | 64 | 168 |
| An entry of a `Map` for each cut | 300 | 865 |
| The last cut only | 118 | 330 to 331 |
| The last cut only, `aaa` in place of `[a]` | 47 | 61 |

The joined pieces still take more than the base on such a name. `test/torrent-display-names.test.js` bounds the memory at
n = 1,000,000 against the plain text of the same length.

### The one difference

Today a later part can be cut out of text that did not exist before an earlier cut: cutting `[z]` from `[a[z]b]` leaves
`[a b]`, and a shared `[a b]` then cuts that too. The new walk reads each name as it is, so that text stays:

| Names | Today | New |
|---|---|---|
| `[z] [a b] 1.mkv`, `[a[z]b] 2 [a b] [z].mkv` | `1`, `2` | `1`, `[a b] 2` |

It needs all of: a name with a `[` still open before a shared part, and the text around that part spelling another part
that every name holds. On 200,000 generated pairs of names with a dense alphabet of brackets, 35 results differed and
each of the 35 was such a case. On the 559 `.torrent` files of the planner's collection, parsed as data (26,329 names in
1,110 lists, 1,384 names holding `[`, none with a `[` inside a bracketed part), no result differed. The viewer would see
the leftover words in the name of such a file, which still names it. Keeping today's result there means searching again
the text joined by each cut, which a crafted name makes quadratic.

Nested brackets that are the same in every name (`[G [x]] Show 01.mkv`, `…02.mkv` show `] Show 01`, `] Show 02`) give
today's result.

## P4: trimming a title after its language token (`domain/track-language.js:106-114`)

Callers: `mediaTrackLanguageInfo` → `removeLanguageToken` (`:59`, `:64`); used by `domain/audio-menu.js:15`,
`domain/subtitle-menu.js:251`, `components/loading/loading.js:106`.

Today two expressions remove the leading and trailing runs of `[\s()[\]]` and then of `[\s|·—_-]` (`:110-111`). The
trailing alternative `[…]+$` is tried from every character of a run that does not end the string.

New, the same two trims in the same order, then the two `replace`/`trim` steps as today:

```js
function trimCharacters(text, character) {
  let start = 0;
  let end = text.length;
  while (start < end && character.test(text[start])) start += 1;
  while (end > start && character.test(text[end - 1])) end -= 1;
  return text.slice(start, end);
}
// trimCharacters(trimCharacters(without, /[\s()[\]]/u), /[\s|·—_-]/u)
```

Every character of both classes is one UTF-16 unit, so testing unit by unit reads the same.

## P5: the process of a request (`domain/wait-trace.js:279-295`)

Caller: `WaitTrace#request` (`:131`), from `domain/proxy-transport.js:184` and `WaitTrace#fetch`.

Today three expressions `/\/transcode\/.*<ending>(?:\?|$)/` (`:288-290`) rescan the rest of the path from every
`/transcode/`. `.` does not cross a line terminator. The first `/transcode/` of a line reaches every ending a later one
reaches, so each line is read once, from its first `/transcode/`. In `processForRequest`, at the place of the three lines,
with the order of all rules unchanged:

```js
const transcodeLines = path.match(/\/transcode\/[^\n\r\u2028\u2029]*[\n\r\u2028\u2029]?/g) ?? [];
const asksTranscode = (ending) => transcodeLines.some((line) => ending.test(line));
if (asksTranscode(/\.m3u8(?:\?|$)/)) return "B3";
if (asksTranscode(/(?:init|\.mp4)(?:\?|$)/)) return "B6";
if (asksTranscode(/(?:\.m4s|\.ts)(?:\?|$)/)) return "B7";
```

A line keeps its terminator, so `$` in the ending test still means the end of the path. No ending can start inside
`/transcode/`. Only a line that holds `/transcode/` makes an entry.

A single expression that stops each scan at the next `/transcode/` was rejected: on a line of 10,000,000 characters it
throws `RangeError: Maximum call stack size exceeded`.

## P6: playlist folders (`domain/playlist-groups.js:55-62`)

Callers: `playlistRows`, `components/playlist/playlist.js:62,64,175,219`.

Today the folder's list is copied for every file (`:60`). New: the list in the map gets the file pushed into it. The map's
key order, each list's order (that of `files`) and the rows are the same.

## P7: episode titles by season (`domain/media-info.js:150-169`)

Caller: `releaseIdentification` (`:132`), from `components/media-info/media-info.js:377`.

Today the season's titles are copied for every item (`:161`). New: push into the season's list. Titles stay in item order;
the season with most titles, the lowest number on a tie, and the first 50 are chosen as before.

## P8: the next chapter under the same parent (`domain/chapter-navigation.js:24-55`)

Callers: `playbackSectionIntervals`, from `components/player/chapter-timeline.js:54` and `currentSectionId` (`:75`).

Today for each entry of `ordered` the rest of the list is copied and searched for the first entry with the same `parentId`
(`:34`), entries that are later dropped for an invalid end included. New, one walk from the end before `flatMap`:

```js
const nextSiblings = new Array(ordered.length);
const later = new Map();
for (let index = ordered.length - 1; index >= 0; index -= 1) {
  nextSiblings[index] = later.get(ordered[index].parentId);
  later.set(ordered[index].parentId, ordered[index]);
}
```

and `const nextSibling = nextSiblings[index];`. A `Map` compares keys as `===` does for every value JSON can carry, and the
sections are a parsed JSON answer (`domain/chapter-metadata.js:61`).

## P9: the depth of a chapter (`domain/chapter-navigation.js:58-84`)

Callers: `currentSectionId`, `components/player/chapter-timeline.js:37` (every time update) and
`components/chapters/chapters.js:184`.

Today: `byId` keeps, for each id, the last section of the sorted list with it. The depth of a section counts the steps from
its `parentId` upward through `byId` until the id is not in the list, was already met, or is the section's own (`:61-72`).
The walk is made for every section that covers the current time (P9). The winner is the deepest such section; among equal
depths the later start; among equal starts the first in interval order. None of that changes.

New: every id of `byId` is followed once. Its chain ends either outside the list or on a cycle. For the chain of the
parent `p` of a section with id `s`:

| Where `s` stands | Depth |
|---|---|
| `p` not in the list | 0 |
| `s` on a cycle that is not the one `p`'s chain ends on | the number of distinct ids from `p` upward |
| `s` on that cycle | the steps from `p` to the cycle, then round the cycle to `s` |
| `s` in no cycle and on `p`'s chain | the ids from `p` upward less the ids from `s` upward |
| otherwise | the number of distinct ids from `p` upward |

The fourth row is reached only by a repeated id whose sections name different parents. "On `p`'s chain" is read from an
interval numbering of the branches, so it costs one comparison.

```js
function chapterDepths(byId) {
  /** id -> `length`: distinct ids from it upward; `ring`, `at`: the cycle its chain ends on and where it enters. */
  const chains = new Map();
  /** Ids outside a cycle, each after its parent. */
  const branches = [];
  const ringMembers = [];
  for (const start of byId.keys()) {
    const path = [];
    const onPath = new Map();
    let id = start;
    while (byId.has(id) && !chains.has(id) && !onPath.has(id)) {
      onPath.set(id, path.length);
      path.push(id);
      id = byId.get(id).parentId;
    }
    if (onPath.has(id)) {
      const members = path.splice(onPath.get(id));
      const ring = { size: members.length };
      members.forEach((member, at) => {
        chains.set(member, { length: members.length, ring, at, inRing: true, size: 1 });
        ringMembers.push(member);
      });
    }
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const above = chains.get(byId.get(path[index]).parentId);
      chains.set(path[index], { length: (above?.length ?? 0) + 1, ring: above?.ring, at: above?.at, inRing: false, size: 1 });
      branches.push(path[index]);
    }
  }
  // Number every branch so that the ids below one id form one interval.
  for (let index = branches.length - 1; index >= 0; index -= 1) {
    const above = chains.get(byId.get(branches[index]).parentId);
    if (above) above.size += chains.get(branches[index]).size;
  }
  let free = 0;
  const place = (chain, above) => {
    chain.from = above ? above.next : free;
    if (above) above.next += chain.size;
    else free += chain.size;
    chain.next = chain.from + 1;
  };
  for (const member of ringMembers) place(chains.get(member));
  for (const id of branches) place(chains.get(id), chains.get(byId.get(id).parentId));

  return ({ id, parentId }) => {
    const above = chains.get(parentId);
    if (!above) return 0;
    const own = chains.get(id);
    if (own.inRing) {
      if (own.ring !== above.ring) return above.length;
      const { size } = own.ring;
      return above.length - size + ((own.at - above.at + size) % size);
    }
    const onChain = own.from <= above.from && above.from < own.from + own.size;
    return onChain ? above.length - own.length : above.length;
  };
}
```

`currentSectionId` takes `const depthOf = chapterDepths(byId);` in place of the closure. Nothing is kept between time
updates: each update still sorts the list, so its cost is n log n (9 ms measured for 16,000 sections).

## P10: the labels of compared subtitle tracks (`domain/subtitle-menu.js:119-166`)

Caller: `subtitleMenuItems`, `components/loading/SubtitlePlayback.js:608`.

Today `trackDetails(entry, comparison, includeTeam, includeSource)` reads every field of every compared entry for each
single entry, and compares signatures pair by pair (`:153`, `:165`). The fields are taken in a fixed order; a field is
added when its values differ; the fallback fields only while two entries have equal signatures and the field tells such a
pair apart. Entries that no field tells apart keep equal labels.

New:

- `trackDetails(entries, includeTeam, includeSource)` runs the same field loop once for the whole list and returns a
  `Map` from each entry to its labels. In the loop each accepted value is pushed to that entry's signature and, when not
  empty, to its labels.
- `hasDuplicateSignatures`: `new Set(signatures.map((signature) => JSON.stringify(signature))).size < signatures.length`.
- "tells such a pair apart": for each signature the value of its first entry is kept in a map keyed by
  `JSON.stringify(signature)`; the field does when some entry's value differs from the kept one. All values are strings,
  so the key is exact.
- `subtitleMenuItems` makes one reader per call and passes it through `sourceItems` and `trackItems`. It keeps one result
  per comparison list and per pair `includeTeam`, `includeSource`, because one list is asked with different pairs:

```js
function detailsReader() {
  const read = new Map();
  return (entry, comparison, includeTeam = false, includeSource = false) => {
    const byFields = read.get(comparison) ?? new Map();
    read.set(comparison, byFields);
    const fields = `${includeTeam} ${includeSource}`;
    const labels = byFields.get(fields) ?? trackDetails(comparison, includeTeam, includeSource);
    byFields.set(fields, labels);
    return labels.get(entry);
  };
}
```

The reader lives for one call, so a changed list is never answered from an earlier one. The lists asked about are the
language's tracks, each source's tracks and each team's tracks, together at most three times the input, each with at most
four pairs.

## P11: the suffix of equal audio labels (`domain/audio-menu.js:34`)

Caller: `components/player/player.js`, on the audio tracks of the plan. Today: in a language of two or more tracks, a row
whose label another row has gets ` · Track <index + 1>`, taken from the first track of the language whose `String(index)`
is the row's key (none: `Track 1`). The track is searched among all of them for every such row.

New, once per language, the first track of a key kept:

```js
const trackByKey = new Map();
for (const item of language.tracks) if (!trackByKey.has(String(item.index))) trackByKey.set(String(item.index), item);
// per row: const track = trackByKey.get(choice.key);
```

4000 / 8000 / 16000 tracks: today 64 / 176 / 654 ms, new 7 / 14 / 29 ms.

## P12: one publication for the embedded subtitle tracks (`components/loading/SubtitlePlayback.js:1033-1090`)

Today `#loadEmbeddedSubtitles` adds the tracks in one loop with no `await`, each through `#addMenuEntry`, which publishes the
menu (`:444-447`): every track builds the items of all the tracks before it and the player compares them with the menu.

New: the loop sets `#menuEntries` and publishes once after it, as `#offerProviders` does (`:681`). Nothing reads the menu
inside the loop, so the menu after it is the same; the player receives one publication instead of one per track.
`#addMenuEntry` stays for a subtitle file, which arrives one per fetch.

The pure part (`subtitleMenuItems` of P10, `subtitleMenuState`, `menuUpdate`) for 250 / 500 / 1000 tracks: once per track
75 / 270 / 1083 ms, once 0.5 / 1.0 / 2.0 ms. The player's DOM work comes on top of it (not measured).

The same class finds a track's element after a reconnect by reading every `<track>` of the video for every track
(`#trackElementFor`, `:1622-1633`, called at `:1585`). `#embeddedTrackElements` holds the same element under the same index
(set beside `#embeddedTextTracks` at `:1062-1063`, cleared with it), and an embedded element leaves the video only there.
`#trackElementFor` is removed; the caller reads `this.#embeddedTrackElements.get(track.index)`. The comparisons alone, without
the DOM query, take 1.7 / 7 / 56 ms for 2000 / 4000 / 8000 tracks.

## P13: the track a file opens with, worked out once per scan (`SubtitlePlayback.js:426-434, 1742-1760`)

Today `toggle()`, when the file opened with nothing shown, asks `#subtitleShouldShow` for every menu entry, and each call
works the start choice out again over all the tracks (`domain/subtitle-start.js:63-86`) and, where the choice is subtitle
files, builds the set of all attached files again.

New, in the place of `#subtitleShouldShow`:

```js
/** Whether a track is the one to draw, worked out once for as many tracks as are asked about. */
#showTest() {
  const chosen = this.#chosenHere;
  if (chosen !== undefined) return (textTrack) => textTrack === chosen;
  const choice = subtitleStartChoice({
    tracks: this.#planTracks?.subtitles,
    sidecars: this.#planTracks?.sidecarSubtitles,
    remembered: this.#rememberedSubtitle
  });
  if (choice !== null && "fileIndexes" in choice) {
    const attached = new Set([...this.#menuEntries.values()].map((entry) => entry.fileIndex));
    const first = choice.fileIndexes.find((index) => attached.has(index));
    return (_textTrack, { fileIndex }) => fileIndex === first;
  }
  const named = choice !== null && "planIndex" in choice;
  return (_textTrack, { planIndex }) => named && planIndex === choice.planIndex;
}
```

`#applySubtitleMode` calls `this.#showTest()(textTrack, source)`; `toggle()` makes one test for all the entries. The same
functions read the same state, which the scan does not change, so the key found is the same.

The choice for every entry against once, 1000 / 2000 / 4000 tracks: 47 / 182 / 723 ms against 0.06 / 0.13 / 0.25 ms.

## P14: the request ledger (`domain/request-demand.js:60-146`)

The page sends one stats request per source file the proxy's operations name (`components/loading/loading.js:1888-1896`) and
one request per embedded track after a reconnect; all are opened in one task. Today every `open` and `close` filters every
record and rebuilds the set of their keys (`:139-146`), and `close` finds its record by a scan (`:82`).

New: the records in a `Map` by handle (opening order), the closed ones also in a list (closing order) read from the index of
its oldest, and per key the last attempt, the requests open and the latest close:

```js
// open
const held = this.#keys.get(key);
const counted = held && this.#lives(held, now) ? held : { attempt: 0, open: 0, closedAt: -Infinity };
const attempt = ++counted.attempt;
counted.open += 1;
this.#keys.set(key, counted);

// close, after the record found by this.#records.get(handle) is filled
this.#closed.push(record);
const counted = this.#keys.get(record.key);
counted.open -= 1;
counted.closedAt = Math.max(counted.closedAt, now);

#lives(counted, now) {
  return counted.open > 0 || now - counted.closedAt <= SAMPLE_WINDOW_MS;
}

#leave(record, now) {
  if (now - record.closedAt <= SAMPLE_WINDOW_MS) return false;
  this.#records.delete(record.handle);
  const counted = this.#keys.get(record.key);
  if (counted && !this.#lives(counted, now)) this.#keys.delete(record.key);
  return true;
}

// open and close
#forget(now) {
  while (this.#oldest < this.#closed.length && this.#leave(this.#closed[this.#oldest], now)) {
    this.#closed[this.#oldest] = undefined;
    this.#oldest += 1;
  }
  // Cut off once it is more than half, so that each record is moved a constant number of times on average.
  if (this.#oldest > this.#closed.length / 2) {
    this.#closed.splice(0, this.#oldest);
    this.#oldest = 0;
  }
}

// snapshot, first lines
this.#closed = this.#closed.slice(this.#oldest).filter(record => !this.#leave(record, now));
this.#oldest = 0;
```

`#forget` stops at the first record that stays; `snapshot` reads the whole list. A list and not a `Set`: a `Set` read from
its start passes the places of its deleted entries again on every read. With n requests of which 70% were closed at 0 ms
and 30% at 1,000 ms, then n `open` at 30,500 ms (the opens timed by processor time, 5 runs each, the same machine and Node
as above):

| Closed records held in | n = 4,000, ms | n = 64,000, ms |
|---|---|---|
| A `Set` | 6.8 to 7.8 | 1042 to 1058 |
| The list | 4.9 to 5.1 | 65 to 68 |

Ids, attempts, both lists and the cut are the same, also for the times that go back in `test/request-demand.test.js:239-249`.
With a clock that goes back an expired record behind a younger one is held until the next snapshot; the page's clock is
`performance.now()` (`domain/proxy-transport.js:159,163`), which does not go back.

`open` and `close` of 2000 / 4000 / 8000 requests: today 214 / 987 / 4778 ms, new 0.7 / 1.4 / 3.0 ms (least of 7 runs).

## P15: the ids of the chapter panel (`components/chapters/chapters.js:94, 146-157`)

Today a chapter's children list is `chapters-children-<path>`, the path being the positions from the root (`0-3-1`), written
in two attributes: for a chain of n chapters the ids hold text of the square of n (2000 / 4000 / 8000 levels: 4 / 16 / 64 MB,
6 / 23 / 102 ms to build the strings).

New: the lists are numbered in the order they are built, from 0 at each `#render` (`chapters-children-<k>`). The ids are
unique in the panel as before; nothing reads the path (they are named only at `:146` and `:155`).

## P16: the files of each season (`components/media-info/media-info.js`, `domain/media-info.js:232-264`)

Today `#askSeasonOf(file)` (`media-info.js:578-599`) asks `seasonOf`, which filters the work's seasons for a file that names
none, and for a season not yet asked for copies all the items and filters them (`seasonFiles`). It is called for every file
(`:354`, `:393`, `:512-513`), and `seasonOf` again for every item at `:507-508`. The proxy states the files; the seasons they
name are those of the metadata answer (`seasonsAgree`).

New in `domain/media-info.js`:

```js
export function seasonResolver(work) {
  const regular = (work?.seasons ?? []).filter((season) => season.number > 0);
  const sole = regular.length === 1 ? regular[0].number : null;
  return (episode) => {
    if (!episode) return null;
    if (episode.special) return 0;
    return Number.isInteger(episode.season) ? episode.season : sole;
  };
}
```

`seasonOf(episode, work)` is `seasonResolver(work)(episode)`. `seasonFilesBySeason(items, work)` returns a `Map` from season to
the file objects `seasonFiles` makes, in item order, in one walk; `seasonFiles(items, work, season)` is
`seasonFilesBySeason(items, work).get(season) ?? []`. In the component `#askSeasonsOf(fileIndexes)` takes the place of
`#askSeasonOf`: after the same test of the work, one resolver, the map built at the first season not yet asked for, then per
index as today. The loops at `:354` and `:512` pass their whole list; `#want` takes a list, passes over anything but an
integer and, with no work yet, adds the rest to `#wanted`, as today: `#onWantFiles` passes its indexes to it and
`#onActiveFile` its one. `:508` uses one resolver for the earlier work. The same requests are made, in the same order.

1000 / 2000 / 4000 files: each its own season, today 6 / 24 / 94 ms, new 0.2 / 0.3 / 0.5 ms; no season in the names, today
2.5 / 10 / 35 ms, new 0.04 / 0.08 / 0.12 ms.

## P17: a list passed as arguments

`target.push(...list)` throws `RangeError` when the list is long (Node 24.23.0: 100,000 items passed, 200,000 threw; the
browser's threshold is not measured). Each of these becomes `for (const item of list) target.push(item);`:

1. `domain/subtitle-menu.js:78, 108, 114`: the rows of the tracks of a language, source or team.
2. `components/playlist/playlist.js:204`: the files of a folder.
3. `domain/waiting-text.js:283`: the proxy's operations.
4. `domain/provider-subtitles.js:64`: the offers of a language.

## The sweep

Every script of `public/` outside `vendor/` and the inline script of `index.html` (84 `.js` and `.html` files) was searched
for a scan, a copy or a re-read inside a loop or a per-item callback, a string built and scanned again, recursion over stated
nesting, a list passed as arguments and DOM work per item over the whole list. Not swept: `public/vendor/`, and costs inside
the browser (`addCue`, `removeCue`, DOM insertion), which need a browser to measure.

Found and bounded, not changed:

| Place | Work | What bounds it |
|---|---|---|
| `components/chapters/chapters.js:116-157` | recursion over the parent depth | the proxy's parser keeps 64 levels (proxy `services/media/container/chapters.js:14`). An answer that states more throws in Node between 2,000 and 4,000 levels: the panel is not drawn, the page goes on |
| `domain/webrtc-proxy.js:843-847` | the pending requests counted for each new request | only until a delivery rhythm is known, at the second probe (`:906-916`); after it one check is pending and the count is skipped |
| `domain/net-report.js:159` | `Math.max` over the samples | the samples of the last 30 s (`:30`) |
| `domain/wait-trace.js:237` | `Math.min` over ready times | the track kinds of one hls.js event |
| `shared/log-queue.js:170` | `unshift(...batch.lines)` | one batch, at most `maxLines` (`:87`) |
| `domain/subtitle-menu.js:183` | `push(...titleKinds)` | three kinds |
| `components/media-info/media-info.js:688-689` | attempts and searches kept and copied | 16 and 128 |
| `domain/bencode.js:7, 19-60`, `domain/torrent-session.js:1400` | recursion over `.torrent` nesting; a string built byte by byte | deep nesting throws; both take linear time |

Linear for each message and not changed. Over n messages the total grows with the square of n; no single task does:

| Message | Work in its task | One pass, pure part |
|---|---|---|
| a track's seed or push names a language (`SubtitlePlayback.js:1347-1390`) | find the track and its entry, publish the menu | publication: 2 ms at 1000 tracks, 17 ms at 8000 |
| a track's element loads, or a text track's mode changes | decide its mode, or publish the menu | start choice 0.25 ms at 4000 tracks |
| a subtitle file arrives | publish the menu | as above |
| a cue push or seed | read the cues of the showing tracks (`domain/subtitle-coverage.js:50-70`) | not measured |
| a season answer, probe, fingerprint or cover | `media-info.js` `#publish` copies every list; the playlist rows are made again (P6) | not measured |

## Tests of equal results (AC2)

The existing tests, the named cases (nested brackets, a cycle of chapter parents, equal labels) and a comparison with the
base functions on input generated from a fixed seed. The generator of names for P1–P3 closes every `[` before the next one
opens: nested brackets are named cases, and the difference above is asserted as its own case. The chapter generator
includes repeated ids, cycles and missing parents; the audio generator repeated and missing indexes; the season generator
files with no season, specials and works with one regular season.
