# Design: a proxy is chosen by the torrent and its free memory

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Code is `origin/main` `a1c27759`; "loading" is
`public/components/loading/loading.js`, "selector" `public/components/proxy-selector/proxy-selector.js`.
Commit 1 lands before commit 3: with 3 the server keeps the memory numbers of a proxy, and only 1 keeps them
off its answers. So 1 is reverted only together with 3; 2 and 3 can each be reverted alone.

## What the page knows, and when

| Moment | Known of the torrent |
|---|---|
| the page opens: `#connectEarly` takes a proxy (loading:2708) | nothing, or the infohash in the address |
| a `.torrent` is dropped: `openParsedTorrentDetails` (`torrent-session.js:616`) | the text that will be sent (`sourceValue`, base64), every file with its size, the infohash |
| after that, before anything is sent: `#useProxyThatHoldsTheFilm` (loading:2991) asks `choose` | the same: here the choice by memory is made |
| a magnet link | the infohash; no size and no files until the proxy has read them from the swarm |

The server needs two numbers of it: the length of the text and the number of values it states. The size of the
film does not count: what a torrent costs at its registration is its description.

## Commit 1: answers with contact data only

**Who reads the answers** (read on 2026-12-29 in `origin/main` of each repository):

| Reader | Reads |
|---|---|
| selector, `choose` | `chosen.id`, `baseUrl`, `sameNetwork`, `holdsThisFilm`; `candidates` and `narrowedBy` for the debug state and one console line |
| loading:4676, `can-serve` | `clients[].id` |
| infra `scripts/proxy-pool.mjs:33`, `health` | `clients[].id` (used by `verify-site.mjs` and `verify-page.mjs`) |
| meta `stand/wedge/driver.mjs:106`, `health` | `clients[0].id` |

So no other repository changes.

**Server.** `services/proxy-candidates.js` gets the one function that makes a candidate public:

```js
/** What a page may know of a proxy (torrent-tv/meta#544): how to reach it, nothing it measured or holds. */
export const contactOf = ({ id, baseUrl, sameNetwork }) => ({ id, baseUrl, sameNetwork });
```

Named fields, not a list of fields to drop: a new fact about a proxy then stays on the server.

| Route | Answer |
|---|---|
| `choose/post.js` | `{ chosen: contact or null, move, candidates: contacts }`; no `narrowedBy`, no `score` |
| `health/get.js` | `{ clients: contacts, left }`; `left` as today |
| `can-serve/post.js` | `{ asked, clients: [{ id }] }`; `offer` and `rttMs` are what a proxy measured |

`chooseProxy` returns `move` beside `chosen`. The rule is the page's of today (selector:95), moved:

```js
const move = chosen !== null && Boolean(current) && chosen.id !== current && chosen.holdsThisFilm === true;
```

**Log.** `narrowedBy` goes to the server's log, one line for a choice that narrowed the pool:
`[proxy-choice] chose "<id8>" of <n>, narrowed by <reasons>`, `<n>` the number of `candidates`.

**Page.** `betterProxyIdFor` returns `move === true ? chosen.id : ""`. The typedef `ChosenProxy`, the debug
state and the console line lose `holdsThisFilm` and `narrowedBy`. The three questions of loading (4822, 4972,
5006) take what they say of the film from one method, so that a later fact is added once:

```js
/** What a choice of a proxy is told about the film in hand. */
#filmForChoice() { return { infoHash: this.#currentInfoHash() }; }
```

The open change `connection-reliability` says that `health` carries `reachable` (`proposal.md`, "What Changes";
its `proxy-selection` spec, first requirement). Reachability stays in the server's table and its preference
stays; the two texts are corrected in this commit.

## Commit 2: the page goes on after a refusal at registration

The proxy answers `POST /api/sources` with `409` `{ outcome: "no-capacity", reason: "memory", figures: null }`,
before the body is read or, for the number of values, after it.

