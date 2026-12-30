/**
 * @file The one place that reads the body of an error answer, of a proxy or of the server (RFC 9457;
 * `page-http-problems`). The page decides by the name of the problem, by its `canRetry` or by its status, never by a text.
 */

import { PROBLEMS, readProblem } from "@torrent-tv/contract/problem.js";

/**
 * The problem an answer with an error status holds. A body that is no problem, such as nginx's page, and one that cannot
 * be read to its end give a problem of that status without a name. Never rejects.
 *
 * @param {{ status: number, headers: { get: (name: string) => string | null }, text: () => Promise<string> }} response
 * @returns {Promise<{ type: string, title: string, status: number, detail?: string, reason?: string, canRetry?: boolean, figures?: object | null }>}
 */
export async function readHttpProblem(response) {
  let text = "";
  try {
    text = await response.text();
  } catch {
    // silent-ok: the status is still there, and every caller reports and decides by it.
  }
  return readProblem(response.status, response.headers.get("content-type"), text);
}

/**
 * @param {{ type?: string } | null | undefined} problem
 * @returns {string} The name of the problem in the contract's list, or empty for one without a name there.
 */
export function problemName(problem) {
  return Object.keys(PROBLEMS).find((name) => PROBLEMS[name].type === problem?.type) ?? "";
}
