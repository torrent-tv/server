# Tasks: The page tells a proxy that the server does not list it

Issue torrent-tv/meta#541 (server and page part). Acceptance criteria AC-11 to AC-14 are the
server criteria of the issue's plan (AC-1 to AC-10 belong to the proxy change; AC-15 and AC-16
are the field checks on the Home Assistant host). This change merges after the add-on release
that carries the proxy change.

- [ ] 1. `routes/api/proxy-clients/seen/post.js` (new) and its registration in `server.js` beside
      `choose`: `handleApiProxyClientsSeenPost(req, reply, { tunnelServer })`; the body checks and
      `{ seen: tunnelServer.isConnected(id) }`. AC-11.
- [ ] 2. `public/domain/webrtc-proxy.js`: `reportTunnelUnseen()` beside `identifyViewer`. AC-13.
- [ ] 3. `public/domain/tunnel-watch.js` (new): `createTunnelWatch` and the named constant
      `TUNNEL_CHECK_INTERVAL_MS`, marked chosen, with the value the owner names (open question of the
      issue plan). AC-12, AC-13.
- [ ] 4. `public/components/loading/loading.js`: the watch as a field, `start()` at the first
      `#adoptProxy`, `getProxy` reading `#proxy`, the `ask` function (plain `fetch` of the route with
      `requestHeaders()`). No other change in the component. AC-12.
- [ ] 5. `README.md` (the route list), `docs/layout.md` (`domain/tunnel-watch.js`), a changeset for
      `"@torrent-tv/server"`. AC-14.
- [ ] 6. Remove the `todo` markers of the new tests in the commit that makes them pass (the unmark
      patch of the test writer).
- [ ] 7. After the release and the `install` job: the field checks AC-15 and AC-16 (the coordinator).

## Test plan (server and page)

Procedure: skill `writing-tests`. Tests are marked `{ todo: "AC-n" }` until the code exists.

### 1. Scope and risk

1. In scope and the tests covering each:
   1. `routes/api/proxy-clients/seen/post.js`: `test/proxy-clients-seen.test.js` (AC-11). Medium
      risk: a public route taking a caller's string; the answer is one boolean.
   2. `public/domain/tunnel-watch.js`: `test/tunnel-watch.test.js` (AC-12, AC-13). High risk: it is
      the only new code that runs in every viewer's page during playback, and it must never
      disturb it.
   3. `public/domain/webrtc-proxy.js` (`reportTunnelUnseen`): `test/webrtc-proxy-tunnel-unseen.test.js`
      (AC-13), with the fakes of `webrtc-proxy-request-demand.test.js`. Medium risk.
2. Out of scope:
   1. `public/components/loading/loading.js` (the field, `start()` in `#adoptProxy`, the `ask`
      function): the component is not constructed in a test anywhere in the repository (its
      neighbour test `loading-attempt-failure.test.js` covers a failure function only), and
      building it needs the whole page. The wiring is small and is shown by the field check
      (AC-16: the `[tunnel-watch]` lines of the page log) and read by the reviewer.
   2. `server.js` registration: a spawned server is not needed for it; the route test calls the
      handler through a Fastify app that registers it as `server.js` does. A route missing from
      `server.js` is caught by the field check (AC-15, AC-16).
   3. The proxy side of the hint: the proxy change.
   4. `routes/api/proxy-clients/get.js`, `choose/post.js`, the tunnel server: unchanged; their tests
      (`proxy-tunnel-departures.test.js`, `proxy-choice.test.js`) keep passing (part 2.4).
   5. AC-14: commands, not durable tests.
3. Depth: the route gets every case of part 3 (input from a caller); the watch gets every case
   (the main risk); `reportTunnelUnseen` gets the open and the not-open case.

### 2. Types and levels

1. Unit, the route: a Fastify app made in the test registers the real handler with the real
   `createProxyTunnelServer` and a fake tunnel socket (`readyState`, `on`, `send`, `close`), as
   `proxy-tunnel-identity.test.js` does; requests go through `inject()`.
   `node --test test/proxy-clients-seen.test.js`
2. Unit, the watch: the module alone with fakes: `getProxy`, `ask`, `timing` (`mock.timers`),
   `env` (two `EventTarget`s standing for `document` and `window`), `log`.
   `node --test test/tunnel-watch.test.js`
3. Unit, the connection: a real `WebRtcProxy` with fake peer and channels (the `setup` of
   `webrtc-proxy-request-demand.test.js`).
   `node --test test/webrtc-proxy-tunnel-unseen.test.js`
4. Checks that are not durable tests (AC-14), run by the reviewer once:
   1. `grep -n "proxy-clients/seen" README.md` and `grep -n "tunnel-watch" docs/layout.md` find a line each.
   2. The front matter of a `.changeset/*.md` names `"@torrent-tv/server"`.
   3. `node --test test/proxy-tunnel-departures.test.js test/proxy-choice.test.js test/proxy-tunnel-identity.test.js`
      still passes.
   4. `gh pr checks <n> -R torrent-tv/server` shows `Required checks` passed.
