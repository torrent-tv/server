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
