# Test plan: the page reads a file's chapters from the proxy's store (AC 4.1)

## Scope and risk

- In scope: `public/domain/material-replicas.js` (new), `public/domain/{viewing-store,webrtc-proxy,chapter-navigation}.js`, `public/components/{loading/loading,chapters/chapters,player/chapter-timeline}.js`.
- Highest risk: which of two stores is shown. Good chapters that go for none, or for a reading that has not ended; chapters of another file, of a gone process or of a connection the page does not play over.
- High risk: a store of the file taken for the proxy's `viewing.sync`, which would cost the seek; a refused store that closes the connection; two replicas of one store.
- Out of scope: what the proxy writes and when (its change `chapters-store`), the joining of frames (`framed-store-events`), the merge itself (`replica.js` of the contract), the lines of a track (`cues-from-stores`). The field check is AC 4.2, in `cues-from-stores`.

## Levels and commands

- Unit: `material-replicas`, the module over the contract's own reader and writer and fake connections; `chapter-navigation` and `chapter-timeline`, what is drawn of a record; `webrtc-proxy-contract`, the old message over fake channels.
- Integration: `viewing-store` with the real `material-replicas.js`: over which connection and for which file the stores are read.
- The whole page over fakes of the browser, the channels, the clock and the proxy: `file-material-page`, with the real timeline and the real panel.
- One file: `timeout 60 node --test test/<name>.test.js`. Exit of the change: `bash scripts/check.sh all`. The tests need a `@torrent-tv/contract` with `material.sync`; 0.5.0 has none.
- Fixtures: `material-stores.js` writes a store of the file with the contract's writer; `ViewingProcess.names` attaches stores and names them; `file-stores-page.js` is the page's side of them; `chapter-panel.js` is the document the panel draws in and clicks a chapter of it; `viewing-page.js` passes a chapter's request for a seek to the control, as the player does;
  `file-stores-page.js` also has a link over which nothing moves until the test says so, and a clock the test moves; `viewing-paths.js` has the three ways to another process, taken out of
  `viewer-intents-reconnect` as they were.

## Cases

File names are without `.test.js`. "unit:" stands for `material-replicas`, "store:" for `viewing-store`, "page:" for `file-material-page`.