5. End-to-end: not at this level; AC-15 and AC-16 on the Home Assistant host.
6. No torrent anywhere: fakes and loopback only.

### 3. Case coverage

1. AC-11 (route):
   1. positive: a proxy with an open fake socket: `{ seen: true }` and nothing else (the answer is
      exactly `{"seen":true}`).
   2. negative: an id never registered; a proxy whose socket closed (`readyState` 3) and one that is
      closing (2): `{ seen: false }`.
   3. boundary: an id of 1 character and of exactly 200 characters are answered; an empty string and
      201 characters give 400; a body that is missing, `null`, an array, a number for `id`, an object
      for `id`, and non-JSON give 400; extra fields in the body are ignored.
   4. no state: 1 000 distinct ids, then the tunnel server's `connectedProxies()` and `departed()` and the
      store's `listClients()` are what they were; the handler took no `clientsStore`.
   5. no leak: the answer for a connected proxy that has a store record carries no name, base URL or
      state (the text of the answer is the two keys).
2. AC-12 (the checks), with the exported `TUNNEL_CHECK_INTERVAL_MS` as the unit of fake time:
   1. positive: `start()` with an open proxy; advance one interval: one question about that proxy's id;
      `{ seen: true }` sends nothing; `{ seen: false }` calls `reportTunnelUnseen()` once.
   2. events: `visibilitychange` with `visibilityState` `visible` asks; `hidden` does not; `online` asks.
   3. spacing: visible, online and the timer inside one interval ask once; the next question is allowed
      at exactly one interval after the start of the previous and refused one millisecond before.
   4. single flight: a second trigger while the first answer is out asks nothing; an answer that has not
      come when the next is due is abandoned (the `ask` signal aborts) and the next question goes.
   5. stale answer: the proxy changes (`getProxy` returns another) while the answer is out: dropped,
      nothing sent; `{ seen: false }` for a proxy that is no longer open sends nothing.
   6. failures: `ask` rejects; answers `{}`; `{ seen: "yes" }`; `null`: nothing sent, the next question
      goes, one "could not ask" line for a run of failures.
   7. no proxy: `getProxy()` null or not open: no question, no timer left running (`mock.timers`
      shows none pending); the timer starts again when a proxy is in hand and `start()`/an event runs.
   8. logs: true, false, false, true gives two lines (the first false, with "told the proxy"; the
      return, with the elapsed time of the fake clock); true, true gives none; the id is the first 8
      characters; failure after success gives one line.
   9. `stop()` removes the listeners and the timer.
3. AC-13 (never touches the player, one-way):
   1. the module's source has no `import` of the player, session, transport, ledger, wait trace or
      component files (a check of the file's import lines; a rule of the design, so it is stated once
      here and not mirrored elsewhere); the test passes `getProxy` a fake with `proxyId`, `isOpen`,
      `reportTunnelUnseen` only, and nothing else is called on it.
   2. `reportTunnelUnseen()` with an open control channel sends exactly `{ "type": "tunnel-unseen" }`
      once, on the channel `#controlChannelFor()` gives; the connection's pending requests are
      unchanged (no entry, no timer); with a control link that is closed or a closed channel nothing is
      sent and nothing is thrown; a `send` that throws is caught and debug-logged.
   3. an old proxy: the watch does not wait for an answer; the call returns at once and a second
      `{ seen: false }` one interval later sends a second hint (no state remembers the first).
4. Not covered, with the reason: the real browser events and the real `fetch` (the field check), the
   throttling of timers in a hidden tab (a browser behaviour; the event on `visible` is the case that
   covers it), `loading.js` (out of scope 2.1).

### 4. Rules and exit

1. Before the code exists every test fails for its AC's reason: the route answers 404 (AC-11
   cases: `expected 200, got 404`), `public/domain/tunnel-watch.js` does not exist (AC-12 and AC-13
   cases of the module: a test that needs the file imports it inside the test body and ends in an
   assertion error naming the missing factory, not a loader trace at the top of the file),
   `reportTunnelUnseen` is not a function (AC-13). Each appears under "failing tests" with its
   `# AC-n`, with the three commands of part 2.
2. No real timers (`mock.timers`); no network (the route runs through `inject()`); a test waits for
   the event it is about and shows that something did NOT happen by advancing the fake clock past the
   moment it would have happened; every test has a `timeout` bound as a backstop (5 s).
3. Test tasks:
   - [ ] AC-11 tests written, each failing for its AC's reason, mutation tested.
   - [ ] AC-12 and AC-13 tests written, each failing for its AC's reason, mutation tested.
   - [ ] AC-14 checks of part 2.4, run by the reviewer on the pull request.
4. Exit: `npm test` (lint plus every test), run by CI as `Required checks`. The test writer runs only
   the three files above and `npm run lint`.
