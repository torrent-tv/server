# Keep the page's work on names, chapters and tracks in proportion to its input (torrent-tv/meta#584)

## Why

Places of the page take time that grows with the square of what a torrent, a proxy or a metadata answer states (for the
subtitle menu, faster than the square), and some throw on a long list. They run on the page's main thread, so a large or
unusual input stops the tab, playback included. Nothing limits the size of an opened torrent or of a proxy's answer on
these paths.

## What

- Release furniture in file names, separators and language tokens are removed by walking the text once
  (`torrent-parser.js`, `track-language.js`).
- The process of a `/transcode/` request path is read without a scan from every `/transcode/` in it (`wait-trace.js`).
- Playlist folders and episode titles are collected into one list each (`playlist-groups.js`, `media-info.js`).
- The next chapter under a parent and the depth of every chapter are each worked out in one walk
  (`chapter-navigation.js`).
- The labels of a list of compared subtitle tracks are worked out once (`subtitle-menu.js`).
- The audio track of a repeated label is looked up by its index (`audio-menu.js`).
- The embedded subtitle tracks are published to the menu once, the track a file opens with is worked out once per scan,
  and a track's element is looked up (`SubtitlePlayback.js`).
- The request ledger records a request without reading all the others (`request-demand.js`).
- Chapter list ids are numbers (`chapters.js`).
- The files of the seasons are grouped once (`media-info.js`).
- Long lists are appended item by item, not passed as arguments.

## Not changed

What the viewer sees, with one exception that needs a file name with a `[` left open before a release tag
([design](design.md), P3). No limit on what a torrent may hold is added, and no dependency.
