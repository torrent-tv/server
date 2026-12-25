# Tasks: One contract for messages (server and page)

Issue torrent-tv/meta#574, stage 2. One commit, "contract on server and page" (changeset `minor`); it builds, runs and passes `bash
scripts/check.sh all`. Merged once npm serves `@torrent-tv/contract` 0.1.0 and the add-on release with the new proxy exists. The two halves
cannot be separate commits: the page and the server's tunnel meet the same new proxy.

- [x] 1. `package.json` and lock: `@torrent-tv/contract` 0.1.0, exact; `dependencies.yml`: `ncu` rejects it. Until npm serves it, the local
      tests use the tarball of `npm pack` in the proxy's `contract/`; the lock file is written, and the branch pushed, after that.
- [x] 2. `server.js`: the two `/vendor/` folders and `maxPayload`; `public/index.html`: the import map.
- [x] 3. `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`. AC 2.2.
- [x] 4. `public/domain/webrtc-proxy.js`: the reader, the request sender, the ping, the report, `link.tunnel-unseen`; the reader of `response-chunk`
      and `base64ToBytes`, if nothing else uses it, go. AC 2.2.
- [x] 4.1 `public/domain/viewer-id.js` (new), `torrent-session.js`: one id for each page load.
- [x] 5. `public/domain/transport/control-connection.js`: `seq` from the result of `onMessage`. AC 2.2.
- [x] 6. `README.md` (the sequence diagrams and the wire table, which still names `response-chunk`), `docs/layout.md`, comments, and the open changes
      `chunked-request-bodies`, `proxy-identity` and `request-demand-report` (`design.md:15`, `:169`): the names of the old messages.
- [x] 7. Archive this change.
- [ ] 8. After release and the host's update: AC 2.4 (the coordinator).

## Acceptance criteria

| AC | Check |
|---|---|
| 2.2 | `npm test`: the scenarios "Each bad message" of `message-contract`, on the real tunnel server, tunnel route and `WebRtcProxy` with fakes |
| 2.4 | Field: a film opens and plays; the logs of proxy, server and page for that opening hold no `[contract] dropped` line |

## Test plan

Written by the test writer from the issue, this change and the proxy's design only.

### 1. Scope and risk

1. Files in scope, with the tests that cover each:
   - `services/proxy-tunnel-server.js`, `routes/ws/proxy-tunnel/get.js`: `test/proxy-tunnel-contract.test.js` (new),
     `test/proxy-tunnel-identity.test.js`, `test/proxy-choice.test.js`, `test/websocket-messages.test.js`,
     `test/proxy-tunnel-replaced.test.js`, `test/log-line-values.test.js`, `test/proxy-endpoint-check-wire.test.js`,
     `test/handover-route.test.js`.
   - `public/domain/webrtc-proxy.js`, `public/domain/transport/control-connection.js`, `public/domain/viewer-id.js`,
     `public/domain/torrent-session.js` (its consumer id): `test/webrtc-proxy-contract.test.js` (new),
     `test/webrtc-control-connection.test.js`, `test/control-end-during-loading.test.js`,
     `test/webrtc-proxy-request-demand.test.js`, `test/webrtc-proxy-tunnel-unseen.test.js`.
   - `server.js` (`maxPayload`, the `/vendor/` folders), `public/index.html` (the import map): `test/contract-served.test.js` (new).
2. Files out of scope: the contract itself (`envelope.js`, `validators.js`, `replica.js`; tested in the proxy repository);
   `routes/ws/browser-signal/get.js` and `services/instance-role.js` (their messages do not change; only the limit of 262 144 bytes is
   checked on their routes); `public/domain/transport/link-probe.js` (sends no message); `public/domain/tunnel-watch.js` (does not change;
   `test/tunnel-watch.test.js` stays as it is).
3. Depth. Hostile input at both readers, the end of a request and WebRTC signalling: high, every case of part 3. HLS delivery: one case,
   the refusal that is now an answer. State machine, waiting model, disk, release scripts: not touched. Torrent startup: not touched. Checked
   statically: the server and the page's modules hold no torrent client; the peers, channels and sockets of the page tests are fakes on
   `globalThis`; `server.js` runs as a child on `127.0.0.1` in `contract-served` and `proxy-choice`, and its only client is the test.

### 2. Types and levels

1. Unit, `node --test test/webrtc-proxy-contract.test.js test/webrtc-control-connection.test.js test/control-end-during-loading.test.js
   test/webrtc-proxy-request-demand.test.js test/webrtc-proxy-tunnel-unseen.test.js`: `WebRtcProxy` and `ControlConnection` over fakes.
2. Integration, `node --test test/proxy-tunnel-contract.test.js test/proxy-tunnel-identity.test.js test/log-line-values.test.js`: route, tunnel
   server and store, wired as in `server.js`, over a fake socket. `node --test test/contract-served.test.js test/proxy-choice.test.js
   test/proxy-endpoint-check-wire.test.js test/handover-route.test.js`: the real `server.js`. `node --test test/websocket-messages.test.js
   test/proxy-tunnel-replaced.test.js`: both.
3. End to end: AC 2.4, in the field.
4. Messages of the other side come from `test/fixtures/contract-events.js`, which writes them from the table of types and not with the
   contract's `write`. The tests read lines, sent messages and served answers, no internal name.
5. Exit: `npm test`. Before npm serves the package, `node_modules` holds `contract/` of the proxy's commit `c7114007` and `tinybase` 10.1.0.

### 3. Case coverage

All are AC 2.2. "Guard" passes on `e9c6dbf` and has no `todo`.

| Requirement, scenario | Tests |
|---|---|
| Each bad message on a tunnel | 20 messages: broken JSON, no object, `null`, too long, unknown type, the server's own type, a proof nobody asked for, the old forms, a legacy kind as an event or with `specversion`, another proxy, a viewer with the proxy's id, one wrong field or attribute. Each: the exact line, with `console.warn`, no change, the next ping and echo handled |
| Each bad message on a data channel | 23 messages on the media and on the control channel, a request waiting on each: the exact line, no request settled, nothing pushed to the page, no probe in either report, the request then answered. One on `proxy-fast`. Probes of another proxy, or without `seq`, start no silence watch |
| A probe counts once | Two probes with one `seq`, or the second older: no silence watch, and the report names the newest |
| A round trip (design, as today) | A `link.echo` without `sentAt`, of a time to come, or on a replaced connection changes nothing |
| A wrong field in today's form (`websocket-messages`) | `websocket-messages`: every field with every wrong type changes nothing, answers no open question and leaves the tunnel open, with one `[tunnel]` line for a connection; that line and the `[contract]` lines are counted apart; the same for `sentAt` of a `link.echo`, with the `[contract]` line |
| Before the proof | The four legacy kinds without a line, with every wrong type in their fields too, then the proof. Every wrong type in `publicKey` and `signature`: a line, connection open. 8 bad messages: a line, connection open, then the proof registers. A dropped proof, sent at 5 s, ends at 10 s |
| A frame with another flag | Flags 2, 3, 128; 0 and 1 byte; shorter than its header says. The exact line, and the answer is complete without it |
| Bounded lines; dropped messages before and after the proof | 20 lines, then `more=` once at the end: tunnel, tunnel before the proof, 15 and 15 around the proof, `registerConnection` without the route, media with `proxy-fast`, control and its replacement, a lost connection |
| A proxy's id with control characters | One exact line each. Page: a line break, U+0085. Server: these, U+007F, U+2028, U+2029, U+202E |
| A replayed proof | `proxy-tunnel-identity`, "a proof made for the nonce of another connection …"; a valid proof with another `causationid` registers; one without it is among the bad messages before the proof |
| A message of a request that names a ping | `http.response`, `http.cancel`, a frame, a last frame: no line, then the `link.echo` ends the ping. The reverse: a `link.echo` that names a request |
| A long body on the control channel | It goes on at the media channel's mark, on the first control channel and on one built again |
| A page is one sender; a reconnect | Three connections to two proxies, every type the page sends, both channels; two sessions of one process and of another. Ids that a URL escapes |
| The server is one sender (design) | Challenge and probes of two connections; another tunnel server |
| A probe of the control channel | `webrtc-control-connection`: "probe reports contain only …", "silent control is replaced …" |
| A refusal; an answer that breaks off; a small body; an abort | One test each; also an answer of 408 and an `http.cancel` while the body is being sent, on both channels: no further frame; an abort after either sends nothing; a request aborted before it starts; a cancel without reason, an unknown request, an empty answer, no body, 65 536, 65 537, 131 072 and 131 073 bytes, an abort on both channels |
| The page's own events | All types it sends pass `read`, with a counter the browser left out and a channel it does not name, which the closed `channels` has no place for |
| One byte too many | 262 144 and 262 145 bytes on the three WebSocket routes of the real server; `websocket-messages`: whole and in fragments, before the proof too, on the tunnel with a `signal` that a page then gets or does not get |
| Every mapped module is served | The map and the policy of the served page; each address of the map and `envelope.js`, `validators.js`, `replica.js` with all their imports; each TinyBase address is the file its name leads to in the package; the page's whole module graph, which reaches the envelope and the validators and not the replica |
| `proxy-pool` | Legacy: `proxy-registry-without-name` (guard). `k1-`: `proxy-tunnel-identity`, "sends no name …" |
| `tunnel-watch` | `webrtc-proxy-tunnel-unseen` for the event; the rest `tunnel-watch.test.js` (guard) |

Not covered by a test: the outcome `echo` of a ping in the wait trace (no requirement names it), `ncu` rejecting the package (`dependencies.yml`; a reading at review, no scenario names it) and the exact version
(`check.sh pins`).

### 4. Rules and exit

1. Before the code, the tests with `todo` fail because the page sends and reads the old form ("no http.request was sent"), the server
   sends no `identity.challenge` and writes no `[contract] dropped` line, `/vendor/contract/` and `/vendor/tinybase/` answer 404, the page has no import
   map, and a message of 262 145 bytes is accepted. Many cases of one table stop at the same first step, the request or the challenge in the
   new form; what tells them apart shows only with the code, by mutation.
2. "everything the page sends passes the reader" imports the contract, in the test itself, so without the package only that test fails for its absence.
3. Clocks are `mock.timers`; the server tests wait for a pong, which comes after the answer to the message before it.

### 5. Existing tests that held the old form

Changed: `control-end-during-loading`, `proxy-choice`, `proxy-tunnel-identity`, `webrtc-control-connection`, `webrtc-proxy-request-demand`,
`webrtc-proxy-tunnel-unseen`; `websocket-messages`, `proxy-endpoint-check-wire`, `proxy-tunnel-replaced`, `handover-route` and `log-line-values`,
which send `link.ping`, `link.echo` and `identity.proof` as events. Two cases of `websocket-messages` went, their behaviour is checked in
`proxy-tunnel-contract`: the answer to a ping ("a link.ping is answered by one link.probe …") and an echo of a time in the future ("a link.echo of a
time to come …"). A proof without a signature, or with one that is no text, is now dropped and no longer refused: its two cases moved to the
10 s limit. The case of the base64 chunk went with `response-chunk`. Not changed, matched by chance: `server-handover` (`x-proxy-id: probe`, a proxy
that answers a `health-request` nobody sends) and `static-release` (a file named `probe`).
