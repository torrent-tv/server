# Tasks: Two routes that nothing calls go (server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `patch`), which needs none of the others; it builds, runs and passes the repository's full command. It needs no design.

- [x] 1.1 `server.js:16-17, 224-229` and the two files of the routes. AC 5.5.
- [x] 1.2 `README.md:80-81`; `public/components/proxy-selector/README.md:7` names `choose`; the comment of `routes/ws/proxy-tunnel/get.js:59-60`; `openspec/changes/proxy-identity` (`proposal.md:13-16, 35`, `design.md:6, 101-105`, `tasks.md:18, 37, 104`,
      `specs/proxy-identity/spec.md:21, 150-155`): the listing is `health`, the registration route is gone.
- [x] 1.3 `git grep -nE "api/proxy-clients(/register|[\"'\`]| |$)" -- . ':!CHANGELOG.md' ':!openspec/changes/archive'` finds nothing that calls or describes them.
- [x] 1.4 Archive this change in the same commit.

## Tests that change

- New: `unused-proxy-routes`. `proxy-clients-register` goes.
- `proxy-registry-without-name` and `proxy-tunnel-identity` read the list from `health`; `handover-route` takes another route.

## Acceptance

| Check | Result |
|---|---|
| `GET /api/proxy-clients`, `POST /api/proxy-clients/register` | 404 |
| A connected proxy | in `clients` of `GET /api/proxy-clients/health` |