**What exists and is used.** `NoCapacityError` (`proxy-outcome.js:188`) with the viewer's text and Retry, and the loop of
`chooseBestProxy`: it asks the server for a proxy, names in `tried` those it could not use, and goes on to the next one until
none is left. A proxy that refused the torrent is one more that could not be used, so it only has to stand in `tried` from the
start. The page then restricts itself to nobody, and each proxy of the pool gets its turn, a less preferred one too, while
the one that cannot be connected to is not on the viewer's own network: at such a proxy `chooseBestProxy` throws and the
search stops (below).

1. `torrent-session.js`, `registerSourceOnProxy`: a `409` whose JSON body says `outcome: "no-capacity"` is
   thrown as `new NoCapacityError(body)`, as at line 1607. Every other failure keeps its error.
2. Selector, `chooseBestProxy({ ..., refused = [] })`: `tried` starts as `refused.map((id) => ({ id, error: "no-capacity" }))`.
   `onlyIds` is sent as before.
3. Loading: `#acquireTransport({ onConnecting, refused = [] })` keeps `refused` in the record of the attempt, and
   `#connectTransport` hands it to both of its questions. A caller that joins an attempt in flight changes nothing of it.
   The lines that close the connection in hand stand twice today (`#useProxyThatHoldsTheFilm`, `#restrictProxiesToPool`);
   they become `#leaveProxy()`, used by both and by 4.
4. Loading, new, the one way an opening registers its torrent:

   ```js
   async #registerTorrent({ onConnecting } = {}) {
     const epoch = this.#playbackEpoch;
     let refusal = null;
     for (;;) {
       let transport;
       try {
         transport = await this.#acquireTransport({ onConnecting, refused: refusal ? [...this.#refusedProxiesForThisOpen] : [] });
       } catch (error) {
         this.#throwIfCancelled(epoch);
         if (!refusal || error?.name === "AbortError") throw error;
         break;
       }
       this.#throwIfCancelled(epoch);
       if (!transport) throw viewerError(Loading.MESSAGES.noProxyAndNoWebseed);
       const asked = this.#proxy?.proxyId;
       try {
         const sourceKey = await this.#session.registerSourceOnProxy(transport);
         this.#throwIfCancelled(epoch);
         return { transport, sourceKey };
       } catch (error) {
         if (error?.outcome !== "no-capacity") throw error;
         this.#throwIfCancelled(epoch);
         const again = refusal !== null && this.#refusedProxiesForThisOpen.has(asked);
         refusal = error;
         if (!asked || again) break;
         this.#refusedProxiesForThisOpen.add(asked);
         this.#leaveProxy();
       }
     }
     // Retry reads the torrent again: no file has been chosen that it could resume.
     if (this.#sourceFlowHasNoFile()) this.#resumeState = { restartSource: this.#sourceFlow };
     throw refusal;
   }
   ```

   It ends: each turn adds one proxy to the refused, and a proxy that is given again ends it.
   An opening that a newer one has replaced is cancelled by its own epoch and changes nothing of the newer one.
   `#throwIfCancelled(epoch)` also runs after a registration that succeeded: without it an opening that was replaced
   or cancelled meanwhile returns normally, and its flow sets `#activeSourceKey` over that of the newer one.
   After a refusal, a failure to connect to any other proxy ends with the refusal, whatever the failure: none left
   (`NO_PROXY_AVAILABLE`), or one on the viewer's own network that cannot be reached, whose error `chooseBestProxy` throws as
   it is. The viewer then has the text for no capacity and Retry. The same failure with no refusal before it stays as it was,
   and so does any other failure of a registration, also on the second proxy.
   A restriction set from `can-serve` is not touched by the registration, and a proxy outside it is not asked. It holds for
   the viewing it was set in: `#beginPlaybackAttempt` empties `#restrictProxiesTo` where it empties
   `#refusedProxiesForThisOpen`, and a move to another proxy (`keepRefusedProxies`) keeps both. Without this a refusal by
   the only proxy of the restriction would have every later film and every Retry ask that proxy alone until a reload.
   `#moveToAnotherProxy` is not used and not changed: it finds proxies for a described file.
   In `#playVideoFile` the status after the registration is "fetching metadata", not "connecting".
   Without `restartSource` the Retry button would do nothing: `#onRetryPlayback` (loading:6491) returns when
   there is no resume state.
