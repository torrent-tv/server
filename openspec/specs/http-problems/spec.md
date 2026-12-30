# http-problems Specification

## Purpose

What the server answers when it cannot give what was asked: one form for every error, that of RFC 9457, and what the health answers keep for the deploy checks.

## Requirements

### Requirement: Every error answer of the server is a problem

Every answer of the server with a status of 400 or more to a request that reaches the router SHALL be `application/problem+json` (RFC 9457): a JSON object with `type`, `title`, `status` equal to the HTTP status and, where there is something to say, `detail`. Extension members follow them; a member that the RFC defines SHALL NOT carry anything else. A problem without a name has the type `about:blank` and the HTTP phrase of the status as its title. One function SHALL set an error status, for the routes and for what no route answers.

Two kinds of answer are written elsewhere and are no problems: that of Node or Fastify to what does not reach the router (bytes that are not HTTP, or a header over the limit, which Fastify answers 431 as `application/json`), and the refusal of a bad WebSocket upgrade by `ws` (400 as `text/html`).

#### Scenario: A bad request to a route (AC 6)
- **WHEN** a route that reads something of its request gets a bad one
- **THEN** the answer is a problem of its status whose `detail` says what is wrong

#### Scenario: What no route takes (AC 6)
- **WHEN** a path or a method no route has, a file that is not there, the handover route without a peer, or the route of a WebSocket without an upgrade is asked for
- **THEN** the answer is a problem 404 with the type `about:blank`

#### Scenario: A request the server cannot read (AC 6)
- **WHEN** the address does not decode, the body is not JSON or is of a type the server does not take, or it is larger than its route takes
- **THEN** the answer is a problem of 400, 415 or 413

#### Scenario: OPTIONS that is no preflight (AC 6)
- **WHEN** OPTIONS is sent without `Origin` or without `Access-Control-Request-Method`, to a known address or an unknown one
- **THEN** the answer is a problem 404, as to any other method that no route has; a preflight is answered 204 with the origin and the methods

#### Scenario: A range or a condition that a file does not meet (AC 6)
- **WHEN** a file is asked for with a range outside it, or with an `If-Match` it does not meet
- **THEN** the answer is a problem 416 with `Content-Range: bytes */<length>`, or a problem 412

#### Scenario: HEAD (AC 6)
- **WHEN** a HEAD request is answered with an error
- **THEN** the answer has the content type of a problem and no body

#### Scenario: A source that fails (AC 6)
- **WHEN** the source of an image or of a cover fails, or a subtitle has expired or cannot be had
- **THEN** the answer is a problem 502, 410 or 503 with `Cache-Control: no-store` as before

### Requirement: The message of an unexpected error stays in the log

An error thrown in a route SHALL be answered with a problem 500 of the type `about:blank`. Its message SHALL be written to the log once, with the route, and SHALL NOT be in the answer. A refusal of the client's request, with a status from 400 to 499, is no fault of the server: it SHALL NOT be written to the log as one, with or without a stack.

#### Scenario: A route throws (AC 6)
- **WHEN** the handler of a route throws an error whose message names a file of the server
- **THEN** the log has the message and the answer does not

### Requirement: The health answers keep what the deploy checks read

`/health` SHALL answer 200 with `ok`, `status`, `version`, `disk` and `instance`, and `/healthz` with the same without `disk`, in `application/json`, also on an instance that stands by. While the server shuts down each SHALL answer a problem 503 with `ok: false` and `version` as extension members. A request that still reaches any other route then, the handover route excepted, SHALL be answered with a problem 503, and the process SHALL end with code 0.

#### Scenario: A serving instance (AC 6)
- **WHEN** both are asked
- **THEN** their members are those above

#### Scenario: A server that is shutting down (AC 6)
- **WHEN** either is asked
- **THEN** the answer is a problem whose `status` is the number 503, with `ok: false` and `version`

#### Scenario: Another route of a server that is shutting down (AC 6)
- **WHEN** a page, an API route, the route of a WebSocket or an unknown path is asked for on a connection that is still open
- **THEN** the answer is a problem 503, and once all are answered the process ends with code 0

#### Scenario: An instance that does not serve (AC 6)
- **WHEN** an instance that stands by is asked for a page, an API route or an unknown path
- **THEN** the answer is a problem 503, and both health answers are 200 as before
