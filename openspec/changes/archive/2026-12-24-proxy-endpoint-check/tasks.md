# Tasks: proxy-endpoint-check (torrent-tv/meta#574, criterion 2.5, server)

Branch `fix/ttv-574-endpoint-check`, from `origin/main` 0350212. Proposal: `proposal.md`; delta:
`specs/proxy-reachability/spec.md`, `specs/websocket-messages/spec.md`, `specs/proxy-pool/spec.md`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-2.5 | The requirements of `proxy-reachability` and `websocket-messages`. | `test/proxy-endpoint-check.test.js`, `test/proxy-endpoint-check-wire.test.js`, `test/websocket-messages.test.js`, `test/hold-offer-until-proxy-connects.test.js` |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change, the test plan below and the AC-2.5 cases marked `todo`.
2. [x] Implementer (fresh, from the test commit): `services/proxy-tunnel-server.js`, `services/reachability-prober.js`,
       `services/signal-hub.js`, `routes/ws/browser-signal/get.js`, `server.js`; one changeset (`fix`); this change archived in the commit.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

### 1. Scope and risk

1. Files in scope: `services/proxy-tunnel-server.js` (the `proxy-endpoint` message) and `services/reachability-prober.js`
   (`probe`, the periodic round), covered by `test/proxy-endpoint-check.test.js`; the wiring in `server.js`, covered by
   `test/proxy-endpoint-check-wire.test.js`.
   The size limit of every WebSocket route (`server.js`): `test/websocket-messages.test.js`.
   Every message of the tunnel (`services/proxy-tunnel-server.js`) and of the page's socket (`services/signal-hub.js`,
   `routes/ws/browser-signal/get.js`), and what is read later from what they store (`services/proxy-candidates.js`):
   `test/websocket-messages.test.js`; an offer's `connectionId` also in `test/hold-offer-until-proxy-connects.test.js`.
2. Files out of scope: `services/proxy-identity-proof.js` (the proof itself); `store/proxy-clients-store.js` (not part of the change, `test/proxy-clients-store.test.js`);
   `services/proxy-choice.js` (reads `reachable`, not part of the change).
3. Depth: external input and the choice of the address connected to, high: every scenario, the first and last address of each
   range and the public ones beside them. Logging, medium: the exact line, once for each connection. Torrent startup: none,
   the server has no torrent code.

### 2. Types, levels and commands

All `node:test`.

- Integration of the real tunnel server, prober and store, with a fake proxy socket and a fake `fetch`:
  `node --test test/proxy-endpoint-check.test.js`
- `server.js` as a child process on 127.0.0.1 with a `ws` client as the proxy: `node --test test/proxy-endpoint-check-wire.test.js`.
  The child's store is wrapped by a preloaded module: it prints each result, and fails for one proxy id.
- The messages of both sockets, unit cases with fake sockets and `server.js` as a child process in one file:
  `node --test test/websocket-messages.test.js`
- Full pass/fail command: `npm test`

| Requirement | Cases | What they show |
|---|---|---|
| `proxy-reachability` 1, the form | 61 and 4 on the wire | an address in the form is stored with its three fields; any other is dropped with one line, a zone included |
| `proxy-reachability` 2, public only | 14 and 1 on the wire | a public address is requested with no redirect followed; any other is recorded as not reachable with no request |
| `proxy-reachability` 3, a failing check | 2 and 1 on the wire | each failure is logged; the other proxies are checked in that round and the next |
| `websocket-messages` 1, the fields | 70 and 6 on the wire; 1 in `test/hold-offer-until-proxy-connects.test.js` | a valid message is taken; one with a wrong field has no effect and one line |
| `websocket-messages` 2, the size | 15 on the wire | 262,144 bytes are taken and 262,145 close the socket, on each of the four sockets, whole and in fragments; with compression offered |

### 3. Case coverage

- Positive: a valid address, with other fields beside the three; public IPv4 and IPv6; no external IP; UDP.
- Negative: each field missing, of another type and with a text or number that is not accepted; no object; a result that cannot
  be stored, after a report and in a round.
- Boundary: ports 0, 1, 65535 and 65536; the first and last address of the ranges and their public neighbours; a second dropped
  address on one connection, after a valid one, on another connection; an IPv6 zone, short and of 10,000 characters.
- Messages: each field of the table in `specs/websocket-messages/spec.md` absent, null, true, a number, an object whose
  `valueOf` and `toString` are no functions, an array and a text of 100 000 characters, less the ones it accepts; numbers that
  are not finite; texts that are no JSON object; unknown types, at 64 and 65 characters; fields nested too deep to be written.
  All values are listed, none is random.
- Size: 262,144 and 262,145 bytes, filled with characters of two bytes, so that a count of characters is told from a count of
  bytes. No case sends more than that in one message.
- Not covered: two fields not accepted at once (the specification does not say which one the line names); a real public address
  (no test connects outside 127.0.0.1).

### 4. Rules and exit

- No real timer: `setInterval` is mocked for the round. The wire cases wait for a reply, an output line or the end of the child;
  `timeout` is a backstop only.
- No case connects outside 127.0.0.1.
- Exit: `npm test` exits 0 before and after the implementer's commit.
