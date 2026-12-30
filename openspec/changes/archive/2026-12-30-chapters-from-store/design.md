# Design: The page reads a file's chapters from the proxy's store (server)

Lines are those of `3ca15c60`. The facts and who writes them: the proxy's change `chapters-store`.

## `public/domain/material-replicas.js`

The one reader of the stores of the open file. `createMaterialReplicas({ createReader, log, now, onChapters, onTrack })`.

It keeps one reader for each `subject` that a trusted connection names: `createReader({ type: "material.sync", subject, log, now, onChange, onSynchronized, onRefused })`. No content is copied: what is shown is read from the replica.

| Function | Called by `viewing-store.js` | What it does |
|---|---|---|
| `named(connection, material, inUse)` | in `look`, for each link whose replica is trusted (synchronized and naming the open file's store) | makes a reader for each new `subject` and connects this connection to the readers of all it names; disconnects it from those it no longer names, which stay where they are shown |
| `receive(connection, event)` | for `material.sync` | gives the event to the reader of `event.subject`; one not named is ignored |
| `disconnected(connection)` | when a channel ends | takes the connection from its readers; the replicas stay |
| `use(connection)` | in `useLink` | from now on the names of this connection are the ones shown |
| `closeFile()` | in `closeFile` | ends the waits, closes all readers and tells that there are no chapters |

**Which are shown.** Each place of the open file, the chapters and every track, has the store shown there. What the connection in use names fills it. A name that is missing empties nothing: after a restart, or when the proxy forgets the source under a viewer, `material` is first
`{ "tracks": {} }` and the names come with the first results. So a store that is named no longer stays shown, without a connection, until another one named for the same place takes over. Only `closeFile` and a refusal of the shown store end it otherwise. A reader that no connection
names and that is shown nowhere is closed. A refused one is kept until the file is closed, so that it is not asked for again when it is named again.

The names are those of the open file: the proxy writes `material` of a new file before the `seekAnswer` that adopts it (proxy `ViewerStores.js`, `changed`), so the page, which takes names only from a replica that names the open file's store, never reads the old file's names after
the answer.

**When another one takes over** (another `subject` for the same place): the shown one stays until the new replica is synchronized. For chapters it stays further until the new `state` is neither `pending` nor `error`: the proxy writes `error` for a read that failed and is tried again, and
good chapters of the same file would go for none. Only a shown store that is neither `pending` nor `error` is kept against a new one that is: one that is itself `pending` or `error`, or none, gives way to any new `state`. For tracks see `cues-from-stores`.

A refused store (`onRefused`) costs only itself: `replica.js` asks for it no more. If it was the shown one, its content goes, and the chapters read `{ state: "error" }`; if it was to take over, the shown one stays. The page's seeks and pieces go on.

## The chapters

`onChapters(snapshot)` is called when the shown replica changes, with `{ sourceKey, fileIndex, state, complete, reason, sections }`; `sections` are the records that are not withdrawn, in the order of their keys. It is null when a file is closed. `loading.js` sends it as
`MEDIA_INFO_EVENTS.CHAPTERS`, as `ChapterMetadata` did (l.487).

- `chapter-navigation.js`, `sectionTitle` (l.153): reads `section.title`; `chapter-timeline.js:72` as well. `type`, `id`, `parentId`, `order` and the seconds have the names they had. A missing `parentId`, `endSeconds` or `displayEndSeconds` is absent
  instead of null; `chapter-navigation.js:38` takes both already, and a test gives each of the three absent.
- `chapters.js:33-34`: the opened chapters are folded when the file changes; `generation` goes. `chapter-timeline.js:24`: `capability` goes.
- `loading.js`: `#chapters`, `select` with `defer` (l.4870), `activate` at `playing` (l.1366), `refresh` (l.6159), the five `clear` calls (l.2856, 3169, 3228, 3888, 4560). The proxy decides when it reads (its design, "Reading the chapters"); the
  file's end is `viewing.closeFile`.
- `loading.js`, `#playVideoFile`: when the chosen file is not the open one (`viewing.openFileIndex`), it ends the open one's store there (`#closeViewing`), before the new file's proxy is chosen, connected and registered. The chapters and the subtitle
  lines of the file before are gone at once, also while no proxy is reached, and none of its chapters can be clicked into a seek of the new one. The same file, resumed or opened again, keeps its store. A file played from a webseed closes the store
  once it has loaded, so that the same file opened again after a fall back to the proxy keeps what is shown.

## Situations

| Situation | What happens |
|---|---|
| Control connection lost and back | the timeline stays; the same `subject` is compared over the new connection |
| Proxy restart; the source forgotten under the viewer | `{ "tracks": {} }`: all stays; then as above, "When another one takes over" |
| Another file | `closeFile` as soon as it is chosen, also with no proxy reached; then the names of the new store |
| The same file resumed or opened again | what is shown stays |
| A second connection beside | its names are read before the page moves to it: the same `subject`, so nothing changes on screen |
| Two viewers | each page reads the same store |

## The wait and its line

While `state` is `pending` the panel says "Reading chapters" as today (`chapters.js:115`). It ends by a change of the store; the proxy logs the wait. On the page: `[material] chapters state=<state> sections=<n>` with `console.debug` at each snapshot, and
`[sync] first store= type=material.sync`.

The wait for a named store has its own lines, with `console.debug` and no timer; `<what>` is `chapters`, or `track=<n>` for the store of a track:

- `[material] waits store=<id> <what>`: a connection names a store that has not been synchronized and is not waited for yet.
- `[material] wait store=<id> <what> ended=<how> ms=<n>`: `<how>` is `synchronized`, `connection-lost` (the last connection that names it is gone), `file-closed`, `unnamed` (no connection names it any longer) or `refused`; `<n>` whole milliseconds since its
  `waits` line.
- A store that was synchronized or refused is not waited for again in its file.
