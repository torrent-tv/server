# Tasks: The server states who closed each proxy tunnel

Issue torrent-tv/meta#522 (server part, Plan 3). Branch `feat/ttv-522-state-who-closed`.
Acceptance criteria AC-16 to AC-21 are the Server criteria of Plan 3; AC-31 is the field
check of the coordinator. The infra change reads `cause` and merges after this one is live.

- [ ] 1. `services/proxy-tunnel-server.js`: `causeOf(socket, code, reason)`, a `WeakSet` of
      sockets this process closes (filled by `closeAll`, the replacement and the refusal
      before they call `close`), `departures` with `{ code, cause }`,
      the log line (with `memFree`, read before the state is deleted) in the close listener of
      every socket given to `registerConnection`, `adoptDeparted(entries)` with adopted entries
      kept apart, `departed(isKnown)` returning own (bounded) and adopted entries, the typedef.
      AC-16, AC-17, AC-19, AC-20.
- [ ] 2. `services/instance-role.js`: the option `isKnownProxy`; `serve` carries
      `departed` from `tunnelServer.departed(isKnownProxy)` without the adopted entries; on
      `serve` the new instance calls `tunnelServer.adoptDeparted(message.departed)` before it
      serves. AC-20.
- [ ] 3. `server.js`: the role's `isKnownProxy` (the record test of the health route). AC-20.
- [ ] 4. `routes/api/proxy-clients/health/get.js` docblock; `routes/ws/proxy-tunnel/get.js` loses
      its close listener; `README.md` (the health route line) states `cause`; a changeset for
      `"@torrent-tv/server"` (minor, plain text). AC-21.
- [ ] 5. Remove the `todo` markers of the three test files in the commit that makes them pass
      (the unmark patch of the test writer).
- [ ] 6. After release: the `install` job puts the image into infra; the field checks (AC-31 and
      the kill of AC-32) belong to the coordinator.

## Test plan (server)

Procedure: skill `writing-tests`. Tests are marked `{ todo: "AC-n" }` until the code exists.

### 1. Scope and risk

1. In scope and the tests covering each:
   1. `services/proxy-tunnel-server.js` (`causeOf`, `departed`, the close listener, the log line,
      `adoptDeparted`): unit cases with a fake socket, `test/proxy-tunnel-departures.test.js`.
      AC-16, AC-17, AC-19, AC-20. High risk: infra excuses a missing proxy on `cause`; a wrong
      `proxy` or `lost` hides a drop the deployment caused, a wrong `server` fails a deployment
      for a proxy that left by itself.
   2. `services/instance-role.js` (`serve` with `departed`, the adoption): fake tunnel servers
      and real ones with fake sockets, `test/instance-role.test.js`. AC-20. High risk: the carry
      is the only way the evidence reaches the instance that serves.
   3. The handover between two spawned processes: `test/server-handover.test.js`. AC-20.
   4. `routes/api/proxy-clients/health/get.js` (`left`) and the log line on the wire: spawned
      `server.js`, `test/proxy-tunnel-departures.test.js`. AC-18, AC-19. Medium risk.
   5. `routes/ws/proxy-tunnel/get.js` (the close listener is removed): the log cases through the
      handler count exactly one line per close. AC-19.
2. Out of scope:
   1. `server.js` wiring of `isKnownProxy`: only through the spawned cases (the predicate by the
      health route case and by the carry cases with a predicate).
   2. The infra readers of `cause`, the proxy and the add-on.
   3. AC-21 (specification, README, changeset, `Lint and tests`, changed files) and the
      grep for the old field name: commands, not durable tests (a test of the repository's
      own file list fails once the change is archived).
   4. A refused newcomer when an entry exists: no entry can exist while a previous connection is
      open, so the order of removal and refusal is not observable.
3. Depth: `cause` and the entry's life get every case of part 3; the log line gets every shape of
   `memFree`; the carry gets the positive case, the skip cases, the validation table and the
   chain to a further instance.

### 2. Types and levels

1. Unit (real `createProxyTunnelServer`, fake sockets that, like `ws`, emit `close` later with the
   reason as a Buffer): `node --test test/proxy-tunnel-departures.test.js`.
2. Integration, handler: the same file, `handleWsProxyTunnel` and `handleApiProxyClientsHealthGet`
   with the real store and tunnel server and a fake socket; `mock.timers` for `Date`/timers.
3. Integration, roles: `node --test test/instance-role.test.js`. The role of the old instance and of
   the new one are real, connected by a real `ws` server on 127.0.0.1; tunnel servers are fakes
   (`fakeServer()` gains `departed` and `adoptDeparted`) for what the role sends and calls, and
   real `createProxyTunnelServer()` with fake sockets for what ends up listed. A scripted old
   instance sends `serve` messages of any shape.
4. End to end: spawned `server.js` on a free loopback port with a `ws` client
   (`test/proxy-tunnel-departures.test.js`) and two spawned slots (`test/server-handover.test.js`).
