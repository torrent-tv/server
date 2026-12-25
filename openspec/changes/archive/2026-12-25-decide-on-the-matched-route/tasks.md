# Tasks: decide-on-the-matched-route (torrent-tv/meta#574, criterion 2.6, part 1, server)

Branch `fix/ttv-574-entry-checks`, on `f7ac197`. Proposal: `proposal.md`; delta: `specs/server-handover/spec.md`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-2.6 | The requirements of `specs/server-handover/spec.md`. | `test/handover-route.test.js`, `test/instance-role.test.js` |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change, the test plan below and the AC-2.6 cases marked `todo`.
2. [x] Implementer (fresh, from the test commit): `server.js`, `services/instance-role.js`; one changeset (`fix`); this change archived in the commit.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

### 1. Scope and risk

1. Files in scope: the `onRequest` hook in `server.js`, covered by `test/handover-route.test.js`; `services/instance-role.js`, covered by
   `test/instance-role.test.js`. `test/server-handover.test.js` runs a whole handover of two instances and stays as it is.
2. Files out of scope: `services/websocket-messages.js` (`test/websocket-messages.test.js`); nginx (repository `infra`).
3. Depth: who reaches the handover, and its messages, high: every scenario, every way to write the path. Log lines, medium. Torrent startup: none, the server has no torrent code.

### 2. Types, levels and commands

All `node:test`.

- `server.js` as a child process on 127.0.0.1, the request target sent as it stands, a WebSocket server of the test as the peer:
  `node --test test/handover-route.test.js`
- Unit, the real role with fake sockets: `node --test test/instance-role.test.js`
- Full pass/fail command: `npm test`

### 3. Case coverage

- Positive: the peer that connects directly; health in standby; a tunnel while taking over; each of the six states from the peer; `take-over`
  without a slot.
- Negative: a forwarded request, by each of the two headers; an instance without a peer; a tunnel while handing over; texts that are no
  message; unknown types; each field absent, null, true, a number, an object whose `toString` is no function, and an array;
  a peer that goes away after a dropped `state`.
- Boundary: one encoded character at the start and at the end, all of them, both cases of hex digits, before `?` and `#`, in the absolute
  form with `http` and `https`; the paths the router does not accept; a second dropped message on one connection and the first on another;
  a `slot` and a `version` over 64 characters.
- Not covered: each header together with each state; a request of another method.

### 4. Rules and exit

- 18 cases are marked `todo` and fail before the code, each for the behaviour in its name. The other new ones hold before it too: they show what must stay (the direct peer, the paths the router does not accept, the messages that are
  taken).
- No real timer: a case waits for a reply or an output line; `timeout` is a backstop only. No case connects outside 127.0.0.1.
- Exit: `npm test` exits 0 before and after the implementer's commit.
