# Design: One holder of each fact of the page

## The facts

| Fact | Value; empty | Writer |
|---|---|---|
| `files` | `{ all, video, audio, subtitles }`, records of `{ index, name, path, relativePath, length, kind, isVideo }`; four empty lists | `Loading` |
| `activeFile` | the number of the file that plays, ended by a failure; -1 | `Loading` |
| `chosenFile` | the number of the file being opened, and of the one that plays once it does; it outlives a failure; -1 | `Loading` |
| `mediaInfo` | the snapshot of the metadata component; of the proxy's answer it has no `files`, at any depth; `null` | `MediaInfoController` |
| `state` | a state of `domain/app-state.js`; `""` before the machine has said one | `TorrentTV` |

`chosenFile` is a fact of its own: `LOADING:FILE_CHOSEN` told the player, the tab's title and the metadata component a file before it plays, and each kept it. The event stays: it marks the moment and carries `startedAt`.

A torrent file states its list before a proxy has answered. `Loading` writes it as `all` with no `video`, `audio` or `subtitles`: which files are pictures is the proxy's answer.

The metadata component drops the `files` of the proxy's answer when it takes it, and the debug object `__TORRENT_TV_DEBUG__.torrent` names the torrent without its files.

What is computed: whether the list has several films, the neighbours of the file, the names, the groups, the title, the poster.

## The interface

`pageFacts(page = document)` returns the one holder of a document:

- `get(name)`: the value, or the empty one. The reader may change what it got; the page's value stays.
- `writer(...names)`: claims facts and returns `write(changes)`. A second claim of a fact, a write of a fact not claimed and an unknown name throw and change nothing. `null` ends a fact.
- `step(action)`: what is written inside, by any writer, is told once, after it. A read inside has each change at once. An error of the action reaches the caller, and what was written before it stays and is told.
- `listen(names, listener)`: returns the function that stops it. The listener is told at once when one of the facts is held, then once for each write or step that changed one of them. It reads with `get`.

Readers are told in the order in which they began. An equal value is told to nobody. A change made by a reader while readers are told is held at once and told after. A reader's error is logged and stops neither the others nor the writer. TinyBase alone does none of the last three: it drops a write made inside its listener without a word, and an error of one listener ends the telling.

The components hold it as the fields `#facts` (`pageFacts()`) and, where they write, `#writeFacts`, both set in the field itself: the tests that run methods cut out of a component supply these names. A number or a state that was a field is a getter of the same name (`get #state()`), and the overlay's `#onStateChanged` takes no argument and reads the state. `TorrentSession` gets the list by the option `getFiles`, as `SubtitlePlayback` does, and `session.current` has no `files`.

A view of the state (`StateDerivedView`) that is told while it is built has none of its own fields yet; it must take the state it finds once it is complete.

## What is no value of the store

It takes text, numbers, booleans, `null`, lists and records, and keeps a record as JSON.

- `File` and the torrent's bytes: only in `TORRENT:FILE_DETAILS_READY` and `LOADING:PROCESS_PLAYBACK`.
- `Blob` of a cover: only in `MEDIA_INFO:CONTAINER_COVER`. The metadata component keeps its `blob:` address, which is text, and takes it back with the release.
- Functions (`playlistNaming`, the labels) are computed; `AbortController`s and `Map`s stay in the component that works with them.

## What keeps a file's number and is no copy

Each of these says which file a piece of work is for, and ends with it: the wait (`waiting.js #waitFileIndex`), the search for downloaded subtitles (`ProviderSubtitles #file`), the tracks in the menu (`SubtitlePlayback #subtitleContext`), the opening (`loading.js #openingFileIndex`, `#frameFile`), the viewer's store and the trace, which state it to the proxy and to the log.

## The order today's code depends on

1. The list and the information about it arrive as one: the playlist is grouped when it is first drawn, and only the names in view are asked for. Hence `step`.
2. The file plays before `ADVANCING` is told.
3. The state is told before the error screen, which asks whether there is a list to go back to. The file that plays is ended after the state: no reader finds `ADVANCING` without its file.
4. A new source ends the list, the file and the chosen file in one write, before anything of the new one is written. When a source is closed `Loading` hears it before the machine, and tells the machine before that write.
5. Of the readers of the state: waiting, loading, error, player, playlist, in the order of the scripts of `index.html`.

The machine told a state again when an event led back to it. Nothing is told now. One use depended on it: the viewer asks for a play in `ADVANCING` while the browser has not let the element play. It still starts the element.

## The playlist

`aria-current="true"` is on the row of `activeFile` alone; after a failure nothing plays and no row has it until a file plays again. `data-highlighted` is on the row the viewer asked for and, once the page opens a file, on that of `chosenFile`, and the stylesheet fills by it. `chosenFile` outlives a failure, so the failed row stays highlighted and asks for its file again, in `ERROR` and in the list the viewer went back to. A click on the highlighted row of a file that plays or is being opened only closes the list.

## After a failure

`Loading` ends `activeFile` where it tells the failure. What needs the file then does not lose it:

