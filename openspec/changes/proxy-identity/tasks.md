# Tasks: The server registers a proxy only after it proves its key (server side)

Issue torrent-tv/meta#475. Each step is one commit that builds and passes
`npm test`; design.md is normative. The test writer adds the test plan. Merges
after the add-on release carrying the new proxy.

- [ ] 1. `services/proxy-identity-proof.js`: `makeNonce`, `proofText`,
      `idOfPublicKey`, `verifyProof`, `isKeyId` (new, not yet used). AC-4.
- [ ] 2. `services/proxy-tunnel-server.js`: `registerConnection` option
      `verified`, replacement rule. AC-3, AC-5 (legacy cannot replace).
- [ ] 3. `routes/ws/proxy-tunnel/get.js`: challenge, proof wait with
      `IDENTITY_PROOF_TIMEOUT_MS`, legacy path, registration after proof. AC-2,
      AC-3, AC-4, AC-5.
- [ ] 4. `routes/api/proxy-clients/register/post.js` and `server.js:196`: the
      route writes nothing and echoes `{ client: { id, name } }`. AC-7.
- [ ] 5. `README.md` (register route and tunnel description), changeset
      (`.changeset/*.md`, one plain sentence) for `CHANGELOG.md`.
- [ ] 6. After release: field check on the Home Assistant host (AC-9).
