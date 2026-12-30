# Tasks: The page reads subtitle lines from the proxy's stores (server)

Issue torrent-tv/meta#574, stage 4. One commit (changeset `patch`), after `chapters-from-store`; it builds, runs and passes `bash scripts/check.sh all`. No test starts a torrent. "Design" is `design.md` of this change.

- [x] 1.1 `public/domain/track-cues.js`; `material-replicas.js`: `linesOf` and the rule for a restarted proxy. AC 4.1.
- [x] 1.2 `SubtitlePlayback.js`, `loading.js`, `vtt-cues.js`: as in Design. AC 4.1.
- [x] 1.3 `subtitle-menu.js`: "incomplete". AC 4.1.
- [x] 1.4 `webrtc-proxy.js`: what goes. AC 4.1.
- [x] 1.5 `git grep -nE "subtitle-cues|onSubtitleCues|onTransportReconnected|subtitleCursors|LEGACY_KINDS|X-Subtitle-(Cursor|Delivery|Covered|Indexed)|removeCues|appendCues" -- public test README.md docs` finds nothing. AC 4.1.
- [x] 2.1 `README.md:250-273`: no kind of a form of its own from the proxy; `docs/layout.md:109-111`; `public/components/loading/README.md`; `SUBTITLES.md` only if a sentence there speaks of embedded tracks; the open change `track-selection-ui` (`design.md:7`, `proposal.md:20`). AC 4.1.
- [x] 2.2 This change is archived in the same commit.

## Tests that change

`subtitle-follow-lifecycle.test.js` (l.58, 118, 191-199, 981, 1010), `one-subtitle-track-showing.test.js:64`, `provider-selection.test.js:48`, `provider-discovery.test.js`, `vtt-cues.test.js` (l.58-152 go), `webrtc-proxy-contract.test.js` (l.223-405), `fixtures/subtitle-playback.js`, `fixtures/viewing-proxy.js`,
`fixtures/viewing-page.js`, the tests of `subtitle-menu.js`. New: `track-cues.test.js`; cases in `material-replicas.test.js`.

## Acceptance

| AC 4.1 | Check |
|---|---|
| A cue changed while the page is away | `material-replicas.test.js`: one added, one with another end, one withdrawn while the connection is gone; after it the `TextTrack` has exactly the store's lines |
| A restarted proxy whose clock is 10 minutes behind | a second writer with `now` 600 000 ms less, half of the lines the same: both runs' lines, none twice; when its `clusters` reaches the old number: none of the old run |
| Old names, `{ tracks: {} }`, new names | `material-replicas.test.js`: the lines are the same after the second value; after the third as in the row above |
| Subtitles off and a track of no stated language | its store gets `detectedLanguage`: the menu names it, and the track turned on has its lines with no wait |
| A new store with 0 clusters and one line | the old lines and that line |
| 3 000 cues of 60 characters | whole, in one `TextTrack` |
| A cut track | 10 000 lines shown, "incomplete" in the menu, also when it is the only track; the next seek is adopted |
| Lines before the element is armed | they are in the track after arming, once |
| No request | the fake transport has seen no `/api/subtitles` with `trackIndex` |

## Field check (AC 4.2)

With the skills `ha-field-check` and `chrome-canary-cdp`, after the add-on with the new proxy and this release of the server are installed. No torrent is started on this Mac: the proxy on the Home Assistant host has it.

1. Needed: a torrent of a Matroska film with an embedded text track and chapters, its beginning on the host's disk; one Canary tab with the player muted.
2. The film plays, the embedded track is chosen, lines are on screen and chapters on the timeline. The console's log and the network list of the data channel's requests are kept from here.
3. The control connection is closed from the console: `queryObjects(RTCDataChannel)` of the DevTools console lists the open channels; `close()` is called on the one labelled `proxy-control` (`control-connection.js:57`), and the media connection is left open. No code is added to the page for it.
4. Read, for the same minute, the page's log and the proxy's:
   - page: `[dc] control association ended`, then a new control connection, and `[material] track=… added=` after it with a line whose time lies after the closing;
   - proxy: `[material] cues … from=walk` or `packets` after the closing;
   - no `http.request` with `/api/subtitles?…trackIndex` or `/chapters` in either log, and no `[contract] dropped` or `[sync] refused`;
   - the lines on screen go on, none twice (`textTracks[n].cues` read from the console: no two with the same start and text).
5. The chapters are the same on the timeline before and after, and `[sync] first store= type=material.sync` is not written again for them.
