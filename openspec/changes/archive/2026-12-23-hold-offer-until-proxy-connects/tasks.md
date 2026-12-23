# Tasks: hold-offer-until-proxy-connects (torrent-tv/meta#247, item 11 step 6, server)

Branch `fix/ttv-247-hold-offer-until-proxy-connects`, worktree `server-ttv-247-offer`, from `origin/main` 86c7348. Proposal:
`proposal.md`; delta: `specs/proxy-pool/spec.md`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-55 | The server keeps no browser signal for a proxy without an open tunnel; an offer for a departed proxy gets `proxy-offline` with `waiting: true` and the registration gives the browser `proxy-connected` once; the page sends its offer and then every candidate again, in order, within the same attempt; a proxy not in `departures` gets `waiting: false`, no record and nothing at registration; a closed browser socket leaves no listener and a second failed offer leaves one; after the answer `proxy-connected` makes the page send nothing; the server's line is one line for ids holding a line break. | `test/hold-offer-until-proxy-connects.test.js` (tunnel server and route), `test/signalling-session-hold-offer.test.js` (session and media peer) |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change and the test plan below; the AC-55 cases marked `todo`, each shown
       failing for its reason.
2. [x] Implementer (fresh, from the test commit): `services/proxy-tunnel-server.js` (`sendSignal` returns a boolean,
       `whenConnected`, `connectWaiters`, `registerConnection` calls the listeners); `routes/ws/browser-signal/get.js` (one
       `stopWaiting` per socket, `proxy-offline`, `proxy-connected`, the log line, the header comment);
       `public/domain/transport/signalling-session.js` (`#sentOffer`, `#sentCandidates`, the two messages, `onProxyTunnel`);
       `public/domain/webrtc-proxy.js` `#createSignalling` (`onProxyTunnel`, the two lines); the docs list of log lines; one
       changeset (`fix`); this change archived in the commit. No held signal on the server: `holdSignal` and
       `dropHeldSignals` of the discarded commits do not exist.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

Written by the test writer from the issue (item 11 step 6, AC-55) only.

### 1. Scope and risk

1. Files in scope, with the tests covering each:
   - `services/proxy-tunnel-server.js` (`sendSignal`, `whenConnected`, `registerConnection`):
     `test/hold-offer-until-proxy-connects.test.js`, the tunnel-server cases.
   - `routes/ws/browser-signal/get.js` over the real `services/signal-hub.js`: the same file, the route cases and the log
     cases.
   - `public/domain/transport/signalling-session.js`: `test/signalling-session-hold-offer.test.js`, the session cases.
   - `public/domain/webrtc-proxy.js` `#createSignalling`: the same file, the media-peer cases (`WebRtcProxy.connect()` over
     fake `WebSocket` and `RTCPeerConnection`).
2. Files out of scope:
   - `services/signal-hub.js`: unchanged by the step; its relay is exercised by the route cases.
   - `public/domain/transport/control-connection.js`: it passes no `onProxyTunnel`; the session cases with a `connectionId`
     show what it receives. Its own handshake is pinned by `test/webrtc-control-connection.test.js`.
   - The page's attempt timer and reconnect ladder: unchanged (proposal, "Out of scope").
