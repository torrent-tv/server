# Browser app layout — which file owns what

The browser app in `public/` is plain ES modules without a bundler. Components
(`public/components/<name>/`) never import each other; they communicate through
events named in `public/shared/events.js` (`public/components/README.md`).
Domain logic is in `public/domain/`. The rules every change must keep are in
[`AGENTS.md`](../AGENTS.md).

## Playback

- `components/loading/loading.js` — the playback flow: transport orchestration,
  per-stream codec decisions, and the local-network permission steps.
- `domain/torrent-session.js` — proxy registration, playback plan, HLS start.
  Seeking is server-side: the page does not restart its session to seek.
- `domain/hls-player.js` — the hls.js wrapper.
- `domain/waiting-signal.js` — decides whether a `waiting` from the media
  element is a stall the viewer must be told about, or another track being
  refilled while the picture keeps running (changing a separately published
  audio track). Pure, tested, and the source of `FRAME_BLOCKED`.
- `domain/readiness-observation.js` — works out when the start gate and a seek's
  hold will see that playback is ready: the ready moment the proxy states, the
  request in flight or the next ask, and the measured time of the last answer. It
  also states what the frame of a native seek waits for. Pure, and it releases
  nothing (`domain/readiness-gate.js` does). It gives both gates of
  `components/loading/loading.js` the periods they ask by, and writes the log lines
  `readiness observation <gate>` (the forecast, when its path or its missing fact
  changes) and `readiness observed <gate>` (at the release, the forecast beside
  the actual time). The same facts go to the wait trace as `C1.observation` and
  `S2.observation`.
- `domain/webrtc-proxy.js` — the WebRTC connection to a proxy and its
  data-channel fetch; it records the proxy's LAN probe URL (`lanProbeUrl`) once
  a private candidate is seen. It hands the proxy's pushed `viewing-advice` and
  `session-gone` messages to `components/loading/loading.js`
  (`onViewingAdvice`, `onSessionGone`); wire format in the proxy's
  [browser-proxy contract](https://github.com/torrent-tv/proxy/blob/main/docs/browser-proxy-contract.md).
  Signalling is
  `domain/transport/signalling-session.js`; the permission request is
  `domain/local-network-permission.js`.
- `domain/tunnel-watch.js` — on `visibilitychange` to visible and `online` (no timer)
  asks `POST /api/proxy-clients/seen` about the proxy in hand and, when the server
  does not see it, sends it `tunnel-unseen` (`WebRtcProxy.reportTunnelUnseen`).
- `domain/request-demand.js` — the page's request ledger: `ProxyTransport.fetch`
  opens and closes each request (id, attempt, link, bytes, outcome), and
  `inFlightStreamsOf` reads the hls.js stream states, the audio stream's waits
  `WAITING_INIT_PTS` and `WAITING_TRACK` among them (a stopped stream carries
  `stoppedFor` while `SeekPosition.restating` holds, during a seek's
  restatement); the net report sends both as `requestDemand` at the append
  snapshot moment. A seek also sends a net report in the step that sends the
  `/seek`, before the page waits for the answer (`SeekPosition.move`'s
  `announced`), so the proxy reads the raised generation's demand before any
  request of it, and another at the proxy's `/seek` answer, before `startLoad`
  (`restated`).
- `components/loading/loading.js` moves the viewer to another proxy when the
  proxy answers a progress request `409` with `outcome: "no-capacity"` during
  the start wait, a seek hold or a stall (`#moveToAnotherProxy`): the file is
  opened again at the position it stands at, with every proxy that refused
  left out. With no other proxy that can serve it, or while the file cannot be
  opened again (a rebuild or a playback task is running), the wait goes on
  asking.

## Subtitles and track menus

- `components/loading/SubtitlePlayback.js` — subtitle track elements, sidecar
  loading, embedded cue delivery, reconnect subscription, the remembered
  subtitle choice, the report of the current choice (while it is an embedded
  track, the start of playback and a seek's hold wait for it,
  `domain/subtitle-start.js`; it tells `loading.js` when the choice becomes off
  or a file, which releases a ready answer that only the page refused, and when
  the report of the current choice settles, after which a gate refused for
  subtitles asks again), the choice last told in the file, off included, told
  again after a reconnect that keeps the player, once the proxy has answered the file (`TorrentSession.restateFile`),
  and the single subtitle menu. Within a file the choice
  is the track itself; its language and title only open the next file, with the
  first embedded track that has both, else the first such subtitle file that
  loads (`subtitleStartChoice`). It is the only
  thing that changes a track's mode: Chrome, while a track is shown, turns on an
  added track whose mode has never changed, so an embedded track and a subtitle
  file go through `hidden` first, and a provider's track is added to the `video`
  only when its text is loaded, a new one for each attempt to load it. Each menu
  row names its track by a key kept for the life of the track, or of the
  provider's offer (`domain/subtitle-menu.js`),
  never by its label: a label changes once the text has been read. The player
  draws the menu and reports the selected key; the subtitles key `c` is this
  page's, not media-chrome's (`hotkeys="noc"`). Provider subtitles:
  `SUBTITLES.md`.
- `domain/track-menu.js` — the shared keyed menu state and DOM updates for audio
  and subtitle choices; `domain/audio-menu.js` and `domain/subtitle-menu.js`
  adapt their metadata to it. Playback selection stays in each track type's
  component.

## Player and state

- `components/player/player.js` — the player UI; hides the playlist button when
  a torrent has a single media file.
- `domain/app-state.js`, `components/torrent-tv/torrent-tv.js`,
  `shared/state-derived-view.js` — the application state machine, its driver
  and state-derived views ([`AGENTS.md`](../AGENTS.md); the graph:
  [`app-state-machine.md`](app-state-machine.md)).
