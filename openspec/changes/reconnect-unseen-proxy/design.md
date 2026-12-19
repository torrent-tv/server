# Design: ask whether the server sees the proxy, and tell the proxy

## Facts this rests on (read on `origin/main`, 2026-12-19)

1. The server holds one tunnel socket per proxy id in `connections`
   (`services/proxy-tunnel-server.js:90`); `isConnected(id)` is true exactly when that socket is
   `OPEN` (`:355-358`). Signalling to a proxy uses the same map (`sendSignal`, `:442-447`),
   and a pool answer lists only proxies for which it is true (`routes/api/proxy-clients/get.js:29-35`,
   `services/proxy-candidates.js:36-43`). So `isConnected` is the fact "the server can reach this
   proxy"; its owner is the tunnel server.
2. The server answers a proxy's `ping` with `rtt-probe` only from an open socket (`:196-201`) and
   a replaced socket is `CLOSING` at once (`:267-270`): a proxy whose ping is answered is therefore
   registered. The server has no heartbeat of its own: no `ping(`, `terminate` or timer on a
   tunnel socket in `services/` or `routes/` (`grep` of `routes services store server.js utils`).
3. What a viewer can already learn about a proxy id: `GET /api/proxy-clients` lists the
   connected proxies with ids, names and base URLs to any caller (`routes/api/proxy-clients/get.js:29-36`);
   `POST /api/proxy-clients/choose` answers the pool with each proxy's state
   (`routes/api/proxy-clients/choose/post.js:85-89`); a browser socket sends `offer` or `candidate`
   with any `proxyId` string and the server forwards it to that proxy's tunnel
   (`services/signal-hub.js:50-64`, `routes/ws/browser-signal/get.js:22-24`), so a viewer can find out
   whether an arbitrary id is connected by whether an answer comes back. The route here reveals
   one boolean about an id the caller names: nothing the page cannot learn today.
4. The server has no rate limit and no per-caller state on its proxy routes; the choice route bounds
   its input by length (`choose/post.js:26, 42-47`: 64 ids, 200 characters). The same bound of 200
   characters is used here.
5. The page holds its proxy as a `WebRtcProxy`: `proxyId` (`public/domain/webrtc-proxy.js:364`),
   `isOpen` (`:355`), a control channel chosen by `#controlChannelFor()` (`:1311`). The loading
   component holds it in `#proxy` and sets it in `#adoptProxy` (`public/components/loading/loading.js:4119-4167`),
   which every start, reconnect and rotation passes through (`:4087, 4944, 5131`).
6. A one-way message to the proxy on an open channel already exists: `identifyViewer` sends
   `{ type: "viewer", consumerId }` on the open channels and catches a send failure
   (`webrtc-proxy.js:1495-1527`). The proxy ignores a message type it does not know
   (proxy `data-channel-handler.js:1071-1134`), so a page against an old proxy sends a hint nothing reads.
7. The signalling socket of a connection stays open for its life (`webrtc-proxy.js:1824`), but the
   server writes nothing to it about proxies: `signal-hub.js` only forwards signals. No event
   reaches the page when the server loses a proxy.
8. The page's existing hooks for "the viewer is back": `visibilitychange` (`loading.js:808`) and
   `online` (`loading.js:5255`).

## The route

`routes/api/proxy-clients/seen/post.js`, `handleApiProxyClientsSeenPost(req, reply, { tunnelServer })`:
validates the body (the 400 cases of the spec), answers `{ seen: tunnelServer.isConnected(id) }`.
It takes no `clientsStore`: the answer must not depend on the store's records, and meta#538 changes
those. Registered in `server.js` beside `choose` (`:209`). `README.md` route list (line 82 region).

Security: the id is validated and bounded (200 characters); the answer is one boolean; no state per
caller or id; no new information (fact 3). A caller cannot make the server do more than one map lookup
per request. There is no limit on the number of requests, as for every other route of the server;
adding one is not part of this change.

## The page

`public/domain/tunnel-watch.js` (new), `createTunnelWatch({ getProxy, ask, timing, env, log })`:

- `getProxy()` returns the current `WebRtcProxy` or null. `ask(id, signal)` returns `{ seen }` and
  is the plain `fetch` (headers from `shared/request-headers.js`), supplied by the component so the
  module has no global. `timing` carries `setTimeout`, `clearTimeout`, `now`, and `env` carries the `document` and `window` that
  receive the two events (both default to the globals).
