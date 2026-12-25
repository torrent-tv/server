/**
 * @file How a WebSocket of this server takes a message: the text is read, its
 * fields are checked against the table of its socket, and only then is it
 * handed on (`openspec/specs/websocket-messages`). The proxy tunnel
 * (`proxy-tunnel-server.js`), the page's signalling socket (`signal-hub.js`)
 * and the handover between two instances (`instance-role.js`) hold their own
 * tables.
 */

/** How much of an unknown type a log line holds (`openspec/specs/websocket-messages`). */
const LOGGED_TYPE_LENGTH = 64;

/**
 * A field as the log names it, and whether the message it is in may hold what
 * it holds. The checks of one message run in order and stop at the first that
 * fails, so a check may rely on the ones before it.
 *
 * @typedef {[field: string, accepts: (message: any) => boolean]} FieldCheck
 */

/** @param {unknown} value */
export const isText = (value) => typeof value === "string";

/** @param {unknown} value */
export const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The same check for a field that may be absent.
 *
 * @param {(value: unknown) => boolean} accepts
 * @returns {(value: unknown) => boolean}
 */
export const optional = (accepts) => (value) => value === undefined || accepts(value);

/**
 * The first field that holds what it may not, or `null` when there is none.
 *
 * @param {FieldCheck[]} checks
 * @param {unknown} message
 * @returns {string | null}
 */
export function wrongField(checks, message) {
  return checks.find(([, accepts]) => !accepts(message))?.[0] ?? null;
}

/**
 * Read a text as a JSON object with a text `type`.
 *
 * @param {Buffer | string} rawData
 * @returns {{ type: string } | null}
 */
function readMessage(rawData) {
  try {
    const message = JSON.parse(rawData.toString());
    return isText(message?.type) ? message : null;
  } catch {
    // silent-ok: the caller logs a text that is no message.
    return null;
  }
}

/**
 * Hand every accepted message of a socket to `handle`. Any other message is
 * dropped whole, and an error of `handle` ends with its message; the socket
 * stays open in both cases. The first message dropped and the first one failed
 * on a socket each write one line, later ones nothing.
 *
 * @param {import("ws").WebSocket} socket
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {Map<string, FieldCheck[]>} options.types - The types the socket takes, with their checks.
 * @param {(message: any) => void} options.handle
 * @returns {void}
 */
export function onCheckedMessage(socket, { name, types, handle }) {
  let dropLogged = false;
  let failureLogged = false;

  const drop = (reason) => {
    if (dropLogged) return;
    dropLogged = true;
    console.log(`${name}: message dropped (${reason})`);
  };

  socket.on("message", (rawData) => {
    const message = readMessage(rawData);
    if (!message) {
      drop("no type");
      return;
    }
    const type = JSON.stringify(message.type.slice(0, LOGGED_TYPE_LENGTH));
    const checks = types.get(message.type);
    if (!checks) {
      drop(`${type}: unknown type`);
      return;
    }
    const field = wrongField(checks, message);
    if (field !== null) {
      drop(`${type}: ${field}`);
      return;
    }
    try {
      handle(message);
    } catch (error) {
      if (failureLogged) return;
      failureLogged = true;
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`${name}: message failed (${type}: ${JSON.stringify(reason)})`);
    }
  });
}
