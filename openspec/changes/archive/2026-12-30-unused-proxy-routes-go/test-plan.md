# Test plan: two routes that nothing calls go (server)

Issue torrent-tv/meta#574, stage 5, the last of the five changes. The AC is 5.5 of the issue.

## Scope and risk

In scope: `server.js` and the two files of the routes. Out of scope: `health`, `choose`, `can-serve` and `seen`, which do not change and keep their tests.

| Risk | Depth |
|---|---|
| a test keeps a route alive that nothing calls | every import of the two files is gone from `test/` |
| a check that read the list now reads nothing | each such check reads `health` |

## Types and levels

Runner: `node --test test/<name>.test.js`; each test has a `timeout`.

| Level | Files | AC |
|---|---|---|
| integration, `server.js` as a child process with one proxy | `unused-proxy-routes`, `handover-route` | 5.5 |
| unit, the routes over a fake tunnel | `proxy-registry-without-name`, `proxy-tunnel-identity` | 5.5 |
| search, by the implementer (`tasks.md` 1.3) | none | 5.5 |

That a route is absent is seen only in `server.js`, which registers them, so the new test runs it.

## Case coverage

- Positive: the connected proxy is in `health`, with its address, before and after.
- Negative: `GET /api/proxy-clients`; `POST /api/proxy-clients/register` with the id of the connected proxy and with a new one.
- No boundary and no sequence: there is no number and no state.

Deliberate gap: other methods and spellings of the two paths. No route is left that could take them.

### Existing tests

| File | What happens |
|---|---|
| `proxy-clients-register` | removed: its route is |
| `proxy-registry-without-name` | the two tests of the list are removed, those of `health` stay, and one compares the address too |
| `proxy-tunnel-identity` | the helper that lists the proxies reads `health` |
| `handover-route` | the path that an instance standing by answers 503 is `health` |

`proxy-clients-seen` needs no change, though `tasks.md` names it: it reads the tunnel server and no list.

## Rules and exit

- The new test was seen red on the commit before: 200 in place of each 404. The changed ones pass before and after, because `health` is there today.
- Exit: `npm test` passes without a `todo` of this change, and the search of `tasks.md` 1.3 finds nothing.
