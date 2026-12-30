/**
 * @file Loaded before `server.js` by `server-process.js`: each answer with a status of 400 or more whose content type is not
 * `application/problem+json` (RFC 9457) is written as one line, and `server-process.js` fails the test for it.
 */

import { ServerResponse } from "node:http";

const { writeHead } = ServerResponse.prototype;

ServerResponse.prototype.writeHead = function (status, ...rest) {
  const headers = rest.find((value) => value !== null && typeof value === "object");
  const pairs = Array.isArray(headers) ? headers.flat().flatMap((name, at, all) => (at % 2 === 0 ? [[name, all[at + 1]]] : []))
    : Object.entries(headers ?? {});
  const [, type = this.getHeader("content-type")] = pairs.find(([name]) => String(name).toLowerCase() === "content-type") ?? [];
  if (status >= 400 && !/^application\/problem\+json(?:;|$)/.test(String(type))) {
    console.log(`[test] not a problem: ${this.req?.method} ${this.req?.url} ${status} ${type}`);
  }
  return writeHead.call(this, status, ...rest);
};
