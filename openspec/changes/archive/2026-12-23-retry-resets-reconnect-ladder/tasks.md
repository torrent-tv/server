# Tasks: retry-resets-reconnect-ladder (torrent-tv/meta#247, server)

Branch `fix/ttv-247-control-loss-is-connection-loss`, one atomic commit after the commit of
`recover-loading-from-control-end`, from `origin/main` b4f57c9.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| AC-17 | After the playback reconnect ladder gives up past `RECONNECT_MAX_CYCLES`, `RETRY_PLAYBACK` followed by one playback loss runs the ladder again (`#autoReconnect` reconnects, no connection-lost screen): `#onRetryPlayback` sets `#reconnectCycles = 0` before it acts. | page level, test `Retry after the reconnect ladder gave up...` in `test/control-end-during-loading.test.js` |

## Tasks

1. [x] One line in `#onRetryPlayback`, the test, this change archived and its changeset (`fix`), in one atomic commit.
2. [ ] Reviewer: one reviewer, every lens.
3. [ ] Coordinator: merge by rebase; the release App publishes.

## Test plan

`test/control-end-during-loading.test.js`:

| # | case | marker | fails on the commit before this one because |
|---|---|---|---|
| 53 | the ladder gives up past `RECONNECT_MAX_CYCLES` (one `PLAYBACK_FAILED`), `RETRY_PLAYBACK`, then one playback loss: `#autoReconnect` is called again and no second `PLAYBACK_FAILED` | `todo: AC-17` | Retry leaves `#reconnectCycles` as it was, so the next loss gives up again: `2 !== 1` |

The case is run in this file by the fake `#autoReconnect`, which counts its calls in `#reconnectCycles` and past
`RECONNECT_MAX_CYCLES` dispatches the connection-lost screen, as the first lines of the page's `#autoReconnect` do.
