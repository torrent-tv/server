# Design: a film from its web seed outlives the connection to the proxy

`#onTransportLost` of `public/components/loading/loading.js` began the reconnect for every file that plays. The reconnect keeps a player only if hls.js has its manifest, and a film from its web seed has no such player. So each of the three attempts showed the loading screen, which pauses the film, and waited up to 120 s for a proxy.

The page already has a way for a loss with no file that plays: it lets the connection and its transport go and connects again without a word on the screen (`#connectEarly`). A film from its web seed takes that way now.

**How the page knows.** The element has an `http(s)` address of its own. Media over a proxy connection comes through hls.js, whose source is a `blob:` address. The page can also play a file straight from a proxy's address, but only over an HTTP transport, which has no connection to lose and which no code of the page makes today (`ProxyTransport.fromHttp` has no caller). The element is asked at the loss, so no second record of how the film plays can differ from it.

Not chosen: "hls.js has no player". That is also so for a moment in which a film of the proxy has none, and such a film needs the reconnect.

**What stays as it is.**

- A file that is still being opened, from a web seed too, is opened again by the reconnect.
- The background connect is made once. It takes a proxy that comes while it waits (up to 120 s, `2026-12-31-lost-transport-let-go`). After that the next thing that asks for a connection makes one.
- Each later loss of a connection made so is handled the same way.

The log says `the film plays on from its web seed; connecting in the background` after `transport lost`.

## Test plan

- **Scope and risk.** What the loss of the connection does to a film the browser reads from its web seed. High risk: a picture that stops though its source is there, and a film of the proxy that is no longer reconnected. Out of scope: a loss while a film from its web seed is being opened, and a move within such a film.
- **Level and command.** Integration, the whole page over fakes and a clock the test moves: `env -C <worktree> timeout 60 node --test test/web-seed-outlives-proxy.test.js`. The fake element plays an `https:` address from its beginning to its end, and a test can make it refuse one.
- **Positive.** 400 s with no proxy: no event of the element that a viewer would see, no state, no overlay, no error, and the place moves with the clock. A proxy after 30 s, and a second loss: one media and one control connection, and nothing on screen.
- **What needs a proxy.** A file the browser cannot play from its address, chosen while the page connects, after it has connected, and with a proxy that came 300 s after the loss, and one still opening at the loss. With no proxy at all: the text for no source, with Retry.
- **Boundaries.** The first file of a release (index 0), and an `http:` address. Paused at the loss for 150 s, then played. A film from its web seed after one the proxy served, and the other way round.
- **Negative.** The web seed fails after the loss: the player-stopped text, and Retry at the place over a proxy.
- **What stays.** A film the proxy serves, of the same torrent: the reconnect over the next proxy, and the connection-lost screen without one.
- **Log.** One line for each loss that the film outlives, none for a film of the proxy.
- **Not covered.** Information about a film from its web seed: once its list of files is known, the page asks a proxy for none.
- **Exit.** The tests of the file pass, and those of `test/file-chosen-after-loss.test.js` with them.
