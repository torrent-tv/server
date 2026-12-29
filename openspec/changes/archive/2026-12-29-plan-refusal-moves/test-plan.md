# Test plan: the page acts on a playback plan that refuses the file (AC 3.4)

## Scope and risk

- In scope: `public/domain/torrent-session.js` (`prepareProxyPlaybackPlan`) and `public/components/loading/loading.js`
  (what it does with the two fields, and with a refusal in a reconnect), tested by `test/plan-refusal.test.js`.
  Fixtures: `test/fixtures/viewing-page.js` (a server over a pool of proxies) and
  `test/fixtures/viewing-network.js` (a proxy with an id of its own).
- Out of scope: the proxy's answer and the server's `can-serve` route, which do not change.
- Risk: which proxy the viewer is served by (high: each scenario has its case); the types of the two fields (high: a
  table of values that are none).

## Levels and commands

No proxy, server socket or torrent is started.

- Unit, `prepareProxyPlaybackPlan` over a fake transport: the types.
- Integration, the whole page over fakes of the browser, the server and two proxies: the three flows.
- Command: `node --test test/plan-refusal.test.js`. Exit of the repository: `npm test`.

## Cases

| Scenario | Test |
|---|---|
| Another proxy can serve the file | a file the first proxy's plan refuses opens on another proxy that can serve it |
| No other proxy can serve it | a file the only proxy's plan refuses shows the text for no capacity with Retry |
| A refusal during playback | a proxy that refuses during playback is left for one that can serve the file, at the viewer's place |
| Values that are none | the plan keeps the proxy's refusal and the description to ask other proxies with |
| Values that are none | a `cannotServe` of another type or an empty one counts as absent |
| Values that are none | a `mediaInfoForOffer` of another type or an empty one counts as absent |
| A file name that states a resolution | a file whose name states a resolution opens on another proxy when the first refuses in its plan; the same during playback |
| A file name that states a resolution, the other refuses too | a file whose name states a resolution shows the text for no capacity when the second proxy refuses too, the first in its plan; the same during playback |
| The other proxy cannot be connected | a file refused by the first proxy shows the text for no capacity when the other the pool names has gone |
| A file name does not widen the choice a refusal has narrowed | plan-refusal:174, the server names a third proxy for the file name only |
| A file name does not bring back a proxy that refused the torrent | plan-refusal:188, the server names for the file name only the proxy that refused the registration |
| A connection that fails with no refusal | plan-refusal:219, the text for no capacity is not shown |
| The viewer leaves while the next proxy is being connected | plan-refusal:231, the viewer leaves the film; plan-refusal:257, picks another file while the second attempt of a proxy on the viewer's network is under way |
| The viewer leaves while the pool is asked | a refusal answered after the viewer leaves the film has no further effect; the same for picking another file |
| A refusal while the page reconnects: no other proxy named | a proxy refuses after a connection lost while the file is opened; the same with a player that has to be rebuilt |
| A refusal while the page reconnects: the other cannot be connected | a proxy refuses after a connection lost with a player that has to be rebuilt and the other the pool names cannot be connected |
| A refusal while the page reconnects: every proxy refuses the registration | a proxy refuses after a connection lost while the file is opened and every proxy refuses the registration; the same with a player that has to be rebuilt |
| A refused session start: another proxy takes the film (transport-recovery, "The session's start is refused under the kept player") | a proxy that refuses to start the session again under the kept player is left for another, which plays the film |
| A refused session start: no other proxy (transport-recovery, "The session's start is refused under the kept player") | a proxy refuses to start the session again under the kept player and the pool names no other; the same when the other the pool names cannot be connected |
| A refused session start of a file opened again | a proxy that refuses the session of a file opened again after a lost connection ends the reconnect with no capacity and Retry |
| A refused session start: the viewer leaves | a viewer who leaves while the next proxy is being connected after a refused start gets no error |
| A refused session start: the viewer picks another file | a viewer who picks another file while the next proxy is being connected after a refused start does not have the file left opened |
| A failed session start that is no refusal | a session start that fails with no refusal does not leave the proxy |
| Another file while the page reconnects: an opening | a viewer who picks another file while a lost connection of an opening is being made again gets only that file |
| Another file while the page reconnects: a kept player | a viewer who picks another file while a lost connection under a kept player is being made again gets only that file |
| Another file while the next proxy is connected, at the third attempt | a viewer who picks another file while the proxy after a refused start is being connected, at the third attempt, gets only that file |
| Another file, the new connection's proxy silent about the old seek | a picked file is opened although the proxy of the new connection has not answered the seek of the one that was left |

Values: `cannotServe` 5, `""`, null, true, `{}`; `mediaInfoForOffer` `"x"`, `[]`, an array of one description, null, 5.
That the file then opens
and a later refusal asks the pool nothing follows from the field being absent from the plan and is not repeated on the
whole page.

A page that comes back to a refusing proxy would go on without end: each proxy of these tests refuses in no more than three
plans (a chosen bound of the tests), so the test ends at its assertion on the number of plans. The pool of
`viewing-page.js` holds its answer to `can-serve` when a test asks it to, and can name a proxy it no longer chooses.
Each test of a refusal in a reconnect then presses Retry and waits for the file to play. That another failure in a
reconnect is still tried again is checked already: `loading-reconnect-kept-player`, "the rebuild step connects anew after an attempt that failed over an open connection".
