# Proposal: Remove the proxy display name (server part)

Issue: torrent-tv/meta#538. The proxy part is the change of the same name in
`proxy`; it is released after this one (design.md, "Release order").

## Why

A proxy has an id and, besides it, a display name (`--name`, default
`proxy-<8 hex>`). The owner decided on 2026-12-19: remove the name when there is
no clear reason for it. History found none. The name is a field of the data
model since the first commits. The server stores a proxy only when the header
`x-proxy-name` is present (`routes/ws/proxy-tunnel/get.js:83-92`); that
condition came with server commit d4bf050 as a marker for "this proxy also
registers over HTTP", which no longer exists (the register route writes
nothing, `routes/api/proxy-clients/register/post.js`).

What the name is used for today:

1. As the stored record's `name`, answered by `GET /api/proxy-clients`,
   `POST /api/proxy-clients/can-serve` and `POST /api/proxy-clients/choose`
   (through `services/proxy-candidates.js:46`).
2. In the page: a console warning in `proxy-selector.js` and the argument of
   `onConnecting`, which `loading.js` logs as `proxyName`. The page shows the
   name to nobody; the status line reads `connectingToProxy` without it.
3. As the condition that decides whether a proxy is stored at all. This one is
   a defect, not a use: a proxy that sends no name connects, relays and is
   chosen by nobody (it is not in `clientsStore`), and its close is not in
   `left`.

## What changes

1. The tunnel route stores every proxy after its checks (a legacy id at once, a
   `k1-` id after its proof) with `id` and base URL. It does not read
   `x-proxy-name`; an older proxy that still sends it is handled exactly like
   one that does not.
2. The proxy record has no `name`: `store/proxy-clients-store.js`
   (`upsertClient`, `setReachability`, the typedefs), `services/proxy-candidates.js`,
   `services/proxy-choice.js` (typedef).
3. The answers of `GET /api/proxy-clients`, `GET /api/proxy-clients/health`
   (its `clients`, built by the same `proxyCandidates`),
   `POST /api/proxy-clients/can-serve`, `POST /api/proxy-clients/choose` and
   `POST /api/proxy-clients/register` carry no `name`. The register route still
   accepts a body with `name` (and ignores it) and answers 200.
4. The page names a proxy by its `id`: the console warning of
   `public/components/proxy-selector/proxy-selector.js`, `onConnecting` and the
   log field `proxyName` of `public/components/loading/loading.js`, which
   becomes `proxyId`.
5. `README.md`, the main spec `proxy-pool` and the open change `proxy-identity`
   no longer tie a record to the header or return a name.
6. A changeset for `"@torrent-tv/server"`.

## Impact

1. After the release a proxy that sends no name is listed, chosen and
   reported in `left`. Before it, such a proxy is not listed at all, so the
   proxy change must not be released first.
2. The answers lose the field `name`. The reader in this repository is the page
   (`public/`). `infra/scripts/verify-site.mjs` reads the health answer and has
   no use of a client's `name` (searched for `name`: only its check names).
3. Stored records are in memory; none is migrated (design.md).

## Out of scope

The legacy HTTP register route stays (its removal is torrent-tv/meta#475);
changes in `proxy`, `ha-addon` and `infra`; any new issue.
