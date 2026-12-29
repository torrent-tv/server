# Test plan

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Numbers of tests are those of `design.md`, "Tests".
This plan covers commit 1; the parts for commits 2 and 3 are added with them.

## Commit 1: answers with contact data only (AC 10)

### Scope and risk

| File | Tests | Depth |
|---|---|---|
| `services/proxy-choice.js` (`move`) | `proxy-choice`, `proxy-tunnel-replaced`, `websocket-messages` | high |
| `services/proxy-candidates.js`, `routes/api/proxy-clients/{choose/post,health/get,can-serve/post}.js` | `proxy-answers-contact`, `proxy-choice`, `proxy-tunnel-replaced`, `proxy-registry-without-name`, `proxy-tunnel-departures` | high: what leaves the server |
| the log line of a narrowed choice | `log-line-values` | low, with the escaping of the id |
| `public/components/proxy-selector/proxy-selector.js` (`betterProxyIdFor`) | `proxy-selector` | high: a wrong answer reconnects the page |

Out of scope: `public/components/loading/loading.js` (`#filmForChoice` moves one expression of three calls and changes
no behaviour), the console line and debug state of the selector (they lose a field and decide nothing),
`routes/api/proxy-clients/get.js` (not changed). No torrent code is touched.

### Types and levels

Unit: `chooseProxy`, `betterProxyIdFor`. Integration: the real routes, store and tunnel server with fake proxy sockets,
and `server.js` on `127.0.0.1` as the existing files start it. No end-to-end run for this commit.

    node --test test/proxy-choice.test.js test/proxy-answers-contact.test.js test/log-line-values.test.js \
      test/proxy-selector.test.js test/proxy-tunnel-replaced.test.js test/websocket-messages.test.js

### Cases

| Test | Positive | Negative and boundary |
|---|---|---|
| 1, `proxy-choice` | `move` true: another holds the film | false: nobody holds it, both do, the holder has no room, no `current`, no proxy left |
| 2, `proxy-answers-contact` | the keys of `choose`, of each proxy of the three answers | no proxy left (`chosen: null`); no stated number and no decision word in any answer; a metric added to the stored state |
| 3, `log-line-values` | one reason with an id holding line breaks and longer than 8; two reasons joined by `+` | nothing narrowed; no proxy |
| 4, `proxy-selector` | `move: true` gives the id | `move: false`, no `move`, `chosen: null`, a failed request give `""` |

Not covered: a `current` that is no longer in the pool; the rule of `move` does not treat it apart.

### Changed tests and what they replace

| File, test | Old expectation | New expectation, marked `todo` |
|---|---|---|
| `proxy-choice`, "what a proxy says over its tunnel ..." | waits for `chosen.holdsThisFilm`, then `chosen.metrics.encodeSpeedX` 3, then a number in `chosen.rttMs` | `move` false without `current`, then waits for `move` with another `current`; neither field is read (`proxy-tunnel-contract` has the round trip) |
| `proxy-tunnel-replaced`, "the server offers a proxy by what its newer tunnel said ..." | `chosen.holdsThisFilm` | `move` with `current: "another"` |
| `proxy-tunnel-replaced`, "the server gives on the answers ..." | `clients` `[{ id, offer }]` | `clients` `[{ id: "proxy-1" }]` |
| `websocket-messages`, the 17 tests that end in `stillWorks()` | `chosen.holdsThisFilm` true | `move` true with `current: "another"` |
| `proxy-selector`, the fixture of the chosen proxy and of the answer | `holdsThisFilm`, `narrowedBy` | contact data and `move`; passes before and after, unmarked |

### Rules and exit

Every test marked `588 AC 10` fails before the code: the answers still carry the proxy's state and no `move`, the page
reads `holdsThisFilm`, and no line is written for a narrowed choice. Unmarked new tests pass before and after. Exit:
`npm test`, run in CI.
