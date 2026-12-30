# Proposal: The server registers a proxy only after it proves its key (server side)

Issue: torrent-tv/meta#475. The proxy side is the change of the same name in
the `proxy` repository, released first.

## Why

`routes/ws/proxy-tunnel/get.js:38` takes the proxy id from the `x-proxy-id`
header, any non-empty string. The only check is `PROXY_TOKEN`, one server-wide
value that accepts everything when unset (`utils/token.js:13-18`); production
does not set it (`PROXY_TOKEN` is in neither `infra/docker-compose.yml` nor the
`ALLOWED` list of `infra/host/secrets/apply-secrets.sh`). Every connected id is
listed by `GET /api/proxy-clients`. A new tunnel with an existing id closes the
live one as `replaced` (`services/proxy-tunnel-server.js:222-226`) and receives
that proxy's viewers' WebRTC offers. `POST /api/proxy-clients/register`
(`routes/api/proxy-clients/register/post.js`) is a second unauthenticated way to
write a proxy record by id.

Owner decision, 2026-11-20 (quoted in meta#475): "Ключ вместо придуманного
id. - можно так.", "Доказательство при подключении. - отлично.",
"Регистрация только через проверенный туннель. - если что то можно убрать -
мне нравится, делаем."

## What changes

1. After the WebSocket opens, the server sends `identity.challenge` with a
   random nonce and, for a `k1-` id, registers nothing and relays nothing until a
   valid `identity.proof` arrives. A wrong proof closes with 1008
   `identity proof failed`; none within 10 s closes with 1008
   `identity proof required`.
2. A verified connection may replace a connection with the same id; an
   unverified one never replaces a verified one.
3. Transition: an id that does not start with `k1-` and sends no proof is
   accepted as legacy. A `k1-` id without a valid proof is refused.
4. `POST /api/proxy-clients/register` writes nothing and answers
   `200 { client: { id } }` echoed from the request.
5. `PROXY_TOKEN` is unchanged. The server stores no proxy secret.

## Out of scope

Ending legacy acceptance and deleting the register route (owner decision);
accounts (#27); the proxy's public IP from the connection, per-IP and registry
limits, validation of the proxy's state.
