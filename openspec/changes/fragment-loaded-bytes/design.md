# Design: fragment loaded bytes

## Why the payload is empty at FRAG_LOADED (hls.js 1.7.5, read from the npm tarball)

1. `src/controller/base-stream-controller.ts`, `_doFragLoad` (the non-progressive
   branch, near line 1191; the server sets neither `progressive` nor a loader
   that allows it, `config.ts` `progressive: false`): after the fragment loader
   resolves, `progressCallback(fragLoadedData)` is called with the whole
   payload. This happens before `_loadFragForPlayback` (line 562) receives the
   result and triggers `FRAG_LOADED` (line 612).
2. `progressCallback` runs `_handleFragmentLoadProgress`
   (`src/controller/stream-controller.ts`, near line 779), which calls
   `transmuxer.push(payload, ...)` (`src/demux/transmuxer-interface.ts`, `push`
   at line 186).
3. `TransmuxerInterface.push` with a worker (`enableWorker: true` by default,
   `config.ts` line 485) posts the payload as a transferable:
   `worker.postMessage({ ..., data, ... }, data instanceof ArrayBuffer ? [data] : [])`
   (line 263, comment "post fragment payload as transferable objects for
   ArrayBuffer (no copy)"). Transferring detaches the `ArrayBuffer`: its
   `byteLength` becomes 0.
4. `_loadFragForPlayback` then triggers `FRAG_LOADED` (line 612) with the same,
   now detached, `data.payload`. Every listener sees `byteLength` 0.

This matches the measurement: 0 for every fragment of both containers.

## Where stats.loaded is set

`data.frag.stats` is the loader's stats object (`fragment-loader.ts` assigns
`frag.stats = loader.stats`). The loader sets `stats.loaded` to the received
byte count before it calls `onSuccess`: `fetch-loader.ts` lines 159-161 and 245,
`xhr-loader.ts` lines 190 and 242, and this repository's
`public/domain/webrtc-hls-loader.js` line 279 (`this.stats.loaded = byteLength`).
The transfer does not touch it, so at `FRAG_LOADED` it is the loaded byte count.
For a fragment loaded in parts `fragment-loader.ts` line 319 sums the parts.

## The change

`public/domain/fragment-service.js`, `onLoaded` in `observeHlsFragmentService`:
`const bytes = data?.frag?.stats?.loaded;` and the same guard as now
(`Number.isSafeInteger(bytes) && bytes > 0`) before the sample is queued.
No other field changes. Existing tests that pass `payload: new Uint8Array(64)`
without `stats.loaded` fail by design and are updated by the implementer.
