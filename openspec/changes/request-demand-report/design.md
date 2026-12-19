# Design: request demand report (page side)

Line numbers at server `origin/main` d123f6b; re-locate by name. Contract and
field semantics: proxy `design.md` §3 (wire) and §5 (how the proxy reads them);
only the page's part is stated here.

## 1. Facts

1. Every request of the page passes `ProxyTransport.fetch(path, options)`
   (`proxy-transport.js` L140) and, on a data channel, `WebRtcProxy.fetch`
   (`webrtc-proxy.js` L1184). `fetch` strips `waitProcess` before the real
   fetch (L141); a promise from `WebRtcProxy.fetch` settles when the response
   body is complete (`entry.resolve(buildResponse(…chunks…))`, L1071, L1122), on
   rejection (L1081, L1364), on abort (`onAbort`, L1244: `request-cancel` is sent,
   the promise rejects `AbortError`) and when the connection is retired
   (`retire()`, L951: `TransportReplacedError`). The loader retries a replaced
   request by calling `load()` again (`webrtc-hls-loader.js`, "asked again on
   the replacement connection").
2. `WebRtcProxy` holds the open set in `#pending` (L259, L1226) with
   `startedAt`, `path`, `channel` and `chunks` (the body so far; summed at
   L1066). Media goes on `#channel`, other requests on the control channel
   (`isBulkPath` L114, `isMedia` L1196); `ping:*` entries (L1446) are not
   requests of the page and are not reported.
3. `ProxyTransport` outlives a connection (comment at `identifyViewer`); a
   ledger inside `WebRtcProxy` would restart `attempt` on a reconnect and repeat
   an `id`. The ledger therefore belongs to `ProxyTransport`.
4. `net-report.js` takes one snapshot moment for the append and fragment
   samples (`appendSnapshotNow`, L356; `appendService` L390, `fragmentService`
   L391) and an epoch per reporter (`appendEpoch`). Report interval 1.5 s
   (`REPORT_INTERVAL_MS`, L30).
5. The public hls.js surface: `Hls#inFlightFragments` →
   `{ main, audio?, subtitle? }` each `{ frag, state }` (`hls.ts` L670,
   `base-stream-controller.ts` L255; already used by `restartLoadAt`,
   `hls-player.js` L591); `Hls#maxBufferLength` (`hls.ts` L1059) is the limit both
   stream controllers gate on (`stream-controller.ts` L319 and
   `audio-stream-controller.ts` L372). `State` names: `STOPPED IDLE KEY_LOADING
   FRAG_LOADING FRAG_LOADING_WAITING_RETRY WAITING_TRACK PARSING PARSED ENDED
   ERROR WAITING_INIT_PTS WAITING_LEVEL` (`base-stream-controller.ts` L80).
   `frag.stats.loading.start` is set by the page's own loader at `load()`
   (`webrtc-hls-loader.js` L124).
6. `autoStartLoad: false` (`hls-player.js` L1224): before `startLoad`, a stream is
   `STOPPED`.

## 2. The module `public/domain/request-demand.js`

```js
export const MAX_ENTRIES = 64;   // chosen: memory bound only; a cut sets `truncated: true`
export class RequestDemand {
  reset()                                         // new reporter epoch
  open({ method, path, now })  -> { id, demand }  // demand = { bytes: 0, link: null } filled by WebRtcProxy
  close(id, outcome, now)                          // idempotent; outcome "completed"|"cancelled"|"failed"|"replaced"
  snapshot(now)  -> { open: Request[], closed: Request[], truncated }
}
export const requestDemand = new RequestDemand();
export function demandPathOf(path)                // strips `consumer`, keeps `generation`, ≤ 200 chars
export function inFlightStreamsOf(hls, now = performance.now())
  -> { forwardLimitSeconds: number|null, streams: { video: Stream|null, audio: Stream|null } }
```

1. `id` = `${method} ${demandPathOf(path)} #${attempt}`; `attempt` counts opens of
   that method+path in this epoch (a `Map` bounded by `MAX_ENTRIES`, oldest
   evicted; an evicted key restarts at 1 and sets `truncated`).
2. `closed` keeps the outcomes of the last `SAMPLE_WINDOW_MS` (30 000 ms) and at
   most `MAX_ENTRIES`. The constant is defined twice already (`append-service.js`
   L8, `fragment-service.js` L5); the ledger does not add a third: the implementer
   exports it from `fragment-service.js` and imports it in the ledger (the
   `append-service.js` copy is left as it is, out of this task's scope). A closed
   entry's `receivedBytes` is its final body length.
3. `inFlightStreamsOf`: `main`→`video`, `audio`→`audio`; `state` is the hls.js
   state when it is one of the wire names, else `OTHER`; `sn` is `frag.sn` when a
   safe integer else `null`; `releasedAgeMs` is `now − frag.stats.loading.start`
   when positive else `null`; `forwardLimitSeconds` is `hls.maxBufferLength` when
   finite and positive else `null`. A missing `inFlightFragments` or a throw →
   `{ forwardLimitSeconds: null, streams: { video: null, audio: null } }`.

## 3. Wiring

1. `ProxyTransport.fetch`: before the `waitTrace` bypass (L142), take
   `{ id, demand }` from `requestDemand.open`, call the real fetch with
   `{ ...fetchOptions, demand }` (a new option, stripped like `waitProcess`;
   `fromHttp`'s `fetchFn` ignores it) and close on the promise: resolved →
   `completed` (an HTTP error status is still a completed transfer), rejected →
   `cancelled` for `AbortError`, `replaced` for `TransportReplacedError`, else
   `failed`. `requestDemandSnapshot(now)` on `ProxyTransport` returns
   `{ available: false, reason: "http-transport" }` when `isHttp`, else the ledger's.
2. `WebRtcProxy.fetch`: store `options.demand` in the pending entry; set
   `demand.link = isMedia ? "media" : "control"`; add each chunk's length to
   `demand.bytes` at the two `entry.chunks.push` sites (L1055, L1109). Nothing
   else changes.
3. `net-report.js` `startNetReporter`: new `getRequestStreams` parameter (like
   `getBufferedRanges`); the body gets `requestDemand`:
   `{ available: true, epoch: appendEpoch, snapshotAt: performance.timeOrigin +
   appendSnapshotNow, ...inFlightStreams, ...transport.requestDemandSnapshot(appendSnapshotNow) }`
   or `{ available: false, reason: "no-player" }` when `getRequestStreams` is
   missing or returns null (native HLS). `requestDemand.reset()` beside
   `fragmentService.reset()` (L186–187).
4. `hls-player.js`: a method `requestStreams()` on the returned player beside
   `getBufferedRanges` (L824) returning `inFlightStreamsOf(hlsInstance)` or
   `null` without an hls.js instance. `torrent-session.js` (L765, L822, L1282)
   and `loading.js` (L5409) pass `getRequestStreams: () => this.#hlsPlayer.requestStreams()`
   as they pass `getBufferedRanges`.
5. Log: `console.debug("[torrent-tv][demand] opened|closed <id> …")` at the two edges
   when `?waitTrace=1` is set (the trace already logs per request; this line
   carries the `id` the proxy logs, so the two join).

## 4. Test plan

Server tests run with `node --test` (`npm test` = lint + `node --test`); the
pass/fail command for the change is only the files below, never the whole suite
(it runs in CI).

```
npm run lint && node --test test/request-demand.test.js test/proxy-transport-request-demand.test.js \
  test/webrtc-proxy-request-demand.test.js test/net-report-request-demand.test.js \
  test/hls-request-streams.test.js test/net-report-probe.test.js test/net-report-opening-probe.test.js \
  test/net-report-quality-mode.test.js test/hls-loader-cancellation.test.js
```

| AC | File (new unless noted) | Asserts | Runs |
|---|---|---|---|
| S-AC-1 | `request-demand.test.js` | ledger: `id` and `attempt` (a repeat is attempt 2 with the earlier one closed), outcomes, idempotent close, `closed` window by an injected clock, `MAX_ENTRIES` cut sets `truncated`, `demandPathOf` drops `consumer` and keeps `generation` | local + CI |
| S-AC-1 | `proxy-transport-request-demand.test.js` | a fake `fetchFn`: open on call, `completed` on resolve (also with an HTTP error status), `cancelled` on `AbortError`, `replaced` on `TransportReplacedError`, `failed` otherwise; `demand` is stripped from the real fetch options of `fromHttp`; `isHttp` snapshot → `available:false` | local + CI |
| S-AC-1 | `webrtc-proxy-request-demand.test.js` | a fake channel as in `webrtc-control-connection.test.js`: `demand.bytes` follows delivered chunks, `link` is `media` for a segment path and `control` for `/api/…/progress`, abort sends `request-cancel` and the entry closes `cancelled` once | local + CI |
| S-AC-2 | `hls-request-streams.test.js` | `inFlightStreamsOf` with a fake `hls` (`inFlightFragments`, `maxBufferLength`): state names, `OTHER` for `KEY_LOADING`/`WAITING_TRACK`/`WAITING_INIT_PTS`/`FRAG_LOADING_WAITING_RETRY`, `sn`, age, absent audio, a throwing getter | local + CI |
| S-AC-2 | `net-report-request-demand.test.js` | body has `requestDemand` with the same `snapshotAt` as `appendSnapshotAt`; `epoch` = `appendEpoch`; `available:false` without `getRequestStreams`; reset per reporter | local + CI |
| S-AC-3 | existing `net-report-*.test.js`, `hls-loader-cancellation.test.js` | unchanged results; changeset present; `npm run lint` clean | local + CI; CI `Checks` |

The existing hls.js fakes of the test files are reused; no browser is launched
(root `AGENTS.md`: a browser check is only on the Home Assistant host, through
Chrome Canary).

## 5. Assumptions

1. The loader's `load()` is called once per request attempt and its `stats.loading.start`
   equals the `fetch` start within a tick: read from `webrtc-hls-loader.js` L114–124;
   settled by a field line pairing a loader start with the ledger's `releasedAgeMs`
   (proxy design §11 A3).
2. hls.js's `State` names are those of 1.7.5; an unknown name is `OTHER`, which the proxy
   reads as an unknown release, never as idle (proxy A7).
3. `Hls#maxBufferLength` equals the figure the stream controllers gate on in this
   version (source read); the page logs it at the first `IDLE` gate so the proxy's A6
   can be checked in the field.

## 6. Changeset

`.changeset/<name>.md`, `"@torrent-tv/server": patch`, one sentence. The paired
proxy change is released first; this one merges after the add-on carrying it.
