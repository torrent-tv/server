# Tasks: The server registers a proxy only after it proves its key (server side)

Issue torrent-tv/meta#475. Each step is one commit that builds and passes
`npm test`; design.md is normative. The test writer adds the test plan. Merges
after the add-on release carrying the new proxy.

- [ ] 1. `services/proxy-identity-proof.js`: `makeNonce`, `proofText`,
      `idOfPublicKey`, `verifyProof`, `isKeyId` (new, not yet used). AC-4.
- [ ] 2. `services/proxy-tunnel-server.js`: `registerConnection` option
      `verified`, replacement rule, replaced-connection log line. AC-3, AC-5
      (legacy cannot replace).
- [ ] 3. `routes/ws/proxy-tunnel/get.js`: challenge, proof wait with
      `IDENTITY_PROOF_TIMEOUT_MS`, legacy path, registration after proof. AC-2,
      AC-3, AC-4, AC-5.
- [ ] 3a. `routes/ws/proxy-tunnel/get.js` and `server.js`: one function judges
      `SERVER_PUBLIC_HOST` (unset, invalid, host); the refusal and the startup
      warning say "invalid" and quote the value. AC-4.
- [ ] 4. `routes/api/proxy-clients/register/post.js` and `server.js:196`: the
      route writes nothing and echoes `{ client: { id, name } }`. AC-7.
- [ ] 5. `README.md` (register route and tunnel description), changeset
      (`.changeset/*.md`, a plain description, simple and as short as possible) for `CHANGELOG.md`.
- [ ] 6. After release: field check on the Home Assistant host (AC-9).

## Test plan (server)

Procedure: skill `writing-tests`. Tests are marked `{ todo: "AC-n" }` until the
code exists.

### 1. Scope and risk

1. In scope and the tests covering each:
   1. `routes/ws/proxy-tunnel/get.js` (challenge, proof, timer, legacy path):
      `test/proxy-tunnel-identity.test.js`. AC-2, AC-3, AC-4, AC-5. High risk
      (authentication of a proxy).
   2. `services/proxy-tunnel-server.js` `registerConnection` (replacement
      rule): the same file, service-level cases. AC-3, AC-5. High risk.
   3. `routes/api/proxy-clients/register/post.js`:
      `test/proxy-clients-register.test.js`. AC-7 (server part). Low risk: the
      main case and the 400 case.
   4. `services/proxy-identity-proof.js` is covered through the route tests
      (every proof shape the route can receive); it has no test file of its
      own, so the tests stay independent of its function names.
2. Out of scope: `server.js` wiring (checked by the route tests calling the
   handlers with the same dependencies); the proxy side and AC-1, AC-6, AC-8
   (proxy repository); AC-9 (field check); `utils/token.js` (unchanged).
3. Depth: the proof check and replacement rule get every case of part 3 below;
   the register route gets one positive group and one negative.

### 2. Types and levels

1. Integration (real `createProxyTunnelServer`, real `createProxyClientsStore`,
   real route handlers, a fake proxy socket, mocked `setTimeout`):
   `node --test test/proxy-tunnel-identity.test.js`.
2. Integration (Fastify `inject()` over the register and list routes):
   `node --test test/proxy-clients-register.test.js`.
3. Unit (`registerConnection` with fake sockets), in the first file.
4. Proofs are made with `crypto.generateKeyPairSync("ed25519")` and the exact
   text and id of issue meta#475 "How" 1-2, independent of the server code.
5. End to end: AC-9 only, on the Home Assistant host.

### 3. Case coverage

1. AC-2: no listing, no stored record, no relayed signal in either direction
   before the proof; a valid proof lists the proxy, stores name and base URL,
   and signals flow both ways; the challenge is 32 random bytes in base64url;
   a `proxy-state` sent before the proof is neither stored nor relayed, the
   connection stays open, and a valid proof after it registers the proxy; a
   socket closed before its proof, or refused, logs no "connected" or
   "disconnected" line for its id; request values in log lines are written with
   `JSON.stringify`.
2. AC-3: another key with the id of a verified proxy: newcomer closed 1008
   `identity proof failed`, first stays open and receives signals; key of one
   id presented for another id; same key reconnecting replaces as `replaced`;
   the replaced-connection line (AC-3): exact text for verified over verified,
   verified over unverified and unverified over unverified; `JSON.stringify` of
   an id with a quote and a newline; no line for a refused unverified newcomer,
   for a first connection or for a closed previous one; once on the route for a
   reconnect of the same key.
3. AC-4: signature over another host, another nonce, a nonce of another
   connection; the host is the injected `publicHost` (the `SERVER_PUBLIC_HOST`
   dependency of the route): a proof over the request's own `Host`
   (`evil.example`) is refused and a verified connection stays; a mixed-case
   `publicHost` is compared in lower case; the port of `publicHost` is part of
   the text; the request's `Host` header, missing or not, does not matter; an
   unset or empty `publicHost` refuses a valid `k1-` proof and still accepts a
   legacy id; an invalid `publicHost` (path, user info, scheme, inner whitespace,
   newline, `[`) refuses a valid proof over the host part and logs one warning
   `SERVER_PUBLIC_HOST is invalid: <JSON.stringify(value)>` and never "is not
   set"; the startup warning is not tested here (`server.js` is not imported by
   tests; it uses the same function, design 2.5.3a);
   boundary shapes:
   no signature, key of 31 bytes, signature not a string, signature of the
   wrong length. All close 1008 `identity proof failed` and register nothing.
4. AC-5: no proof: open at 9 999 ms, closed 1008 `identity proof required` at
   10 000 ms; a valid proof stops the timer; a socket closed first is not
   closed again; a legacy id is registered at once and stays open; a `k1-` id
   without a proof never replaces a verified connection;
   `registerConnection`: unverified (option false or absent) newcomer is closed
   1008 and the verified connection stays (no connection-change event for it);
   verified replaces verified and unverified; unverified replaces unverified;
   a closed verified connection leaves the id free.
5. AC-7: the answer is exactly `200 { client: { id, name } }`; no record is
   written for a new id, none changes for an id already held by a connected
   proxy, `upsertClient` is not called, `GET /api/proxy-clients` is unchanged;
   a body with no id is 400.
6. Not covered: a proof that arrives after the socket closed (the socket emits
   no message); message ordering across two server slots (nothing is stored,
   design 2.4); a legacy connection sending a `proof` message (ignored, design
   2.2: nothing to observe).

### 4. Rules and exit

1. Before the code exists the new tests fail for these reasons: the route
   sends no `identity-challenge` (AC-2 to AC-5 route cases); `registerConnection`
   ignores `verified` and replaces (AC-5 service cases); the register route
   stores a record and answers the full summary (AC-7). Command:
   `node --test test/proxy-tunnel-identity.test.js test/proxy-clients-register.test.js`.
   Cases that describe behaviour that already holds (legacy accepted, verified
   replaces, 400) are not marked `todo`.
2. No real timers: `mock.timers` for `setTimeout`; no network; every test has a
   `timeout` bound of 5 s.
3. Exit: `npm test` (lint plus every test).
