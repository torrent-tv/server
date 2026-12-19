# Tasks: The server states how each proxy tunnel closed

Issue torrent-tv/meta#522 (server part). Branch `feat/ttv-522-state-how-each-tunnel-closed`.
Acceptance criteria AC-1 to AC-6 are the Server criteria of the issue's plan; AC-7 (bound
`left` by the proxies the pool knows) was added after the first review. The infra
change reads `left` and merges after this one is live.

- [ ] 1. `services/proxy-tunnel-server.js`: the pairs of a proxy's own stop (one named
      constant beside a comment naming the two proxy files that send them),
      `isProxyOwnStop(code, reason)`, `departures`, the close listener takes
      `(code, reason)` and records `{ code, ownStop }` for the current socket only,
      `registerConnection` removes the entry after its refusal check, the method
      `departed(isKnown)` (with a predicate it deletes the entries whose id is not
      known and returns the rest; without one it returns all), the typedef gets
      `departed`. AC-1, AC-2, AC-3, AC-7.
- [ ] 2. `routes/api/proxy-clients/health/get.js`: send `{ clients, left }` with `left` from
      `tunnelServer.departed(isKnown)`, `isKnown` accepting an id the store holds a record of
      (`clientsStore.listClients()` has no lookup by id); the docblock says what `left` is.
      AC-4, AC-7.
- [ ] 3. `routes/ws/proxy-tunnel/get.js`: the close listener takes `(code, reason)` and logs
      `[tunnel] Proxy disconnected: "<id>" (code <n>, <JSON reason>)`. AC-5.
- [ ] 4. `README.md` (the health route line) states `left`; a changeset for
      `"@torrent-tv/server"` (a plain, short description). AC-6.
- [ ] 5. Remove the `todo` markers of `test/proxy-tunnel-departures.test.js` in the commit
      that makes the tests pass (the unmark patch of the test writer).
- [ ] 6. After release: the `install` job puts the image into infra; the field check
      (AC-14 and AC-15 of the issue) belongs to the coordinator.

## Test plan (server)

Procedure: skill `writing-tests`. Tests are marked `{ todo: "AC-n" }` until the code exists.

### 1. Scope and risk

1. In scope and the tests covering each (all in `test/proxy-tunnel-departures.test.js`):
   1. `services/proxy-tunnel-server.js` (`departed()`, the close listener, `registerConnection`):
      unit cases with a fake socket. AC-1, AC-2, AC-3. High risk: the deploy gate of
      `torrent-tv/infra` trusts `ownStop`; a wrong `true` excuses a proxy the deployment
      dropped, a wrong `false` fails a deployment for a proxy that stopped itself.
   2. `routes/ws/proxy-tunnel/get.js` (the close log line): unit cases through the handler with
      a fake socket. AC-5. Low risk: the main case, an empty reason and an escaped reason.
   3. `routes/api/proxy-clients/health/get.js` (`left` in the answer): two cases on a spawned
      `server.js` with a real `ws` client. AC-4. Medium risk: the field is the interface to infra.
      The bound of `left` by the store's records (`departed(isKnown)` and the route's predicate):
      unit cases of `departed(isKnown)`, one route case with the real store, one spawned case.
      AC-7. Medium risk: the answer is on a public route and the entries must not grow without limit.
   4. The log line on the wire: one spawned case. AC-5.
2. Out of scope:
   1. `routes/ws/proxy-tunnel/get.js` registration and the identity proof: covered by
      `test/proxy-tunnel-identity.test.js`, unchanged. A `k1-` socket that closes before its
      proof is never registered, so it makes no entry; not tested here because the spec
      names no such case and the guard `connections.get(proxyId) === socket` already covers it.
   2. A refused newcomer (an unverified socket against a verified open one): the entry is
      removed "after the refusal check", but no entry can exist while a previous connection
      is open (an entry exists only after the current socket closed and `registerConnection`
      removes it), so the order is not observable.
   3. The size of `departures`: one small entry per distinct proxy id since the process
      started, with no limit by design (spec, "An entry follows the current tunnel").
      Only the absence of an expiry is tested.
   4. The infra readers of `left` (separate change), the proxy and the add-on (unchanged).
   5. AC-6 (specification, README, changeset, `Lint and tests`): checked by commands, not by
      a durable test (a test of the repository's own file list fails after the change is
      archived and the changeset is released).
3. Depth: the own-stop decision and the entry's life get every case of part 3; the log line
   gets three cases; the answer gets the stop, the reconnect and one other close.

### 2. Types and levels

1. Unit (real `createProxyTunnelServer`, fake sockets, no timers except `mock.timers` in one
   case): `node --test test/proxy-tunnel-departures.test.js`. The fake socket follows `ws`:
   `close()` only starts a close, the `close` event follows later and carries the reason as a
   Buffer. The close pairs are those of the issue's facts, not read from the server code.
2. Unit through the route handler `handleWsProxyTunnel` (fake socket, `console.log` mocked):
   the same file. AC-5.
3. Integration on the wire (`server.js` spawned on a free port of 127.0.0.1, `ws` client,
   `fetch`): the same file. AC-4 and AC-5. The lowest level that shows the close frame
   reaching a real `ws` server and the answer of the real route.