5. Its callers:

| Place | Change |
|---|---|
| `#processPlayback` (loading:2993-2998) | `const { transport, sourceKey } = await waitTrace.run("A4.register", () => this.#registerTorrent())` for the second `#acquireTransport`, its check and the registration |
| `#processMagnetPlayback` (loading:3498-3511) | the same for its connection and registration. A link is always short enough to be taken, so this refusal is not expected; the path is the same and needs no code of its own |
| `#playVideoFile` (loading:4275-4289) | `({ transport, sourceKey: earlySourceKey } = await ... "A10.register" ...)`, `transport` becomes `let`. The file can have moved to a proxy that has not seen the torrent (loading:4215, 4443). Its `catch` gets one branch before `throw registerError`: `no-capacity` throws `this.#armRetryableStall(fileIndex, Loading.MESSAGES.proxyCannotKeepUp)`, as a refused opening does (loading:6700) |

   The other callers of `registerSourceOnProxy` (warm-up, statistics, subtitles, a reconnect under the kept player)
   are not changed: they handle any failure, and none of them opens a film.
6. `choose/post.js`: a tried proxy is now also one that refused. The line becomes
   `[proxy-choice] a viewer could not use proxy <id8>: <error>`.

**What the viewer sees.** With another proxy: the opening goes on, one connection longer. With none:
"This proxy doesn't currently have enough capacity to prepare this video. Press Retry in a moment."
The connection to a refuser is closed when it refuses, the only proxy's too; Retry connects anew and starts with no proxy refused.

## Commit 3: the choice by memory

**What a proxy states.** `metrics.takesBodyBytes` and `metrics.takesValues`: the longest body and the
most values it takes now, by its own rule. A value of a torrent's text is a string, a key, an integer, a list or a
dictionary; the proxy foresees the memory of a parsed torrent from their number, a file of the usual form being six. The need of a torrent is never computed here: a torrent
above either number would be refused, and that comparison is all the server does. `services/proxy-tunnel-server.js`:
both names in `KEPT_METRICS`, one row each in `TUNNEL_MESSAGES` (`optional(Number.isFinite)`). The spec
`websocket-messages` gets a requirement of its own for them: the existing one is longer than `openspec validate --strict`
accepts in a changed requirement.

**What the page states.** `TorrentSession.torrentSize()`, beside the registration that sends the torrent:

```js
/** What a proxy must take of the torrent in hand; null for a magnet link, whose description is not known yet. */
torrentSize() {
  const { sourceType, sourceValue, values } = this.current ?? {};
  return sourceType === "torrent" ? { bodyBytes: sourceValue.length, values } : null;
}
```

The page reads every value already: `decodeNode` of `public/domain/bencode.js` runs once for each, keys included, which is
how the proxy counts. It is handed a counter and adds one at its start; `decodeBencode` answers `{ value, values }` to its one
caller, `parseTorrentBytes`, which puts `values` beside `files`, and the session keeps it in `current`. Nothing is parsed twice.

`#filmForChoice` adds `torrent: this.#session.torrentSize()`; `#choose` sends it when it is not null, and
`chooseBestProxy` passes it on. The body that is sent is longer by its other fields (about a hundred bytes):
that changes a verdict only at the edge itself, where the proxy decides.

`choose/post.js` accepts `torrent: { bodyBytes, values }`, both safe integers from 0; anything else is `400`.

**The rule**, `services/proxy-choice.js`:

```js
/** A proxy that states less than the torrent needs would refuse it. One that states nothing is not judged. */
function refusesTorrent(candidate, torrent) {
  const { takesBodyBytes, takesValues } = candidate?.metrics ?? {};
  return torrent != null && (takesBodyBytes < torrent.bodyBytes || takesValues < torrent.values);
}
```

A preference like the others: when every proxy would refuse, all stay, and the proxy answers for itself. An
exclusion could leave a viewer without a proxy over a reading up to 5 s old.

