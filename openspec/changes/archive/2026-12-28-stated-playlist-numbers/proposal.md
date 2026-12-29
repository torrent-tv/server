# Check the numbers a proxy's answer states before the page acts on them (torrent-tv/meta#588)

## Why

A playlist, a media fragment and a `Retry-After` header state numbers: how many segments, how many samples, how many
bytes, how many seconds. The page and hls.js use them to decide how long a loop runs, how much is allocated and when to ask
again. A number that does not agree with the bytes that came with it costs the viewer's browser work that no byte of the
answer accounts for.

## What

- One function reads every playlist text before hls.js does. It accepts only the tags the proxy writes, and only durations
  that a browser timer can hold (`public/domain/proxy-playlist.js`).
- One function reads the box headers of every fragment before hls.js does. The samples a fragment states have to fit in the
  boxes that list them and in the fragment that carries them (`public/domain/proxy-fragment.js`).
- hls.js reads a caption unit of a video sample no further than the sample. The server makes this edit in the hls.js file it
  serves (`utils/hls-js-file.js`), because hls.js has no setting for it and no release that does it.
- `webrtc-hls-loader.js`, through which hls.js loads every playlist and fragment, asks both and answers a refusal as a
  load that is not worth repeating.
- The wait for a playlist takes a stated `Retry-After` up to the 3000 ms its own waits already have (`torrent-session.js`).
- A player that cannot continue while a film is being opened ends the opening with the message the viewer already gets for
  it during playback (`loading.js`).

## Not changed

Playback of everything the proxy writes. The contract with the proxy. The version of hls.js, 1.7.5, and what it gives for valid fragments.