| Requirement or row of the acceptance | Test |
|---|---|
| A chapter changed while the page is away | page: "a chapter that changed and one that was added while … was lost …"; store and unit: "chapters that changed while … was away …"; the control connection alone and the whole one each |
| A restarted proxy whose clock is 10 minutes behind | page: "after … to a restarted proxy …", the three ways the page gets to it; store: "after … was lost the chapters of a restarted proxy …"; unit: "the chapters of a restarted proxy are told once its reading has ended as …", three states |
| Old names, `{ "tracks": {} }`, new names | page: "chapters stay on the timeline while the proxy names no store …"; unit: "chapters whose store is named no longer stay …" |
| The new store is `error`, then `available` | page: the same; unit: "a new store whose reading failed …", "a new store of chapters with an error is told when none was shown before" |
| Only a shown store that has been read is kept | unit: "chapters read as … are kept against a new store that is …", three states against two; "a store of chapters that is … gives way to a new one that is …", two states against three |
| Three stores in turn | unit: "of two proxies started one after the other …" |
| Another file | page: "another file has none of the chapters …", "a film that is left …"; store: "another file has none …"; unit: "closing the file tells …" |
| A refused chapters store | page: "a refused store of chapters says …"; store: "a refused store of … fails no connection …"; unit: "a refused store of chapters …", "a store of chapters refused before …", two |
| A second connection | page: the way "the move to a second connection"; store and unit: another proxy's store and the same proxy's; unit: "a second connection that is given up …" |
| Only named stores, and only of the open file | store: "the names of a store of the file count only while …"; unit: "a store that nobody named is not read" |
| The sections: keys in order, none withdrawn, the fields | unit: the first two tests; `chapter-navigation`: "a chapter of the store without …", each field that may be absent; "a chapter is named by its title …" |
| No request, and the lines of the log | page: the first test; unit: "the line about the chapters …" |
| The old message | `webrtc-proxy-contract`: "the old message about chapters …", both channels |
| A new store that is refused while the shown one is still read, and one refused before the connection was made again | unit: "a new store of chapters that is refused leaves the one that is still being read", "a new store of chapters that was refused is not asked for again …" |
| A file opened again with the chapters it had | unit: "the chapters of a file that is opened again are told …" |
| A name that the connection in use has dropped | unit: "a store that the connection in use names no longer does not take the place …" |
| The second connection while it is tried, and at the move | store: "the chapters of a second connection are read while it is tried …"; unit: "the chapters of another proxy are read before the page moves to it …" |
| A reader that nobody names and that is shown nowhere is closed | store: "a store that another takes the place of is closed …" |
| Another file chosen while no proxy is reached: the chapters of the file before are gone at once, from the panel and the timeline, and so are its tracks and lines | page: "while no proxy is reached, another file that is chosen has at once none …" |
| A click on a chapter of the file before asks for no seek in the chosen one | page: "a chapter of the file before cannot be clicked …" |
| Another file chosen over a live connection: gone at once, and nothing its stores say while the next file is opened brings them back | page: "over a live connection, the chapters of the file before are gone as soon as another is chosen …" |
| The same file chosen again, or resumed with Retry: what is shown stays until its successor takes over | page: "the file that is on, chosen again …", "the file resumed with Retry …"; both hold before the change |
| A film with an address of its own that the proxy plays: the chapters go at once with another file, stay when the same file is loaded again, and go when it then plays from its address | page: "of a film with an address of its own, played by the proxy, the chapters go at once …", "… the file that is loaded again keeps its chapters …", "the file that the proxy played, loaded again and now played from its address …" |
| A store that arrived in a file that was closed is waited for again | unit: "a store that arrived in a file that was closed is waited for anew …" |
| The wait for a store is in the log | unit: "the wait for a named store of chapters is in the log …", "when … the wait for a store of chapters ends …" (four), "a refused store of chapters ends its wait …", "a store that a second connection names as well is waited for once …", "a store named again after its connection was lost …" |
| The opened chapters of the panel | `chapter-navigation`: "a chapter the viewer has opened in the panel …", the same file and two others |

## The lines of a wait

With `console.debug`, as the other lines of the stores; no timer. `<what>` is `chapters`, or `track=<n>` for a store of a track (`cues-from-stores`).

- `[material] waits store=<id> <what>`: a connection names a store that has not been synchronized and is not waited for yet.
- `[material] wait store=<id> <what> ended=<how> ms=<n>`: `<how>` is `synchronized`, `connection-lost` (the last connection that names it is gone), `file-closed`, `unnamed` (no connection names it any longer) or `refused`; `<n>` whole milliseconds since its `waits` line.
- A store that was synchronized or refused is not waited for again.

## Existing tests

- Removed: `chapter-metadata`, by "`ChapterMetadata`, its request and its `generation` go" (proposal, 3). What it said of the page stands anew: a late answer of another file, an error that is recovered from, a new process. Its requests, their end and `revision` have nothing in their place.
- Changed: `chapter-timeline`, three tests, by "`chapter-timeline.js:72` as well" reads `title` (design); `readiness-gate`, "only the readiness gate reads …", whose exception was the removed module; `chapter-navigation`, the panel's snapshot without `generation`, green before and after.
- Changed in `webrtc-proxy-contract`, green before and after, by "`ChapterMetadata` … go, with `onChaptersChanged`": what a proxy still pushes and the callback that throws are now about the lines alone. The old names are written in parts, so that the search of task 1.5 finds none.
- Fakes only: `torrent-session-start-again` hands the viewer's store a `createMaterialReplicas` that reads nothing.
- `player-reset` and `readiness-observation-gates`, which the tasks name, need no change: neither has a title or a `generation` of the chapters.

## Not covered

- A third search of the acceptance ("No `generation`") is a command, not a test.
- A proxy that names the stores of the file before for the new one: `material` belongs to the store of the open file, and the proxy writes it.

## Rules

- Every marked test fails before the change for the reason of its row: the module is not there, the page shows no chapters or one named "Untitled chapter", or it takes the old message.
- The clock and the order of events are the test's own; no port is opened and nothing can reach a torrent.
