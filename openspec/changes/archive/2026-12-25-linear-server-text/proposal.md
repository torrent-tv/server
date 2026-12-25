# Keep the server responsive on crafted subtitles, names and headers (torrent-tv/meta#583)

## Why

The server is one process with one event loop that every viewer uses. Several operations on text it receives take time that grows with
the square of the length, so one subtitle file, one request or one provider answer holds the loop. Release names are read by
`guessit-js` 4.11.0, which is synchronous and grows with the square of the length or worse, and the server reads all names of a request
one after another with no other work between them.

## What

1. The server's own expressions and loops on subtitle text, release names, the proxy's base URL header and season files take time in
   proportion to the input and give the same results (`design.md`, "Exact replacements").
2. Release names are read one per turn of the event loop, over all requests, and a name longer than 300 characters is not read as a
   release name (`design.md`, "Release names").
3. Found while planning, the same class: a long run of combining marks in a title holds `normalizeTitle` and
   `matchesRussianTransliteration` (`design.md`, "Combining marks"; AC5).

## Not changed

The contracts of the server's routes, the answers for release names of at most 300 characters, dependencies, the page in the browser.
