# Proposal: A fragment sample's bytes come from the loader's byte count

Issues: torrent-tv/meta#260, parent torrent-tv/meta#185.
Paired proxy change: `proxy/openspec/changes/browser-fragment-processing`.

## Why

The page reports every fragment's load-to-parse interval to the proxy
(`public/domain/fragment-service.js`). `onLoaded` takes the fragment's size from
`data.payload.byteLength` at hls.js `FRAG_LOADED` and records no sample when it
is not a positive safe integer. Measured on 2026-12-19 on the Home Assistant
field run (live page of server 0.67.5, hls.js 1.7.5, a hook on
`Hls.prototype.trigger`, 9 MPEG-TS and 9 fMP4 fragments): at `FRAG_LOADED`
`data.payload.byteLength` is 0 for every fragment, while
`data.frag.stats.loaded` holds the real size. So `fragmentService` stays empty
and the proxy's browser-processing forecast never gets fragment samples.

## What changes

`observeHlsFragmentService` reads the size from `data.frag.stats.loaded` at
`FRAG_LOADED`. A fragment whose `stats.loaded` is not a positive safe integer is
not recorded, as a fragment without a positive `payload.byteLength` is not
recorded today. `payload` is no longer read. Nothing else changes.

## Out of scope

Using the samples: the proxy change. Append samples (`append-service.js`).

## Release

After the add-on that carries the paired proxy (meta AGENTS.md "Process" rule 3).
Until then the proxy receives no fragment samples, as today.
