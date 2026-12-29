# Test plan

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Numbers of tests are those of `design.md`, "Tests".
This plan covers commits 1 to 4.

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

## Commit 3: the choice by memory (AC 10)

### Scope and risk

| File | Tests | Depth |
|---|---|---|
| `services/proxy-choice.js` (the preference and `move`) | `proxy-preference`, `proxy-choice` | high: which proxy a viewer gets, and a reconnect |
| `services/proxy-tunnel-server.js` (two metrics) | `websocket-messages` | high: input from a proxy |
| `routes/api/proxy-clients/choose/post.js` (`torrent`, the log line) | `proxy-answers-contact`, `log-line-values` | high for the check of the input, low for the line |
| `public/domain/bencode.js`, `torrent-parser.js`, `torrent-session.js` | `torrent-size`, new | high: the number the choice rests on |
| `proxy-selector.js`, `loading.js` (the three questions) | `proxy-selector`, `proxy-choice-film`, `registration-moves-on` | high |
| `routes/api/proxy-clients/can-serve/post.js`, `loading.js` (`#proxiesThatCanServe`) | `proxy-answers-contact`, `registration-moves-on` | high: the answer takes the page off a proxy |

Out of scope: `README.md`. No torrent code is touched: every text of a torrent is written in the test, every proxy is a fake.

### Types and levels

Unit: `choosePool`, `chooseProxy`, `parseTorrentBytes`, `torrentSize`, the selector. Integration: the real route, store and
tunnel server with fake sockets; the page's methods cut out of its text. No end-to-end run: memory narrows nothing without
a real torrent on a proxy with little free memory; the field check is task 4.

    node --test test/proxy-preference.test.js test/proxy-choice.test.js test/websocket-messages.test.js \
      test/proxy-answers-contact.test.js test/log-line-values.test.js test/torrent-size.test.js \
      test/proxy-selector.test.js test/proxy-choice-film.test.js test/registration-moves-on.test.js

### Cases

| Test | Positive | Negative and boundary |
|---|---|---|
| 10, `proxy-preference` | each number alone leaves a proxy out; equal is enough; the place in the order | nothing or one number stated; all refuse; no torrent; an unreachable proxy with memory |
| 11, `proxy-choice` | `move` true: the one in hand would refuse | false: both would, or it was left out for its encoder or reachability |
| 12, `websocket-messages` | both, one, neither of the two numbers | each wrong type, a number that is not finite |
| 13, `proxy-answers-contact` | none, null, zeros are answered; the two numbers are in no answer | negative, fractional, unsafe, missing, text, array, not an object: `400` |
| 14, `log-line-values` | numbers stated and not stated; with the reason `memory` | no proxy, no line |
| 15, `torrent-size` | values of one file, of a list, of a dictionary, of a key; 100 files more give 600 | magnet before and after its files; no source |
| 15, `proxy-selector`, `proxy-choice-film` | `torrent` in each question | a magnet link: no `torrent` |
| 16, `proxy-answers-contact` | a proxy without the memory is neither asked nor named; the line with the counts and the size | each number alone and both, equal, one and none stated; all left out; no torrent and a null one ask everybody; a wrong `torrent` is `400`; no line when nobody is left out |
| 17, `registration-moves-on` | after the move for memory the name of the file leaves the page where it is: the real `#preferProxyFromFilename` and `#proxiesThatCanServe` over the server's `can-serve` route | the refusing proxy is the only one the name suits |

Not covered: a proxy that states one number only, in the log line (the design names the line for a proxy that sent none);
`current` outside the proxies left after `tried` and `onlyIds` in `move`.

### Changed tests

| File, test | Change |
|---|---|
| `websocket-messages`, the stored metrics (two tests), marked `todo` | six metrics in the place of four |
| `proxy-answers-contact`, the fake state | states the two numbers; still unmarked |
| `proxy-choice-film`, `registration-moves-on` | the fake session answers `torrentSize`; the method that leaves the proxy for the film is found by its form, so its rename needs no edit |

### Rules and exit

Every test marked `588 AC 10` fails before the code: nothing reads `torrent` or the two metrics, no value is counted and
`torrentSize` does not exist. Unmarked new tests pass before and after. Exit: `npm test`, run in CI.

## Commit 4: a proxy that refused is not chosen again (AC 10)

### Scope and risk

| File | Tests | Depth |
|---|---|---|
| `public/components/loading/loading.js` (`#preferProxyFromFilename`, `#registerTorrent`, `#acquireTransport`, `#useProxyForTheFilm`) | `registration-moves-on` | high: the opening, its repetition and its cancel |
| `public/components/proxy-selector/proxy-selector.js` (`tried`, `onUnreachable` of `chooseBestProxy`) | `proxy-selector` | high |

Out of scope: the server, which already leaves out every proxy named in `tried`. No torrent code is touched; every
proxy is a fake.

### Types and levels

Unit: `chooseBestProxy`. Integration: the page's methods cut out of its text over the real `ProxySelector`,
`chooseProxy` and `can-serve` route. No end-to-end run: a proxy that refuses needs a real torrent.

    node --test test/registration-moves-on.test.js test/proxy-selector.test.js

### Cases

| Test | Positive | Negative and boundary |
|---|---|---|
| 18, `registration-moves-on` | after a refusal of the plan the file plays on the other proxy | a page limited by the plan asks nothing of the name; a refuser is left out of the name's answer; nobody left is no restriction; with no refusal the name still moves the page |
| 19, the same file | the fourth takes it, the unreachable second is connected to once and is named to the server with its error | a later registration tries the unreachable one again |
| 19, `proxy-selector` | `tried` with its errors in the first question; `onUnreachable` gets each one not connected to | not one on the viewer's own network |
| 20, `registration-moves-on` | the connection in hand stays open: the question about the film, and the question about the file's name, after which the next choice is not limited by the name | each cancelled, and replaced |
| 21, `registration-moves-on` | the name suits the proxy in hand and another one; the one in hand states less than the torrent since it took it: nothing is closed, the plan is asked of it | the page is not limited by the name |
| 21, `proxy-answers-contact` | `current` is asked and named whatever it states, and is not counted as left out | another one below the torrent is not asked; a `current` that is no text of at most `MAX_PROXY_ID_LENGTH` is `400`; none, `null` and the greatest length are answered |

| 22, `registration-moves-on` | the one proxy the name suggests refuses, or cannot be connected to (on the viewer's own network too, tried on the public and the local path): the proxy left for it takes the file, each is connected to once, the page is not limited, the line is written once | a limit from the plan, set after one from the name, stays: refused or unreachable, the opening ends as before, and no line |
| 23, `registration-moves-on` | A refused in this viewing and states no memory; B takes the torrent and has no room for one more encode; the name suits C only, which states less free memory and cannot be connected to: A is not connected to again, and B takes the file | a proxy given up as a refuser is not chosen again once a name is given up; the proxy left for the file is B |

In these set-ups a proxy that has taken the torrent states that much less, and is not lowered again by the same torrent.

Not covered: the question whether to leave the proxy in hand does not name the proxies an earlier opening could not
connect to (`design.md`, "Commit 4").

### Changed tests

| File, test | Old expectation | New expectation, marked `todo` |
|---|---|---|
| `proxy-selector`, test 9, the proxies that refused | `refused`, ids, sent as `no-capacity` | `tried`, `{ id, error }`, sent as given |

### Rules and exit

A repeated opening ends by a count of registrations and connections, not by the test's time limit. Every test marked
`588 AC 10` fails before the code. Unmarked new tests pass before and after. Exit: `npm test`, run in CI.
