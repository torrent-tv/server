/**
 * @file How a WebSocket of this server takes a message: the text is read, its
 * fields are checked against the table of its socket, and only then is it
 * handed on (`openspec/specs/websocket-messages`). The handover between two
 * instances (`instance-role.js`) holds its own tables. The page's signalling
 * socket (`page-stores.js`) and the proxy tunnel (`proxy-tunnel-server.js`)
 * read by the contract, and the tunnel has a table only for the kind the
 * contract has no schema for.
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
function wrongField(checks, message) {
  return checks.find(([, accepts]) => !accepts(message))?.[0] ?? null;
}

/** @param {{ type: string }} message */
const loggedType = ({ type }) => JSON.stringify(type.slice(0, LOGGED_TYPE_LENGTH));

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
 * How the messages of one socket end. `take` hands a message that passes the
 * checks to `handle`; any other is dropped whole, and an error of `handle` ends
 * with its message. The first message dropped and the first one failed each
 * write one line, later ones nothing.
 *
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {(message: any) => void} options.handle
 * @returns {{ drop: (reason: string) => void, take: (message: { type: string }, checks: FieldCheck[]) => void }}
 */
export function createMessageHandling({ name, handle }) {
  let dropLogged = false;
  let failureLogged = false;

  const drop = (reason) => {
    if (dropLogged) return;
    dropLogged = true;
    console.log(`${name}: message dropped (${reason})`);
  };

  const take = (message, checks) => {
    const type = loggedType(message);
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
  };

  return { drop, take };
}

/**
 * Hand every accepted message of a socket to `handle`. The socket stays open
 * whatever it receives.
 *
 * @param {import("ws").WebSocket} socket
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {Map<string, FieldCheck[]>} options.types - The types the socket takes, with their checks.
 * @param {(message: any) => void} options.handle
 * @returns {void}
 */
export function onCheckedMessage(socket, { name, types, handle }) {
  const { drop, take } = createMessageHandling({ name, handle });
  socket.on("message", (rawData) => {
    const message = readMessage(rawData);
    if (!message) {
      drop("no type");
      return;
    }
    const checks = types.get(message.type);
    if (!checks) {
      drop(`${loggedType(message)}: unknown type`);
      return;
    }
    take(message, checks);
  });
}
