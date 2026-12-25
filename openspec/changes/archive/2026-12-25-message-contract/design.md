# Design: One contract for messages (server and page)

Events, `data`, the kinds still in today's form, `read`, `write` and `createDropLog`: the proxy's change `message-contract`,
`design.md`. Anchors: server `0350212`.

## Server

1. `createProxyTunnelServer()` makes one random id for its process and exposes `source` (`/servers/<id>`). The tunnel route writes the
   challenge with it, so both halves of a connection have one sender.
2. The expected sender on a tunnel is `/proxies/<encodeURIComponent of x-proxy-id>`, for a legacy id too.
3. `onMessage` reads the types `link.ping`, `link.echo` and the four legacy kinds. A `link.ping` is answered by a `link.probe` with `sentAt`; a
   `link.echo` sets the round trip and is ignored without a line when it has no `sentAt` or one in the future. The fields of the legacy kinds are
   checked by the table `TUNNEL_MESSAGES`, with the line of `websocket-messages`; its count is not that of the drop log.
4. Before the proof the route reads the type `identity.proof` and the four legacy kinds, which it discards without a line: the
   proxy's `onConnect` sends its state as soon as a connection opens. A dropped proof is no proof: the 10 s limit ends the connection.
   The `causationid` of a proof has to be there (schema), but is not compared with the challenge's id: the signature decides, as today. It covers the
   nonce, 32 random bytes made for this connection (`makeNonce`), and a connection has one challenge. An old proof, or one for another connection,
   fails as `bad-signature` and closes the connection with 1008.
5. `app.register(fastifyWebsocket, { options: { maxPayload: MAX_MESSAGE_BYTES } })`. `ws` closes a connection with a longer message with 1009.
   It applies to every WebSocket route, the signalling one included; an offer with ten candidates is about 2 KB.
6. `[contract] dropped` goes to `console.warn`. `from` is the proxy's id through `JSON.stringify`, as in the other `[tunnel]` lines, so one search finds both; what
   that leaves of `\p{Cc}`, `\p{Zl}`, `\p{Zp}` and `\p{Bidi_Control}`, the characters the proxy's logger escapes, is written as `\uXXXX`.
7. One drop log, with its limit, belongs to a WebSocket, before the proof and after it. The route makes it for every connection, hands it to `registerConnection`
   as the option `drops`, and closes it when the socket closes. `registerConnection` without that option makes and closes its own.

## Page

1. `source` is `/viewers/<the viewer's id>`, one random UUID for each page load: a reconnect and a trial connection are new `WebRtcProxy` objects
   (`proxy-selector.js:201`, `:250`) of the same writer. The id exists today as `TorrentSession.consumerId`; the page makes one session, in the
   constructor of its loading view (`loading.js:2184`). The new module `public/domain/viewer-id.js` makes it when it is loaded and exports `VIEWER_ID`;
   `torrent-session.js` and `webrtc-proxy.js` both take it from there, and `buildConsumerId` goes. So the id is there before the first connection.
   `viewer` goes on naming the viewer to the proxy until stage 3.
2. The expected sender is `/proxies/<encodeURIComponent of the proxy's id>`.
3. `#dispatchChannelMessage` is the one reader. It returns the accepted event or `null`, and `control-connection.js`, which today parses the
   message a second time for `probe` (`:105`), takes its `seq` from that result through its `onMessage` option.
4. `fetch`: the id of the `http.request` is the request id. The event and, for a body that fits one frame (`REQUEST_CHUNK_BYTES`), its frame are
   sent in the same call; a longer body goes on with today's wait for the buffer. The body goes on the request's channel, not always the media
   one; so the control channel gets the media channel's `bufferedAmountLowThreshold`, `REQUEST_BUFFERED_LOW_BYTES`, each time one opens: with the
   default 0 a body would go on only when the buffer is empty. `REQUEST_CHUNK_THRESHOLD_BYTES` still decides only which channel that is. An empty body is no body. An abort sends one `http.cancel`; the
   abort frame goes.
5. `http.response` sets status and headers of the request; the last frame resolves it. `http.cancel` from the proxy rejects it with an `Error` whose
   message is `reason`, or "Proxy cancelled the response." without one. Both are ignored without a line for an unknown request.
6. What a caller sees: a refused path, a body error or an unreachable local server is now a response that is not `ok`, as every
   error of a proxy route is today, and not a rejection. For the HLS loader `canRetry` stays false for them
   (`webrtc-hls-loader.js:216` and `:358`).
7. The ping's `pending` entry has the id of the `link.ping`; a `link.echo` finds it by `causationid`. Pings and requests do not mix: an `http.response`, an
   `http.cancel` or a frame that names a ping, and a `link.echo` that names a request, are ignored without a line, as for an unknown id.
8. `[contract] dropped` goes to `console.warn`, `from` is the first 8 characters of the proxy's id through the contract's
   `logText`, which writes each character outside U+0021 to U+007E as `\uXXXX`. A bad frame has neither type nor path, `type=- reason=frame path=-`. One drop log, with its limit, belongs to
   a peer connection, the media one or the control one, and closes with it.

## Modules on the page

The page's modules also run in Node's tests, so they import by package name (`@torrent-tv/contract/envelope.js`). `index.html` has, before its first module
script, one import map: `@torrent-tv/contract/` to `/vendor/contract/`, and `tinybase/min/mergeable-store`,
`tinybase/min/middleware`, `tinybase/min/synchronizers` to `/vendor/tinybase/<name>/index.js`. The content security policy allows it: `scriptSrc` has
`'unsafe-inline'`. `server.js` serves `node_modules/@torrent-tv/contract` and `node_modules/tinybase/min` as it serves `media-chrome`. In this
stage the page loads only `envelope.js` and `validators.js`; `replica.js` is served for stage 3.

`dependencies.yml` rejects `@torrent-tv/contract` in `ncu`: a contract is raised by the task that changes it, with the proxy that speaks it.
`public/domain/transport/link-probe.js`, which the issue names, holds only the size of a `GET /api/link-probe`; it sends and reads no message and does
not change.