5. Checks for the reviewer once (AC-21): `ls openspec/changes/state-who-closed-each-tunnel/{proposal.md,tasks.md,specs/proxy-pool/spec.md}`;
   `proposal.md` names the archived change; `grep -n cause README.md` finds the health route line;
   the changeset names `"@torrent-tv/server"`; the grep of AC-17 for the old field prints nothing;
   `gh pr checks`; `gh pr diff --name-only`; `node --test test/proxy-choice.test.js` still passes (AC-18).
6. No torrent anywhere: loopback and fakes only.

### 3. Case coverage

1. AC-16: the two own stops are `proxy`; each of the 13 other pairs is `lost` with its code
   (a peer's `(1000, "replaced")` included); `closeAll(1012, "server restart")` is `server`, and
   stays `server` when the proxy's own close, or 1006, ends it. Entries
   are exactly `{ id, code, cause }`.
2. AC-17: a replaced socket closing (`(1000, "replaced")` as sent, then 1006, `shutdown`,
   `torrent-worker-ended`) makes no entry and does not change the current one; a refused socket
   makes none; registering again removes the proxy's own entry only; a stop, a registration and a
   1006 show `lost` 1006; an entry stays through two years of mocked time; `departed(isKnown)`
   drops what the predicate does not know (asks about each id, removes for good, removes every one,
   keeps the known, none without a predicate, a dropped proxy is listed again by its next close);
   the route frees the entry once the store forgot the proxy.
3. AC-18: spawned: `close(1000, "shutdown")` gives `{ clients: [], left: [{ id, code: 1000, cause: "proxy" }] }`
   with no `shutdown` in the text, and reconnecting empties `left`; `terminate()` gives `lost` 1006;
   a nameless tunnel is not in `left`.
4. AC-19: the line for an own stop, for no state, for a reason with quote and line breaks (escaped, one
   line, exactly one line per close); `memFree` when the last state carried a finite number (the later
   of two; zero); none for a string, null, `1e999`, a boolean, an object or no `memFree`; `cause server`
   for a replaced socket and a refused socket; on the wire
   `(code 1000, "shutdown", cause proxy)`.
5. AC-20: roles: the `serve` message carries the old instance's entries accepted by `isKnownProxy`
   and no others; the new instance adopts before it serves; a proxy that left the old instance during
   the handover is listed after the new instance serves; one that arrived is not; an adopted entry goes
   when the proxy registers at the new instance; the chain to a further instance carries own entries and
   not adopted ones; a scripted `serve` with valid and malformed entries adopts the valid ones; a
   `departed` that is a string, object, number or null adopts nothing; `serve` without `departed` adopts
   nothing. Tunnel server: adopted entries keep only three keys, skip a connected proxy and a proxy with an
   own entry, are not pruned by the predicate (own ones are), end on registration, are replaced by the
   proxy's own later close; 16 malformed shapes and 6 non-array arguments adopt nothing and do not throw.
   Two processes: the fake proxy terminates at `server-moving`; slot b serves with
   `{ clients: [], left: [{ id: "proxy-1", code: 1006, cause: "lost" }] }`.
6. Not covered, with the reason: an entry with an empty-string id (the plan says "string id"); the
   `memFree` of a replaced old socket (the plan names no value); `cause` for a malformed frame closed by
   `ws` itself (it is a peer close to the server: `lost`, covered by the 1006 and other codes);
   a handover while the old instance's own record test rejects (covered with a predicate).

### 4. Rules and exit

1. Existing cases changed (every assertion on the old boolean becomes `cause`): the 13 `OTHER_CLOSES`
   cases and the two own-stop cases (`lost`, `proxy`); `closeAll(1012)` (`server`); the late replaced
   close, the stop-registration-1006 case, the registration cases and every `departed(isKnown)` case
   (literals only); the wire cases (answer shape); the log cases (the text gains `cause`). Each is
   marked `todo` with the AC it checks and fails today because the entry has the old field or the line
   has no cause. Cases that hold today and are kept unmarked: a proxy whose tunnel is open is not
   listed; a replaced connection makes no entry (four cases); a refused newcomer makes no entry;
   `serve` with no `departed` or a malformed `departed` adopts nothing (five cases).
2. Before the code exists every marked test fails for its AC's reason: the entry has the old field
   instead of `cause`; `adoptDeparted` does not exist; the new instance lists nothing at the handover
   (`left: []` instead of the entry); the log line has no `, cause <c>`. Commands:
   `node --test test/proxy-tunnel-departures.test.js test/instance-role.test.js test/server-handover.test.js`;
   each marked test appears under "failing tests" with its `# AC-n`.
3. No real timers in the unit cases (`mock.timers`); the spawned cases wait for the event they are about
   (listing, logged close, state of a slot) and never a fixed time; no network beyond 127.0.0.1; no
   dependence on order; every case has a `timeout` backstop (5 s unit, 60 s spawned).
4. Test tasks:
   - [x] AC-16 to AC-20 tests written, marked `todo` where they fail today for the AC's reason, mutation
         tested.
   - [ ] AC-21 checks of part 2.5, run by the reviewer on the pull request.
5. Exit: `npm test` (lint plus every test), run by CI as `Lint and tests`. The test writer ran only the
   three files above and `npm run lint`.
