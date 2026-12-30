/**
 * @file The error answers of the server: `replyProblem` alone sets an error status, and the body is a problem of
 * RFC 9457 (`@torrent-tv/contract/problem.js`; `http-problems`).
 */

import { logText } from "@torrent-tv/contract/envelope.js";
import { PROBLEM_CONTENT_TYPE, problem } from "@torrent-tv/contract/problem.js";

/** The characters of a fault that its log line holds at most: the message and the first calls (chosen). */
const MAX_LOGGED_ERROR_CHARACTERS = 2000;

/**
 * Answer with an error.
 *
 * @param {import("fastify").FastifyReply} reply
 * @param {number} status - 400 or more.
 * @param {{ type?: string, detail?: string, [member: string]: unknown }} [details]
 * @returns {import("fastify").FastifyReply}
 */
export function replyProblem(reply, status, details) {
  return reply.code(status).type(PROBLEM_CONTENT_TYPE).send(problem(status, details));
}

/** The answer to a path or a method that no route has. */
export function replyNotFound(_req, reply) {
  return replyProblem(reply, 404);
}

/**
 * The answer to an error no route answered. A status from 400 to 499 is a refusal of the request and no fault: what
 * Fastify says of a request it cannot read goes to whoever sent it, and of any other refusal the status alone. The
 * message of a fault goes to the log alone.
 *
 * @param {Error & { code?: string, statusCode?: number }} error
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 */
export function replyError(error, req, reply) {
  const status = error?.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500;
  // The length of a file, for a range outside it (RFC 9110, 15.5.17): the static files state it on their error.
  if (status === 416 && error.headers?.["Content-Range"]) reply.header("content-range", error.headers["Content-Range"]);
  if (status < 500) return replyProblem(reply, status, String(error.code).startsWith("FST_") ? { detail: error.message } : {});
  console.error(`[http] ${req.method} ${req.routeOptions?.url ?? "-"} failed with ${status}: ${
    logText(String(error?.stack ?? error), MAX_LOGGED_ERROR_CHARACTERS).replaceAll("\\u0020", " ")}`);
  return replyProblem(reply, status);
}
