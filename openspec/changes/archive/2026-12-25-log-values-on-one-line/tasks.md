# Tasks: log-values-on-one-line (torrent-tv/meta#574, criterion 2.6, part 3, server)

Branch `fix/ttv-574-entry-checks`, on `f7ac197`. Proposal: `proposal.md`; delta: `specs/log-lines/spec.md`.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-2.6 | The requirements of `specs/log-lines/spec.md`. | `test/log-line-values.test.js` |

## Tasks

1. [x] Test writer (skill `writing-tests`): this change, the test plan below and the AC-2.6 cases marked `todo`.
2. [x] Implementer (fresh, from the test commit): `routes/api/client-logs/post.js`,
       `routes/api/proxy-clients/choose/post.js`, `routes/ws/proxy-tunnel/get.js`, `services/proxy-tunnel-server.js`,
       `services/reachability-prober.js`; one changeset (`fix`); this change archived in the commit.
3. [ ] Reviewer: one reviewer, every lens.
4. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

### 1. Scope and risk

1. Files in scope: the files of the implementer's task above, all covered by `test/log-line-values.test.js`.
2. Files out of scope: the calls the table in `proposal.md` lists as cut and escaped: `services/websocket-messages.js`
   (`test/websocket-messages.test.js`), `routes/ws/browser-signal/get.js` (`test/hold-offer-until-proxy-connects.test.js`),
   `services/metadata/provider-diagnostics.js` (`test/provider-diagnostics.test.js`).
3. Depth: the exact text of each line that changes, medium. Torrent startup: none, the server has no torrent code.

### 2. Types, levels and commands

All `node:test`.

- Unit, the real routes and services with fake sockets, replies and `fetch`: `node --test test/log-line-values.test.js`
- Full pass/fail command: `npm test`

### 3. Case coverage

- Positive: an ordinary page line; quotes, backslashes and letters of other languages in it; an ordinary error of a page.
- Negative: line breaks and other control characters in each field of a page's line; line breaks and quotes in an id and an error; no error.
- Boundary: the first and last control characters; each field, the error and a proxy id at its length and one character more.
- Not covered: values of another type in a page's line (they are treated as absent, as before).

### 4. Rules and exit

- 10 cases are marked `todo` and fail before the code, each for the behaviour in its name. The other 11 hold before it too: they show that a page's line stays readable and what its other fields already do.
- `Date.now` and `setTimeout` are mocked where a line or a case holds a time. No case connects to anything.
- Exit: `npm test` exits 0 before and after the implementer's commit.
