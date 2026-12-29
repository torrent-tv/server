# Proposal: a proxy is chosen by the torrent and its free memory

Issue: torrent-tv/meta#588, acceptance criterion 10 and the page's part of criterion 8;
torrent-tv/meta#544, owner's decision 1 (the page receives only a proxy's contact data).

## Why

- A proxy is chosen with no regard to whether it has the memory for this viewer's torrent. The
  proxy then refuses the torrent, and the page ends with an error although another proxy could take it.
- The answers about proxies carry what each proxy measured of itself. The page needs only which
  proxy to connect to.

## What changes

Three commits, in this order:

1. The answers about proxies carry contact data only: `id`, `baseUrl`, `sameNetwork`. Whether the page
   should leave the proxy in hand is decided by the server and said in `move`.
2. When a proxy refuses to register a torrent for want of memory, the page registers it with the next
   proxy; with none left the viewer sees the existing text for no capacity, with Retry.
3. The page states the size of its torrent, and the choice prefers a proxy that takes it by the
   numbers the proxy states (proxy change `report-free-memory`).

## Not changed

The score and its weights, what `can-serve` asks, disk room, and the proxy's confirmation before the
page gets its contacts: torrent-tv/meta#544.
