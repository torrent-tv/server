# Design: The server registers a proxy only after it proves its key (server side)

Normative with torrent-tv/meta#475 ("How" 2, 4, 5, 6). Read before coding:
`routes/ws/proxy-tunnel/get.js` (`handleWsProxyTunnel`),
`services/proxy-tunnel-server.js` (`registerConnection`, `onMessage`),
`routes/api/proxy-clients/register/post.js`, `server.js:190` and `:198` (wiring).

## 1. Proof check: `services/proxy-identity-proof.js` (new, pure)

1. `makeNonce()`: 32 bytes from `crypto.randomBytes`, base64url.
2. `proofText(nonce, host)`: `torrent-tv proxy tunnel v1\n<nonce>\n<host>`
   (the same text as the proxy's `proofText`; it is the wire contract).
3. `idOfPublicKey(publicKeyBase64url)`: `k1-` + hex SHA-256 of the decoded
   bytes; the key must decode to exactly 32 bytes.
4. `verifyProof({ proxyId, publicKey, signature, nonce, host })`: true only when
   `proxyId === idOfPublicKey(publicKey)` and `crypto.verify(null, Buffer.from(
   proofText(nonce, host)), createPublicKey({ key: { kty: "OKP", crv: "Ed25519",
   x: publicKey }, format: "jwk" }), Buffer.from(signature, "base64url"))`.
   Any exception (bad base64, wrong length) is a failed proof. Input is
   untrusted: types and lengths are checked before use (meta AGENTS.md,
   "Security" 1).
5. `isKeyId(id)`: `id.startsWith("k1-")`.

## 2. Connection flow: `routes/ws/proxy-tunnel/get.js`

1. Token and empty-id checks stay as they are (`routes/ws/proxy-tunnel/get.js:52-62`).
2. Legacy (`!isKeyId(id)`): continue exactly as today, `registerConnection(id,
   socket, { followsMoves, verified: false })`. A `proof` message from a legacy
   connection is ignored.
3. `k1-` id: send an `identity.challenge` with `{ nonce }` (its form: change `message-contract`), start a timer of
   `IDENTITY_PROOF_TIMEOUT_MS = 10_000` (owner's figure in the issue, "How" 2).
   Listen to every message until a valid proof. `host` is the server's own
   public host from the environment variable `SERVER_PUBLIC_HOST`, in the form
   of `URL.host` (host and port when not default), compared in lower case; the
   request's `Host` header is not used for the proof (see 2.5). When the
   variable is unset or empty, every proof is a failed proof.
   - a message whose type is not `identity.proof` (a proxy sends `proxy-state`
     and `proxy-endpoint` at `open`, before it has the challenge): discarded,
     neither stored nor relayed; the connection stays open and the timer runs;
   - an `identity.proof` that fails `verifyProof`: clear the timer, close 1008
     `identity proof failed`, log the reason class (bad shape, id mismatch,
     signature) and the expected host, never the nonce or signature;
   - a valid `identity.proof`: clear the timer, then do what the code does today
     after the checks: `upsertClient` (the base URL from the header, only
     now), `registerConnection(id, socket, { followsMoves, verified: true })`.
   - no valid proof within the timer: close 1008 `identity proof required`.
   - the socket closes first: clear the timer.
   Messages that arrive before the valid proof never reach `onMessage`, so no
   signal is relayed and nothing is stored.
4. The challenge state is per connection (closure); nothing is stored, so a
   restarted server or the other server slot verifies the same way.

5. The expected host and the logs.
   1. `server.js` reads `process.env.SERVER_PUBLIC_HOST` once and passes it to
      `handleWsProxyTunnel` as the dependency `publicHost`, as it passes
      `serverToken` read from `PROXY_TOKEN`; the route lower-cases it, so tests
      inject it and never set `process.env`. Production sets
      `SERVER_PUBLIC_HOST: webauth.courses` in `infra/docker-compose.yml`
      `x-server-environment`.
   2. Why not the `Host` header: nginx serves any `Host` and forwards it
      (`infra/nginx/webauth.courses.conf`), so a proof signed over the request's
      own `Host` binds nothing (reviewer smoke run of server#45: `Host:
      evil.example` with a victim's proof signed over `evil.example` replaced the
      victim's connection).
   3. Unset or empty `SERVER_PUBLIC_HOST`: every `k1-` proof is closed 1008
      `identity proof failed`; the server logs once at startup that
      `SERVER_PUBLIC_HOST` is not set and, on each refusal, a line naming
      `SERVER_PUBLIC_HOST`. Legacy ids are accepted as before.
   3a. A set `SERVER_PUBLIC_HOST` that is not a host (contains whitespace,
      `/`, `\`, `?`, `#` or `@` after trimming, or `new URL("https://" + value)`
      throws) is invalid, not unset. One function in the route module judges
      the value (`unset`, `invalid` or the host) and `server.js` uses it for the
      startup warning, so the two never disagree. Refusal line:
      `... : no-public-host, SERVER_PUBLIC_HOST is invalid: <JSON.stringify(value)>`;
      startup line: `[server] SERVER_PUBLIC_HOST is invalid: <JSON.stringify(value)>: every proxy with a k1- id is refused at the tunnel`.
      Every `k1-` proof is refused as when unset. Before this, `host/path` was
      silently reduced to `host`.
   4. A socket that closes before a valid proof logs no "connected" and no
      "disconnected" line for its id (it was never registered).
   5. Log values that come from the request (id, host) are written with
      `JSON.stringify`.

## 3. Replacement: `services/proxy-tunnel-server.js` `registerConnection`

1. New option `verified` (default false). A set `verifiedSockets` (WeakSet)
   records verified sockets.
2. Same id, existing open socket: replace (close 1000 `replaced`) only when the
   new connection is verified, or the existing one is not. When the existing
   one is verified and the new one is not: close the new socket 1008
   `identity proof failed` and keep the existing one; register nothing.
3. When an open connection is replaced the server logs once
   `[tunnel] Proxy <id> replaced its connection (previous: <key proved|no proof>, new: <key proved|no proof>)`,
   `<id>` through `JSON.stringify`, so a takeover and a reconnect are visible.
   Nothing is logged when no open connection existed or the newcomer is refused
   (AC-3).
3. A legacy id never equals a verified id (verified ids start with `k1-`), so in
   the route the second case cannot occur; the rule is kept in
   `registerConnection` so the service is safe on its own (AC-5, tested at
   service level).

## 4. Registration route: `routes/api/proxy-clients/register/post.js`

The route stops calling `upsertClient`. It answers `200 { client: { id } }`
with the `id` of the body; a `name` in the body is ignored. The request validation stays unchanged
(`routes/api/proxy-clients/register/post.js:31-36`: 400 for a missing or empty
`id`, 400 for a missing or empty `baseUrl`); the token check, `buildReachableBaseUrl`,
`normalizeRemoteIp` and `toClientSummary` are deleted. It stays so that proxies
released earlier, which register over HTTP, get an answer and keep running;
deleting it belongs to ending legacy acceptance. `server.js:198` no longer
passes `clientsStore` and `serverToken`.

## 5. Fit with the current code (checked 2026-12-16)

1. Messages sent by the proxy at `open` (`proxy-state`, `proxy-endpoint`, sent by
   `onConnect` in the proxy's `bin/cli.js`) arrive before its proof and are
   discarded (the connection stays open); the new proxy repeats them after the proof (proxy design 2.3).
2. Host: the server compares the proof with its own `SERVER_PUBLIC_HOST`; the
   proxy signs the host of `--server-url`. The two agree when the proxy is
   given the server's public address; the failure log line names the expected
   host and, when it is unset, `SERVER_PUBLIC_HOST`. Rollout order: proxy
   release, then the infra variable, then the server release.
