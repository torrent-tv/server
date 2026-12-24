# Design

While a track is `showing`, Chrome turns on the first added track whose mode has never changed, in a task after the one that added it.
Measured in Chrome Canary on 2026-12-24 on a `video` without a source:

| How the later tracks are added | Turned on by Chrome |
|---|---|
| `mode = "disabled"` once, which changes nothing | One track after each addition; of tracks added together, the first |
| The same, and `disabled` again in a later task, as today | A track added together with another, when the next one comes |
| `mode = "hidden"`, then `mode = "disabled"` | None; the text of a track shown later is there |
| Not added to the `video` | None |
| Taken out of the `video` and added again with the mode `hidden` it had | It is turned on: taken out, it counts as never changed |

A `<track>` whose load failed or was stopped, set to `disabled` and used again, never loads: no `load`, no `error`, no text. A new
`<track>` for each attempt loads, and is not turned on (both measured on 2026-12-24, after a failed load and after a stopped one).

A track that is `showing`, set to `disabled` and then taken out of the `video`, raises `change`. Taken out first, or only taken out, it
raises none and stays `showing` until it is set (measured on 2026-12-24).

So:

1. `#loadExternalSubtitles` puts the track of a subtitle file at `hidden` before `#applySubtitleMode` decides its mode. An embedded track
   already goes through `hidden` (`#armTrackElement`).
2. A provider's offer has no text until the viewer chooses it, so its `<track>` is added to the `video` only when its text is loaded
   (`#loadProvider`), and taken out again when that load fails or is cancelled. Each attempt has a `<track>` of its own; the one of a
   failed or cancelled attempt is set to `disabled` and not used again. The offer's menu entry is there from the offer on, as today, and
   stays the same.
3. `#applySubtitleMode` decides the mode once. The second decision in a later task was there against Chrome's own selection, which no
   longer happens; a choice the viewer makes in between sets the modes itself.
4. A choice made in the browser's own controls ends the load of an offer, as one made in the menu does (`select`), unless it is that
   offer's own track. The track the page itself turns off, when a new choice of the same offer stops an attempt, is no choice of the
   viewer and ends nothing.

A provider's track without text cannot go through `hidden`: Chrome then fails its load, and an empty document in its place is not
replaced by the real text later (both measured).
