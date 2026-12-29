# Proposal: The page reports the requests it has open, closed and may issue

Issues: torrent-tv/meta#259, parent torrent-tv/meta#185. Paired proxy change:
`proxy/openspec/changes/browser-demand-schedule` (its `design.md` §3 is the
contract; this change is its page side). Code read at server `origin/main`
d123f6b; hls.js is `1.7.5` (`package.json`), read from its npm tarball.

Amended for torrent-tv/meta#574: `requestDemand` is part of the `report` in the page's store, not a field of a net report's body.

## Why

The proxy's start forecast puts a fragment on the link when it is produced.
Whether the page has asked for it is the page's fact, and the proxy does not
receive it:

1. `FRAG_LOADING` is logged by `hls-player.js` (L1750, a seek-distance
   warning) and by `wait-trace.js` (L199, only with `?waitTrace=1`); the net
   report carries completed work (`appendService`, `fragmentService`) but not
   what is in flight, cancelled or allowed to start.
2. hls.js keeps one fragment request per stream and starts the next only after
   the previous is buffered and only while the held media is below
   `Hls#maxBufferLength` (`stream-controller.ts` `doTickIdle`,
   `base-stream-controller.ts` `fragBufferedComplete`). The page's own
   `bufferLimitSeconds` is the ceiling, not that figure.
3. Every request, whichever channel it leaves on, passes `ProxyTransport.fetch`
   and `WebRtcProxy.fetch`; they hold each request's start, path, channel and
   received chunks, and nothing reports them.

## What changes

1. New `public/domain/request-demand.js`: a ledger of the requests of the page
   (`open`, outcome, `attempt`, release age, received bytes), the snapshot of
   §3 of the proxy design, and `inFlightStreamsOf(hls, now)` (the state of each
   stream from the public `Hls#inFlightFragments`, and `Hls#maxBufferLength`).
2. `ProxyTransport.fetch` opens a ledger entry for every request and closes it
   on its outcome (completed, cancelled, failed, replaced); `WebRtcProxy.fetch`
   fills the entry's received bytes and channel.
3. `net-report.js` adds `requestDemand` to the body, taken at the same snapshot
   moment as `appendService` and `fragmentService`.
4. `hls-player.js` exposes the streams' states; `loading.js` and
   `torrent-session.js` pass them to the reporter as they pass
   `getBufferedRanges`.

No viewer-visible change. Requests, retries and the player's behaviour are
unchanged; the ledger only observes.

## Impact

- `public/domain/request-demand.js` (new), `public/domain/proxy-transport.js`,
  `public/domain/webrtc-proxy.js`, `public/domain/net-report.js`,
  `public/domain/hls-player.js`, `public/domain/torrent-session.js`,
  `public/components/loading/loading.js`, `docs/layout.md`, a `patch` changeset.
- Wire: one new net-report field, page to proxy only; the proxy ignores it
  until its paired change ships, and it ships first. This change merges after
  the add-on carrying that proxy is released (root `AGENTS.md`, "Process" 3).
- Out of scope: the proxy's use of the field; any change to what the page
  requests; retention beyond the 30 s window of the other samples.
