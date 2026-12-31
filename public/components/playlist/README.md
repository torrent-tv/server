# Playlist Component

This component owns playlist list rendering and playlist user interactions.

## Responsibilities

- Render the video files of the page's file list (`public/shared/page-facts.js`).
- Group files from one folder into a `<details>` section when the folder contains a proper subset of the files.
- Expand the first identified season when several seasons are grouped and no row is highlighted.
- Open the group containing the highlighted row and retain groups the viewer opened.
- Mark the row of the file that plays, and no other, with `aria-current="true"`. After a failure none plays and no row has it.
- Highlight (`data-highlighted`) the row the viewer chose, at once, and then the row of the file the page opens or plays. A failure leaves it highlighted.
- Show the list only when `PLAYER:PANEL_CHANGED` selects `playlist`.
- Emit `PLAYER:SELECT_MEDIA_FILE` when the viewer selects a row that is not highlighted, or the highlighted one after a failure.
- Close the panel after selecting a file; selecting the highlighted row closes it without reloading playback.
- Close the list on `LOADING:SHOW` while retaining its rendered contents.

## Layout

The playlist is one of two mutually exclusive lists in the shared scrolling
region of `#player__panel`, beside `#player__controller`. The player owns the
panel width, work title, slide and focus restoration.

## Coupling

This component does not mutate player-owned DOM such as the video element or
player controls. Cross-component effects use events from `public/shared/events.js`.