- Retry has its own record of the file and the place (`#resumeState`), made before the failure is told. Each failure that offers Retry has one: a proxy's refusal offered it with none, and the loading screen then stood for ever. The record ends when another file is asked for.
- The address is not written while playback is given up, so the file and the place in it stay. The link to share and the work in the address speak of `chosenFile`.
- The system's controls keep what they show and offer: the file that played last and its neighbours.
- The title and the player read `chosenFile` anyway.
- A connection lost, a session gone and a silent connection start nothing by themselves: with no file they are what they are after the first file of a release failed.

A file asked for in `ERROR` (Retry, the system's controls, Back) is an opening: `LOADING:SHOW` sends `SOURCE_OPENED` there. As `REBUILD_REQUIRED`, which that state has no edge for, the file loaded under the error screen and did not play.

Back to another release begins with `TORRENT:MAGNET_READY`, as a shared link does, so the machine opens the source from any state. The release being left is paused by that, and its `pause` arrives before the new one is taken; `Loading` writes no address while playback is given up and not begun anew, or that event would push the old release into the history again.

## Test plan

### Scope and risk

In scope: the files under "Impact". High risk: the order of the state's readers, a write made while readers are told, and a source that is replaced. Low risk: the import map and the stylesheet. Out of scope: `domain/viewing-store.js` and `domain/wait-trace.js` (above), and `domain/provider-subtitles.js` beyond where the file's record comes from.

### Levels and commands

`env -C <worktree> timeout 60 node --test --test-concurrency=2 <files>`; everything runs over fakes, and nothing can reach a torrent.

| File | Level | Checks |
|---|---|---|
| `test/page-facts.test.js` | unit | the interface above |
| `test/page-facts-readers.test.js` | integration, the whole page over `fixtures/viewing-page.js` | what the viewer is shown |
| `test/page-facts-one-holder.test.js` | search | criterion 7 |
| `test/page-events-described.test.js` | search and integration | each event of the page is in the contract, under its name with a dot for the colon, and what it carries passes `validators-inside.js`; waits for the version that has both |
| `test/contract-served.test.js` | integration, the server on 127.0.0.1 | the import map and the module behind it |

### Cases

- Positive: a film of several files from its list to closing; another file; a series whose information comes in two parts; the player's name of the file; components that begin after the film plays.
- Negative: a file that fails, then its row again, then back to the list; an answer about a closed release; a reader that throws; a step that throws; a foreign write; a second claim; an unknown name.
- Boundaries: nothing held; an equal value; a step inside a step; a write while readers are told; a reader stopped while readers are told; a release over another one with the same numbers; one file.
- The tests of behaviour that stays pass before the change and after it; they have no mark.
- The tests that used the four events set and hear the facts through `fixtures/page-facts.js`.
- What the viewer sees of a fact written late or not at all: the file chosen in the list and in the system's controls, the group that opens, the link to share, the address with the work, the files beside the film, the pictures kept and changed, a release opened again.
- A play asked for in `ADVANCING`: an element that stands is started, one that plays is left alone.
- Not tested, since it changes nothing today: that the system's controls hear a new list (the file that plays is always written after it and never outlives it), and that the metadata component refuses facts about a file before the contents are known (nobody sends them).
- After a failure of the chosen file: no row is current, the highlight stays, and the failed file or the one before it plays from the list and is current then.
- After a failure of the file that played, of the file of a link and of the source before a file: Retry, a click, the system's controls and Back; Retry pressed twice and beside another file; a second failure; a failure while paused; a connection lost after it; the address and the link when the page ends and when more is learned of the file; another release opened.
- Retry after a proxy refused the plan: the file of a link that never played, a film that played and lost its sessions, one opened again by Retry, and another file than the one that played. The file that failed opens, at its place.
- Back to another release from each state, for releases of one film and of several: the file and the place of its address, no entry added, and an address that goes on with the film, also when the release fails to open first. An address without a file opens the list.
- The page of the tests loads its components in the order of `index.html`, `TorrentTV` last: of two that hear an event, the first may lead to a state the other one reads.
- The state and the file that plays at each telling: closing, another file, a failure and its Retry, another release, Back, and a connection lost for good.
- A release of 300 files: none of their sizes and no field `files` in `mediaInfo`, none in the debug object, and the component lets the list of the answer be collected.
- Not covered: the visual fill in a browser (the stylesheet's rule is read instead), and the main thread time, which the stage measures on the Home Assistant host.

### Search for copies

Three patterns for `git grep -nE` over `public/components`, `public/shared` and `torrent-session.js`: a field or module variable under a name the copies have; `current.files` and `parsed.files`; a field or module variable that keeps what `get("<fact>")` returned. A test runs them over the lines that held a copy at `ea306b23` and over lines that only read. A copy under a new name, taken by way of a local constant or inside a larger value, is not found by the search; the cases with 300 files look for the list's values instead.

### Rules and exit

Each marked test fails for want of the holder, by a copy the search finds, by the early `aria-current`, or by an event the contract does not describe. Exit: `npm test`.
