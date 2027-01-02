# Player Component

This component owns the visible video area, player menu controls, and the single side-panel state shared by the playlist and chapters.
The panel's work title and selected list share one scrolling region. The title
names the film or series; it does not name the selected panel.

## Responsibilities

- Emit `PLAYER:READY` with `videoElement`.
- Re-emit `PLAYER:READY` on `PLAYER:REQUEST_READY`.
- Refresh time, duration and seek bounds from the video and clear the seek
  preview when leaving the player view, on `APP:RESET_TO_PICKER`, and on
  `MEDIA_INFO:SELECTED`.
- Stop and clear the media element on `ERROR:SHOW`.
- Handle panel state:
  - `PLAYER:OPEN_PLAYLIST` / `PLAYER:CLOSE_PLAYLIST` preserve playback-flow entry points.
  - `PLAYER:SET_PANEL` selects `playlist`, `chapters` or `null`; publish `PLAYER:PANEL_CHANGED` for the list owners.
  - Forward `PLAYER:REQUEST_SEEK` through the media controller as `mediaseekrequest`.
- Emit `PLAYER:SET_PANEL` from the playlist and chapters controls.
- Emit `APP:RESET_TO_PICKER` from the reset button.
- Name the work and show its picture for the file that is being opened or plays, and offer the playlist when the list has
  two films or more, by the page's facts (`public/shared/page-facts.js`).

## State Machine

Visibility is derived from the application state, not commanded: see
`public/domain/app-state.js` for the machine and
[`docs/app-state-machine.md`](../../../docs/app-state-machine.md) for the graph
and reasoning. The side-panel selection is
presentation state and does not add an application control state.
