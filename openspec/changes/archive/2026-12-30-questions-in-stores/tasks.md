# Tasks: The server asks a proxy in the store (server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `patch`) after `signalling-in-stores`; it builds, runs and passes the repository's full command.
This commit can be dropped only newest first: `questions-in-stores`, then `signalling-in-stores`, then `proxy-facts-from-store`, each with its counterpart in the proxy repository; `server-full` goes before `signalling-in-stores`.

- [x] 1.1 `package.json:27`, the lock file: `@torrent-tv/contract` at the version of the proxy's commit `read-takes-events-only`. AC 5.5.
- [x] 1.2 `services/proxy-stores.js`: `ask`; the questions of a proxy end with its last tunnel. AC 5.1.
- [x] 1.3 `routes/api/proxy-clients/can-serve/post.js`: `ask`, 400, 503. AC 5.1.
- [x] 1.4 `services/proxy-tunnel-server.js`: what goes (`design.md`). AC 5.5.
- [x] 1.5 `git grep -n legacy -- contract services bin routes server.js public`: no use of the option; what is left are ids without a key (`routes/ws/proxy-tunnel/get.js:62, 91`) and `legacyScope` of the page's trace. `git grep -nE "can-serve-re|createMessageHandling"
      -- services routes server.js` finds only `services/websocket-messages.js`. AC 5.5.
- [x] 1.6 `README.md`, "Proxy Tunnel" (l.123 and the list above it). Archive this change in the same commit.

## Tests that change

- New: `proxy-questions`.
- `log-line-values`, `proxy-answers-contact`, `proxy-registry-without-name`, `proxy-tunnel-contract`, `proxy-tunnel-replaced`, `registration-moves-on`, `websocket-messages`, and the fixture `tunnel-proxy`.

## Acceptance

| AC | Check |
|---|---|
| 5.1 | after 10 000 questions the merge content of both stores is at most 1 byte longer than after one (measured in the design: 76 and 75) |
| 5.1, the bound | the 33rd open question is refused with one line; the route answers 503 when that was the only proxy |
| A renewal between question and verdict | the route has the answer |
| No answer in 2 s, or the last tunnel closes | the proxy is not named; `questions` is empty |
| A description with `audioTracks` | the proxy gets the eight fields |
| 5.5 | the command of 1.5 |
