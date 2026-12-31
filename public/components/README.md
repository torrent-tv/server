# Components System

This UI is designed as a set of weakly-coupled modules coordinated by events.

## Architecture

- Each component has its own folder and entry module.
- Components do not import each other.
- Cross-component interaction happens only through shared event constants from `public/shared/events.js`.
- `public/components/torrent-tv/torrent-tv.js` is the orchestration finite state machine (FSM) for app state transitions.
- `public/components/loading/loading.js` owns playback preparation (proxy selection, playback plan, direct/HLS start).
- `public/components/proxy-selector/proxy-selector.js` owns proxy probing, metrics analysis, and best-proxy selection.
- `public/components/playlist/playlist.js` owns playlist overlay rendering and file selection interactions.
- Shared cross-component contracts/state are in `public/shared`. What several components read — the file list, the file that plays, the file chosen, the media information and the application state — is held once, in `public/shared/page-facts.js`.
- Media/torrent domain logic is in `public/domain`.

## The page's facts

`pageFacts()` of `public/shared/page-facts.js` holds each fact once. Its one writer claims it with `writer(...names)`; everyone else reads it with `get(name)` or hears of a change with `listen(names, listener)`, and keeps no copy.

| Fact | Writer |
|---|---|
| `files`, `activeFile`, `chosenFile` | `loading` |
| `mediaInfo` | `media-info` |
| `state` | `torrent-tv` |

## Event Bus

What happens, and is held by nobody, goes by event. It uses `document.dispatchEvent(new CustomEvent(...))` and `document.addEventListener(...)`.

Event groups:

- `TORRENT_EVENTS`
- `LOADING_EVENTS`
- `ERROR_EVENTS`
- `PLAYER_EVENTS`
- `APP_EVENTS`

## Application FSM (Orchestrator)

Visibility is derived from the application state, not commanded: see
`public/domain/app-state.js` for the machine and the outputs, and
[`docs/app-state-machine.md`](../../docs/app-state-machine.md) for the graph and the
reasoning. A per-component state diagram would only duplicate it, and the two
would drift.

## Module Coupling Rules

- Keep selectors/messages local to component classes.
- Keep event names centralized in `events.js`.
- Give a fact that a second component reads to `page-facts.js`; do not send it by an event for others to keep.
- Avoid direct DOM access in the orchestrator for component view nodes.
- Emit semantic events (`*_SHOW`, `FILE_DETAILS_READY`, `READY`, `PLAYBACK_*`) instead of calling component APIs directly.
- **Do not mutate other components' DOM nodes directly.** If a component needs another component to react (focus, mode, visibility, inert, etc.), emit a shared event and let the owner component handle its own DOM.
