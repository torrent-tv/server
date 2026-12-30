# Design: a pair of stores for each proxy (server)

Lines are those of server `4d77ce02`. `P` below is the proxy's change `server-stores-own-facts/design.md`: forms and bounds of the facts, "The stores of stage 5", "Order of releases".

## Who writes and who reads

| Fact | The one writer | Readers on the server |
|---|---|---|
| `state` | the proxy | `services/proxy-candidates.js:46`, `routes/api/proxy-clients/can-serve/post.js` (`stateOf`) |
| `endpoint` | the proxy | `services/reachability-prober.js` |
| `leaving` | this server process | the proxy |
| which tunnels are open | `services/proxy-tunnel-server.js` | everyone who asks `isConnected`, `connectedProxies` |
| the round trip | `proxy-tunnel-server.js`, from `link.echo` of the newest tunnel | `stateOf` |

No reader keeps a copy: `stateOf` reads the replica at each call.

## `services/proxy-stores.js`

`createProxyStores({ createReader, createWriter, log, debug, now, onEndpoint })`, written as the proxy's `ViewerStores.js`: everything outside is handed in. It keeps `proxies`, a map from the proxy's id to
`{ writer, reader, connections }`.

- `registered(proxyId, connection)`: makes the pair when there is none, with `leaving` as it is now for this process, gives the connection to the reader and attaches the writer. This is the only place that makes a pair, so an id that a page invents makes none.
- `receive(proxyId, connection, event)`: to the reader or the writer by type. An event of a connection that was not registered, or whose replica was refused, does nothing.
- `closed(proxyId, connection)`: detach; then `dropWhenOver(proxyId)`, which ends the pair when it has no connection and no question or offer is open (`signalling-in-stores` and `questions-in-stores` add the last two), with the line
  `[sync] store dropped proxy=<id8> bytes=<n>`, `n` the length of the JSON text of both stores' merge content.
- `valuesOf(proxyId)`: the values of the replica, or null.
- `leave()` and `stay()`: `leaving` is one state of this process. They set it and write it into every pair; `registered` writes it into a new one.
- `acceptedEndpoint(proxyId)`: see "The address".

## `services/proxy-tunnel-server.js`

- `connections` stays the map from the id to its newest registered socket, and the close of an older one changes nothing (l.506), as today. A set is not needed: `registerConnection` closes the older one (l.472), its `readyState` is `CLOSING`
  at once, and a closing socket counts as closed: `isConnected` asks for `OPEN` (l.607), nothing is sent on it, and what still arrives on it goes to the stores until its close event, which detaches it.
- `registerConnection` (l.461-528) keeps its rule about proofs (l.464-467) and still closes the older socket with 1000 `replaced`. It makes the store connection of the socket, `{ send, close }`, `close` with 1008 and the reason `bad store`, and calls
  `stores.registered`.
- `TUNNEL_EVENTS` gains `server.sync` and `proxy.sync`. The kinds `proxy-state` and `proxy-endpoint` leave `TUNNEL_MESSAGES` (l.24-52); `KEPT_METRICS`, `states`, `reportedEndpoints`, `refusedEndpointLogged`, `onEndpoint` go.
- `stateOf(proxyId)` (l.646-649) gives `{ metrics, holds, rttMs }` of the replica, or null. `receivedAt` goes: `git grep -n receivedAt -- services routes server.js` finds it only here.
- `askToMove(proxyId)` (l.580-585) goes. `services/instance-role.js:333-335` calls `leave()` once in place of the loop; `becomeServing` (l.202-207) calls `stay()`: it is the one place where an instance that was leaving serves again.
- A tunnel that was opened before the hand-over can be registered during it: `acceptsTunnels` (l.374-376) is asked at the upgrade only. It carries `leaving` `true` from its first event, and the proxy moves (`P`, `ServerStores.js`, point 5). So
  `waitingFor` (l.216-219), which has no timeout, gets its `arrived` or the close of the tunnel. A proxy registered for the first time during the hand-over moves too, but is not added to `waitingFor`: it may have arrived at
  the other instance before, and then no second `arrived` would come.
- `onMessage` keeps only `link.ping` and `link.echo`, taken from the newest socket as today.

A proxy's replica survives the renewal of a tunnel. While its last tunnel is closed and the pair is still there, `isConnected` is false, so nobody reads it.

## The address

The contract's form lets through a text that is no address. So `ENDPOINT_CHECKS` keeps the check of `externalIp` (`isIP`, no zone) before `reachability-prober.js`; port and protocol are the schema's.

The last accepted address has one owner: the proxy's pair in `proxy-stores.js`, as `accepted`, `{ store, endpoint }`, `store` the id of the proxy's store it stood in, and beside it `isRefusalLogged`. The replica's `endpoint` is what the proxy wrote, a refused text included, and nobody but this check reads it.
On a change of `endpoint`: an accepted one replaces `accepted` and calls `onEndpoint(proxyId, endpoint)`; a refused one leaves it and writes the line of today, unless `isRefusalLogged`. `registered` sets
`isRefusalLogged` back, so a connection has at most one such line, as today (AC 2.5). `acceptedEndpoint` gives it only while the replica is of that `store`, so another store has none yet, whether it replaced the
one before (`onReplaced`) or came after a refused one, for which the reader has no such call; it ends with the pair.
The address of the last check, with its result, stays the client store's (`setReachability`).

`endpointWatch(proxyId, endpoint)` (l.632-636) compares today with the connection that was current when the check began. A renewal brings no change of the store and so no new check, and with that rule the result of a check
under way would be lost for five minutes. So the watch asks: is the proxy connected, is the replica of the same store (`reader.subject`), and is `acceptedEndpoint` equal or absent? A proxy that restarted has another store and is checked again.
Absent means that this store has no accepted address yet. Then the periodic round (`reachability-prober.js:184-189`) checks the client store's address, and that result is stored, as today (`reportedEndpoints.get(socket) ?? endpoint`, l.635). A
round that begins between the registration and the first synchronization finds no store; its result is dropped, and the next round checks again.

## Bounds

`state` and `endpoint` are bounded by the proxy and by the message of 262 144 bytes (`MAX_MESSAGE_BYTES`). A proxy that writes a fact that is not of the contract has its replica dropped and every connection of it closed with 1008 by the reader; what it had already
sent on that socket is ignored, because the reader does not know the connection any more.

## Waits

None. A choice made before the first synchronization has no `state` for that proxy, as today before its first `proxy-state`. `[sync] first store= type=proxy.sync ms=` says how long that lasts.

## Situations

| Situation | What happens |
|---|---|
| A reconnect | the pair is new, unless an offer or a question kept it; the proxy's store is the same or another and is read whole |
| The proxy restarts | its new store replaces the replica (`[sync] replaced`) |
| A second tunnel | both in the pair; the older is closed with `replaced`; `isConnected` never becomes false |
| A hand-over | this process writes `leaving` for every proxy, also one that registers during it; the proxy opens a tunnel to the other slot, which makes its own pair |
| A hand-over that fails | `leaving` `false`, and `true` again at the next one |
| A page that leaves | nothing here |

## Where the design is wrong or silent

1. `leaving` "is written once by a process that then ends": it is not (`instance-role.js:350-357`).
2. It does not say how a check of an address is current without the connection: above.
