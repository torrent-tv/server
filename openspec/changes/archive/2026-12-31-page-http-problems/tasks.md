# Tasks: The page reads every error answer as a problem of RFC 9457 (page)

Issue torrent-tv/meta#574, stage 6. One commit (changeset: server `minor`); it builds, runs and passes the repository's full command.

- [x] 1.1 `public/domain/http-problem.js`: `readHttpProblem(response)`, over `readProblem` of `@torrent-tv/contract/problem.js`. AC 6.
- [x] 1.2 `outcomeOf` takes the problem. AC 6.
- [x] 1.3 Each reader of an error answer uses 1.1 and decides by name, `canRetry` or status. AC 6.
- [x] 1.4 The comparison of the text "HLS playlist is still warming up" goes, with what only it used: the retry of the session start and its `SessionRetry` records. AC 6.
- [x] 1.5 `docs/layout.md`: the new module, and the `409` of `loading.js` by its new form.
- [x] 1.6 A lost connection and a file the browser cannot play are known by a mark of the page's own error, not by its text; `#isTransientRequestTimeout`, which nothing calls, goes. AC 6.
- [x] 1.7 An attempt at the control connection that does not succeed has the code of a lost connection; every request that ends with that code is shown as a lost connection with Retry, decided in `#failWith` alone. AC 6.
- [x] 1.8 The start of the player ends when its connection is lost or the player is cleared, so the reconnect that waits for it begins; a start that ends with an error removes its player. AC 6.
- [x] 1.9 A reconnect keeps the player only if it has its manifest (`hasManifest`); otherwise the player is built again at the viewer's place. AC 6.
- [x] 1.10 A player that reads its film again and is refused its manifest for now asks for it again after the wait of `nextAskMs`, which ends with the player; the page shows that it waits. AC 6.
- [x] 1.11 Archive this change in the same commit.

## Acceptance

| AC 6 | Check |
|---|---|
| Each decision the page takes by an error | the same as before for the new form, for each name, `canRetry` true, false and absent, 404 and 410 |
| An answer that is no problem | the decision of its status; nothing is thrown by the reading |
| A text of an error | decides nothing |
