# Browser app layout — which file owns what

The browser app in `public/` is plain ES modules without a bundler. Components
(`public/components/<name>/`) never import each other; they communicate through
events named in `public/shared/events.js` and read what several of them need from
`public/shared/page-facts.js` (`public/components/README.md`).
Domain logic is in `public/domain/`. The rules every change must keep are in
[`AGENTS.md`](../AGENTS.md).

## Playback

- `components/loading/loading.js` — the playback flow: transport orchestration,
  per-stream codec decisions, and the local-network permission steps. After a
  loss, a reconnect and a second connection load again once the present seek is
  answered and the session is there; they wait for no segment. A film playing or
  opening from its web seed can continue while a connection is made in the
  background. If the direct address has yet to attach, restart the opening. A
  background connection for the opening does not ask for local-network
  permission. If the direct opening fails, use the proxy for the rest of that
  opening, including reconnect and Retry. A seek in a film playing from
  its web seed takes no hold, for no proxy forecasts it. Log lines:
  `loading: waits for=… path=…`, `loading: wait for=… ended=…`.
- `domain/actual-action-trace.js` — the opt-in bridge from existing input, frame, overlay and request owners to the shared versioned [actual evidence](actual-action-evidence.md). It does not decide readiness or playback.
- `domain/viewing-store.js` — what the viewer wants of the open file (`file`, `seek`,
  `paused`, `picture`, `subtitles`, `soundtrack`, `report`), in one store the proxy reads
  (`viewer.sync`), and the proxy's answer to the present seek (`viewing.sync`). It
  is the one owner of the present seek and of its state: waiting, answered or
  refused. `whenAnswered` is for the start of a session and an attempt of a
  reconnect, `untilAnswered` for the hls.js loader. `loading.js` opens it with the
  file and closes it when the viewer leaves the file; an error screen, a lost
  connection and Retry keep it, so the next proxy reads the same facts from it.
  It also tells `loading.js` what the proxy's store of the connection in use holds
  besides: a changed `advice` (`onAdvice`), and the ids that have left `sessions`
  (`onSessionsEnded`); `torrent-session.js` says when the page released its
  sessions itself. It gives `material-replicas.js` the stores of the file that
  each connection's proxy names (`material`) and their events, and passes on the
  chapters shown (`onChapters`), a change of a track's lines (`onTrack`) and the
  lines shown for a track (`linesOf`).
  Log lines: `[seek] waits`, `[seek] wait … ended=`, `[seek] unanswered`.
- `domain/material-replicas.js` — the one reader of the proxy's stores of the
  open file (`material.sync`), one replica for each store a proxy names, read
  over every connection that names it. It decides which store is shown for the
  chapters and for each track: what is shown stays until a store that the
  connection in use names is synchronized, and chapters that were read stay
  until the new store has been read too. A track shows two stores, each line
  once, until the new one has read at least one cluster and as many as the old.
  The stores are closed with the file, and the file ends when another one is
  chosen. Log lines: `[material] chapters state=… sections=…`, `[material]
  replaced track=…`, and for the wait for each store `[material] waits
  store=…` and `[material] wait store=… ended=… ms=…`.
- `domain/track-cues.js` — makes one `TextTrack` hold the lines given: a line
  is its start in whole milliseconds and its text, and only what differs is
  taken off, changed or added. It does not read `track.cues`, which is null
  while the track is off.
- `domain/seek-position.js` — the order of a seek: stop the loading, write the seek
  and a report, wait for the answer, report again, load at the new place.
- `domain/net-report.js` — writes `report` and `picture` into the store, and sends
  each measured transfer as `link.sample`. While the element has no picture of an
  opening, a seek or a rebuilt media source, the report gives that place
  (`ReportedPlace`).
- `domain/torrent-session.js` — proxy registration, playback plan, HLS start.
  Seeking is server-side: the page does not restart its session to seek. A session
  is started once the present seek is answered. It alone writes the store's
  `soundtrack`: before that wait, with what the start asks for, and when the
  player has switched to another track in place (`writeSoundtrack`).
- `domain/http-problem.js` — the one reader of an error answer (`readHttpProblem`),
  a problem of RFC 9457 for every body, and its name (`problemName`). The page
  decides by that name, by `canRetry` or by the status, never by a text.
