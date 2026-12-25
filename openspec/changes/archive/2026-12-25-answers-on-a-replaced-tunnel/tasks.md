# Tasks: answers-on-a-replaced-tunnel (torrent-tv/meta#574, criterion 2.6, part 2, server)

Branch `fix/ttv-574-entry-checks`, on `f7ac197`. Proposal: `proposal.md`; delta:
`specs/proxy-pool/spec.md`, `specs/proxy-reachability/spec.md`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-2.6 | The requirements of the two deltas. | `test/proxy-tunnel-replaced.test.js`, `test/reachability-current-check.test.js` |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change, the test plan below and the AC-2.6 cases marked `todo`.
2. [x] Implementer (fresh, from the test commit): `services/proxy-tunnel-server.js`, `services/reachability-prober.js`; one changeset (`fix`); this change archived in the commit.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

### 1. Scope and risk

1. Files in scope: `services/proxy-tunnel-server.js`, covered by `test/proxy-tunnel-replaced.test.js`;
   `services/reachability-prober.js` (which result is stored), covered by `test/reachability-current-check.test.js`.
2. Files out of scope: `services/signal-hub.js` (it receives only what the tunnel server gives on);
   the close of a replaced connection (`test/proxy-tunnel-departures.test.js`).
3. Depth: the order of two connections, high: each kind of message that changes something, on each side of the replacement. Torrent startup: none, the server has no torrent code.

### 2. Types, levels and commands

All `node:test`.

- Unit, the real tunnel server with fake sockets, and two cases with `server.js` as a child process and `ws` clients on 127.0.0.1:
  `node --test test/proxy-tunnel-replaced.test.js`
- Integration of the real tunnel server, prober and store with fake sockets and a fake `fetch` whose answers the test holds back:
  `node --test test/reachability-current-check.test.js`
- Full pass/fail command: `npm test`

### 3. Case coverage

- Positive: a signal and an answer on the earlier connection, for a question asked on either; an offer and a question answered after
  the replacement, on the wire; the same message on the newer connection is taken; what was known before stays until then; the result of a check that is
  still current, after a refused address too, and of a round after a new connection.
- Negative: a state, an address and an `rtt-echo` on the earlier connection, and that they write no line; a connection that closes with a question open;
  a check that ends after a newer connection, a close or another address, after a report and in a round.
- Boundary: the newer connection has said nothing yet; it has already closed; three connections; a question asked before and after the
  replacement; one connection closes and a question asked on the other stays open.
- Not covered: a `ping` on the earlier connection (it changes nothing); whether a wrong message on it writes its line.

### 4. Rules and exit

- Every case that failed before its code was marked `todo`, each for the behaviour in its name. The other
  cases hold before it too and show what must stay.
- No real timer; `setInterval` is mocked for the round. In the cases on the wire the earlier client does not read while the newer one connects, so its message comes before its close;
  the end of its connection shows that the server has read it. No case connects outside 127.0.0.1.
- Exit: `npm test` exits 0 before and after the implementer's commit.