**Its place: second, after reachability, before room for an encode and before the film held.**

1. After reachability: a proxy that cannot be reached costs the viewer up to the connect timeout of 12 s
   (loading:4974), a refusal one request.
2. Before room for an encode: the refusal is certain and comes first, while a proxy without room for an encode
   can still play a film whose picture is copied. If one proxy has only the memory and another only the encoder, the
   second cannot even receive the torrent.
3. Before the film held: a holder judges the torrent before it knows which film it is (proxy
   `services/transport/data-channel-handler.js`, `store/source-registry.js`), so it refuses it too. The plan's
   exception for a holder was wrong.

`choosePool(candidates, torrent = null)` gets the step in the same form as the others, with the reason `memory`.
`chooseProxy` takes `torrent` in its options.

**The page that already has a proxy.** A proxy is taken when the page opens, before the film is known, so this is
the usual case. `move` becomes true also when the proxy in hand would refuse and the chosen one would not:

```js
const inHand = left.find((one) => one.id === current);
const move = chosen !== null && Boolean(current) && chosen.id !== current &&
  (chosen.holdsThisFilm === true || (refusesTorrent(inHand, torrent) && !refusesTorrent(chosen, torrent)));
```

The page moves before it sends the torrent, for one new connection. A proxy left out for another reason is still
kept, as today. `#useProxyThatHoldsTheFilm` is renamed `#useProxyForTheFilm`, and its comment says both reasons.

**The proxies that can serve a file.** The page also asks `can-serve`: with what the plan found, after a refusal, and
with what the file's name says, before the plan. It limits itself to the answer and leaves the proxy in hand. An answer that
names a proxy without the memory takes the page away from the one it moved to. So the request carries `torrent` too, from
`#proxiesThatCanServe`, and the route leaves out, before it asks, every connected proxy for which
`refusesTorrent(tunnelServer.stateOf(client.id), torrent)` is true. The proxy in hand is not judged so: it holds this
torrent already, which lowers what it states, and is not sent it again. The question about a name includes it, so there
`#proxiesThatCanServe` sends `current: <its id>` and no `exclude`; the route asks that proxy whatever it states. A `current`
that is no text of at most `MAX_PROXY_ID_LENGTH` is `400`, as in `choose`. `refusesTorrent` is exported. The check of a stated
`torrent` is one function beside it, `isTorrentSize(value)`, for both routes; a wrong one is `400` here as well. With nobody left the
answer is empty, which the page already reads as "no restriction" for a name and as "no other proxy" after a refusal. When it leaves
somebody out the route writes `[proxy-choice] can serve: <n> of <n> left out for memory; torrent <n> KiB, <n> value(s)`.

**A magnet link.** No size is stated, so memory narrows nothing; free memory counts through the score, as today.
Nothing is asked again when its description becomes known: the proxy then has the torrent and its peers.

**Log.** The line of commit 1 is also written for every choice with a stated torrent, and then ends in
`; torrent <n> KiB, <n> value(s); it takes <n> KiB, <n> value(s)`, with `not stated` in the place of each of the
last two numbers that the proxy did not send. KiB of the torrent are rounded up and those of the proxy down. So the field shows with one proxy too that the numbers
arrive. Every value in it is a number the server has checked, or the id through `JSON.stringify`.

**When it changes a choice.** With real torrents only on a proxy with little free memory: the largest of 574
needs 134 MiB, the one with the most files 466 MiB, on 2026-12-29. On the present host the least free memory in the field log
is 2315 MiB, and the pool has one proxy. What a viewing itself takes is not part of the comparison: see the proxy's
`report-free-memory`, "What is left out".

## Commit 4: a proxy that refused is not chosen again

Found by the review of commit 3, there before it. `#preferProxyFromFilename` runs at every opening of a chosen file and
knows neither who refused it nor that the page is limited already, so it can take the page back to a refuser.

1. It asks nothing when `#restrictProxiesTo` is set: that limit comes from what the plan found in the file, or from
   this question itself, and a name says less.
