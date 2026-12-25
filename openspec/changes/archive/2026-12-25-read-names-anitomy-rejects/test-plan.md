# Test plan

## Scope and risk

| Area | Files | Depth |
|---|---|---|
| The guard around `anitomy` | `services/metadata/release-name.js` | High: a file name and an AniList title through the identify route, what is read instead, the log line, the width of the guard |

Out of scope: `anitomy` itself. No test starts a server or a torrent; every provider is a function.

## Level and command

Integration, `node --test test/release-name-anitomy.test.js`. The exit command is `npm test`.

## Cases

| AC | Case | Expected | Fails on the old code because |
|---|---|---|---|
| AC6 | An identify request with `&a.mkv` beside an ordinary file | Answered; the ordinary name read as before | `anitomy`'s `TypeError` |
| AC6 | An AniList synonym `&a` | Answered | the same |
| AC6 | `&a.2001.1080p.mkv` | Year and resolution from the other evidence, no title from `anitomy` | the same |
| AC6 | `&a.mkv` twice and `+b` | One log line with the error's message, none with the name | the same |
| AC6 | An error of the server's own reading | It is thrown | passes: it keeps the guard to one call |
