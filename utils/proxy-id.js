/** The longest proxy id a page may name, and how much of one a log line holds. */
export const MAX_PROXY_ID_LENGTH = 200;

/**
 * A proxy id as a log line holds it: cut, and on one line whatever it holds
 * (`log-lines`).
 *
 * @param {string} proxyId
 * @returns {string}
 */
export function loggedProxyId(proxyId) {
  return JSON.stringify(proxyId.slice(0, MAX_PROXY_ID_LENGTH));
}
