# Tasks: The page tells a proxy that the server does not list it

Issue torrent-tv/meta#541 (server and page part). Acceptance criteria AC-11 to AC-14 are the
server criteria of the issue's plan (AC-1 to AC-10 belong to the proxy change; AC-15 and AC-16
are the field checks on the Home Assistant host). This change merges after the add-on release
that carries the proxy change.

- [ ] 1. `routes/api/proxy-clients/seen/post.js` (new) and its registration in `server.js` beside
      `choose`: `handleApiProxyClientsSeenPost(req, reply, { tunnelServer })`; the body checks and
      `{ seen: tunnelServer.isConnected(id) }`. AC-11.
- [ ] 2. `public/domain/webrtc-proxy.js`: `reportTunnelUnseen()` beside `identifyViewer`. AC-13.
- [ ] 3. `public/domain/tunnel-watch.js` (new): `createTunnelWatch({ getProxy, ask, env, log })`: events only
      (`visibilitychange` to visible, `online`), no timer and no timing seam, one question in flight
      with the earlier one aborted by a newer event. AC-12, AC-13.
- [ ] 4. `public/components/loading/loading.js`: the watch as a field, `start()` once, at the first
      adopted proxy (`#adoptProxy`), `getProxy` reading `#proxy`, the `ask` function (plain `fetch` of the route with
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
2. Unit, the watch: the module alone with fakes: `getProxy`, `ask` (the fake records its `AbortSignal`),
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
2. AC-12 (the checks), 48 tests of `test/tunnel-watch.test.js`. Decision of 2026-12-20: events only,
   no timer (design, "Why no timer"). The module is run alone; the two `EventTarget`s record every
   registration and removal. The cases are:
   1. positive: with an open proxy, `visibilitychange` to visible asks once about that proxy's id with
      an `AbortSignal`; `{ seen: true }` sends nothing; `{ seen: false }` calls `reportTunnelUnseen()`
      once; each answered `false` of later events sends one hint (three events, three hints).
   2. events: `hidden` asks nothing, also after an answer; `online` asks; no event, no question; the
      next event after an answer asks again; an event asks about the proxy in hand at that event.
   3. latest event wins: a second event while the first answer is out aborts the first question (its
      signal aborts), asks a second; at most one unaborted question exists after each of four events;
      the first answer, if it arrives later, sends nothing and logs nothing; the second answer
      sends its hint; an event that finds no proxy in hand while a question is out asks nothing.
   4. stale answer: the proxy changes (`getProxy` returns another, or null) while the answer is out:
      dropped, nothing sent to either proxy, nothing logged; `{ seen: false }` for a proxy that is no
      longer open sends nothing.
   5. failures: `ask` rejects; answers `{}`; `{ seen: "yes" }`, `0`, `undefined`, `"false"`, `null`; a
      null answer; a text answer: nothing sent and the next event asks again (a second, unaborted
      question); a failure does not stop the hint of the next question; after an answer, a non-boolean
      answer logs one "could not ask" line, as a failure does.
   6. no proxy: `getProxy()` null or not open at an event: no question; a question is asked at the
      next event once a proxy is in hand.
   7. logs (`Date.now` is mocked by the test): true, false, false, true gives two lines (the first false,
      with "told the proxy"; the return, with the time since the first false); true, true, true gives
      none; the id is the first 8 characters; a run of failures after success gives one line.
   8. `start()` twice registers each listener once (and one event asks once); `stop()` removes both,
      the very functions `start()` registered; nothing is registered before `start()`.
   9. no timer exists: `globalThis.setTimeout` and `setInterval` are replaced by counters and never
      called over events, answers, failures and hints; the module's code (comments removed) names no
      `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `requestAnimationFrame`,
      `setImmediate` and no `timing` option.
3. AC-13 (never touches the player, one-way):
   1. the module's source has no `import` (static, re-export or dynamic) of the player, session,
      transport, ledger, wait trace or component files (a check of the file's import specifiers; a rule
      of the design, so it is stated once here and not mirrored elsewhere); the fake proxy records every
      property the watch reads, and only `proxyId`, `isOpen` and `reportTunnelUnseen` are read.
   2. `reportTunnelUnseen()` with an open control channel sends exactly `{ "type": "tunnel-unseen" }`
      once, on the channel `#controlChannelFor()` gives, nothing on the media channel, and returns
      `undefined`; no timer is armed (`setTimeout`, `setInterval` not called); a request in flight on
      the control channel still completes (no pending entry was made or disturbed; the connection's
      pending map is private, so this is shown by behaviour); with a closed control channel or a
      connection that never opened nothing is sent, nothing is logged and nothing is thrown; a `send`
      that throws is caught and debug-logged.
   3. an old proxy: the watch does not wait for an answer (the fake hint returns a promise that never
      settles); a second `{ seen: false }` at a later event sends a second hint (no state remembers
      the first); a hint that throws does not stop the next check.
4. Not covered, with the reason: the real browser events and the real `fetch` (the field check),
   `loading.js` (out of scope 2.1). Left open because the spec does not decide it, so a test would
   pin a guess: whether a question aborted by a newer event, when its `fetch` then rejects, logs
   "could not ask".

### 4. Rules and exit

1. Before the code exists every test fails for the missing seam its AC names; each appears as a
   failing `todo` test with its `# AC-n`, from the three commands of part 2 (route and sender measured
   2026-12-19; the watch file measured 2026-12-20, after the decision, on its rewrite):
   1. `test/proxy-clients-seen.test.js`, 20 tests, AC-11: `ERR_MODULE_NOT_FOUND`
      `routes/api/proxy-clients/seen/post.js`. The test registers the handler itself, so the failure
      is the missing module, not a 404; the module is imported inside the test, so one test fails and
      not the file.
   2. `test/tunnel-watch.test.js`, 52 tests (48 AC-12, 4 AC-13, the import-lines test among them):
      `ERR_MODULE_NOT_FOUND` `public/domain/tunnel-watch.js` in 50; the import-lines test and the
      test of the module's code for timer names fail with `ENOENT` of the same file.
   3. `test/webrtc-proxy-tunnel-unseen.test.js`, 6 tests, AC-13:
      `TypeError: proxy.reportTunnelUnseen is not a function` (the three that expect no throw fail with
      `Got unwanted exception` carrying the same TypeError).
   A test against a reference written for the run (not committed) passes all 78: they fail for the
   missing code only.
2. No real timers (the watch has none; `t.mock.method` only counts calls of `setTimeout` and `setInterval` in the watch test and of the timers in the connection test); no network (the route runs through `inject()`); a test waits for
   the event it is about and shows that something did NOT happen by checking the fake `ask` after the events; every test has a `timeout` bound as a backstop (5 s).
3. Test tasks:
   - [x] AC-11 tests written, each failing for its AC's reason, mutation tested.
   - [x] AC-12 and AC-13 tests written, each failing for its AC's reason, mutation tested.
   - [ ] AC-14 checks of part 2.4, run by the reviewer on the pull request.
4. Mutation test (test writer only, new tests only: the rewritten `test/tunnel-watch.test.js`; the route and
   sender tests were mutation tested in the earlier rounds and are unchanged). 38 mutants of a reference
   written for the run (not committed) in a scratch copy: no abort of the earlier question, abort not
   done, answer of an aborted or a stale question acted on, hint on `true` or on any boolean or twice
   or never or for a closed proxy, a thrown hint left uncaught, hidden not ignored or visible never
   asked, `online` ignored or not registered, the `visibilitychange` listener not registered, the open
   and the null checks, a wrong id or no signal in the question, `start()` guard removed, `stop()` not
   removing either listener, a log at each answer, the full id or 9 characters, the texts "told the
   proxy" and "again after", "could not ask" not logged or logged at each failure or not logged for a
   non-boolean answer, a failure that keeps the old state, a log on a stale drop, a log of the first
   `true`, a `setTimeout` or a `setInterval` added, a property of the proxy read besides the three.
   Killed: 37. Survived: 1, not a defect of the tests: a rejection of an aborted or stale question is
   logged as "could not ask" (the spec leaves it open, part 3.4, so a test would pin a guess). One
   survivor of the first run, a non-boolean `seen` that is not `undefined` logging as "sees", and one
   more, no log for a non-boolean answer, were killed by the tests of part 3.2.5 added after it.
5. Exit: `npm test` (lint plus every test), run by CI as `Required checks`. The test writer runs only
   the three files above and `npm run lint`.

### 5. AC-12 text

The issue's AC-12 (meta#541, "Acceptance criteria") says the page asks on `visible`, `online` "and one
timer, ... none within one interval of the previous start, an unanswered one abandoned when the next is
due, no timer without a proxy in hand". After the decision of 2026-12-20 its meaning here is: "The page
asks about the proxy in hand only on `visible` and `online`, with at most one question in flight, a
newer event aborting the earlier question, answers for a changed proxy dropped; `{ seen: false }` sends
one hint, anything else sends none; one log line per change of state; no timer exists." The
coordinator updates the issue text; this change does not.