3. Depth per risk area:
   - Untrusted input (the proxy id and the browser's signals, high): every clause of AC-55 has a case; a proxy id not in
     `departures`, the empty id, a 10 000-character id and an id with a line break are all asked of `whenConnected`.
   - WebRTC signalling (high): the order of the resent messages, the same attempt, the `connectionId`, the answer boundary,
     the offer still being created and a closed session.
   - Logging (medium): the exact text of the three lines, the elapsed milliseconds from a controlled clock, one line for an
     id holding a line break.
   - The waiting model (high): listener count per socket, close, second offer, an offer for another proxy, two browsers,
     one `proxy-connected` when the proxy replaces its connection.
   - Torrent startup: none. The tests import only `services/`, `routes/` and `public/domain/` with fake sockets; the server
     has no torrent code.

### 2. Types, levels and commands

All `node:test`. The tunnel-server cases are unit, the route cases integration (route, signal hub and tunnel server real;
browser and proxy sockets fake), the session and media-peer cases unit and integration over browser fakes. No end-to-end
case: the behaviour needs a proxy that has no tunnel for 26.7 s, which `ha-field-check` covers in the AC-36 rerun.

- New tests: `node --test test/hold-offer-until-proxy-connects.test.js test/signalling-session-hold-offer.test.js`
- Full pass/fail command (what CI runs): `npm test` (`biome lint .` then `node --test`)

| AC-55 clause | Test (file) | State before the code |
|---|---|---|
| `sendSignal` returns true / false | 2 cases, tunnel server | fail: the value is `undefined` |
| a proxy not in `departures` gets no waiting record | `whenConnected` returns `null` for five ids, nothing called later | fail: no `whenConnected` |
| listeners called once, removable, after the handler, only for an open socket | 7 cases, tunnel server | fail: no `whenConnected` |
| `proxy-offline` with `waiting` true / false, with `connectionId` when a string | 4 cases, route | fail: the browser is told nothing |
| `proxy-connected` once, also when the proxy replaces its connection, two browsers | 3 cases, route | fail: the browser is told nothing |
| the server keeps and sends no signal content | 1 case, route (markers in the offer and two candidates) | fail: no `proxy-connected` |
| closed socket, second offer, offer for another proxy, offer for an unknown proxy: one listener | 4 cases, route, counting the listeners the route adds, removes and sees called | fail: no `proxy-offline` |
| the server line through `console.log`, exact text, elapsed time from `Date.now`; one line for an id with a line break | 2 cases, route | fail: no line |
| a listener that throws: the registration and the other listeners go on; one logged line with the id escaped | 2 cases, tunnel server | fail: no `whenConnected` |
| the page reports `proxy-offline`, reads it only with the session's `connectionId` | 2 cases, session | fail: `onProxyTunnel` not called |
| the page sends the offer then every candidate again, same attempt, order, `connectionId`, the SDP as sent | 4 cases, session | fail: nothing is sent again |
| `waitedMs`, `resent` | 1 case, session (the no-candidate case above shows `resent` 1; only `performance.now` is mocked, so a wait read from `Date.now` fails); `proxy-connected` with no `proxy-offline` resends and reports `waitedMs` null (1 case) | fail: `onProxyTunnel` not called, nothing sent again |
| after the answer nothing is sent | 1 case, session (first shows the resend before the answer) | fail: nothing is sent again |
| the page's two lines through `console.debug`, one line for an id with a line break | 4 cases, media peer | fail: no line |
| `proxy-connected` on a socket that is not open: nothing sent, one logged line; the fake socket fires no close event, so the attempt ends on its connect timeout (mocked `setTimeout`, ticked by `CONNECT_TIMEOUT_MS`); the line is one line for an id with a line break | 2 cases, media peer | fail: no line |
| pins that hold today: a candidate for a proxy without a tunnel gets no reply and starts no wait; an offer for a connected proxy is relayed with no reply; `proxy-offline` and `proxy-connected` before the session, `proxy-connected` while the offer is created, after close and on a socket that is not open (session level: nothing sent, no failure) | 6 cases, not `todo` | pass |

### 3. Case coverage

- Positive: the offer for a departed proxy; the registration; the resend of an offer with zero, one and two candidates; a
  candidate sent while the proxy had no tunnel; the `connectionId` as a string.
- Negative: an id not in `departures` (never seen, connected, empty, very long, with a line break); a closed browser socket;
  a second offer on one socket; an offer for another proxy; an offer for an unknown proxy after a wait; a `connectionId`
  that is not a string or not the session's; `proxy-connected` after the answer, before the offer is sent, after close, and
  before the session; a registration whose socket is not open; a closing tunnel for `sendSignal`.
- Boundary: no candidate (`resent` is 1); the proxy that registers twice (one `proxy-connected`); a listener removed twice;
  the last listener removed; two browsers on one proxy; the exact end of the wait in milliseconds.
- Not covered, with the reason: the real browser and a real proxy (the AC-36 rerun on the host); the session's own report of a
  socket that is not open (the step names only the media peer's line).

### 4. Rules and exit

- Each new `todo` case fails before the code for its AC's reason (the table above); the command is the one above, listed
  under "failing tests" with `# AC-55`. Before the code: tunnel server and route file 28 cases, 26 `todo` failing, 2 pass;
  session file 19 cases, 15 `todo` failing, 4 pass.
- No timer and no sleep: the tests wait for `setImmediate` or run synchronously; the elapsed time comes from a controlled clock:
  `Date.now` in the server file, `performance.now` in the page file (the clocks the step names). The route and tunnel-server cases carry `timeout: 5000` as a backstop
  only.
- No real network, torrent or browser: fake sockets, a captured console, fake `RTCPeerConnection`.
- Exit: `npm test` exits 0 before and after the implementer's commit.