- `domain/hls-player.js` — the hls.js wrapper. A start always ends: with the
  manifest, with a fatal error, with `TRANSPORT_LOST` when its connection is lost,
  or with an `AbortError` when the player is cleared. One that ends with an error
  removes its player, so a reconnect builds a new one. A reconnect keeps a player
  only if it has its manifest (`hasManifest`). A film read again whose manifest is
  refused with an answer that may be asked again asks for it again, at the
  viewer's place, after the wait of the page's other playlists (`nextAskMs` of
  `domain/torrent-session.js`); the wait ends with the player.
  Loading starts at the viewer's place when the manifest is there, so a seek made
  meanwhile is kept. The next playback task
  (`domain/playback-tasks.js`) begins only after the one before has ended. A
  failure with the code `TRANSPORT_LOST` is shown by `components/loading/loading.js`
  (`#failWith`) as a lost connection with Retry, whichever request met it.
- `domain/webrtc-hls-loader.js` — the loader hls.js gets every playlist and
  fragment through. It asks `domain/proxy-playlist.js` or
  `domain/proxy-fragment.js` about each body first. A refused body is not asked
  for again and writes one line, `[torrent-tv][hls-loader] refused <path>:
  <reason>`, which names what is at fault: the tag, the stated number, the line,
  a line end or a missing soundtrack group. The player then cannot
  continue: during playback `components/loading/loading.js` offers Retry, and
  while a file is being opened it ends the opening's wait with the same message.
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
- `domain/first-advancing-frame.js` joins current, action-scoped completion
  marks and observes presentation from advancing media time and frame counters.
  `components/loading/loading.js` composes gate, actual hold, track range and
  permission facts, owns the action revision and publishes `PLAYER:FRAME_ENDPOINT`.
  `components/player/player.js` supplies the element's callback samples and
  play permission; the loading owner emits `PLAYER:FIRST_FRAME` once with its
  original frame mark and separate confirmation mark. The endpoint is the first
  advancing frame with required selected audio buffered and decoded in the
  current action, or a declared video-only frame. A paused target is not that
  endpoint. Native aggregate ranges do not prove selected audio coverage.
  The proxy readiness answer remains a release prerequisite, not this endpoint.
  Unsupported decoder/presentation service leaves the numeric endpoint unknown;
  a refused autoplay or stopped viewer is an external wait. Optional wait
  traces and the proxy-consumed first-frame observation record use the same
  canonical frame mark. A pending seek report has its own remaining duration
  even when another predecessor is unknown; a prepared hold-free seek does not
  charge its background report. A reconnect keeps the original pending action
  and renews its observation after the retained player resumes or the source
  is rebuilt. A seek is the same one over a reconnect: its answer settles it on
  whichever connection it comes, or a successful new output at its target does; the
  answer to another seek cannot. C6 encloses a seek and C6a measures
  only the applicable post-playing tail, never additional work. When the
  remaining service is observed independently after all current prerequisites
  are met, matching uninterrupted playing-to-frame observations in the
  browser's 30-second service window support an empirical remaining point.
  The calculation retains the sample count and interval, and uses the
  relative-error weighted median from the service's original playing mark.
  The frame confirmation callback does not extend the service time. A rate,
  track, quality, transport or decoder discontinuity invalidates the pending
  service; unknown work still prevents an end-to-end point.
- `domain/frame-forecast-evidence.js` scopes file, source and progress answers
  to one action, attempt, transport, seek and monotonic request order. The loading
  owner and `domain/torrent-session.js` share this reader, accepting an
  unavailable answer only for the current attempt and never revising an
  active endpoint from an earlier source phase. Capture identity and the
  asymmetric age bounds remain distinct from that request order. The proxy
  contribution is not a full-frame point. The waiting model accepts increasing
  endpoint revisions and stores their original deadlines; rendering counts
  down on the page clock, expires to unknown and cannot extend the estimate.
  The waiting overlay's presentation marker keeps only a supported numeric
  tail visible in ADVANCING (without the waiting spinner); the player honours
  it on state changes without delaying media permission. The marker clears
  with invalid, expired or terminated evidence. A hidden estimate is not
  logged as a delivered rendering. The single presentation refresh follows
  the rendered state and starts for a supported prepared seek even if it
  never enters a waiting state; it stops when an advancing tail is no longer
  numeric. Repeated and replacement responses cannot multiply the timer.
