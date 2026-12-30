# Proposal: Every error answer of the server is a problem of RFC 9457 (server)

Issue: torrent-tv/meta#574, stage 6.

## Why

Three forms of an error leave the server today: `{ error }` of a route, Fastify's own `{ statusCode, error, message }` and the health answer `{ ok: false, status: "shutting_down" }`. A reader has to know which one it got, and Fastify's form carries the message of an unexpected error to whoever asked.

What the viewer gets: nothing changes on the screen. What the page and the deploy checks get: one form, a standard one, for every request that reaches the router. Fastify's own form stays where it answers before the router (below).

## What changes

- Every answer with a status of 400 or more to a request that reaches the router is `application/problem+json`: `type`, `title`, `status`, `detail`, then extension members. The body comes from `@torrent-tv/contract/problem.js`.
- Not changed: what Node or Fastify answers before the router (bytes that are not HTTP, a header over the limit), and the refusal of a bad WebSocket upgrade by `ws`.
- One function, `replyProblem(reply, status, details)`, sets an error status; the routes, the not-found and the error handler and the guard of an instance that does not serve use it.
- `error` becomes `detail`. The message of an unexpected error goes to the log.
- The 503 of a health answer keeps `ok` and `version`; its `status` was the text `shutting_down` and is the number that RFC 9457 gives it. The answers with 200 stay as they are.
- The 503 of an instance that does not serve no longer has `instance` as an object: RFC 9457, 3.1.5 makes it a URI reference, and nobody reads it there (infra reads it from the 200 of `/healthz`).

## Impact

- `server.js`, `routes/**`, one new module for `replyProblem`; `@torrent-tv/contract` at the version that has `problem.js`.
- No name of a problem: no reader of the server's answers acts on more than the status.
