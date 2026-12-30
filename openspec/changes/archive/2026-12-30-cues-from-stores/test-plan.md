# Test plan: the page reads subtitle lines from the proxy's stores (AC 4.1)

## Scope and risk

- In scope: `linesOf` and the rule for a restarted proxy in `public/domain/material-replicas.js`, `public/domain/track-cues.js` (new), `public/domain/{vtt-cues,subtitle-menu,webrtc-proxy}.js`, `public/components/loading/{SubtitlePlayback,loading}.js`.
- Highest risk: a line shown twice or none while the lines of two runs are shown together; a line of the old run left after the new one has read as far; lines lost because the track element had not loaded.
- High risk: a line taken off the screen and put back for nothing; a refused store of one track that costs the seek or another track.
- Out of scope: what the proxy reads and writes (its change `cues-stores`), the joining of frames (`framed-store-events`), subtitle files and providers. The check on the Home Assistant host is AC 4.2, in `tasks.md`.

## Levels and commands

- Unit: `material-replicas`, two stores of a track over the contract's own reader and writer; `track-cues`, one text track whose `cues` is null; `subtitle-menu`, the words of the menu; `webrtc-proxy-contract`, the old message.
- Component: `subtitle-follow-lifecycle`, `SubtitlePlayback` with the lines given by the test and the load of each track element released by it.
- The whole page over fakes of the browser, the channels, the clock and the proxy: `file-material-page`.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`.
- Fixtures: those of `chapters-from-store`; `viewing-page.js` also has the menu and the lines of a track, and lets the track elements load as a browser does; `subtitle-playback.js` gives the lines of a store in place of the requests for them.

## Cases

File names are without `.test.js`. "unit:" stands for `material-replicas`, "life:" for `subtitle-follow-lifecycle`, "page:" for `file-material-page`.

| Requirement or row of the acceptance | Test |
|---|---|
| A cue changed while the page is away | page: "lines that changed while … was lost …"; unit: "lines that changed while … was away …"; the control connection alone and the whole one each |
| A restarted proxy whose clock is 10 minutes behind | page: "after … to a restarted proxy … no line is shown twice …", the three ways the page gets to it; unit: "a restarted proxy that has read less …", "the lines of the run before go once …", 39 and 40 clusters of 40 |
| Old names, `{ "tracks": {} }`, new names | page: "the lines stay while the proxy names no store …"; unit: in each case of a restarted proxy |
| A new store with 0 clusters and one line | unit: "a line the seek's own read has found …"; "two stores of which none has read a cluster …" |
| More read than before; a line taken back; three runs | unit: "a new store that has read more …", "a line taken back by the new run …", "of three runs …" |
| One line for one start and text, the greater end | unit: "two records of one start and text …"; `track-cues`: "lines that differ in the text alone …", "a line whose start differs by less than a millisecond …" |
| The track changes only by what differs | `track-cues`: the first four tests; "a line the browser refuses …"; life: "the track follows its store …", "a line about a track is written …" |
| Lines before the element has loaded | life: "lines the store had before …", "a track that loads after its store was read …", "the next file has none …" |
| Subtitles off and a track of no stated language | page: "the language read from the lines …"; life: "the language read from the lines …", "every track is filled …" |
| 3 000 cues of 60 characters | page: "a store too long for one message …" |
| A cut track | page: "a track the proxy has cut short …", 10 000 lines, the only track, the next seek; life: "a track that the proxy has cut …"; `subtitle-menu`: "a cut track says so …", "of several tracks only the cut ones …", "two cut tracks …"; unit: "a track of the store is cut or not …" |
| Another file | page: "another file has none of the lines …"; life: "the next file has none …"; unit: "closing the file leaves no lines …" |
| Each track by itself | unit: "each track has the lines of its own store …"; life: "of many embedded tracks …", "a store of a track that no file …" |
| A refused store | unit: "a refused store of a track …", "a new store of a track that is refused …"; `viewing-store`, with `chapters-from-store`: "a refused store of a track fails no connection …" |
| No request | page: "the lines of every track are in it …" and after each way to another connection |
| The old message | `webrtc-proxy-contract`: "the old message with the lines of a track …", both channels |
| A store that changes between the page's question and its answer ends synchronized with all its lines, 1 and 4 tracks, every question answered in its turn from the store as it is then | unit: "the store of one track, changed between …", "the stores of four tracks, changed between …"; both hold before the change |
| The wait for a store of a track is in the log, with the lines of `chapters-from-store` | unit: "the wait for a named store of a track says which track …", "the wait for a store of a track … ends …" (two) |
| Cut and language while two runs are shown, and a refused newer one of them | unit: "while two runs are shown the track is cut or not …", "a newer store of two shown that is refused …" |
| The page moves back to the proxy of the run before | unit: "the page that moves back to the proxy of the run before …" |
| Lines of the next file before its track has loaded | life: "the lines of the next file are put into its track only once that one has loaded" |
| The mark of a cut track goes | life: "the mark of a cut track goes …" |
| A cut track whose language alone names it, among several | `subtitle-menu`: "a cut track that nothing tells from its language …" |

The link of the two cases of a changing store carries one thing at a time, so two comparisons of one store wait there at once, which the tests require. Its turns of writes and its delays are those at which a link that drops one of two waiting questions of a
kind for one store leaves a track without a line: the proxy's side of that is its own change, not the page's.

## Existing tests

- Removed from `subtitle-follow-lifecycle` by "`#getConsumerId`, `#subtitleCursors`, … `#pendingCues`, … `#seedEmbeddedTrack`, … `onCues`, `onTransportReconnected`" (design, "What goes", 1): the first request of each track, its answers and its wait, the pushes and their numbers, and what is asked again after a reconnect. What the viewer saw of them stands anew in the cases above.
- Removed from `vtt-cues`: the tests of adding and taking out cues ("What goes", 2); `track-cues` has their cases. Those of `parseVttCues` stay.
- Removed from `webrtc-proxy-contract` and `webrtc-control-connection`: the lines pushed in today's form, two tests and one, and a callback of theirs that throws ("What goes", 4).
- Changed, green before and after: `one-subtitle-track-showing`, `provider-selection` and `progress-no-capacity` hand over nothing that goes ("What goes", 1 and 3).
- `provider-discovery`, which the tasks name, needs no change: it hands over no reader's id.

## Not covered

- A third process that names a track's store before the second one's was synchronized: the check it rests on, that a store takes over only once synchronized, is the one the chapters of two proxies started one after the other test.
- The speed of 3 000 lines: AC 4.3 has the measurement.

## Rules

- Every marked test fails before the change for the reason of its row: the module or `showTrack` is not there, the track has no line of the store, the menu has no "incomplete", or the page takes the old message.
- The clock, the order of events and the load of a track element are the test's own; no port is opened and nothing can reach a torrent.