2. It leaves `#refusedProxiesForThisOpen` out of the answer. With nobody left there is no restriction. Each refusal adds
   one proxy to that set and nothing takes one out during a viewing, so the openings of a file end.
3. `#registerTorrent` asks for the next proxy with the refusers only, and one that could not be connected to in an earlier turn
   is tried again, for up to the connect timeout of 12 s. `chooseBestProxy` gets `tried`, a list of `{ id, error }`, in the place of
   `refused`, and a callback `onUnreachable({ id, error })`, called where it notes such a proxy. `#registerTorrent` keeps
   what it is told for its own turns, and names it with the refusers. It is not kept longer: a proxy that was
   not reachable once may be later.
4. `#useProxyForTheFilm` waits for an answer and then leaves the proxy in hand. An opening that was cancelled or replaced
   meanwhile must not: `#throwIfCancelled(epoch)` after the wait, with the epoch read before it. `#preferProxyFromFilename`
   waits for `can-serve` and then limits the page and leaves the proxy in hand: the same check, in the same place.
5. A limit that comes from a name is given up when no proxy within it takes the torrent or can be reached: a name is
   no more than a hint, and the proxy that was left may be the one that serves. The page keeps with the limit whether it
   comes from a name. Where `#connectTransport` has no connection within such a limit (none given, or none reached), it
   empties the limit and chooses once more among all. The `tried` are then also those it could not reach and those
   that refused in this viewing (`#refusedProxiesForThisOpen`, error `no-capacity`), whoever asked for the connection. A refusal needs
   nothing of its own: the refuser is `tried` in the next question, so the limit has nobody left. A limit from the plan stays.
   Line: `the proxies the file's name suggests cannot take it; choosing among all`.

Not changed: the question whether to leave the proxy in hand does not name proxies that an earlier opening could not
connect to. It costs one connect timeout, and only when the page has such a proxy to move to.

## Order of release

| Released | Alone it does |
|---|---|
| proxy `body-by-free-memory` (pull request 191) | refuses by free memory; the page of today shows its general message after the `409`, as after the `413` before |
| proxy `report-free-memory` (needs 191) | the server of today keeps only the metrics on its list, so the numbers are dropped and reach no page |
| server commit 1 | the answers are clean; every choice is as today |
| server commit 2 | with a proxy that never refuses at registration: nothing. With 191: the next proxy, or the right text |
| server commit 3 (needs 1) | with a proxy that states no numbers it is not judged, so every choice is as today |

Server and proxy can be updated in any order. The page is served by the server and changes with it.

## Files

| Commit | File | Lines |
|---|---|---|
| 1 | `services/proxy-candidates.js`, `services/proxy-choice.js`, `routes/api/proxy-clients/{choose/post,health/get,can-serve/post}.js` with their header comments | 40 |
| 1 | `selector`, `loading` (`#filmForChoice` and three calls) | 25 |
| 1 | `README.md:82` and the sequence at `:135`, `:184`; `openspec/changes/connection-reliability/proposal.md` and `specs/proxy-selection/spec.md` | 15 |
| 2 | `public/domain/torrent-session.js`, selector, loading | 75 |
| 2 | `routes/api/proxy-clients/choose/post.js` (one line), `docs/layout.md:111-118` (the move after a refused registration) | 10 |
| 3 | `services/proxy-choice.js`, `services/proxy-tunnel-server.js` (with the typedef `ProxyState`), `routes/api/proxy-clients/choose/post.js` | 45 |
| 3 | `public/domain/bencode.js`, `torrent-parser.js`, `torrent-session.js`, selector, loading | 25 |
| 3 | `README.md` "Proxy table and choice", `:119`, `:135`, `:184-185` | 8 |
| 3 | `routes/api/proxy-clients/can-serve/post.js`, `services/proxy-choice.js`, `loading` (`#proxiesThatCanServe`) | 25 |
| 4 | selector, `loading` (`#preferProxyFromFilename`, `#registerTorrent`, `#acquireTransport`, `#useProxyForTheFilm`) | 25 |
| each | one changeset, patch: 1 "The page is told only how to reach a proxy, not how busy it is." 2 "When a proxy has no memory for a torrent, the film opens on another one." 3 "A viewer is sent to a proxy that has the memory for the torrent." 4 "A proxy that has refused a film is not asked for it again." | 5 |

