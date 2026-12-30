/**
 * @file The error answers a proxy or the server gives the page (torrent-tv/meta#574, AC 6; RFC 9457), written out as they are on
 * the wire: a problem, named or not, and what stands in its place when nginx or a broken connection answers.
 */

import { STATUS_CODES } from "node:http";

const TITLES = {
  "assignment-lost": "The output of this part has gone",
  "no-capacity": "This proxy has no capacity for this now",
  "output-unavailable": "No output suits this viewer"
};
export const PROBLEM_TYPE = "application/problem+json";
/** The `type` of a problem with this name. */
export const typeOf = (name) => (name ? `tag:webauth.courses,2026:${name}` : "about:blank");

/** The body of a problem; `name` is null for one without a name. */
export const problemOf = (status, name = null, members = {}) =>
  ({ type: typeOf(name), title: TITLES[name] ?? STATUS_CODES[status], status, ...members });

/** The same as the answer of a fake proxy: `{ status, headers, body }`. */
export const problemAnswer = (status, name, members) =>
  ({ status, headers: { "content-type": PROBLEM_TYPE }, body: JSON.stringify(problemOf(status, name, members)) });

/** The same as the `Response` that `fetch` gives. */
export function problemResponse(status, name, members) {
  const { headers, body } = problemAnswer(status, name, members);
  return new Response(body, { status, headers });
}

/** Bodies that are no problem, as `[what, content type, body]`. */
export const NO_PROBLEM = [
  ["nginx's page", "text/html", "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>nginx</body>\r\n</html>\r\n"],
  ["an empty body", null, ""],
  ["an empty body under the type of a problem", PROBLEM_TYPE, ""],
  ["broken JSON", PROBLEM_TYPE, '{"type":"tag:webauth.courses,2026:no-capa'],
  ["null", PROBLEM_TYPE, "null"],
  ["an array", PROBLEM_TYPE, "[]"],
  ["a text", PROBLEM_TYPE, '"no-capacity"']
];

/** The `Response` with such a body. */
export const otherResponse = (status, type, body) => new Response(body, { status, headers: type === null ? {} : { "content-type": type } });
