# Tasks: Remove the proxy display name (server part)

Issue torrent-tv/meta#538. Branch `ttv-538`. The acceptance criteria below are
the server criteria of the issue (AC-3 to AC-7); AC-8 (release order) is in
design.md. The proxy change releases after this one. Lines are those of the
checkout this change was written against (found with `grep -n`).

- [ ] 1. `routes/ws/proxy-tunnel/get.js:83-92`: remove `encodedName`, the
      `if (encodedName)` condition and the `decodeURIComponent` block; call
      `clientsStore.upsertClient({ id: trimmedProxyId, baseUrl: headerOf(req, "x-proxy-base-url") })`
      unconditionally, before the `Proxy connected` log line, inside `register`
      (so a `k1-` id is stored only after its proof). AC-3, AC-4.
- [ ] 2. `store/proxy-clients-store.js`: remove `name` from the typedef
      (line 18), from `upsertClient` (typedef line 31, `@param` line 61,
      signature line 64, the record at line 70) and from `setReachability` (the
      record at line 100); the comment at line 89 says `fills in baseUrl`. AC-5.
- [ ] 3. `services/proxy-candidates.js:46`: remove `name: client.name`;
      `services/proxy-choice.js:16`: remove `@property {string} name` from the
      `Candidate` typedef. AC-5.
- [ ] 4. `routes/api/proxy-clients/get.js:6,11`: remove `name` from the
      `toClientSummary` return type and object;
      `routes/api/proxy-clients/can-serve/post.js:53,64`: remove `name` from
      both answers. (`choose` and `health` take it from `proxyCandidates`, task
      3.) AC-5.
- [ ] 5. `routes/api/proxy-clients/register/post.js:29,38`: read `{ id, baseUrl }`
      only and answer `{ client: { id } }`; the 400 checks stay; the docblock
      says the body's other fields are ignored. AC-5.
- [ ] 6. `public/components/proxy-selector/proxy-selector.js`: remove `name`
      from the `ChosenProxy` typedef (line 23); the warning at line 152 names
      `chosen.id`; line 199 `onConnecting(chosen.id)`; the two `@param` types at
      lines 115 and 161 say `proxyId`. AC-6.
- [ ] 7. `public/components/loading/loading.js`: `proxyName` becomes `proxyId` in
      the typedef (line 70), the `@param` (line 3755), the `onConnecting`
      parameter and its three uses (lines 4011-4015) and the wait-trace field
      (line 4057, `proxyId: record.announced ?? null`); the text of lines 72 and
      3911-3921 says the proxy id. AC-6.
- [ ] 8. `README.md:115`: remove "(when it sends `x-proxy-name`)" from the
      identity proof bullet; a changeset for `"@torrent-tv/server"` (a plain,
      short description). AC-3, AC-5.
- [x] 9. The open change `openspec/changes/proxy-identity`, in place: `design.md:44-45`
      (`upsertClient` with the base URL from the header, "only now", without
      "and only when `x-proxy-name` is set, as today"); `design.md:103-104`
      (the route answers `200 { client: { id } }` with the `id` of the body);
      `proposal.md:36`; `tasks.md:19`, `tasks.md:64` ("stores name and base URL"
      becomes "stores the base URL"), `tasks.md:102`;
      `specs/proxy-identity/spec.md:151,154-155` (the answer is
      `200 { client: { id } }`; the posted name is ignored). AC-7.
- [x] 10. The delta spec `specs/proxy-pool/spec.md` of this change; at archive it
      updates `openspec/specs/proxy-pool/spec.md:61-98` (the requirement
      "`left` lists only the proxies the pool knows by record", which ties a
      record to `x-proxy-name` at line 68 and in the scenarios at lines 74-80).
      AC-7.
- [ ] 11. The test writer, in the test commit (the implementer edits no test):
      the tests that name the header or the field `name`:
      `test/server-handover.test.js:72`, `test/proxy-choice.test.js:18,82`,
      `test/proxy-clients-store.test.js:7,19,21`,
      `test/proxy-clients-register.test.js:42-75` (the answer is
      `{ client: { id } }`), `test/proxy-tunnel-departures.test.js:265,342-345`
      (the case "a proxy that sent no name is not in `left`" becomes the
      reverse), `test/proxy-tunnel-identity.test.js:72,126`; new cases for AC-3,
      AC-4 and AC-5 (design.md decisions 1 to 3).
- [ ] 12. After the release: the `install` job puts the image into infra; only
      then the proxy change may be released.

## Acceptance criteria

1. AC-3: a proxy that connects without `x-proxy-name` (a legacy id, and a `k1-`
   id after its proof) is stored, listed in `GET /api/proxy-clients` and can be
   chosen by `POST /api/proxy-clients/choose`.
2. AC-4: a proxy that still sends `x-proxy-name` is handled exactly like one
   that does not; the header is ignored.
3. AC-5: the proxy record has no `name`; the answers of
   `GET /api/proxy-clients`, `POST /api/proxy-clients/can-serve`,
   `POST /api/proxy-clients/choose` and `POST /api/proxy-clients/register` carry
   no `name` (nor does each entry of `clients` of the health answer); the
   register route still accepts a body with `name` and answers 200.
4. AC-6: the console warning in `proxy-selector.js` names the proxy by `id`;
   `onConnecting` and the log field in `loading.js` carry the id (`proxyId`).
