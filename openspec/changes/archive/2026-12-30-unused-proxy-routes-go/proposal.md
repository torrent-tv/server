# Proposal: Two routes that nothing calls go (server)

Issue: torrent-tv/meta#574, stage 5.

## Why

`GET /api/proxy-clients` and `POST /api/proxy-clients/register` have no caller: `git grep` over `origin/main` of proxy, infra, ha-addon and meta and over this repository finds only their own code, tests and documents. The first gives the address of
every connected proxy to anyone. The second answers 200 and writes nothing.

What the viewer gets: nothing they see. The addresses of the people who run a proxy are no longer in one open list; `choose` and `health` still give what a page needs.

## What changes

- Both routes and their files go. `GET /api/proxy-clients/health`, `choose`, `can-serve` and `seen` stay.

## Impact

- `routes/api/proxy-clients/get.js`, `routes/api/proxy-clients/register/post.js`, `server.js`. The store is still pruned: `services/proxy-candidates.js:40` does it at each choice and each `health`.
- The registration route is also the subject of torrent-tv/meta#313: that part of it is done here.
