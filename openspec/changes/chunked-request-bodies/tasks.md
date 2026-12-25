# Tasks: Chunked request bodies (client side)

Execute in order; design.md is normative (frame layout shared verbatim with
the proxy-side change — proxy repo,
openspec/changes/chunked-request-bodies/design.md).

## 1. Implementation (`public/domain/webrtc-proxy.js`)

- [ ] 1.1 Constants; frame builder helper (mirrors `#onResponseBinaryChunk`
      layout; bit 0 done); set
      `bufferedAmountLowThreshold = REQUEST_BUFFERED_LOW_BYTES` at channel
      creation. `node --check`.
- [ ] 1.2 `fetch()`: byte-measured body path decision (threshold), chunked
      writer with backpressure, `http.cancel` on signal, unchanged
      pending-entry lifecycle. `node --check`.

## 2. Verification

- [ ] 2.1 Unit (node): stub channel object capturing `send()` calls with a
      settable `bufferedAmount` — drive fetch() with a 600 KB body:
      `http.request` + N frames, last frame bit 0, byte-concat equals
      the body; a body of one frame → `http.request` + one last frame; abort
      mid-send → `http.cancel` + AbortError.
- [ ] 2.2 Preview: app boots with zero console errors; a normal (small
      magnet) flow against the dev HA proxy is unchanged.
- [ ] 2.3 E2E with the proxy on 2.9.35 (local stack or dev HA): register
      the real Poirot `.torrent` via the UI — plan returns, playlist
      appears, an episode reaches the transcode phase; proxy log shows
      `[dc] … body=… (chunked)`.

## 3. Release

- [ ] 3.1 CHANGELOG at current version + 1 patch (expected 0.8.58);
      `npm run patch` AFTER proxy 2.9.35 is live in HA; verify via
      `window.env.version` and a live Poirot registration.