The spec delta of this change is added with commit 1 and the change is archived in commit 4.

## Tests

`node:test`. No proxy and no torrent is started: fake sockets, `startServerProcess`, or the page's methods cut out of
its text, as in the files named.

**Commit 1**
1. `proxy-choice.test.js`: `move` is true when another proxy holds the film and the one in hand does not; false when
   nobody holds it, when both do, when the holder has no room for an encode, without `current`, and with no proxy left.
2. New `proxy-answers-contact.test.js` (the Fastify set-up of `proxy-registry-without-name.test.js`), two proxies whose
   states hold recognisable numbers (`cpuLoad` 0.123, `memFree` 0.456, `encodeSpeedX` 7.89) and a film: the keys of
   `choose` are `candidates`, `chosen`, `move`; of `chosen`, each candidate and each entry of `health` `baseUrl`, `id`,
   `sameNetwork`; of each `can-serve` client `id`. No answer's text holds a number of a state, `rttMs`, `score`,
   `holds` or `narrowedBy`. A metric added to the stored state (a stand-in `stateOf`) is in no answer.
3. `log-line-values.test.js`: the line of a narrowed choice, with an id that holds a line break; no line when nothing
   narrowed.
4. `proxy-selector.test.js`: `betterProxyIdFor` gives the id for `move: true`, `""` for `false`, for no `move`, for
   `chosen: null` and for a failed request.

Changed: `proxy-choice.test.js` (waits for `move` with another `current` in the place of `chosen.holdsThisFilm`; the
check of `chosen.metrics` goes; the wait for `chosen.rttMs` goes, `proxy-tunnel-contract.test.js` has the round trip);
`proxy-tunnel-replaced.test.js:259` and `websocket-messages.test.js:620` (the film held is read from `move` with
`current: "another"`); `proxy-tunnel-replaced.test.js:299` (`clients` is `[{ id: "proxy-1" }]`; that the answer of the
earlier tunnel was taken is seen by the entry being there); the fixture of `proxy-selector.test.js`.

**Commit 2**
5. `source-registration-contract.test.js`: `409` with the three fields is a `NoCapacityError` with `reason`
   `memory`; `409` with another outcome, with no JSON, and `500` keep today's error; nothing is recorded as registered, so
   the next call asks again.
6. `registration-moves-on.test.js`, over the real `ProxySelector` (its `#connect` answered by the test) and the real
   `chooseProxy`, so that the pool is narrowed as the server narrows it:
   - the first refuses and the second takes: the result is the second's transport and key, the first's connection is
     closed, the question names it in `tried` with `no-capacity`, and `can-serve` is not asked;
   - A refuses, B, preferred for the film it holds, cannot be connected to: C is asked and takes;
   - two refuse and the third takes; every proxy refuses: each was asked once, the refusal is thrown, the resume state holds
     the source flow, with a chosen file it does not;
   - after a refusal the only other proxy, on the viewer's network, cannot be reached: the refusal with Retry; without a
     refusal before it the connection's own error;
   - a restriction from `can-serve` is there unchanged after a refusal, and nobody outside it is asked;
   - another failure of a registration is thrown at once, on the first proxy and on the second;
   - cancelled, or replaced by a newer opening, while the next connection is made: an `AbortError`, nothing of the newer changes;
   - a proxy given again ends it.
7. The same file, over `#processPlayback` and `#processMagnetPlayback`, each with a refusing and a taking proxy: the
   files are asked of the taking one; with only the refusing one the failure shown is the text of `NoCapacityError` with
   `canRetry: true`, and Retry runs the flow again.
8. Over `#playVideoFile` up to the plan: refused after a move to a proxy that has not seen the torrent, the next one
   gets the registration and the plan; with none, `proxyCannotKeepUp` with Retry of that file and position.
