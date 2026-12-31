# Proposal: One holder of each fact of the page

Issue torrent-tv/meta#574, stage 7 "Inside the programs", the server repository's part. Design: `research/event-system-design-2026-12-24-ttv574.md`, "Inside the programs" (meta).

## Why

The page holds the file list, the file that plays, the media information and its own state in five or six places each. Four events carry a copy to each of them. A component that begins later has none, and the copies differ while an event is on its way: the playlist marks a file as the one that plays before it does, and the system's media controls name a file of a new release by the number of the one before.

## What Changes

- The facts live in one TinyBase store of the page, `public/shared/page-facts.js`, without merging. Each has one writer. Everyone else reads it there or listens, and keeps no copy.
- `PLAYER:SET_MEDIA_FILES`, `PLAYER:SET_ACTIVE_MEDIA_FILE`, `MEDIA_INFO:CHANGED` and `APP:STATE_CHANGED` go.
- `aria-current` in the playlist says which file plays. The row the viewer chose is highlighted at once by a mark of its own.
- The import map names `tinybase/min/store`, which the contract's `replica.js` exports `createStore` from.
- `MEDIA_INFO:CONTENTS` no longer carries the file list.
- Every event the page dispatches is described in the contract; the page does not load those checks.

## Impact

`public/components/{loading,media-info,media-session,player,playlist,torrent-tv,waiting}`, `public/shared/{events,page-facts,state-derived-view}.js`, `public/domain/torrent-session.js`, `public/index.html`, `docs/` and the components' `README.md`. `@torrent-tv/contract` goes from 0.15.0 to 0.18.0; `createStore` and the page's events are there since 0.17.0. What the server, a page and a proxy say to each other does not change with it. The diagnostic record `SessionRetry`, refused since 0.16.0, is not sent by the page.
