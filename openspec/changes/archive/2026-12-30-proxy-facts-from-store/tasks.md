# Tasks: What a proxy says of itself is read from its store (server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `minor`), the first of five; it builds, runs and passes the repository's full command.
This commit can be dropped only newest first: `questions-in-stores`, then `signalling-in-stores`, then `proxy-facts-from-store`, each with its counterpart in the proxy repository; `server-full` goes before `signalling-in-stores`.

- [x] 1.1 `package.json:27`, the lock file: `@torrent-tv/contract` at the version that the proxy's commit of `questions-in-stores` published: it has every fact of the stage and still the option `legacy`, which two commits here need. AC 5.1.
- [x] 1.2 `services/proxy-stores.js`, tests first. AC 5.1, 5.2, 5.3.
- [x] 1.3 `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js` (comment l.103-107: nothing is sent before the proof), `server.js:80, 137-140`. AC 5.2, 5.3.
- [x] 1.4 `services/instance-role.js:202-207, 333-335`: `stay()`. AC 5.4.
- [x] 1.5 `services/reachability-prober.js`: its comments and the line "no longer current" say store and address. AC 5.2.
- [x] 1.6 `git grep -nE "proxy-state\"|proxy-endpoint|server-moving|KEPT_METRICS|reportedEndpoints|receivedAt" -- services routes server.js` finds nothing. AC 5.5.

## Documents

- [x] 2.1 `README.md`, "Proxy Tunnel": state, reachability and move by the stores. `AGENTS.md`, "Layout": `services/proxy-stores.js` (`docs/layout.md` is of the browser app only).
- [x] 2.2 `openspec/changes/proxy-identity` and `one-way-per-task/design.md` where they name `proxy-state` or `proxy-endpoint`.
- [x] 2.3 Archive this change in the same commit.

## Tests that change

- `proxy-tunnel-contract`, `proxy-tunnel-departures`, `proxy-tunnel-identity`, `proxy-tunnel-replaced`, `proxy-endpoint-check`, `proxy-endpoint-check-wire`, `reachability-current-check`, `registration-moves-on`, `proxy-answers-contact`,
  `proxy-choice`, `proxy-registry-without-name`, `instance-role`, `server-handover`, `websocket-messages`, `log-line-values`, `fixtures/viewing-proxy.js`: a proxy of a test writes its facts with `createWriter` in place of the messages.

## Acceptance

| AC | Check |
|---|---|
| 5.1, foreign facts | 10 000 messages with a foreign fact, sent without waiting: no replica of the proxy, one line `[sync] refused`, the socket closed with 1008 |
| 5.1, a large state | a `state` of 65 536 bytes: connected and listed |
| 5.1, the end | no tunnel: the pair is gone, with its line |
| 5.2 | two tunnels; the older closes: `isConnected` stays true through its closing and after it, and `choose` names the proxy |
| 5.3 | a proxy with a key: no `server.sync` before the proof; after it `stateOf` has what it says |
| `leaving` | true at the hand-over, false when the other slot goes away, true again at the next |
| A tunnel opened before the hand-over and proven after it, a renewal and a first one | `leaving` is true in its first content; the hand-over ends |
| A refused address during a check | the valid one's result is stored; ten refused ones on one connection write one line |
| The round with no address in the store | the result for the client store's address is stored |
| A renewal during the check of an address | the result is stored; with another address or another store it is not |
