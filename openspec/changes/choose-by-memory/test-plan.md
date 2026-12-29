# Test plan

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Numbers of tests are those of `design.md`, "Tests".
This plan covers commits 1 and 2; the part for commit 3 is added with it.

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

## Commit 2: the page goes on after a refusal at registration (AC 8)

### Scope and risk

| File | Tests | Depth |
|---|---|---|
| `public/components/loading/loading.js` (`#registerTorrent`, `#leaveProxy`, `refused` of `#acquireTransport`, the three callers) | `registration-moves-on` | high: the opening, its Retry and its cancel |
| `public/domain/torrent-session.js` (`registerSourceOnProxy`) | `source-registration-contract` | high |
| `proxy-selector.js` (`refused` of `chooseBestProxy`) | `proxy-selector` | high |
| `routes/api/proxy-clients/choose/post.js` (the words of the tried line) | `log-line-values` | low |

Out of scope: the other callers of `registerSourceOnProxy` (warm-up, statistics, subtitles, a reconnect), which are not
changed. No torrent code is touched; every proxy is a fake.

### Types and levels

Unit: `registerSourceOnProxy`, `chooseBestProxy`. Integration: the page's methods cut out of its text, its own connection
methods included, over the real `ProxySelector` and the server's `chooseProxy`, so that the pool is narrowed as the server
narrows it; `fetch` and the WebRTC connection are fakes. No end-to-end run: a proxy that refuses needs a real torrent.

    node --test test/registration-moves-on.test.js test/proxy-selector.test.js \
      test/source-registration-contract.test.js test/log-line-values.test.js

### Cases

| Test | Positive | Negative and boundary |
|---|---|---|
| 5, `source-registration-contract` | 409 `no-capacity` is `NoCapacityError`, and is asked again | 409 with another outcome, 409 with no JSON, 500 |
| 6, `registration-moves-on` | the second proxy takes it; a less preferred third one after the second cannot be connected to; the third after two refusals | every proxy refuses, with and without a chosen file, each connection closed; a `can-serve` restriction; another failure on the first and second proxy; a proxy given again; cancel and replacement; no other proxy to connect to, on and off the viewer's network, with and without a refusal before it |
| 7, the same file | a `.torrent` file and a magnet link go on with the next proxy | the only proxy refuses: the text, Retry runs the flow again |
| 8, the same file | a chosen file is registered and planned on the next proxy, the status says metadata is fetched | none left: `proxyCannotKeepUp`, Retry of that file and position |
| 9, `proxy-selector` | the refused stand in `tried` of the first question, those not connected to are added, `onlyIds` is kept | without a refusal the first question has no `tried` |

Not covered: a caller that joins a connection attempt already made with refused proxies; the page leaves the connection and
asks for the next one in one synchronous step.

### Tests marked `todo`, and what the code does instead

| Test | Observed on the code before the amendment |
|---|---|
| a proxy less preferred than one that cannot be connected to is still asked | the registration ends with `NoCapacityError` |
| the connection to a proxy that refused is closed, also when no other is left | only the first connection is closed |
| a restriction to proxies that can serve a described file stays ... | no rejection: a proxy outside the restriction takes the torrent |
| a proxy on the viewer's network that cannot be reached after a refusal ... | the connection's own error is thrown, not the refusal |
| the proxies that refused the film stand in tried ... (`proxy-selector`) | the first question has no `tried` |

The tests of `otherProxiesFor` and of the restriction the registration set are removed with those parts.

### A registration that succeeds after the opening was overtaken

| Test, marked `todo` | Observed on the code before it |
|---|---|
| a registration that succeeds after a newer opening replaced this one, or after a cancel, is cancelled | it returns normally |
| a `.torrent` file taken after a newer opening replaced it leaves the source of the newer one | `#activeSourceKey` is this opening's key and its files are asked for |

### A restriction holds for the viewing it was set in

Over the real `#beginPlaybackAttempt`, in the same file.

| Test | Observed on the code before it |
|---|---|
| a second film after a refusal under a restriction is asked of any proxy (`todo`) | it is asked of the restriction's proxy alone and refused again |
| Retry after it, likewise (`todo`) | the same |
| an attempt after a move keeps the restriction (unmarked) | passes before and after |

`loading-attempt-failure` cuts `#beginPlaybackAttempt` without the page's fields, so its page declares `#restrictProxiesTo`.

### Changed tests and what they replace

| File, test | Old expectation | New expectation |
|---|---|---|
| `log-line-values`, the two tests of the line of a tried proxy | `a viewer could not connect to proxy` | `a viewer could not use proxy` |

### Rules and exit

The other tests of commit 2 are true of the code before and after the amendment and are unmarked. Exit: `npm test`, run
in CI.
