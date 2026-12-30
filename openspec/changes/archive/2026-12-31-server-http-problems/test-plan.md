# Test plan: Every error answer of the server is a problem of RFC 9457 (server)

Issue torrent-tv/meta#574, AC 6.

## Scope and risk

In scope: every HTTP answer of `server.js` with a status of 400 or more to a request that reaches the router. Risk: low for the viewer, who sees none of them; the risk is an answer that keeps its old form unseen, so the form is checked over every route test and not only in the new file. A lost `ok`, `version`, `instance` or `disk` would stop a deployment, so the health answers are asserted whole. Out of scope: the page, which has its own change (`page-http-problems`).

## The shared check

| Where | How |
|---|---|
| Tests with a Fastify app | `routeApp(t)` of `fixtures/problem-answers.js`: an error answer of another content type fails the test at its end |
| Tests that call a handler without a server and get an error | `plainReply()` of the same file: sending it throws |
| Tests with `server.js` as a child process | `fixtures/problem-watch.js`, loaded before it by `fixtures/server-process.js`: every `writeHead` of 400 or more with another content type is a line, and the test fails for it |

## Cases

`node --test test/http-problems.test.js`: `server.js` as a child process on 127.0.0.1, and real handlers on a Fastify app where the case needs a source that fails.

| Case | AC |
|---|---|
| a bad request for each route, for `identify` and `episodes` one for each field; a second test compares the lists with the routes `server.js` registers | 6 |
| the three routes of a WebSocket without an upgrade: 404 | 6 |
| unknown path, unknown method, missing file of each static folder, the handover without a peer: 404 | 6 |
| an address that does not decode, a body that is not JSON, an empty one, another content type | 6 |
| a stated body length one byte above the limit of each route that has its own | 6 |
| OPTIONS without one or both headers of a preflight, on known and unknown addresses: the problem 404 that PUT gets there; a preflight: 204 as before | 6 |
| a range outside the file: 416 with `Content-Range`; an `If-Match` that is not met: 412; one file of each folder served; the only fault in the log is that of a route that throws afterwards | 6 |
| HEAD | 6 |
| a thrown error: the message in the log, not in the answer; `replyError` called with errors that state 200, 500, 599, 600 and no status: the status, no message, one line of log; with one that states 400, 403, 412, 416 or 499: no line, and `Content-Range` with 416 alone | 6 |
| an instance that stands by; the health answers of one that serves (whole), stands by and shuts down | 6 |
| a server that is closing, asked on connections opened before: 503 for every route but the handover, the health answers with `ok: false` and `version`, exit code 0 | 6 |
| image and cover 502, subtitle 410 and 503, `no-store` kept | 6 |
| no line of `routes`, `services` and `server.js` sets an error status with a number | 6 |

Changed with the shared check: the route tests of `container-metadata`, `handover-route`, `health-disk`, `proxy-answers-contact`, `proxy-clients-seen`, `proxy-questions`, `server-handover` and `unused-proxy-routes` that get an error answer. The case "a body that is not JSON" moved from `proxy-clients-seen` to the new file, as the server answers it and not the route.

Without the code the tests fail with the content type `application/json`, the thrown error with its message missing in the log, and the route of a WebSocket with an empty answer without a content type.

## Gaps

- An answer written before a request reaches the router. Measured on a started server: Fastify's `application/json` for bytes that are not HTTP (400) and for a header over the limit (431); Node's without a body for a request without `Host` (400) and for an `Expect` it does not know (417). No route and no handler of a reply is reached.
- The refusal of a bad WebSocket upgrade by `ws`: 400 as `text/html`, on any path. The request goes through the router and its hooks, whose refusals are problems (404 of the handover, 503 of an instance that does not serve); then `ws` refuses it in the handler of the route and writes on the socket itself.
- Nobody reads the body of either.
- The default body limit of 10 MiB: the same handler as the limits of the routes.
