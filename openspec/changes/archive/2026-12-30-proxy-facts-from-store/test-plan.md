# Test plan: what a proxy says of itself is read from its store (server)

Issue torrent-tv/meta#574, stage 5, the first of the five changes. AC numbers are those of the issue.

## Scope and risk

In scope: `services/proxy-stores.js`, `services/proxy-tunnel-server.js`, `services/instance-role.js`, `services/reachability-prober.js`, `routes/ws/proxy-tunnel/get.js`, `server.js`.
Out of scope: how the stores merge (the contract's own tests), what a proxy writes and when it moves (the proxy repository), signals and questions (the next two changes; here they keep their old form).

| Risk | Depth |
|---|---|
| a hostile proxy holds memory or another proxy's connection | highest: each kind of bad fact, a flood of 10 000 messages, what comes behind a bad fact |
| the proxy vanishes from the choice while its tunnel is renewed | highest: every order of two tunnels |
| the address of a proxy is lost or taken over by an old check | every pair of an event and a check under way |
| a hand-over that never ends | the role with fakes, two real processes, a tunnel proven during it |

## Types and levels

Runner: `node --test test/<name>.test.js`; each test has a `timeout`.

| Level | Files | AC |
|---|---|---|
| unit, the real tunnel server, route and client store over a fake socket; the proxy's stores are the contract's (`fixtures/tunnel-proxy.js`) | `proxy-stores` | 5.1, 5.2, 5.3, 5.4 |
| the same | `proxy-tunnel-contract`, `proxy-tunnel-replaced`, `proxy-tunnel-identity`, `websocket-messages`, `log-line-values`, `proxy-answers-contact` | 5.2, 5.3 |
| the same with the prober and a fake `fetch` | `proxy-endpoint-check`, `reachability-current-check` | 5.2, 5.3 |
| unit, the role over fakes | `instance-role` | 5.4 |
| integration, `server.js` as a child process and `ws` clients on 127.0.0.1 | `proxy-endpoint-check-wire`, `proxy-choice`, `proxy-tunnel-replaced`, `websocket-messages`, `server-handover` | 5.2, 5.3, 5.4 |
| search, by the implementer (`tasks.md` 1.6) | none | 5.5 |
| field | none here: `signalling-in-stores` | 5.4 |

The tests enter by what stays or is named in the design: `createProxyTunnelServer()` without arguments, `setEndpointHandler`, `stateOf`, `isConnected`, and `leave()` and `stay()` of the tunnel server, which is where `instance-role.js` calls them.
`createProxyStores` has no test of its own: each of its duties is seen through the tunnel server.

Added after the second review of the change:

| Case | File | AC |
|---|---|---|
| a change of a store and a probe at the bound of the queue and one byte above it; a real `ws` client that does not read | `proxy-stores` | 5.1 |
| a further `proxy.sync` of the same store on a tunnel, then one with another `subject`; two tunnels of one process and a restart are the existing cases | `proxy-stores` | 5.1 |
| each close of a registered tunnel with 0 and with 1 byte queued; a real `ws` client that does not read, replaced | `proxy-stores` | 5.1 |
| a tunnel that `ws` is closing, ended in each way, over a fake socket; a real one for a close frame of the client, a protocol error and a message over the limit, replaced | `library-closing-tunnel` | 5.1 |

A `proxy.sync` with another `source` cannot reach the replica: the tunnel accepts one `source`, that of its proxy, and drops another with a `[contract]` line.

## Case coverage

- Positive: a state before and after the registration, a change of it, the proof, a restart, two tunnels, a reported address of each kind.
- Negative: a foreign fact, a state that is no object, with a field more, with a metric that is a text, with a film named by an object; 28 forms of an address the contract refuses, 15 texts that are no address; the old forms of state and address.
- Boundary: a state of exactly 65 536 bytes; 10 000 messages; the ports 1 and 65 535; a text of 45 characters as `externalIp`; ten refused addresses, a valid one among them.
- Sequence: `leaving` false, true, false, true; a tunnel registered during the hand-over, a first one and a renewal; each check of an address that ends after a renewal, a restart, a departure, another address and a refused one.

Deliberate gaps:

- A text of more than 45 characters as `externalIp` is refused by the schema of the contract (`maxLength`), so it closes the tunnel. The scenario "An `externalIp` that is not accepted" says "of any length"; the test ends at 45.
- What a page's invented id makes: no message of a page names a proxy to the stores before `signalling-in-stores`.
- The time of the first synchronization is a line of the contract.

### Existing tests

| File | What happens |
|---|---|
| `proxy-tunnel-contract` | the state comes from the store; cases for the two old forms and for a `proxy.sync` that is refused; the rows of the old state are gone |
| `proxy-tunnel-replaced` | "a state/an address on a replaced connection is not taken" are removed, the requirement is; new ones say what both tunnels carry |
| `proxy-tunnel-identity` | the message before the proof is an event of a store |
| `proxy-endpoint-check`, `-wire` | a wrong form closes the tunnel and writes `[sync] refused`; only a text that is no address writes the line of the address |
| `reachability-current-check` | "connected again" is two cases, a renewal (stored) and a restart (not stored) |
| `websocket-messages` | the rows of `proxy-state` are removed, and the two tests of its numbers |
| `instance-role`, `server-handover` | `leave()`, `stay()` and `leaving` in place of `askToMove` and `server-moving` |
| `proxy-answers-contact`, `proxy-choice`, `log-line-values` | the state and the address come from the store |

`proxy-tunnel-departures`, `registration-moves-on` and `proxy-registry-without-name` need no change: none of them says a state or reads what the server sends. `fixtures/viewing-proxy.js` is the proxy's side of the viewer's stores and not of the tunnel's; the tunnel's side is new, `fixtures/tunnel-proxy.js` over `fixtures/store-end.js`, and the turns in which its messages arrive are `fixtures/turns.js`.

## Rules and exit

- Every new or rewritten test was seen red on `5cf32e9d` for the missing behaviour (no state, no line, no close, no `leave()`), with the contract of the proxy's commit `questions-in-stores`, which `tasks.md` 1.1 names. With a contract that has no option `legacy` the tests of `signal` and `can-serve-response` fail too: they belong to the two changes that follow.
- No test waits a chosen time: messages of fakes arrive in turns of the event loop, a wait for a process ends with its line, and a limit only turns a hang into a failure.
- Exit: `npm test` passes without a `todo` of this change, and the search of `tasks.md` 1.6 finds nothing.
