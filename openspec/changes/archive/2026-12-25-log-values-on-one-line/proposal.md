# Proposal: every value from outside stands on one line of the log, with a bounded length

Issue: torrent-tv/meta#574, criterion 2.6, part 3. Spec: `log-lines` (new). Code: `f7ac197`.

## Why

A value from outside is escaped for the context it is written into, a log line included (AGENTS.md "Security" rule 5). A log is
read line by line and chosen by the beginning of a line (`[client `, infra `host/logs/30-torrent-tv.conf`), so one record is one line.

## What changes

- `routes/api/client-logs/post.js`: `ts` and `level` are treated as the other fields of a page's line are.
- `routes/api/proxy-clients/choose/post.js`: the id and the error of a proxy a page could not reach go through `JSON.stringify`.
- `services/reachability-prober.js`: the proxy id goes through `JSON.stringify` in each of its lines.
- Every line that holds a whole proxy id holds at most 200 characters of it, the longest id a page may name
  (`routes/api/proxy-clients/choose/post.js`); an id made from a key has 67.

The `console` calls of `routes/` and `services/` with a value from outside:

| file | value | today |
|---|---|---|
| `routes/api/client-logs/post.js` | `tag`, `sessionId`, `signalSessionId`, `msg` | cut, control characters replaced |
| `routes/api/client-logs/post.js` | `ts`, `level` | cut; changed here |
| `routes/api/proxy-clients/choose/post.js` | `id`, `error` | cut; changed here |
| `routes/ws/browser-signal/get.js` | session and proxy id | cut and escaped |
| `routes/ws/proxy-tunnel/get.js`, four lines | proxy id | escaped; cut here |
| `routes/ws/proxy-tunnel/get.js` | close reason | escaped; a close frame holds at most 123 bytes of it |
| `services/proxy-tunnel-server.js`: endpoint refused, connection replaced, the name of `websocket-messages.js` lines | proxy id | escaped; cut here |
| `services/proxy-tunnel-server.js`: waiting listener | proxy id | cut and escaped |
| `services/reachability-prober.js`: not a public address, not HTTP-probeable, the result | proxy id | changed here |
| `services/reachability-prober.js`: check failed | proxy id | escaped; cut here |
| `services/websocket-messages.js` | type | cut and escaped |
| `services/metadata/provider-diagnostics.js` | answers of third parties | cut and escaped |
| `services/instance-role.js` | the peer's `slot` and `version` | `server-handover`, a change of its own |

The other calls hold only the server's own values: counts, states, configuration, an address already checked, and messages of its own errors.

## Out of scope

- Where the lines are kept, and the page's own log.
