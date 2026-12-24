# Design

`subtitleStartChoice` (`public/domain/subtitle-start.js`) is the one owner of what a file opens with. For a remembered choice it
returns an identity, and two callers search for it separately: `embeddedStartTrackIndex` takes the first embedded match,
`SubtitlePlayback.#subtitleShouldShow` accepts every match.

It returns the counterpart itself instead: `{ planIndex }` for an embedded track, the first match; without one, `{ fileIndexes }`, every
matching subtitle file beside the video in the plan's order. Which of the files can be shown is not known from the plan: the proxy
also lists formats it cannot convert (`.idx`, `.sub`, `.sup`) and answers 422 for them, and a fetch can fail. `SubtitlePlayback` fetches
the files one after another in that order, so the first of `fileIndexes` whose track it attaches is the one the file opens with, and
later ones are not shown. When none of them can be loaded, no track is shown: the container's default does not answer what the
viewer chose. No caller compares identities any more. `{ off: true }`, the container's default and null stay.

Off, and a choice made in the open file, stay as they are.
