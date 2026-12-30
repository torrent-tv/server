/**
 * @file The form of every error answer of the server (torrent-tv/meta#574, AC 6; RFC 9457), checked over all route tests: an
 * answer with a status of 400 or more is `application/problem+json`. A test takes its app or its reply from here; a test with
 * `server.js` as a child process gets the same check from `server-process.js`.
 */

import assert from "node:assert/strict";
import Fastify from "fastify";

export const isProblemType = (type) => /^application\/problem\+json(?:;|$)/.test(String(type));

/** Asserts that this answer is a problem of its own status, and returns its body. */
export function assertProblem({ status, type, body }, expected) {
  assert.equal(status, expected);
  assert.ok(isProblemType(type), `${status} answered as ${type}: ${body}`);
  const problem = JSON.parse(body);
  assert.equal(problem.status, expected);
  assert.equal(typeof problem.type, "string");
  assert.ok(typeof problem.title === "string" && problem.title !== "", "a problem has a title");
  assert.ok(problem.detail === undefined || typeof problem.detail === "string");
  // RFC 9457, 3.1.5: a URI reference, and no place for anything else.
  assert.ok(problem.instance === undefined || typeof problem.instance === "string", "`instance` is a member of the RFC");
  assert.equal(problem.error, undefined, "the old form is gone");
  return problem;
}

/** The answer of `fetch` or of `inject`, as `assertProblem` takes it. */
export const answerOf = async (response) => (response.statusCode === undefined
  ? { status: response.status, type: response.headers.get("content-type"), body: await response.text() }
  : { status: response.statusCode, type: response.headers["content-type"], body: response.body });

/** A Fastify app that is closed when the test ends and fails it for an error answer that is not a problem. */
export function routeApp(t) {
  const app = Fastify();
  const others = [];
  app.addHook("onSend", async (req, reply) => {
    const type = reply.getHeader("content-type");
    if (reply.statusCode >= 400 && !isProblemType(type)) others.push(`${req.method} ${req.url} ${reply.statusCode} ${type}`);
  });
  t.after(async () => {
    await app.close();
    assert.deepEqual(others, [], "error answers that are not a problem");
  });
  return app;
}

/** A reply for a handler that is called without a server; sending an error that is not a problem throws. */
export function plainReply() {
  const headers = {};
  const reply = {
    raw: { once() {} }, statusCode: 200, body: null,
    code(status) { reply.statusCode = status; return reply; },
    status(status) { return reply.code(status); },
    header(name, value) { headers[name.toLowerCase()] = value; return reply; },
    headers(values) { for (const [name, value] of Object.entries(values)) reply.header(name, value); return reply; },
    type(value) { return reply.header("content-type", value); },
    getHeader: (name) => headers[name.toLowerCase()],
    send(body) {
      reply.body = body;
      if (reply.statusCode >= 400) {
        assertProblem({ status: reply.statusCode, type: headers["content-type"], body: typeof body === "string" ? body : JSON.stringify(body) }, reply.statusCode);
      }
      return reply;
    }
  };
  return reply;
}