- `domain/webrtc-proxy.js` — the WebRTC connection to a proxy and its
  data-channel fetch; it records the proxy's LAN probe URL (`lanProbeUrl`) once
  a private candidate is seen. It hands the events of the stores to
  `viewing-store.js`; wire format in the proxy's
  [browser-proxy contract](https://github.com/torrent-tv/proxy/blob/main/docs/browser-proxy-contract.md).
  Every message goes through `read` of `@torrent-tv/contract` before use
  (README, "Data Channel Wire Protocol"). Signalling is
  `domain/transport/signalling-session.js`, whose stores live as long as one
  attempt to connect a peer; the permission request is
  `domain/local-network-permission.js`.
- `domain/framed-events.js` — joins the frames of one event too long for a
  message, one at a time for a channel and bounded in bytes; `webrtc-proxy.js`
  makes one for each control channel and reads the joined text as any message.
- `domain/viewer-id.js` — the viewer's id, one for each page load: the
  session's `consumerId` and the `source` of every event the page sends.
- `domain/tunnel-watch.js` — on `visibilitychange` to visible and `online` (no timer)
  asks `POST /api/proxy-clients/seen` about the proxy in hand and, when the server
  does not see it, sends it `link.tunnel-unseen` (`WebRtcProxy.reportTunnelUnseen`).
- `domain/request-demand.js` — the page's request ledger: `ProxyTransport.fetch`
  opens and closes each request (id, attempt, link, bytes, outcome), one that
  is aborted in the step that aborts it, and
  `inFlightStreamsOf` reads the hls.js stream states, the audio stream's waits
  `WAITING_INIT_PTS` and `WAITING_TRACK` among them (a stopped stream carries
  `stoppedFor` while `SeekPosition.restating` holds, during a seek's
  restatement); the net report sends both as `requestDemand` at the append
  snapshot moment. A seek also writes a report in the step that writes the seek,
  before the page waits for the answer (`SeekPosition.move`'s `announced`), so the
  proxy reads the demand of the new place before any request of it, and another
  once the proxy has adopted the seek, before `startLoad` (`restated`).
- `components/loading/loading.js` moves the viewer to another proxy when the
  proxy answers a progress request `409` with the problem `no-capacity` during
  the start wait, a seek hold or a stall (`#moveToAnotherProxy`): the file is
  opened again at the position it stands at, with every proxy that refused
  left out. A refusal of a progress request made before the present seek is
  dropped. With no other proxy that can serve it, or while the file cannot be
  opened again (a rebuild or a playback task is running), the wait goes on
  asking. A proxy that answers the registration of the torrent
  (`POST /api/sources`) with the same `409` is left too (`#registerTorrent`):
  no file is described yet that the proxies could be asked about, so the
  server is asked for a proxy with every refuser named in `tried`, and the
  opening goes on with that one, or with the next when that one cannot be
  connected to and is not on the viewer's own network; one that could not be
  connected to is named in `tried` too until this registration ends. When that
  search ends with no connection, the viewer is told that there is not enough
  capacity now, and Retry opens the same again. Before the plan of a file the
  pool is asked about what the file's name states (`#preferProxyFromFilename`):
  a proxy that refused in this viewing is left out of the answer, and nothing is
  asked while the page is already limited to some proxies. A limit that comes
  from the name is given up when no proxy within it takes the torrent or can be
  connected to: the page chooses once more among all.

## Subtitles and track menus

- `components/loading/SubtitlePlayback.js` — subtitle track elements, sidecar
  loading, the lines of each embedded track from its store (`showTrack`, log
  line `[material] track=… added=…`), the remembered
  subtitle choice, the current choice written into the viewer's store, off
  included (while it is an embedded track, the start of playback and a seek's
  hold wait for an answer that names it, `domain/subtitle-start.js`; it tells
  `loading.js` when the choice changes: off or a file releases a ready answer
  that only the page refused, another track makes a gate refused for subtitles
  ask again), and the single subtitle menu. Within a file the choice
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

- `shared/page-facts.js` — the one holder of the file list, the file that plays,
  the file chosen, the media information and the application state: one plain
  TinyBase store for each document. Each fact has one writer; readers `get` or
  `listen` and keep no copy.
- `components/player/player.js` — the player UI; hides the playlist button when
  a torrent has a single media file.
- `domain/app-state.js`, `components/torrent-tv/torrent-tv.js`,
  `shared/state-derived-view.js` — the application state machine, its driver
  and state-derived views ([`AGENTS.md`](../AGENTS.md); the graph:
  [`app-state-machine.md`](app-state-machine.md)).
