# torrent-online (server)

Browser-based torrent video streaming. Drop a `.torrent` file, watch the video — no client install, no full download.

## What it does

1. You open the web UI and pick a `.torrent` file.
2. The browser parses the torrent's bencode metadata (name, files, trackers, webseeds).
3. The best available streaming source is selected and playback starts in the browser.

Three playback modes are supported depending on the torrent source and codec support:

| Mode | When | How |
|------|------|-----|
| **Direct webseed** | Torrent has HTTP webseed URLs | `<video src="…">` — no server or proxy involvement |
| **WebRTC direct stream** | No webseed, proxy registered, codecs are browser-compatible | Browser ↔ proxy via WebRTC data channel → `/stream` |
| **WebRTC HLS transcode** | Proxy needed, ≥1 codec unsupported | Proxy transcodes to HLS; HLS.js fetches segments through data channel |

When a torrent has multiple video files, the player opens with the playlist panel so the user can select which file to play.

## System Architecture

```mermaid
graph TB
  subgraph Browser
    UI[torrent-tv app]
    PS[ProxySelector]
    WP[WebRtcProxy]
    HL[WebRtcHlsLoader]
    HLS[HLS.js]
  end

  subgraph Server["Server (Fastify)"]
    API[REST API]
    TS[ProxyTunnelServer]
    SH[SignalHub]
    FS[Static files]
  end

  subgraph Proxy["Proxy client (@torrent-tv/proxy)"]
    TC[TunnelClient]
    WM[WebRtcManager]
    DC[DataChannelHandler]
    TOR[WebtorrentEngine]
    FFMPEG[ffmpeg HLS transcode]
  end

  Browser -- "POST /api/proxy-clients/choose" --> API
  API -- "health-request / health-response" --> TS
  TS <-->|"WebSocket /ws/proxy-tunnel"| TC

  Browser -- "WebSocket /ws/browser-signal" --> SH
  SH <--> TS
  TS <-->|SDP offer/answer + ICE| TC
  TC --> WM

  WP <-->|"P2P WebRTC data channel (STUN)"| DC
  DC --> TOR
  DC --> FFMPEG

  HLS -->|all segment/manifest requests| HL
  HL --> WP
  UI --> PS
  PS --> WP
```

## Backend (`server.js` + `routes/`)

