# Tasks: Every error answer of the server is a problem of RFC 9457 (server)

Issue torrent-tv/meta#574, stage 6. One commit (changeset: server `minor`); it builds, runs and passes the repository's full command.

- [x] 1.1 `replyProblem(reply, status, details)`, the only place that sets an error status, with the contract's body. AC 6.
- [x] 1.2 Every route and the guard of `server.js` answer through it; `error` becomes `detail`. AC 6.
- [x] 1.3 What no route answers: an unknown route, an unreadable request (address, JSON, content type), a body that is too large, an error thrown in a route. Its message goes to the log. AC 6.
- [x] 1.4 The health answers of a server that is shutting down. AC 6.
- [x] 1.5 `README.md` or `docs/` where an error answer of the server is described.
- [x] 1.6 Archive this change in the same commit.

## Acceptance

| AC 6 | Check |
|---|---|
| Every route with a bad request, an unknown route, a thrown error, a body too large, an instance that does not serve | `application/problem+json` with `status` equal to the HTTP status |
| `git grep -nE "\.(code\|status)\([45][0-9]{2}\)" -- routes services server.js` | nothing |
| Every route test | fails for an answer of 400 or more with another content type |
