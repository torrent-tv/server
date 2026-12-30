# Design: The page reads subtitle lines from the proxy's stores (server)

Lines are those of `3ca15c60`. The facts and who writes them: the proxy's change `cues-stores`.

## Which lines are shown

`material-replicas.js` calls `onTrack(trackIndex)` when the store of a track is named, synchronized, changed or refused. `linesOf(trackIndex)` answers `{ lines, isCut, detectedLanguage, clusters }`, read from the replica at that moment: the records that are not withdrawn.
`SubtitlePlayback` reads it from the viewer's store it has already (`viewing.linesOf`).

A shown store that is refused loses its content: its lines go, and those of another store shown for the track stay. A refused store that was to take over changes nothing.

The wait for the store of a track is logged as that of the chapters, with `track=<n>` (`chapters-from-store`, "The wait and its line").

A line's identity is its start in whole milliseconds and its text. Two records of one identity are one line; the greater end is taken.

### A restarted proxy

A restarted proxy names no track at first (`material` is `{ "tracks": {} }`), as does one that has forgotten the source under the viewer; the old lines stay (`chapters-from-store`, "Which are shown"). Then a new `subject` names the same track of the same file, but the new process has
read less. The page shows both until the new store has caught up:

1. While no new store is named, or its replica is not synchronized: the old lines.
2. Then the lines of both, each identity once, the new store's record where both have it.
3. From the moment `clusters` of the new store is at least 1 and at least `clusters` of the old one: only the new store's. The old replica is closed and the line `[material] replaced track=<n> lines=<n> clusters=<n>` is written.

The rule on clusters alone would hide lines found by the packet read of a seek, which come before the first cluster; the lines of both do not. Where the new process never reads so far (its disk has less of the file), the old lines stay: they
are lines of the same file. A third process in between: the lines of the last two are kept, those of the one before go. A third process that names its store before the second one's was synchronized: the lines of the last synchronized run stay until the third takes over by the same rule.

While two runs are shown, `isCut` and the language are those of the run whose lines are shown as the newest.

## `public/domain/track-cues.js`

`TrackCues` holds, for one `TextTrack`, a `Map` from identity to its `VTTCue`. `show(lines)`:

1. removes each cue whose identity is not among them, with `removeCue`;
2. sets `endTime` of each whose end changed;
3. adds the others with `addCue`.

It returns `{ added, removed, changed }`. Doing it twice changes nothing. A cue the browser refuses is skipped: it is not counted in `added`, and the other lines are added. `track.cues` is not read: it is null while the mode is `disabled` (`vtt-cues.js:113-117`).

## `SubtitlePlayback.js`

- `#loadEmbeddedSubtitles` (l.933) makes the elements and the menu as today and arms each (`#armTrackElement`, l.1043). `#armThenFeed` ends, once armed, with `#showLines(trackIndex)`; the first request goes.
- `showTrack(trackIndex)`, called by `loading.js` for `onTrack`: nothing when the element is not there or not armed yet, for arming ends with the same call; so no line waits in a list of its own. Otherwise `TrackCues.show`, `#refineSubtitleLabel` (l.1252) with
  `detectedLanguage`, `menu.cut`, and `#reportSubtitleCoverage`.
- All tracks of the file are filled, whatever is chosen, so a change of track shows lines at once.
- The epoch check (`#subtitleEpoch`) stays; `clear` (l.297) drops the `TrackCues`.

`subtitle-menu.js`, `trackDetails` (l.152): a detail is shown there only when it tells two entries apart. "incomplete" says something about the track itself, so it is added after them, to every entry with `cut`, also to a single one. `#menuEntriesNow` (l.473) hands `cut` on.

## What goes

1. `SubtitlePlayback.js`: `SUBTITLE_POLL_INTERVAL_MS` (l.24), `#getConsumerId`, `#subtitleCursors`, `#subtitleCueKeys`, `#cuesById`, `#subtitleResubscribing`, `#pendingCues`, `#flushPendingCues`, `#deliverCues`, `#rememberCursor`, `#seedEmbeddedTrack`, `#cueKeysOf`, `#cueIdsOf`, `onCues`, `onTransportReconnected`.
2. `vtt-cues.js`: `appendCues`, `removeCues`, `idOf`, `keyOf`; `parseVttCues` stays (l.732 and 894 count the lines of a file).
3. `loading.js`: `getConsumerId` (l.2931), `proxy.onSubtitleCues` (l.6153), the calls of `onTransportReconnected` (l.7508, 7651).
4. `webrtc-proxy.js`: `onSubtitleCues`, `LEGACY_KINDS`, `#dispatchLegacyMessage`, the argument `legacy` of its `read`. The tunnel's kinds of the old form are not touched.

## Situations

| Situation | What happens |
|---|---|
| Control connection lost and back | the lines stay; the library brings the difference; the question of 10 000 lines is 176 226 bytes (measured) |
| Proxy restart | above |
| Another file | `closeFile`: all replicas are closed, `clear` drops the elements |
| Another track | nothing is asked: it has its lines |
| Subtitles off, or a subtitle file chosen | the lines go on arriving: the proxy walks the file while it is selected, whatever is chosen (`cues-stores`), so the menu gets a detected language and a track turned on has its lines |
| Two viewers of one file | each page reads the same stores |
| A subtitle file or a provider's | not touched |

## The wait and its lines

A viewer with subtitles on waits for lines where they are: `#reportSubtitleCoverage` says so each second, as today. It ends by a change of the store. New: `[material] track=<n> added=<n> removed=<n> changed=<n> lines=<n> clusters=<n>` with `console.debug` at each change that did something.

Applying a store of 3 000 lines takes about 30 ms in the library (AC 4.3, measured), and eight such tracks at once 47.7 ms on a seek's answer; nothing is built for that.