5. AC-7: the open changes and main specs of this repository that mention the
   name are updated (tasks 9 and 10).

## Test plan (server)

Procedure: skill `writing-tests`. Tests that must fail before the code are
marked `{ todo: "AC-n" }` until the code exists. The browser app has no DOM
test here; AC-6 is checked through the proxy selector module (below).

### 1. Scope and risk

1. In scope and the tests covering each:
   1. `routes/ws/proxy-tunnel/get.js` (store after the checks, header
      ignored): `test/proxy-registry-without-name.test.js` (AC-3, AC-4, AC-5),
      `test/proxy-tunnel-identity.test.js` (a `k1-` id with no name, stored only
      after its proof), `test/proxy-tunnel-departures.test.js` (`left`),
      `test/proxy-choice.test.js` (real `server.js`, a proxy that sends no name
      is chosen). High risk (it decides which proxies exist).
   2. `store/proxy-clients-store.js`: `test/proxy-clients-store.test.js`
      (the record keys, `setReachability`). AC-5. Medium risk.
   3. `services/proxy-candidates.js`, `routes/api/proxy-clients/get.js`,
      `can-serve/post.js`, `health/get.js`, `choose/post.js`:
      `test/proxy-registry-without-name.test.js`, one test per answer. AC-5.
   4. `routes/api/proxy-clients/register/post.js`:
      `test/proxy-clients-register.test.js`. AC-5. Low risk: the answer, the
      two 400 cases.
   5. `public/components/proxy-selector/proxy-selector.js`:
      `test/proxy-selector.test.js` (`onConnecting` argument, console warning).
      AC-6. Low risk.
   6. Handover of a proxy between two real processes:
      `test/server-handover.test.js` (the listed proxy has no name). AC-5.
2. Out of scope: `public/components/loading/loading.js` (`proxyName` to
   `proxyId`): no test names it and it needs a DOM and the whole viewer state;
   the rename is checked by the AC-6 test of the selector (the argument
   `onConnecting` receives) and by `npm test` lint. `README.md` and the
   changeset (text). AC-7 and AC-8 (specs, release order). The proxy
   repository.
3. Depth: the tunnel route gets every case of part 3; the store, the routes
   and the selector get the main positive case and one negative.

### 2. Types and levels

1. Integration (real tunnel route, tunnel server, store and the five proxy
   routes over Fastify `inject()`, a fake proxy socket, mocked `Date`):
   `node --test test/proxy-registry-without-name.test.js`.
2. Integration (store with the real route, fake socket):
   `node --test test/proxy-tunnel-identity.test.js`,
   `node --test test/proxy-tunnel-departures.test.js` (this one also runs a real
   server and a real WebSocket on `127.0.0.1`).
3. Unit: `node --test test/proxy-clients-store.test.js`,
   `node --test test/proxy-clients-register.test.js`,
   `node --test test/proxy-selector.test.js` (the peer connection and `fetch`
   replaced).
4. Integration with real processes on `127.0.0.1`:
   `node --test test/proxy-choice.test.js`,
   `node --test test/server-handover.test.js`.
5. End to end: none; the field check belongs to the proxy change.

### 3. Case coverage

1. AC-3: a legacy id that sends no name is stored with its id and base URL,
   listed by `GET /api/proxy-clients`, in `clients` of the health answer, and
   chosen by `choose`; through `server.js` it is chosen after a waiting choice
   resumes; a `k1-` id that sends no name is not stored and not listed before
   its proof, and stored and listed after it; with a wrong proof it is not
   stored; in the pool answer `left` it is listed like a proxy that sent a name.
2. AC-4: a proxy that sends a name, a name that is not valid percent-encoding,
   or an empty name leaves the same records and the same four answers (list,
   health, choose, can-serve) as one that sends none, compared with a fixed
   clock.
3. AC-5: the record keys are `id`, `baseUrl`, `createdAt`, `lastSeenAt`,
   `endpoint`, `reachable`, `lastProbedAt`; the record that `setReachability`
   makes, before or after the proxy was stored, has no `name` and keeps the
   base URL; no `name` in the entries of `GET /api/proxy-clients`, of `clients`
   of the health answer, of `chosen` and every candidate of `choose`, of each
   proxy of `can-serve`; the register route answers `200 { client: { id } }`
   for a body with `name`, writes nothing, leaves a connected proxy's record
   as it was, and still answers 400 without `id` and without `baseUrl`; after
   a handover the new process lists the proxy with no name.
4. AC-6: `onConnecting` is called with the id of the chosen proxy; the warning
   for a failed connection reads `could not connect to <id>;`.
5. Not covered, with the reason: a `name` in the body of `can-serve` or
   `choose` (the routes never read it); `loading.js` (part 1, item 2).

### 4. Rules and exit

1. Every `todo` test fails now for the AC's reason: a stored proxy missing
   (`[]`, `undefined`, 0 of 1), a `name` present (`true` for `"name" in`), the
   answer holding `name`, `upsertClient` called without a name throwing on
   `name.trim()`, the selector naming `undefined`. Run
   `node --test test/<file>.test.js` for each file of part 2.
2. Tests are deterministic: the clock is mocked where records are compared;
   the real-process tests wait for the events they are about and carry
   `timeout` as a backstop.
3. Exit: `npm test` (lint and every test) exits 0 before and after the code.
