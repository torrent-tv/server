# Loading Component

This component renders processing progress while playback is being prepared and coordinates the preparation pipeline. `SubtitlePlayback` owns the subtitle runtime for the active file.

## Responsibilities

- Start playback pipeline on `LOADING:PROCESS_PLAYBACK`:
  - parse and normalize torrent payload,
  - if torrent has exactly one video file, start it automatically,
  - if torrent has multiple video files, show player and wait for playlist selection,
  - select the best proxy via `ProxySelector` when proxy path is required,
  - request proxy playback plan and check audio/video codec support in parallel,
  - start direct playback or HLS transcode (`audio-only` or `video+audio`).
- Handle `PLAYER:SELECT_MEDIA_FILE` to switch playback to a specific file index from playlist.
- Follow the browser's Back and Forward: open the release, the file or the list the address names, and give up an opening under way.
- Validate decoded video frames before reporting playback ready.
- Follow the proxy's quality advice, and rebuild playback when a session it holds has ended. Both come from the proxy's store (`public/domain/viewing-store.js`).
- Reconnect when the proxy connection of a film is lost. A film opening or playing from its web seed can continue while a connection is made in the background. If the opening has yet to attach its address, restart the direct opening. A background connection for the opening does not ask for local-network permission. If the direct opening fails, use the proxy for that opening and its recovery, and offer Retry for the same file and position when no proxy can connect.
- Pass the chapters of the open file to the player and the chapter panel as `MEDIA_INFO:CHAPTERS`, from the proxy's store of them (`public/domain/material-replicas.js`).
- Stop and release active playback/transcode sessions on reset, errors, and page close (`pagehide`/`beforeunload`). The connection and its transport go with them, unless the connection is open and kept for the next file.
- Write the file list, the file that plays and the file being opened to the page's facts (`public/shared/page-facts.js`). A failure ends the file that plays.
- Show loading dialog and update UI with:
  - `LOADING:SET_STATUS`
- Emit:
  - `LOADING:PLAYBACK_READY` when playback is ready,
  - `LOADING:PLAYBACK_FAILED` when preparation fails.

`SubtitlePlayback` owns subtitle track elements, sidecar subtitle loading, the lines of the embedded tracks as the proxy's stores have them (`public/domain/material-replicas.js`, `public/domain/track-cues.js`), the subtitle choice written into the viewer's store, and the viewer's remembered subtitle choice. `Loading` supplies the active video element, session access, transport, subtitle plan, and primary audio language. Audio track selection remains in `Loading`.

Closing or replacing a source calls `Loading`'s source reset method: audio preferences and inventory are cleared, pending playback and audio metadata epochs are invalidated, and the page's facts about the source end in one write. `SubtitlePlayback.reset()` additionally forgets the previous source's subtitle preference; ordinary episode changes use `clear()` to retain it. `Player.reset()` owns removal of source controls, menus, sharing feedback and artwork. These operations do not create application transitions or change state-derived visibility.

## State Machine

Visibility is derived from the application state, not commanded: see
`public/domain/app-state.js` for the machine and the outputs, and
[`docs/app-state-machine.md`](../../../docs/app-state-machine.md) for the graph and the
reasoning. A per-component state diagram would only duplicate it, and the two
would drift.

## Opening-work diagnostics

`?waitTrace=1` adds [opening-work evidence](../../../docs/actual-action-evidence.md#opening-work-records) to the existing log stream. Loading observes the acquisition and its waiters, the existing file retry and permission callbacks, accepted metadata and plan replies, and the actual direct or fallback decision. The observer does not drive the player, add a request or change its timers or readiness rules.
