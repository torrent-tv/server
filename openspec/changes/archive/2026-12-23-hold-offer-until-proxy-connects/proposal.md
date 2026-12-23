# Proposal: an offer for a proxy without a tunnel waits for the tunnel, and the page sends it again

Issue: torrent-tv/meta#247, "How it is solved" item 11 step 6, AC-55 (redesigned after the coordinator's check of the first
design, issuecomment-8000596705). Spec: `proxy-pool`. Code: `origin/main` 86c7348.

## Why

After an add-on restart the proxy starts measuring for 26.7 s before it connects its tunnel (item 11, cause d). The page's
reconnect ladder offers during that time. `handleWsBrowserSignal` calls `tunnelServer.sendSignal(proxyId, ...)`, which sends
only when the proxy has an open tunnel and otherwise returns nothing: the offer is lost, the browser is told nothing, and the
attempt ends by its own timer although the proxy connects a moment later.

The first design held the browser's signals on the server until the tunnel registered. It was refused: the held signals were
unbounded and keyed by a proxy id the browser chooses (untrusted input, AGENTS.md "Security" rule 1), so one browser could
make the server keep any amount of data for any number of ids.

## What changes

The server keeps no signal. It tells the browser that the proxy has no tunnel and when it has one; the page owns the offer
and the candidates it sent and sends them again.

- `services/proxy-tunnel-server.js`:
  - `sendSignal(proxyId, sessionId, signal)` returns `true` when it sent and `false` when the proxy has no open tunnel.
  - `whenConnected(proxyId, listener)` returns `null` when `departures` has no entry for `proxyId` (a proxy never seen, or
    one that is connected), so the keys of the waiting records are ids the server itself recorded. Otherwise it adds
    `listener` to `connectWaiters: Map<proxyId, Set<listener>>` and returns the function that removes it, and the proxy's set
    when it is empty. `registerConnection` takes the proxy's set out of the map and calls each listener once when the new
    socket is open, after the connection handler and the first-connection waiters.
- `routes/ws/browser-signal/get.js`: one `stopWaiting` per browser socket. A failed `offer` ends the socket's earlier wait,
  starts a new one with `whenConnected` and answers `{ type: "proxy-offline", waiting }` (`waiting` true when `whenConnected`
  did not return `null`), with the offer's `connectionId` when it is a string. A failed `candidate` gets no reply and is
  dropped. The listener sends `{ type: "proxy-connected" }` (same `connectionId` rule) and logs
  `[signal] session <id8> told proxy <id8> connected <ms> ms after its offer found no tunnel`. The socket's `close` ends the
  wait. Nothing the browser sent is kept.
- `public/domain/transport/signalling-session.js`: keeps the SDP it sent and every candidate message it sent, in order, until
  the answer is applied. On `proxy-offline` it calls `onProxyTunnel({ state: "offline", waiting })`. On `proxy-connected`,
  with the session open, no answer applied and an offer sent, it sends the offer and then every kept candidate again and
  calls `onProxyTunnel({ state: "connected", resent, waitedMs })`. The attempt, its timer and its socket are unchanged.
- `public/domain/webrtc-proxy.js` `#createSignalling`: passes `onProxyTunnel`, which logs
  `[signal] proxy <id8> has no tunnel yet (waiting: <true|false>)` and
  `[signal] proxy <id8> connected, offer and <k> candidate(s) sent again <ms> ms after it had no tunnel`.

Amended by the coordinator (issue item 11 step 6): `registerConnection` calls each listener in its own `try`; one that throws is
logged as `[signal] waiting listener for proxy <id8> failed: <message>` and the others are still called. A page whose signalling
socket is not open when `proxy-connected` arrives sends nothing, logs `[signal] proxy <id8> connected but the signalling socket
is closed; the attempt ends when the socket closes`, and the socket's close event settles the attempt (its connect timeout
when no close event comes). `proxy-connected` with no `proxy-offline`
before it resends and reports `waitedMs` as `null`. The server line goes through `console.log` and the page lines through
`console.debug`; waits are measured with `Date.now()` on the server and `performance.now()` on the page.

Every id written to a log line is written with `JSON.stringify(id.slice(0, 8))`: the proxy id is the browser's, the session
id is the server's, and neither may give a second line (AGENTS.md "Security" rule 5).

## Out of scope

- Holding signals for a proxy that has never had a tunnel: the answer is `waiting: false` and the page's attempt ends by its
  own timer as today.
- The attempt timer of the page, the reconnect ladder, the proxy's start-up order (the owner's decision of 2026-12-19,
  recorded in proxy `openspec/changes/persist-calibration/proposal.md`).
