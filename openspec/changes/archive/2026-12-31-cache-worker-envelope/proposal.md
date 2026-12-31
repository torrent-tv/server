# Proposal: The server's cache worker speaks in events of the contract

Issue torrent-tv/meta#574, stage 7 "Inside the programs", the server repository's part. Design: "Inside the programs": the cache worker follows the thread rule, the envelope and no store.

## Why

The server and its cache worker (`services/cache/DiskCache.js`, `cache-worker.js`) exchange objects of their own form, and neither side checks them. A message the worker cannot read ends it, and a request it does not know is answered as if nothing were held.

## What Changes

- Requests are `cache.get`, `cache.set` and `cache.close`, sent by `/threads/main`; the answer is `cache.result`, sent by `/threads/cache`, whose `causationid` is the request's `id`.
- Each side checks a message where it enters, with the contract's checks of messages inside a program.
- A wrong message is dropped with one line. A wrong request whose `id` can be read is answered with an error.

## Impact

`services/cache/DiskCache.js`, `services/cache/cache-worker.js`. Needs the version of `@torrent-tv/contract` with `cache.*`. The file of the cache and what its users call do not change.
