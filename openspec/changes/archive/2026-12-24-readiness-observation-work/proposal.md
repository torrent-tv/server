# Work out when the page learns that playback is ready (torrent-tv/meta#261)

## Why

The page learns that the media is ready only from the proxy's answer to a progress request. It asks on a timer, on an
event, or has a request in flight, so ready media can stand before the page knows of it. Nothing works that time out:
the proxy cannot see the page's timers and requests, and the page keeps them as local variables of two loops. The
subtitle choice is also checked against the answer at the start only, and only for the track the file opened with.

## What

- One module, `public/domain/readiness-observation.js`, holds for one gate (start or seek) the request in flight, the
  next scheduled question, the event that brought it forward and the measured time of an answer. From them and the
  proxy's stated delay it gives the earliest and the latest moment the page observes readiness, or names what is
  not known.
- A native seek whose target is buffered states that its frame waits for nothing; the seek report's debounce is stated
  beside it, not added.
- A failed read, a restart of the loader and a move to another proxy enter only once they have happened.
- Both gates refuse an answer asked for before the viewer's current subtitle choice reached the proxy.
- A gate that waits for subtitles asks as soon as the report of the current choice settles, and takes the ready answer it has when
  the viewer turns subtitles off or chooses a file.
- A track that finishes loading is shown by the choice already made in the menu.
- A choice is reported once, and a downloaded subtitle file clears the embedded track the proxy held before it.
- The text of the subtitle wait becomes "The selected subtitles are being read".
- Control characters in the page's event lines are escaped, so a value the proxy sent stays on its line.
- The result is logged and traced, with the actual moment at the release. The displayed time stays unavailable.

It reads `playbackReadiness.subtitles.unknown` and `snapshotTransport.delayStatedAtProxyMs` of the proxy change of the same name and merges after
the add-on release that carries it.

## Not changed

The timers (300, 250, 1500 and 4000 ms) and `readinessVerdict`'s rules.
