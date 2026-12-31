# Design: The server's cache worker speaks in events of the contract

| Event | `data` |
|---|---|
| `cache.get` | `key`, `now` |
| `cache.set` | `key`, `value` (any JSON value), `ttlMs`, `now` |
| `cache.close` | nothing |
| `cache.result` | `result`: the value, absent when nothing is held; whether it was kept; true for `cache.close`. Or `error`, a short text |

The event is posted as an object. As text it would be under the contract's limit of 262 144 bytes for a message, and a value may have 8 MiB (`maxEntryBytes`).

**What is wrong**, in the order in which it is looked for: no object (`json`), a type the receiver does not take (`type`), another sender (`source`), a wrong field or attribute (`schema`). One line `[contract] dropped type= reason= path= from=` each.

**A wrong request** changes nothing in the file. The worker answers it with `error` when its `id` is a UUID; without one there is nobody to answer. **A wrong answer** ends the request that its `causationid` names as a miss; the others go on waiting for theirs. An answer to no waiting request changes nothing.

**The viewer** never waits for the cache nor is refused for it: an `error`, a wrong answer, a worker that ended and a value that cannot be written as JSON are a miss or a value not kept. `[cache] disk cache unavailable: <reason>` is written once for each opened cache, as before.

## Test plan

- **Scope and risk.** `DiskCache.js` and `cache-worker.js`. High risk: a request that is never answered, since a search for subtitles awaits it. Out of scope: eviction and expiry, which `test/disk-cache.test.js` holds and which do not change.
- **Levels.** `timeout 60 node --test --test-concurrency=2 test/cache-worker-messages.test.js test/disk-cache.test.js`. The worker runs as a thread on a directory of its own. For the server's side the test takes the worker's place. `SubtitleService` runs over it with a provider of the test.
- **Positive.** Each request and its answer, by the contract's checks; an own `id` for each message; the sender of each.
- **Negative.** For each request type a wrong field; a missing one; one too many; an unknown type; no prefix; the wrong direction; another sender; no sender; no UUID; no object; the form of the version before. For the answer the same kinds. After each the value held before is still there and a good request is answered. A worker that refuses everything, one that cannot start, and values that are no JSON.
- **Boundaries.** An empty key, `ttlMs` 0 and not a number, nothing held, an answer that names no request or an unknown one. A value of 300 000 characters, over the text limit, is in `test/disk-cache.test.js`.
- **Limits.** The 17th waiting request and more than 16 MiB of values are not sent; an answer frees its place and its bytes.
- **Inside the worker.** An error of SQLite is answered, and the caller has a miss.
- **Exit.** Each marked test fails because the messages are no events or because the wrong one is taken, answered as a miss or ends the worker. `npm test` passes after the change.