- `start()` registers `visibilitychange` (acting when `document.visibilityState === "visible"`) and
  `online` on `window`/`document` once and arms the timer only when `getProxy()` returns an open
  proxy; calling `start()` again registers nothing twice and arms the timer if none is armed and a
  proxy is in hand; `stop()` removes all. The component calls `start()` at every `#adoptProxy`, so a
  watch whose timer stopped for lack of a proxy runs again when the next proxy is adopted. The timer
  re-arms itself only while `getProxy()` returns an open proxy, and stops otherwise, so no proxy in
  hand means no timer.
- `check()`: skip when a check is in flight or the previous one began less than
  `TUNNEL_CHECK_INTERVAL_MS` ago; skip when there is no open proxy; ask with an `AbortSignal` that fires at
  the next due check (the period bounds the wait, so there is no second number); drop the answer when
  `getProxy()` is no longer the same proxy; `seen === false` calls `proxy.reportTunnelUnseen()` once;
  anything but a boolean `seen`, or a failure, counts as "could not be asked" and sends nothing.
- Logs at the edges only (spec): `[tunnel-watch] the server does not see proxy <id8>; told the proxy`,
  `[tunnel-watch] the server sees proxy <id8> again after <ms>ms`,
  `[tunnel-watch] could not ask whether the server sees proxy <id8>: <reason>`.

`WebRtcProxy.reportTunnelUnseen()` (new method, beside `identifyViewer`): if `#controlChannelFor()`
is open, `send(JSON.stringify({ type: "tunnel-unseen" }))` in a `try`; failure is debug-logged and
dropped (as `#announceViewer` does). It creates no `#pending` entry, no timer and no request id.

The component (`loading.js`) owns the watch as a field made with the component, starts it in
`#adoptProxy`, and its `getProxy` reads `#proxy`. It adds no other code: `components/` do not import
each other, and the watch is a `domain/` module (`AGENTS.md`, "Layout").

### Why a timer, and the period

Events cover a returning viewer (`visibilitychange`, `online`). Nothing tells the page that the server
lost the proxy while the viewer watches (fact 7), so one timer is the only way to ask during playback.
Its period is a named constant, `TUNNEL_CHECK_INTERVAL_MS`, **chosen, value awaiting the owner**: there
is no measurement that gives it. What bounds it: the proxy alone detects a dead tunnel within one
keepalive plus its deadline (30 s, proxy `tunnel-client.js:87`, plus the derived deadline); a viewer's check
speeds that up only when it runs more often than 30 s. Its cost is one request of about
a hundred bytes per viewer per period to an O(1) route. The tests use the exported constant, so the
value changes nothing in them. See the open question in the issue plan.

### Failure cases

1. The server is unreachable or answers an error: "could not be asked", nothing sent, next check on
   schedule. A viewer's own network fault is not a reason to ask a proxy to reconnect.
2. A release is in progress and the answering instance does not hold the proxy yet: the page sends
   the hint; the proxy pings, is answered by the instance that holds it, and does nothing. The hint
   is never a fact for the proxy (proxy change).
3. The proxy is old: the hint is ignored (fact 6), the log line "told the proxy" is still written.
4. Many viewers: each sends at most one hint per period; the proxy answers at most one ping per
   keepalive for all of them (proxy change).

## Alternatives compared

1. Reuse `GET /api/proxy-clients` and look for the id in its list: no server change, but the answer
   is "in the store and connected", which depends on the store record that meta#538 changes, carries
   every proxy's name and address on each poll, and is not the fact the page needs. Rejected.
2. The server pushes "proxy gone" to the viewers of that proxy on their signalling sockets: an event,
   no timer, no period. A restarted server has no departure to announce and keeps no subscriptions of
   the browsers it had, which is the case the check must cover. The owner chose the ask (variant 1).
   Not done; it may be revisited with the field result.
3. No timer, events only: no period to choose, but a viewer who only watches never asks, so the hint
   adds nothing for the viewer that matters. Kept as the answer to the open question if the owner
   prefers it (the timer and the spacing rule go; the rest stays).

## Overlap with other open work

meta#538 (no display name) edits `routes/ws/proxy-tunnel/get.js`, `store/proxy-clients-store.js`,
`routes/api/proxy-clients/get.js`, `public/components/proxy-selector/proxy-selector.js` and
`public/components/loading/loading.js` (14 lines) on its branch. This change adds a route file and a
`server.js` line, a new `public/domain` module, one method in `webrtc-proxy.js`, and a few lines in
`loading.js` around `#adoptProxy`; it does not read the name, the store or the header. A rebase may need
a manual step only in `loading.js` if the lines meet.

## Merge and release order

1. The proxy change merges, is released, and the add-on release that carries it is out.
2. This change merges (`../AGENTS.md`, "Process" 3: it needs no answer from the proxy, but the hint is
   useless before it and the rule is followed); the release App releases the server and the `install`
   job puts it in `infra`.
3. The field checks run on the Home Assistant host.