4. Checks that are not durable tests (AC-6), run by the reviewer once:
   1. `ls openspec/changes/state-how-each-tunnel-closed/proposal.md openspec/changes/state-how-each-tunnel-closed/tasks.md openspec/changes/state-how-each-tunnel-closed/specs/proxy-pool/spec.md` lists all three.
   2. `grep -n 'left' README.md` finds the line of the health route.
   3. The front matter of a `.changeset/*.md` names `"@torrent-tv/server"`.
   4. `gh pr checks <n> -R torrent-tv/server` shows `Lint and tests` passed.
   5. `node --test test/proxy-choice.test.js` still passes (AC-4).
5. No torrent anywhere: loopback and fakes only (`AGENTS.md`, safety requirement).

### 3. Case coverage

1. AC-1: a proxy that closes with `(1000, "shutdown")`, and another with
   `(1011, "torrent-worker-ended")`, is listed as `{ id, code, ownStop: true }`; a proxy whose
   tunnel is open is not listed; every proxy that has left is listed (two left, one connected).
2. AC-2: `ownStop: false` with the code of the close for `(1006, "")`, `(1001, "going away")`,
   `(1000, "replaced")`, `(1000, "")`, `(1011, "")`, and the server's `closeAll(1012, "server restart")`.
   Strictness, one case each: the code of one own stop with the reason of the other
   (`(1011, "shutdown")`, `(1000, "torrent-worker-ended")`), an own stop's reason with another code
   (`(1006, "shutdown")`, `(1001, "torrent-worker-ended")`), and reasons that differ in case,
   by a suffix, by a prefix or by a trailing space (`"Shutdown"`, `"shutdown now"`,
   `"now shutdown"`, `"torrent-worker-ended "`). Each entry is exactly `{ id, code, ownStop }`,
   so a reason field fails the case.
3. AC-3: a replaced connection makes no entry when it finishes closing (`(1000, "replaced")` as
   the server sent it) nor when it closes later with `(1006, "")`, `(1000, "shutdown")` or
   `(1011, "torrent-worker-ended")`; its late close does not change the entry of the current tunnel;
   a proxy registering again removes its entry, and only its own; a stop followed by a registration
   and a `1006` close shows the `1006`; an entry stays after two years of mocked time with no
   timer, interval or date expiring it.
4. AC-4: on the spawned server a proxy with `x-proxy-id: proxy-1` (and `x-proxy-name`, which
   the store needs to list it) connects: `clients` lists it and `left` is `[]`; after
   `close(1000, "shutdown")` the answer is exactly
   `{ clients: [], left: [{ id: "proxy-1", code: 1000, ownStop: true }] }` and its text has no
   `shutdown`; after it connects again `left` is `[]`. A second case: a connection lost with no
   close frame (`terminate()`) gives `{ id: "proxy-1", code: 1006, ownStop: false }`.
5. AC-5: the log line for `(1000, "shutdown")`, for an empty reason (`(code 1006, "")`) and for a
   reason with a leading space, a quote and line breaks (escaped, one line); on the spawned server
   the output holds `[tunnel] Proxy disconnected: "proxy-1" (code 1000, "shutdown")`.
6. AC-7: `departed(isKnown)` drops the entries `isKnown` does not accept and asks about each id;
   it removes them for good (a later `departed()` does not list them), keeps the accepted ones for
   later calls, removes every unknown entry and not only the first, whatever the closes (also when
   no entry is an own stop); a proxy whose entry was dropped has none when it registers again and
   is listed again by its next close; without a predicate every entry is returned. Route with the
   real store and mocked `Date`: a proxy with a record is listed; after the store's idle limit has
   passed (a year of mocked time) two answers later `left` is `[]` and the tunnel server holds no
   entry. Spawned server: a proxy that sent `x-proxy-name` and one that sent none close with
   `(1000, "shutdown")`; `left` lists only the first. Two of these cases
   ("kept for later calls", "has none when it registers again") describe behaviour that holds before
   the code and are not marked `todo`.
7. Not covered, with the reason: the answer when two server instances serve (a record lives in the
   instance that saw the close; the issue's design 6 states it as a residual); a `closeAll` close
   on a real `ws` socket (the code the server's own close reports depends on the peer's echo, and
   no AC names it); a proxy that has never connected (there is nothing to list).

### 4. Rules and exit

1. Before the code exists every test fails for its AC's reason: `departed()` does not exist
   (AC-1 to AC-3 cases: `the tunnel server has no departed()`; AC-7 cases: `departed` ignores
   the predicate, and the route lists the proxy that sent no name), the log line has no code and
   reason (AC-5 cases: `[tunnel] Proxy disconnected: "proxy-1"` against the expected line), the
   answer has no `left` (AC-4 cases). Command:
   `node --test test/proxy-tunnel-departures.test.js`; each test appears under "failing tests"
   with its `# AC-n`.
2. No real timers in the unit cases (`mock.timers` for the one case that needs time); the wire
   cases poll with `fetch` against 127.0.0.1 for the event they wait for (the listing, the logged
   close) and never wait a fixed time; no network beyond 127.0.0.1; no dependence on order;
   every case has a `timeout` bound as a backstop (5 s unit, 60 s spawned).
3. Test tasks:
   - [x] AC-1 to AC-5 tests written, each failing for its AC's reason, mutation tested (70 of 72
         mutants killed, the 2 others equivalent).
   - [x] AC-7 tests written, six failing for their reason today, mutation tested (the new logic;
         one survivor outside the contract: a predicate result that is truthy but not `true`).
   - [ ] AC-6 checks of part 2.4, run by the reviewer on the pull request.
4. Exit: `npm test` (lint plus every test), run by CI as `Lint and tests`. The test writer ran
   only `node --test test/proxy-tunnel-departures.test.js` and `npm run lint`.