9. `proxy-selector.test.js`: `chooseBestProxy` with `refused` names them in the first question with `no-capacity`, adds
   those it could not connect to, and keeps `onlyIds`; without it the first question has no `tried`.

Changed: `log-line-values.test.js` (the words of the line, twice).

**Commit 3**
10. `proxy-preference.test.js`, `choosePool` with a torrent of 925 204 bytes and 2 355 values:
    - the proxy whose body number is below is left out, and `narrowedBy` is `memory`; the same for the number of values;
      a number equal to the torrent's is enough;
    - a proxy that states nothing stays; one that states only one number is judged by it;
    - when all would refuse all stay, and `narrowedBy` is empty;
    - without a torrent nobody is left out;
    - a holder that would refuse is not preferred; a proxy with memory and no room for an encode comes before one with
      room and no memory; an unreachable proxy with memory does not come before a reachable one without.
11. `proxy-choice.test.js`: `move` is true when the one in hand would refuse and the chosen one would not; false when
    both would, and when the one in hand was left out for its encoder or its reachability only.
12. `websocket-messages.test.js`: a row for each field (absent or number) and the two names in `METRICS`; the title says six.
13. The route: a `torrent` with a negative, a fractional, a missing or a text number, or an array, is `400`;
    `null` or none is none. `proxy-answers-contact.test.js`: the two numbers are in no answer.
14. `log-line-values.test.js`: the line with a stated torrent for a proxy that states its numbers and for one that does not.
15. `torrentSize`: of a parsed torrent (the length of the base64 text, its number of values), `null` for a magnet link before and
    after its files are known, `null` with no source. The number of values, over small texts written in the test: one
    file gives the values one counts by hand, a list and a dictionary count themselves and what they hold, a key counts, and
    100 files more give 600 more. `proxy-selector.test.js`: `torrent` is in the request of each of the
    three questions, and is absent for a magnet link.

16. `can-serve`, in `proxy-answers-contact.test.js` or a file of its own: with a `torrent` one proxy would refuse, that one is not asked
    and not named; both numbers, one stated number, none stated; all left out gives an empty list; a wrong `torrent` is `400`; without one
    everybody is asked. The line, only when somebody was left out.
17. `registration-moves-on.test.js`, over the real `#preferProxyFromFilename` and `#proxiesThatCanServe`, a file whose name gives a
    hint and a `can-serve` answered as the route does: the page moved from A to B for memory and only A could serve the name's
    picture: B gets the registration, no error.

**Commit 4**
18. The same set-up: A refused the plan, B takes the file, the name says A only: B plays it and A is not opened again; the page is
    limited by the plan: the name asks nothing; the name says A and C, A refused: only C is left.
19. `#registerTorrent` over the real selector: A refuses, B cannot be connected to, C refuses, D takes: B is connected to once.
    `proxy-selector.test.js`: `tried` is named in the first question with its errors, `onUnreachable` gets each one that could not be
    connected to, not one on the viewer's own network (test 9 changes with the name).
20. `#useProxyForTheFilm`, and `#preferProxyFromFilename`: cancelled or replaced while the server is asked: the connection in
    hand stays open, and the page is not limited by the name.
21. The proxy in hand A holds the torrent, so it states less than the torrent needs; B states enough and the name suits both:
    A stays, nothing is closed. The route: `current` is asked and named whatever it states, another one below the torrent is not; a wrong
    `current` is `400`. (With commit 3.)
22. The name suits A only, B is in hand: A refuses, or cannot be connected to: B takes the torrent, and A is connected to once. The
    same with a limit from the plan: it stays, and the opening ends as today.
23. A refused the registration and states no memory, B took the torrent and has no room for one more encode, the name suits C
    only, C cannot be connected to: A is not connected to again, B takes the file.

Mutations worth a check: `<` for `<=` (10), `||` for `&&` in `refusesTorrent` (10), the memory step moved after the film held
(10), the second half of `move` dropped (11), `restartSource` not set (6), the refused not sent (6, 9), the connection not left (6), the end at a proxy given again dropped (6).