Minimal [Fastify](https://fastify.dev) server. Its responsibilities are:

- **What the proxy tells the page** — the proxy writes `advice` (the height and cushion it asks for and its serving verdict, for one session) and `sessions` (the ids of the sessions it has) into its store, `viewing.sync`; in playback and in pause the page does not poll for them, and the waits (the start, a seek, a stall) still read the advice's fields from the progress answers they ask for. Schemas: `@torrent-tv/contract` (`asyncapi.json`). The server itself does not carry them.
- **Proxy client registry** — proxies are registered by their tunnel connection (after a key proof for a `k1-` id); the store tracks them.
- **Proxy table and choice** — every proxy writes its state (load, free memory, room for one more encode, the longest body and the most values of a torrent it takes, the films it holds) into its store when it changes; the server reads it there with the tunnel round trip and chooses one proxy per viewer from it (`services/proxy-choice.js`): it prefers, in this order, one that is reachable, one that takes the torrent the page states the size of, one with room for an encode, and one that holds the film. The films a proxy holds are not stated to the page, though `move` and the order of `candidates` in the answer follow from them.
- **WebRTC signalling hub** — forwards SDP offers/answers and ICE candidates between the browser and the selected proxy, enabling P2P data channel establishment.
- **Static file serving** — serves the frontend from `public/`, and hls.js from `/vendor/`. `hls.min.js` is changed when the server starts (`utils/hls-js-file.js`); with an hls.js file in which the changes cannot be made the server does not start, and `node ./server.js --check` fails.

### HTTP / WebSocket Routes

```
POST /api/proxy-clients/register      answers 200 and writes nothing (kept for proxies released before the tunnel registered them)
GET  /api/proxy-clients               list all registered proxy clients
GET  /api/proxy-clients/health        the connected proxies, each as its contact data (id, baseUrl, sameNetwork), and `left`: how the tunnel of each proxy that has left closed (id, code, ownStop), only for proxies the pool knows by record; an entry goes when that proxy connects again
POST /api/proxy-clients/choose        the proxy this viewer should connect to, for a film and the size of its torrent
POST /api/proxy-clients/seen          `{ seen }`: whether the server holds an open tunnel for the proxy id in the body
POST /api/proxy-clients/can-serve     which proxies could sustain a described file; one that would refuse the stated torrent for memory is not asked or named, except the one the page is connected to
POST /api/metadata/identify           which work a release is (TMDB and AniList), from its names
POST /api/metadata/episodes           which episode of one season each file is
GET  /api/metadata/image/:size/:file  a TMDB image, with TMDB's caching headers
GET  /ws/proxy-tunnel                 persistent WebSocket tunnel from proxy → server
GET  /ws/browser-signal               WebRTC signalling WebSocket for browser ↔ proxy P2P setup
GET  /vendor/hls.min.js               hls.js with bounded reads, steps, searches, copies and waits (`utils/hls-js-file.js`): caption units, clock turns, reloads of a growing playlist, MPEG-TS packets and units, audio gaps, buffer holes, variant names, caption cues
GET  /health                          health check; `disk` states free space of the cache filesystem
GET  /healthz                         Kubernetes liveness probe
```

### Film metadata (`/api/metadata/*`)

Identification checks alternate titles and transliterations even when release years are absent or differ. When several works share a title, the server sets aside the ones that contradict the release (a film for numbered episodes, a work later than the torrent's creation date, an episode beyond the season) and scores the rest by title, stated year, runtime against the probed duration, episode count and audio language (`services/metadata/candidate-score.js`, `METADATA.md`). It always chooses; equal scores keep TMDB's order. Duration-assisted discovery reads at most 20 search pages and the records of at most 60 candidates within 15 seconds, through the shared TMDB request gate. Playback never waits for identification.

The browser asks this server what a release is; the server asks TMDB with a
token read from `TMDB_READ_TOKEN` (see `infra/README.md`,
"Secrets") and without it answers `unavailable`. Rules, limits and measurements:
`research/metadata-enrichment-2026-09-30.md` in the parent folder. Nothing on the
playback path waits for these routes.

Order of questions (`services/metadata/MetadataRegistry.js`): the hash of the file
first; then the names in the databases of the kind the request states; the other
kind (adult after film and anime, or the reverse for `category: "adult"`) only when
nothing at all was found. Adult databases need `STASHDB_API_KEY` and
`THEPORNDB_API_KEY`.

The provider-separated response format, anime routing and artwork selection are described in [METADATA.md](METADATA.md).

### Proxy Tunnel (`/ws/proxy-tunnel`)

Each proxy client opens one persistent WebSocket to this endpoint after starting. The server uses it for these purposes:

- **Identity proof** — a proxy whose id starts with `k1-` (SHA-256 of its Ed25519 public key) gets an `identity.challenge` with a random nonce and is listed and relayed, and its record stored, only after an `identity.proof` whose signature covers `torrent-tv proxy tunnel v1`, the nonce and the server's own host from `SERVER_PUBLIC_HOST` (the request's `Host` header is not used); a wrong proof, or any proof while `SERVER_PUBLIC_HOST` is unset, closes the tunnel with 1008 `identity proof failed`, none within 10 s with 1008 `identity proof required`. A `SERVER_PUBLIC_HOST` that is set but is not a host (whitespace, `/`, `\`, `?`, `#` or `@` in it, or not parseable) is reported as invalid, quoted, at startup and on each refusal, and refuses every `k1-` proof like an unset one. A verified connection is never replaced by an unverified one. A replaced open connection logs `[tunnel] Proxy <id> replaced its connection (previous: <key proved|no proof>, new: <key proved|no proof>)`. A proxy with another id is accepted as legacy without a proof.
- **Proxy state** — on every registered tunnel the proxy and the server each have one store the other reads (`services/proxy-stores.js`): the proxy writes `state` (`metrics`, `holds`) and `endpoint` into `proxy.sync`, the server writes `leaving` into `server.sync`. A choice reads the state there and nothing is asked of a proxy when a viewer is placed. The stores end with the proxy's last tunnel, with the line `[sync] store dropped proxy=<id8> bytes=<n>`; a fact the contract does not allow ends the proxy's and closes its tunnels with 1008 `bad store`. A tunnel carries one `proxy.sync` for its life: an event with another `subject` closes it with 1008 `another store`. The server answers the keepalive `link.ping` with a `link.probe`, and the proxy's `link.echo` gives the tunnel round trip on the server's own clock.
- **Move** — an instance that hands over to another writes `leaving` `true`, also for a proxy whose tunnel is registered later, and the proxy opens a tunnel to the other instance; one that serves again writes `false` (`services/instance-role.js`).
- **WebRTC signal forwarding** — SDP offers from the browser are forwarded to the proxy; answers and ICE candidates from the proxy are forwarded back to the browser. A proxy without an open tunnel gets nothing and the server keeps nothing: see "A proxy without a tunnel" below.
- **Limit** — a tunnel with more than 524,288 bytes queued (two messages of the largest size) when the server has an event of a store or a `link.probe` for it is ended without a close frame and without that event, with `[tunnel] Proxy <id>: not reading, queued=<n> limit=524288`: its proxy does not take what is sent in time. When the server closes a tunnel that has bytes queued, it ends it without a close frame too, and without a line. A tunnel that the WebSocket library is closing by itself (a close frame of the proxy, a protocol error, a message over the limit) when the server replaces or closes it is ended at once.
- **Reachability** — a proxy that opened a port on its router writes `endpoint: { externalIp, externalPort, protocol }`; the server requests `/healthz` there and repeats it every 5 minutes (`services/reachability-prober.js`). An `externalIp` that is no address is refused, with the line `[reachability] <id>: endpoint refused (externalIp)` for the first one of a connection. Only a public address is connected to; any other one is recorded as `reachable: false`. A result is stored only while the proxy is connected, its store is the one of the check's beginning and the address the last one accepted from it.

Every message on this socket, on `/ws/browser-signal` and on `/internal/hand-over` is checked before its use, each kind in one place. On this socket `identity.*`, `link.*` and the stores are CloudEvents of the package `@torrent-tv/contract`, whose `read` checks them whole by its schemas; each fact of a store is checked by the replica that reads it. `signal` and `can-serve-response` still come in their own form without `specversion`, and their fields are checked by `TUNNEL_MESSAGES` of `services/proxy-tunnel-server.js`. The other two sockets have `PAGE_MESSAGES` of `services/signal-hub.js`, and `ASKED_MESSAGES` and `STARTER_MESSAGES` of `services/instance-role.js`; all these tables are applied by `services/websocket-messages.js`. From a tunnel that a newer one of the same proxy replaced, the stores, a `signal` and a `can-serve-response` are taken until it closes, and a `link.*` is dropped. A can-serve question ends when the tunnel it was asked on closes.

A message that fails its check is dropped whole and the socket stays open. A tunnel message that is no JSON object, has a type the server does not take, a `source` that is not this proxy or a content its schema refuses is logged as `[contract] dropped type=<type> reason=<size|json|type|source|schema> path=<path> from=<proxy id>`, at most 20 lines for each WebSocket and at its close `[contract] dropped more=<n> from=<proxy id>` for the rest; the id is cut to 200 characters. The first message a table refuses on a connection writes `[tunnel] <id>: message dropped (<reason>)`, `[signal] session <id8>: message dropped (<reason>)` or `[instance <slot>] peer: message dropped (<reason>)`; the first one whose handling fails writes the same beginning with `message failed (<type>: <error>)`. On every WebSocket route a message above 262,144 bytes, the contract's `MAX_MESSAGE_BYTES`, closes its socket with 1009 and is not parsed.

### WebRTC Signalling Flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server
  participant P as Proxy

  B->>S: POST /api/proxy-clients/choose { infoHash, torrent }
  S-->>B: { chosen, move }

  B->>S: WebSocket /ws/browser-signal
  S-->>B: { type: "session", sessionId }

  B->>B: new RTCPeerConnection + DataChannel
  B->>B: createOffer()
  B->>S: { type: "offer", proxyId, sdp }
  S->>P: forward offer via tunnel WS

  P->>P: new RTCPeerConnection
  P->>P: setRemoteDescription(offer)
  P->>P: createAnswer()
  P->>S: { type: "answer", sdp } via tunnel WS
  S->>B: forward answer

  loop ICE candidates
    B->>S: { type: "candidate", … }
    S->>P: forward via tunnel WS
    P->>S: { type: "candidate", … } via tunnel WS
    S->>B: forward
  end

  Note over B,P: P2P data channel opens (STUN-assisted)
  B-->>P: WebRTC data channel (direct, no server relay)
```

#### A proxy without a tunnel

After a restart a proxy measures its host for tens of seconds before it opens its tunnel. The server keeps no browser signal for a proxy without an open tunnel (`services/proxy-tunnel-server.js`, `routes/ws/browser-signal/get.js`):

- An `offer` for it is answered `{ type: "proxy-offline", waiting }`, with the offer's `connectionId` when it has one. `waiting` is `true` when the server recorded that proxy leaving (an entry of `departures`) and then holds one listener for the browser's socket; a later offer on the socket replaces it and the socket's close removes it. For an id the server never recorded as departed `waiting` is `false` and nothing is kept. A `candidate` for such a proxy is dropped with no reply.
- When the proxy's tunnel registers, each waiting browser gets `{ type: "proxy-connected" }` once. The page keeps the offer and the candidates it sent until the answer is applied and sends them again, in order, on the same socket within the same attempt (`public/domain/transport/signalling-session.js`); the attempt's timer is unchanged.

Log lines: `[signal] session <id8> told proxy <id8> connected <ms> ms after its offer found no tunnel` (server, `console.log`); `[signal] waiting listener for proxy <id8> failed: <message>` (server, when a listener throws); `[signal] proxy <id8> has no tunnel yet (waiting: <true|false>)`, `[signal] proxy <id8> connected, offer and <k> candidate(s) sent again <ms> ms after it had no tunnel` and `[signal] proxy <id8> connected but the signalling socket is closed; the attempt ends when the socket closes` (page, `console.debug`). Every id is written with `JSON.stringify(id.slice(0, 8))`, so one id gives one line.

### Health Poll Flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server
  participant P as Proxy (each)

  P->>S: state { metrics, holds } in its store, when it changes
  P->>S: link.ping {} keepalive
  S->>P: link.probe { sentAt }
  P->>S: link.echo { sentAt } → rttMs
  B->>S: POST /api/proxy-clients/choose { infoHash, torrent, tried }
  Note over S: choose from the table: reachable, takes the torrent, room, holds this film
  S-->>B: { chosen: { id, baseUrl, sameNetwork }, move }
  Note over B: cannot connect, or the proxy refuses the torrent → ask again with { tried: [{ id, error }] }
```

## Frontend (`public/`)

Pure ES Modules — no build step, no bundler.

### Domain Layer (`public/domain/`)

| File | Responsibility |
|------|----------------|
| `bencode.js` | Bencode encoder / decoder |
| `torrent-parser.js` | Parses `.torrent` binary into structured metadata |
| `webseed.js` | Builds playback URLs from webseed entries |
| `torrent-session.js` | Source registration on proxy, stream URL building, HLS session lifecycle, starts a session once the proxy has answered the present seek |
| `viewing-store.js` | What the viewer wants of the open file, in one store the proxy reads, the wait for its answer to a seek, and its advice and ended sessions |
| `material-replicas.js` | Reads the proxy's stores of the open file (its chapters, the lines of each subtitle track) and says which are shown |
| `track-cues.js` | Makes one text track hold the lines given, changing only what differs |
| `proxy-transport.js` | Unified `fetch(path)` abstraction over HTTP or WebRTC data channel |
| `webrtc-proxy.js` | WebRTC peer connection + data channel to proxy (signalling, ping, fetch) |
| `framed-events.js` | Joins the binary frames of an event too long for one message, one at a time, bounded in bytes |
| `webrtc-hls-loader.js` | Custom HLS.js loader class that routes all requests through the data channel; it gives hls.js no playlist or fragment that the two checks below refuse |
| `proxy-playlist.js` | Checks a playlist text: only the tags the proxy writes, only durations a browser timer holds, only lines of the forms the proxy and its ffmpeg write |
| `proxy-fragment.js` | Checks the box headers of a fragment: the samples, references and base of the samples it states fit in its boxes and in its bytes |
| `hls-player.js` | Thin HLS.js wrapper; accepts optional custom loader and `startPosition` for seek restarts |

### ProxyTransport abstraction

`ProxyTransport` hides whether the proxy is reached via HTTP or WebRTC. The rest of the application (including `TorrentSession`) always calls `transport.fetch(path, options)` and never constructs full URLs manually.

```mermaid
classDiagram
  class ProxyTransport {
    +fetch(path, options) Promise~Response~
    +url(path) string
    +baseUrl string
    +isHttp boolean
    +fromHttp(baseUrl, signal)$ ProxyTransport
    +fromWebRtc(proxy)$ ProxyTransport
  }
  class WebRtcProxy {
    +connect() Promise~void~
    +fetch(path, options) Promise~DataChannelResponse~
    +ping() Promise~number~
    +close() void
    +isOpen boolean
  }
  ProxyTransport ..> WebRtcProxy : uses (WebRTC mode)
```

### Data Channel Wire Protocol

Text messages are CloudEvents in JSON, `type` with the prefix `courses.webauth.`; their schemas are in `@torrent-tv/contract` (`asyncapi.json`), which the page loads as plain modules through the import map of `index.html`:

| Direction | Event | `data` |
|-----------|-------|--------|
| Browser → Proxy | `http.request` | `method`, `path`, `query`, `headers`, `bodyBytes` |
| Proxy → Browser | `http.response` | `status`, `headers` |
| both | `http.cancel` | `reason` (optional) |
| Browser → Proxy | `link.ping` | |
| Proxy → Browser | `link.echo` | `sentAt` (optional) |
| Proxy → Browser | `link.probe` | `sentAt`, `seq` |
| Browser → Proxy | `link.report` | `seen`, `seenAt`, `sentAt`, `report` |
| Browser → Proxy | `link.tunnel-unseen` | |
| Browser → Proxy | `link.sample` | `mbps`, `medianMbps`, `startedAt`, `completedAt`, `clockEpoch` |
| both | `viewer.sync` | a message of the store of the viewer's facts, which the page writes |
| both | `viewing.sync` | a message of the proxy's store of its answer to a seek, its advice, its sessions and the ids of the stores of the file, which the proxy writes |
| both | `material.sync` | a message of a store of the file's material (its chapters, the lines of one track), which the proxy writes and the page reads |

`http.response`, `http.cancel` and `link.echo` name the event they answer in `causationid`. Bodies, of requests and of answers, are binary frames (a request's hold at most 64 KiB of the body): `[flags(1)][idLength(1)][id of the http.request][bytes]`, bit 0 of `flags` marks the last one and ends the request or the answer. Bit 1 marks a frame of an event and not of a body: on the control channel the proxy sends a `material.sync` event longer than a message (262 144 bytes) in such frames under the event's id, and the page joins one event at a time, of at most 4 194 304 bytes (`public/domain/framed-events.js`). Every text message of a data channel has `specversion`. The page drops and logs a message that is not of the contract as the server does (`[contract] dropped`, `reason=frame` for a bad frame), with at most 20 lines for each peer connection.

### The viewer's intents

The page writes what the viewer wants of the open file into one store (`public/domain/viewing-store.js`): `file`, `seek` with an id of its own, `paused`, `picture`, `subtitles` and `report` (where the viewer is and what the page holds). The store is synchronized with the proxy as `viewer.sync` on every control channel, so a proxy that connects later, or starts anew, reads all of it from there. The proxy answers a seek in its own store, `viewing.sync`: `seekAnswer` with the id of the seek. Nothing of the new place is asked for before that answer.

The same store holds the proxy's `advice` on the output of a session and `sessions`, the ids of the sessions it has. The page reads both from the connection in use: it follows a changed advice, and it rebuilds playback when a session it holds has left `sessions`. What changed while a connection was away is read at its next synchronization.

It also holds `material`: the ids of the stores of the open file. The page keeps one replica of each and reads it over every connection that names it (`public/domain/material-replicas.js`); the chapters on the timeline and in the panel are those of the chapters store, the lines of each embedded subtitle track are those of the track's store, and no request is made for either. Choosing another file ends the stores of the one before at once. What is on screen stays while a connection is away, and while a restarted proxy has named no store or has not finished reading the chapters. The lines of a restarted proxy are shown beside those before until its store has read at least one cluster and as many as the one before. A track with more lines than the proxy keeps is marked "incomplete" in the menu.

```mermaid
sequenceDiagram
  participant V as Viewer
  participant L as Page
  participant PR as Proxy process

  V->>L: seek
  L->>L: stop loading
  L->>PR: viewer.sync: seek { id, positionSeconds }, report
  Note over L: requests of the new place wait
  PR-->>L: viewing.sync: seekAnswer { id, adopted: true }
  L->>PR: viewer.sync: report
  L->>PR: http.request for the segments of the new place
  PR-->>L: viewing.sync: advice, sessions (when they change)
  PR-->>L: viewing.sync: material, the ids of the stores of the file
  PR-->>L: material.sync: the chapters, the lines of each track (when they change)
  Note over L,PR: the connection is lost and made again
  L->>PR: viewer.sync: the whole store, with the same seek
  PR-->>L: viewing.sync: seekAnswer { id, adopted: true }
```

If the proxy refuses the seek (`adopted: false`), the page offers Retry, which writes a new one.

### Component Layer (`public/components/`)

Components are **weakly coupled** — they never import each other. All cross-component communication uses `document.dispatchEvent` / `document.addEventListener` with event names from `public/shared/events.js`.

| Component | Responsibility |
|-----------|----------------|
| `torrent-tv` | App orchestrator / FSM |
| `torrent` | File picker, torrent parsing trigger |
| `loading` | Full playback pipeline: proxy selection, WebRTC setup, codec checks, live torrent stats polling, direct or HLS start |
| `proxy-selector` | Asks `/api/proxy-clients/choose` for a proxy, connects WebRTC to it, and asks for the next when it cannot |
| `player` | Video element wrapper; playlist mode handling |
| `playlist` | Playlist rendering and media-file selection events |
| `error` | Error display with two action buttons: **"New Torrent"** (always) and **"Choose File"** (multi-file torrents only) |

### Application FSM

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> PROCESSING: TORRENT:FILE_DETAILS_READY
  PROCESSING --> PLAYING: LOADING:PLAYBACK_READY
  PROCESSING --> ERROR: LOADING:PLAYBACK_FAILED
  PLAYING --> IDLE: APP:RESET_TO_PICKER
  ERROR --> IDLE: APP:RESET_TO_PICKER
```

### Playback Decision Flow

```mermaid
flowchart TD
  A[User selects torrent] --> B{Video files?}
  B -->|1| C[Load file]
  B -->|>1| D[Show playlist]
  D --> C

  C --> E{Has webseed?}
  E -->|yes| F[Direct webseed playback]
  F --> G{Codec supported?}
  G -->|yes| DONE1[Playing]
  G -->|no| H[Proxy HLS audio transcode]

  E -->|no| I[ProxySelector: poll health]
  I --> J[WebRTC connect to best proxy]
  J --> K[prepareProxyPlaybackPlan]
  K --> L[Check codec support in browser]

  L --> M{transport.isHttp?}
  M -->|yes - HTTP| N{Both codecs OK?}
  M -->|no - WebRTC| O{Both codecs OK?}

  N -->|yes| P[Try direct URL]
  P -->|ok| DONE2[Playing]
  P -->|fail| Q[HLS transcode]

  N -->|video unsupported| R[Try direct URL]
  R -->|ok| DONE3[Playing]
  R -->|fail| Q

  N -->|audio unsupported| Q
  O -->|yes or no| Q

  Q[Proxy HLS transcode via WebRTC] --> DONE4[Playing via HLS.js + data channel]
```

### WebRTC HLS Loader

When the proxy is reached via WebRTC, a custom `WebRtcHlsLoader` is created and passed to HLS.js. It intercepts every `load()` call for manifests and segments and routes them through `proxy.fetch()` instead of XHR/Fetch.

```mermaid
sequenceDiagram
  participant HLS as HLS.js
  participant L as WebRtcHlsLoader
  participant VS as viewing store
  participant P as WebRtcProxy
  participant DC as Data Channel
  participant PR as Proxy process

  HLS->>L: load(context, config, callbacks)
  Note over L: extract path from fake URL
  L->>VS: untilAnswered(signal)
  VS-->>L: the present seek is answered
  L->>P: proxy.fetch(path)
  P->>DC: send http.request { method, path, query, headers, bodyBytes }
  DC->>PR: JSON message
  PR-->>DC: http.response + binary body frames
  DC-->>P: assemble chunks → DataChannelResponse
  P-->>L: Response-like object
  L-->>HLS: callbacks.onSuccess({ data, url }, stats)
```

## Running

**Local:**
```bash
npm install
npm run dev    # with Node inspector attached
# or
npm start
```

Opens at `http://localhost:8080`. The server auto-discovers a free port starting from 8080 if that one is taken.

**Docker:**
```bash
docker build -t torrent-tv-server .
docker run -p 8080:8080 torrent-tv-server
```

**Environment variables:**

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8080` | Preferred server port |
| `NODE_ENV` | — | Set to `production` in the Docker image |

## Design Notes

- **No build step for the frontend** — native ES Modules work fine in modern browsers. Zero tooling complexity.
- **Fastify** over Express — lower overhead, built-in schema validation, good async story.
- **Event bus instead of component imports** — components can be developed or replaced independently without touching other parts. The FSM in `torrent-tv` is the only place that knows about the full application flow.
- **In-memory proxy registry** — proxy clients are ephemeral; after a server restart each is stored again when its tunnel reconnects (a `k1-` id only after its proof). No database needed.
- **WebRTC instead of server-side relay** — once the P2P data channel is established, media data travels directly between the browser and the proxy. The server carries no streaming load.
- **Metadata prefetch before codec probe** — the proxy pre-fetches the first 256 KB and last 2 MB of the file (MOOV atom location for MP4) before running ffprobe. This ensures codec detection succeeds without waiting for the full download. The browser polls `/api/sources/:key/stats` to show peer count, speed, and progress during this wait.
- **A seek is an intent, not a request** — when the viewer seeks, the page writes the position and a new random id into the store it shares with the proxy, and loads from that position once the proxy has answered that id. The session stays the same, and `video.currentTime` stays the time of the film.
- **Alpine Docker base** — keeps the image small (~40 MB) and reduces the attack surface.

## License

This project is distributed as proprietary source-available software under [`LICENSE`](./LICENSE).

Code visibility in a public repository does not grant usage rights.
Commercial and production use requires a separate written commercial license.
Third-party dependencies keep their own licenses.
