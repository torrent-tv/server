# Design: Remove the proxy display name (server part)

Issue torrent-tv/meta#538, owner decision of 2026-12-19: "Да, удали имя, если нет
понимания внятного зачем оно нужно". The history found no reason (proposal.md,
"Why").

## Facts (checked in this checkout)

1. `routes/ws/proxy-tunnel/get.js:83-92` (`register`): `clientsStore.upsertClient`
   runs only `if (encodedName)`; the name is `decodeURIComponent` of the header,
   falling back to the raw header on a malformed escape. `registerConnection`
   runs in either case.
2. `store/proxy-clients-store.js`: `upsertClient({ id, name, baseUrl })` writes
   `name` (the id when the name is blank); `setReachability` copies
   `existing?.name ?? trimmedId`.
3. `services/proxy-candidates.js:46` copies `client.name` into every candidate;
   `GET /api/proxy-clients` (`toClientSummary`), `can-serve` (two places) and
   `health` (`clients`) send it on.
4. `routes/api/proxy-clients/register/post.js:29,38` reads `name` from the body
   and echoes `{ client: { id, name } }`; nothing is stored.
5. `public/components/proxy-selector/proxy-selector.js:152,199` use
   `chosen.name`; `public/components/loading/loading.js:4011-4015,4057` carry it
   as `proxyName`.

## Decisions

1. **The server ignores `x-proxy-name`.** The route does not read the header.
   A proxy that still sends it (an older release) is handled exactly like one
   that does not: same record, same answers. Nothing is logged about the header.
2. **Every proxy is stored after its checks.** The `if (encodedName)` condition
   goes. `upsertClient({ id, baseUrl })` runs for a legacy id when it connects
   and for a `k1-` id after its proof, as the order of the other checks
   stays. The record is `{ id, baseUrl, createdAt, lastSeenAt, endpoint,
   reachable, lastProbedAt }`.
3. **No `name` in any answer.** `proxyCandidates` stops copying it, so
   `choose`, `can-serve`, `GET /api/proxy-clients` and the `clients` of `health`
   lose it together. The register route reads only `id` and `baseUrl`, answers
   `200 { client: { id } }` and ignores the rest of the body, so a proxy
   released earlier that posts a name still gets 200.
4. **The page uses the id.** The console warning names `chosen.id`;
   `onConnecting` receives the id and the log field is `proxyId`. The
   typedefs, the parameter names and the docblocks of the two files say
   `proxyId`.
5. **No migration.** The records are in memory (`README.md`, "In-memory proxy
   registry"); a restart drops them and each proxy is stored again when its
   tunnel reconnects. A record that holds a `name` cannot outlive the process.
6. **`left` is unchanged in rule.** `departed(isKnown)` still lists only
   proxies the store holds a record of. As every proxy now has a record, a
   proxy that sends no name is listed in `left` (it was not before). The main
   spec `proxy-pool` is modified for this (delta spec).

## Release order

Server first, proxy second. A proxy that sends no `x-proxy-name` is not stored
by the current server, so it would be connected and invisible: no
`GET /api/proxy-clients` entry, never chosen. This server release lists it, and
only then may any proxy stop sending the name. The proxy change
(`remove-proxy-display-name` in `proxy`) is released after this one is live.
An older proxy against this server works (decision 1). The open change
`proxy-identity` keeps its own rollout order (proxy, infra variable, server);
this change adds only that the server of this change precedes the proxy that
sends no name.

## Specs

1. `proxy-pool` (main): MODIFIED "`left` lists only the proxies the pool knows by
   record" (the record no longer depends on the header, the two name scenarios
   change); ADDED requirements for storing every proxy, ignoring the header,
   answers without `name`, and the page naming a proxy by id.
2. `proxy-identity` (open change `openspec/changes/proxy-identity`): its
   documents are edited in place, listed in tasks.md (task 9); it has no main
   spec yet, so no delta is written for it here.
